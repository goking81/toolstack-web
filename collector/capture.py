"""为收藏链接生成静态预览。渲染进程只接收待采集的 URL。"""
import base64
from dataclasses import dataclass
from http.client import HTTPConnection, HTTPSConnection, HTTPException
import ipaddress
import json
import socket
import sys
import time
from urllib.parse import quote, urljoin, urlsplit


MAX_IMAGE = 384 * 1024
MAX_RESPONSE = 1536 * 1024
ASSET_TYPES = {
    "image": ("image/",),
    "stylesheet": ("text/css",),
    "font": ("font/", "application/font-", "application/vnd.ms-fontobject"),
}


class CaptureError(Exception):
    """页面无法安全采集或没有生成可用的截图。"""


@dataclass(frozen=True)
class Response:
    url: str
    content_type: str
    body: bytes


def public_address(host, port):
    # ponytail: 先支持 IPv4，等采集需要 IPv6-only 网站时再补解析与连接测试。
    addresses = [ipaddress.IPv4Address(result[4][0])
                 for result in socket.getaddrinfo(host, port, socket.AF_INET, socket.SOCK_STREAM)]
    if not addresses or any(not address.is_global or address.is_multicast or address.is_reserved
                            for address in addresses):
        raise CaptureError("目标包含非公网地址。")
    return str(addresses[0])


def fetch_public(url, deadline):
    for _ in range(4):
        if any(ord(char) < 32 or char in "\\\x7f" for char in url):
            raise CaptureError("链接含有无效字符。")
        target = urlsplit(url)
        port = {"http": 80, "https": 443}.get(target.scheme)
        if not port or not target.hostname or "@" in target.netloc or target.port not in (None, port):
            raise CaptureError("链接必须使用公网 HTTP 或 HTTPS 标准端口。")
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise CaptureError("页面采集超时。")
        host = target.hostname.encode("idna").decode("ascii")
        address = public_address(host, port)
        connection_type = HTTPSConnection if target.scheme == "https" else HTTPConnection
        connection = connection_type(host, port, timeout=min(4, remaining))
        # 将 TCP 连接固定到已校验的地址，证书与 Host 仍用原域名。
        connection._create_connection = lambda _, timeout, source: socket.create_connection(
            (address, port), timeout, source,
        )
        try:
            path = quote(target.path or "/", safe="/%:@!$&'()*+,;=")
            if target.query:
                path += "?" + quote(target.query, safe="/?%:@!$&'()*+,;=[]")
            connection.request("GET", path, headers={"Accept-Encoding": "identity", "User-Agent": "ToolStack-Preview/1.0"})
            with connection.getresponse() as reply:
                if reply.status in (301, 302, 303, 307, 308):
                    location = reply.getheader("Location")
                    if not location:
                        raise CaptureError("跳转缺少目标地址。")
                    url = urljoin(url, location)
                    continue
                if reply.status != 200 or reply.getheader("Content-Encoding", "identity").lower() != "identity":
                    raise CaptureError("页面响应无法截图。")
                body = bytearray()
                # read1 每次最多进行一次底层缓冲区填充，避免慢响应绕过总时间限制。
                while time.monotonic() < deadline and len(body) <= MAX_RESPONSE:
                    chunk = reply.read1(65536)
                    if not chunk:
                        return Response(url, reply.getheader("Content-Type", ""), bytes(body))
                    body.extend(chunk)
        finally:
            connection.close()
        raise CaptureError("页面响应超出截图限制。")
    raise CaptureError("页面跳转次数超出限制。")


def mime(response):
    return response.content_type.partition(";")[0].strip().lower()


def capture_page(url, fetch=fetch_public, executable_path=None):
    from playwright.sync_api import Error, sync_playwright

    deadline = time.monotonic() + 35
    try:
        document = fetch(url, deadline)
        if mime(document) != "text/html" or not document.body:
            raise CaptureError("收藏链接没有可渲染的 HTML。")

        # 浏览器只渲染抓取器交给它的响应，自身的代理配置和解析规则拒绝联网。
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(
                executable_path=executable_path, chromium_sandbox=True,
                args=["--proxy-server=http://toolstack-preview.invalid:9", "--proxy-bypass-list=<-loopback>",
                      "--host-resolver-rules=MAP * ~NOTFOUND", "--disable-background-networking", "--disable-quic"],
                timeout=12000,
            )
            try:
                context = browser.new_context(viewport={"width": 1280, "height": 720},
                                              java_script_enabled=False, service_workers="block", accept_downloads=False)
                context.route_web_socket("**/*", lambda web_socket: web_socket.close())
                page = context.new_page()
                main_pending, requests, remaining = True, 0, 8 * 1024 * 1024

                def load(route):
                    nonlocal main_pending, requests, remaining
                    request = route.request
                    if main_pending and request.is_navigation_request():
                        main_pending = False
                        route.fulfill(status=200, content_type=document.content_type, body=document.body)
                        return
                    allowed = ASSET_TYPES.get(request.resource_type, ())
                    if request.method != "GET" or not allowed or requests >= 32 or remaining <= 0:
                        route.abort()
                        return
                    requests += 1
                    try:
                        asset = fetch(request.url, deadline)
                    except (CaptureError, OSError, ValueError, HTTPException):
                        route.abort()
                        return
                    if len(asset.body) <= remaining and mime(asset).startswith(allowed):
                        remaining -= len(asset.body)
                        route.fulfill(status=200, content_type=asset.content_type, body=asset.body)
                    else:
                        route.abort()

                context.route("**/*", load)
                page.goto(document.url, wait_until="load", timeout=39000)
                title = page.title().strip()[:100]
                excerpt = page.locator("body").inner_text(timeout=4000).strip()[:4000]
                screenshot = page.screenshot(type="jpeg", quality=72, animations="disabled", timeout=8000)
                if len(screenshot) > MAX_IMAGE:
                    screenshot = page.screenshot(type="jpeg", quality=40, animations="disabled", timeout=8000)
                if not 8 <= len(screenshot) <= MAX_IMAGE or not (title or excerpt):
                    raise CaptureError("没有生成可用的预览。")
                return title, excerpt, screenshot
            finally:
                browser.close()
    except (Error, OSError, ValueError, HTTPException) as error:
        raise CaptureError("无法安全捕获页面。") from error


if __name__ == "__main__":
    try:
        title, excerpt, screenshot = capture_page(json.load(sys.stdin)["url"])
        print(json.dumps([title, excerpt, base64.b64encode(screenshot).decode("ascii")]))
    except (CaptureError, ImportError):
        sys.exit(1)
