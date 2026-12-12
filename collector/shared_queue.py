"""共享采集队列的 Supabase Data API 客户端。"""
import base64
import json
import os
import threading
import time
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener


class QueueUnavailable(Exception):
    """保留浏览器待传记录，下一次重试。"""


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        # 登录体和授权头只发给明确配置的 Supabase 项目。
        return None


class SharedQueue:
    def __init__(self, url, publishable_key, email, password):
        target = urlsplit(url)
        if (target.scheme != "https" or not target.hostname or target.username is not None
                or target.password is not None or target.path not in ("", "/") or target.query or target.fragment):
            raise ValueError("Supabase 项目地址必须是 HTTPS 根地址。")
        if not publishable_key.startswith("sb_publishable_") or not email or not password:
            raise ValueError("共享采集需要 publishable key 和设备账号。")
        self.url = url.rstrip("/")
        self.key = publishable_key
        self.credentials = {"email": email, "password": password}
        self.opener = build_opener(NoRedirect())
        self.session_lock = threading.Lock()
        self.token = None
        self.expires_at = 0

    @classmethod
    def from_environment(cls):
        return cls(
            os.environ.get("TOOLSTACK_SUPABASE_URL", ""),
            os.environ.get("TOOLSTACK_SUPABASE_PUBLISHABLE_KEY", ""),
            os.environ.get("TOOLSTACK_COLLECTOR_EMAIL", ""),
            os.environ.get("TOOLSTACK_COLLECTOR_PASSWORD", ""),
        )

    def post(self, path, payload, token=None):
        headers = {"apikey": self.key, "Content-Type": "application/json", "Accept": "application/json"}
        if token:
            headers["Authorization"] = "Bearer " + token
        req = Request(self.url + path, json.dumps(payload).encode("utf-8"), headers, method="POST")
        with self.opener.open(req, timeout=6) as res:
            return json.loads(res.read(65536))

    def access_token(self, rejected=None):
        with self.session_lock:
            if self.token and self.token != rejected and self.expires_at > time.monotonic():
                return self.token
            data = self.post("/auth/v1/token?grant_type=password", self.credentials)
            token, duration = data["access_token"], data["expires_in"]
            if not isinstance(token, str) or not token or not isinstance(duration, (int, float)) or duration <= 0:
                raise ValueError("无效设备会话")
            self.token = token
            self.expires_at = time.monotonic() + max(1, duration - 30)
            return token

    def rpc(self, action, payload):
        path = "/rest/v1/rpc/" + action
        try:
            token = self.access_token()
            try:
                return self.post(path, payload, token)
            except HTTPError as error:
                if error.code != 401:
                    raise
            # 会话失效时仅重新登录一次，同样的提交由数据库去重。
            return self.post(path, payload, self.access_token(rejected=token))
        except (URLError, OSError, ValueError, TypeError, KeyError) as error:
            raise QueueUnavailable("无法连接共享采集队列。") from error

    def submit(self, url, title):
        data = self.rpc("toolstack_submit_collection", {"p_url": url, "p_title": title})
        if not isinstance(data, dict) or data.get("status") not in ("queued", "duplicate", "blocked", "rejected"):
            raise QueueUnavailable("共享采集队列返回了未知状态。")
        return {"status": data["status"]}

    def claim(self):
        return self.rpc("toolstack_claim_collection", {})

    def finish(self, job_id, lease_token, ok):
        return self.rpc("toolstack_finish_collection", {
            "p_job_id": job_id, "p_lease_token": lease_token, "p_ok": ok,
        })

    def begin_analysis(self, job_id, lease_token):
        return self.rpc("toolstack_begin_analysis", {"p_job_id": job_id, "p_lease_token": lease_token})

    def complete_draft(self, job_id, lease_token, draft, screenshot):
        return self.rpc("toolstack_complete_draft", {
            "p_job_id": job_id, "p_lease_token": lease_token, "p_draft": draft,
            "p_screenshot_base64": base64.b64encode(screenshot).decode("ascii"),
        })

    def fail(self, job_id, lease_token, code):
        return self.rpc("toolstack_fail_collection", {
            "p_job_id": job_id, "p_lease_token": lease_token, "p_code": code,
        })
