"""同步一个 GitHub 账号的公开星标仓库，将链接交给共享采集队列。"""
import json
import os
import re
import time
from urllib.error import HTTPError
from urllib.request import Request, build_opener

from shared_queue import NoRedirect


LOGIN = r"[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?"
REPO = re.compile(LOGIN + r"/[a-z0-9_.-]{1,100}", re.ASCII)


class GitHubStars:
    def __init__(self, login, limit, interval, token=None):
        self.login = login.lower()
        if not re.fullmatch(LOGIN, self.login) or not 1 <= limit <= 500 or not 15 <= interval <= 10080:
            raise ValueError("请配置 GitHub 用户名、同步数量（1–500）和分钟间隔（15–10080）。")
        self.limit, self.interval, self.token = limit, interval, token
        self.opener = build_opener(NoRedirect())

    @classmethod
    def from_environment(cls):
        login = os.environ.get("TOOLSTACK_GITHUB_LOGIN")
        limit = os.environ.get("TOOLSTACK_GITHUB_STARS_LIMIT")
        interval = os.environ.get("TOOLSTACK_GITHUB_SYNC_INTERVAL_MINUTES")
        if not any((login, limit, interval)):
            return None
        if not all((login, limit, interval)) or not limit.isdecimal() or not interval.isdecimal():
            raise ValueError("请一起配置 GitHub 用户名、同步数量和分钟间隔。")
        return cls(login, int(limit), int(interval), os.environ.get("TOOLSTACK_GITHUB_TOKEN"))

    def repositories(self):
        headers = {"Accept":"application/vnd.github+json", "User-Agent":"ToolStack-Collector/1.0",
                   "X-GitHub-Api-Version":"2026-03-10"}
        if self.token:
            headers["Authorization"] = "Bearer " + self.token
        # 固定每页大小，避免最后一页缩小后改变 GitHub 的页偏移量。
        per_page = min(100, self.limit)
        result = {}
        for page in range(1, (self.limit + per_page - 1) // per_page + 1):
            url = (f"https://api.github.com/users/{self.login}/starred?sort=created&direction=desc"
                   f"&per_page={per_page}&page={page}")
            with self.opener.open(Request(url, headers=headers), timeout=8) as response:
                batch = json.loads(response.read(8 * 1024 * 1024))
            if not isinstance(batch, list) or len(batch) > per_page:
                raise ValueError("GitHub 返回了无效的星标列表。")
            for row in batch:
                if not isinstance(row, dict) or not isinstance(row.get("private"), bool):
                    raise ValueError("GitHub 返回了无效的仓库。")
                if row["private"]:
                    continue
                repo, count = row["full_name"].lower(), row["stargazers_count"]
                if (not REPO.fullmatch(repo) or repo.split("/", 1)[1] in (".", "..")
                        or type(count) is not int or not 0 <= count <= 999_999_999):
                    raise ValueError("GitHub 返回了无效的仓库。")
                result[repo] = {"url":"https://github.com/" + repo, "stars":count}
                if len(result) >= self.limit:
                    return list(result.values())
            if len(batch) < per_page:
                break
        return list(result.values())

    def sync(self, queue):
        claim = queue.rpc("toolstack_claim_stars", {"p_login":self.login})
        if claim["status"] != "claimed":
            return claim
        retry_seconds = None
        try:
            items = self.repositories()
        except HTTPError as error:
            items = None
            if error.code in (403, 429):
                delay = error.headers.get("Retry-After", "")
                reset = error.headers.get("X-RateLimit-Reset", "")
                if delay.isdecimal() and len(delay) <= 10:
                    retry_seconds = int(delay)
                elif error.headers.get("X-RateLimit-Remaining") == "0" and reset.isdecimal() and len(reset) <= 10:
                    retry_seconds = int(reset) - int(time.time())
                elif error.code == 429 or error.headers.get("X-RateLimit-Remaining") == "0":
                    retry_seconds = 900
        except (OSError, ValueError, TypeError, KeyError, AttributeError):
            items = None
        if retry_seconds is not None:
            # 与共享库的 15 分钟下限和 7 天上限保持一致。
            retry_seconds = max(900, min(retry_seconds, 604800))
        result = queue.rpc("toolstack_finish_stars", {
            "p_token":claim["token"], "p_interval":self.interval, "p_items":items,
            "p_retry_seconds":retry_seconds,
        }) or {"status":"lease_lost"}
        if result["status"] == "failed" and retry_seconds is not None:
            result["retry_seconds"] = retry_seconds
        return result
