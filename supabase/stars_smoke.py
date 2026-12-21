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
    assert first.rpc("toolstack_stars_fallback", {}) == {}
    lease = first.rpc("toolstack_claim_stars", login)
    assert second.rpc("toolstack_stars_fallback", {}) == {}
    assert lease["status"] == "claimed"
    assert second.rpc("toolstack_claim_stars", login) == {"status":"idle"}
    assert second.rpc("toolstack_claim_stars", {"p_login":"another-account"}) == {"status":"account_mismatch"}
    no_write = {"p_token":lease["token"], "p_interval":60, "p_items":[]}
    assert second.rpc("toolstack_finish_stars", no_write) is None
    sql("update toolstack_private.stars_sync set lease_until=clock_timestamp()-interval '1 second';")
    assert second.rpc("toolstack_stars_fallback", {}) == {"login":login["p_login"]}
    sql("update toolstack_private.stars_sync set next_sync_at=clock_timestamp()-interval '5 minutes';")
    assert first.rpc("toolstack_stars_fallback", {}) == {}
    sql("update toolstack_private.stars_sync set next_sync_at=clock_timestamp()-interval '11 minutes';")
    assert first.rpc("toolstack_stars_fallback", {}) == {"login":login["p_login"]}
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

    # 用上一段真实生成的 JPEG，验证扩展和星标仓库无需管理员操作即可公开。
    image = bytes.fromhex(sql("select encode(screenshot_jpeg,'hex') from toolstack_private.collection_drafts limit 1;"))
    for name in ("Repo A", "Repo B"):
        assert process_one(second, lambda _: (name, "一个开源工具。", image), lambda *_: {
            "name":name, "description":"一个开源工具。", "purpose":"验收分类", "form":"开源项目", "tags":["开源"],
        }, lambda:second.rpc("toolstack_collection_taxonomy", {})) == "completed"
    rows = reviewer.rpc("toolstack_review_state", {"p_before":None})["jobs"]
    for job in [row for row in rows if row["url"].startswith("https://github.com/toolstack/")]:
        assert job["hasDraft"] and job["public"] and job["revision"] == 0
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(chromium_sandbox=True)
        try:
            visitor = browser.new_page()
            visitor.goto(origin)
            response = visitor.request.get(origin+"/api/resources")
            assert {row["name"]:row["stars"] for row in response.json()["resources"]} == {"Repo A":456,"Repo B":123}
            # 手动收藏 A 后再同步同一个仓库，不应把它挪进 Stars。仅新入队的 B 属于 Stars。
            assert {row["name"]:row["fromStars"] for row in response.json()["resources"]} == {"Repo A":False,"Repo B":True}
            import base64
            repo = next(row for row in response.json()["resources"] if row["name"]=="Repo A")
            cover = image[:-2] + b"cover" + image[-2:]
            payload = {"p_job_id":repo["id"], "p_url":repo["url"], "p_image":base64.b64encode(cover).decode("ascii")}
            assert not second.rpc("toolstack_add_github_cover",payload)
            assert not first.rpc("toolstack_add_github_cover",dict(payload,p_url="https://github.com/toolstack/another"))
            assert first.rpc("toolstack_add_github_cover",payload)
            assert not first.rpc("toolstack_add_github_cover",payload)
            assert visitor.request.get(origin+repo["screenshot"]).body() == cover
            assert sql(f"select octet_length(screenshot_jpeg) from toolstack_private.collection_drafts where job_id={repo['id']}") == str(len(image))
            visitor.get_by_role("combobox", name="排序方式").select_option("stars")
            expect(visitor.locator("#cards .card h2").first).to_have_text("Repo A")
            # 已打开的页面切回后应读取新收藏，且不重置用户的搜索与排序。
            visitor.get_by_role("searchbox").fill("Repo")
            for address, public in (("https://new.example/?x=1", True),
                                    ("https://auth.example/?access_token=fixture", False),
                                    ("https://late-block.example/", False)):
                assert first.submit(address, "Repo C")["status"] == "queued"
                def preview(url):
                    assert url == address
                    if url == "https://late-block.example/":
                        assert reviewer.rpc("toolstack_shared_blocklist", {"p_domain":"late-block.example","p_add":True})
                    return "Repo C", "一个开源工具。", image
                assert process_one(first, preview, lambda *_: {
                    "name":"Repo C", "description":"新增的开源工具。", "purpose":"验收分类", "form":"开源项目", "tags":["开源"],
                }, lambda:first.rpc("toolstack_collection_taxonomy", {})) == "completed"
                job = reviewer.rpc("toolstack_review_state", {"p_before":None})["jobs"][0]
                assert job["url"] == address and job["public"] is public
                assert visitor.request.get(origin+f"/shared/screenshots/{job['id']}").status == (200 if public else 404)
            visitor.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
            expect(visitor.locator("#cards .card")).to_have_count(3)
            expect(visitor.get_by_role("searchbox")).to_have_value("Repo")
            expect(visitor.get_by_role("combobox")).to_have_value("stars")
            assert [r["url"] for r in visitor.request.get(origin+"/api/resources").json()["resources"] if r["name"]=="Repo C"] == ["https://new.example/?x=1"]
            visitor.locator('[data-source="stars"]').press("Enter")
            expect(visitor.locator("#cards h2")).to_have_text(["Repo A","Repo B"])
            expect(visitor.get_by_role("searchbox")).to_have_value("Repo")
            assert visitor.url.endswith("#stars")
            visitor.reload()
            expect(visitor.locator("#cards h2")).to_have_text(["Repo B","Repo A"])
            purpose = visitor.locator('[data-dim="purpose"][data-value="验收分类"]')
            form = visitor.locator('[data-dim="form"][data-value="开源项目"]')
            expect(purpose.locator("small")).to_have_text("2")
            purpose.press("Enter")
            form.click()
            expect(visitor.locator('[data-source="stars"]')).to_have_attribute("aria-pressed","true")
            expect(visitor.locator("#cards h2")).to_have_text(["Repo B","Repo A"])
            visitor.reload()
            expect(purpose).to_have_attribute("aria-pressed","true")
            expect(form).to_have_attribute("aria-pressed","true")
            expect(visitor.locator("#cards h2")).to_have_text(["Repo B","Repo A"])
            visitor.locator('[data-source="sites"]').click()
            expect(purpose.locator("small")).to_have_text("1")
            purpose.click()
            expect(visitor.locator("#cards h2")).to_have_text(["Repo C"])
            expect(visitor.locator('[data-source="sites"]')).to_have_attribute("aria-pressed","true")
            visitor.locator('[data-source="stars"]').click()
            visitor.get_by_role("searchbox").fill("new.example")
            expect(visitor.locator("#cards .card")).to_have_count(0)
            visitor.get_by_role("button",name="清除筛选和搜索").click()
            expect(visitor.locator("#cards h2")).to_have_text(["Repo B","Repo A"])
            expect(visitor.locator('[data-source="stars"]')).to_have_attribute("aria-pressed","true")
            visitor.locator('[data-source="all"]').click()
            expect(visitor.locator("#cards .card")).to_have_count(3)
            for width in (320,390):
                visitor.set_viewport_size({"width":width,"height":820})
                visitor.reload()
                visitor.locator('[data-source="stars"]').click()
                expect(visitor.locator("#cards h2")).to_have_text(["Repo B","Repo A"])
                visitor.locator(".mobile-filter").click()
                purpose.click()
                expect(visitor.locator(".mobile-filter")).to_have_attribute("aria-expanded","false")
                expect(visitor.locator("#cards h2")).to_have_text(["Repo B","Repo A"])
                assert visitor.evaluate("document.documentElement.scrollWidth <= innerWidth")
                visitor.locator('[data-source="sites"]').click()
                expect(visitor.locator("#cards .card")).to_have_count(1)
            for operation in ("private", "public"):
                assert reviewer.rpc("toolstack_library_bulk",{"p_ids":[repo["id"]],"p_operation":operation,"p_purpose":None,"p_form":None})
                assert visitor.request.get(origin+repo["screenshot"]).status == (404 if operation=="private" else 200)
        finally:
            browser.close()
    print("PASS: GitHub Stars claims are exclusive, expire safely, respect rate limits, deduplicate and sort the published list.")
