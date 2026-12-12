"""复用本机真实 Auth 和 PostgreSQL，用固定 GitHub 响应验证 Stars 同步。"""
from concurrent.futures import ThreadPoolExecutor
from io import BytesIO
import json
from urllib.error import HTTPError
from urllib.parse import parse_qs, urlsplit


def verify_stars(clients, sql, origin):
    from playwright.sync_api import expect, sync_playwright
    from processor import process_one
    from stars import GitHubStars

    first, second, _, reviewer = clients
    assert first.submit("https://GITHUB.com/ToolStack/Repo-A/", "浏览器已收藏")["status"] == "queued"
    assert second.submit("https://github.com/toolstack/repo-a#readme", "重复的仓库")["status"] == "duplicate"
    login = {"p_login":"toolstack-fixture"}
    lease = first.rpc("toolstack_claim_stars", login)
    assert lease["status"] == "claimed"
    assert second.rpc("toolstack_claim_stars", login) == {"status":"idle"}
    assert second.rpc("toolstack_claim_stars", {"p_login":"another-account"}) == {"status":"account_mismatch"}
    no_write = {"p_token":lease["token"], "p_interval":60, "p_items":[]}
    assert second.rpc("toolstack_finish_stars", no_write) is None
    sql("update toolstack_private.stars_sync set lease_until=clock_timestamp()-interval '1 second';")
    seen = []

    class GitHubFixture:
        def open(self, request, timeout):
            url = urlsplit(request.full_url)
            assert url.scheme == "https" and url.netloc == "api.github.com"
            assert url.path == "/users/toolstack-fixture/starred" and timeout == 8
            assert parse_qs(url.query) == {"sort":["created"],"direction":["desc"],"per_page":["3"],"page":["1"]}
            assert request.headers.get("Authorization") is None
            seen.append(1)
            return BytesIO(json.dumps([
                {"private":False,"full_name":"ToolStack/Repo-A","stargazers_count":456},
                {"private":False,"full_name":"ToolStack/Repo-B","stargazers_count":123},
                {"private":True,"full_name":"ToolStack/Private-Repo","stargazers_count":7},
            ]).encode("utf-8"))

    def trigger(client):
        stars = GitHubStars("ToolStack-Fixture", 3, 60)
        stars.opener = GitHubFixture()
        return stars.sync(client)

    with ThreadPoolExecutor(max_workers=2) as pool:
        statuses = sorted(value["status"] for value in pool.map(trigger, [first, second]))
    assert statuses == ["completed","idle"] and seen == [1], (statuses, seen)
    assert first.rpc("toolstack_finish_stars", no_write) is None
    assert sql("select count(*) from toolstack_private.collection_jobs where host='github.com';") == "2"
    state = reviewer.rpc("toolstack_review_state", {"p_before":None})["stars"]
    assert (state["status"], state["scanned"], state["queued"]) == ("completed", 2, 1) and state["lastSync"], state
    assert sql("select count(*) from toolstack_private.collection_jobs where url like '%private-repo';") == "0"

    class RateLimited:
        def open(self, request, timeout):
            raise HTTPError(request.full_url, 403, "rate limit", {"Retry-After":"3600"}, None)

    sql("update toolstack_private.stars_sync set next_sync_at=clock_timestamp()-interval '1 second';")
    delayed = GitHubStars("toolstack-fixture", 3, 60)
    delayed.opener = RateLimited()
    assert delayed.sync(second)["status"] == "failed"
    assert first.rpc("toolstack_claim_stars", login) == {"status":"idle"}
    after_limit = reviewer.rpc("toolstack_review_state", {"p_before":None})["stars"]
    assert after_limit["status"] == "failed" and after_limit["lastSync"] == state["lastSync"]
    assert sql("select next_sync_at >= clock_timestamp()+interval '3500 seconds' from toolstack_private.stars_sync;") == "t"

    # 用上一段真实生成的 JPEG，验证星标仓库走相同的草稿与公开权限路径。
    image = bytes.fromhex(sql("select encode(screenshot_jpeg,'hex') from toolstack_private.collection_drafts limit 1;"))
    for name in ("Repo A", "Repo B"):
        assert process_one(second, lambda _: (name, "一个开源工具。", image), lambda *_: {
            "name":name, "description":"一个开源工具。", "purpose":"验收分类", "form":"开源项目", "tags":["开源"],
        }, lambda:second.rpc("toolstack_collection_taxonomy", {})) == "completed"
    rows = reviewer.rpc("toolstack_review_state", {"p_before":None})["jobs"]
    for job in [row for row in rows if row["url"].startswith("https://github.com/toolstack/")]:
        assert job["hasDraft"] and not job["public"]
        assert reviewer.rpc("toolstack_library_save", {
            "p_id":job["id"], "p_revision":job["revision"], "p_url":job["url"], "p_name":job["name"],
            "p_description":job["description"], "p_purpose":job["purpose"], "p_form":job["form"],
            "p_tags":job["tags"], "p_public":True, "p_clear_screenshot":False,
        })
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(chromium_sandbox=True)
        try:
            visitor = browser.new_page()
            visitor.goto(origin)
            response = visitor.request.get(origin+"/api/resources")
            assert {row["name"]:row["stars"] for row in response.json()["resources"]} == {"Repo A":456,"Repo B":123}
            visitor.get_by_role("combobox", name="排序方式").select_option("stars")
            expect(visitor.locator("#cards .card h2").first).to_have_text("Repo A")
        finally:
            browser.close()
    print("PASS: GitHub Stars claims are exclusive, expire safely, respect rate limits, deduplicate and sort the published list.")
