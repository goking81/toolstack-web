"""为收藏链接生成隔离预览。渲染进程只接收待采集的 URL。"""
import base64
from dataclasses import dataclass
from html.parser import HTMLParser
from http.client import HTTPConnection, HTTPSConnection, HTTPException
import ipaddress
import json
import re
import socket
import sys
import time
from urllib.parse import quote, unquote, urljoin, urlsplit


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


def fetch_public(url, deadline, limit=MAX_RESPONSE):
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
                while time.monotonic() < deadline and len(body) <= limit:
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


class GitHubImages(HTMLParser):
    """只看仓库分享图和 README 中的项目配图，忽略导航、头像及推广素材。"""

    def __init__(self, document):
        super().__init__()
        self.url = document.url
        self.article = False
        self.ranks = {}
        self.feed(document.body.decode("utf-8", "replace"))
        self.close()

    def handle_endtag(self, tag):
        if tag == "article":
            self.article = False

    def handle_starttag(self, tag, attrs):
        if tag == "article":
            self.article = True
        data = dict(attrs)
        if tag == "meta" and data.get("property") == "og:image":
            src = data.get("content") or ""
            rank = 0 if src.startswith("https://repository-images.githubusercontent.com/") else 5
        elif tag == "img" and self.article:
            src = data.get("src") or ""
            hint = " ".join((unquote((data.get("data-canonical-src") or src).split("?")[0]), data.get("alt") or "")).lower()
            if re.search(r"badge|shields\.io|sponsor|donat|reward|qrcode|qr[-_]code|[-_/]qr[./_-]|weixin|"
                         r"join[-_](us|group)|teacher[-_]id|wechat[-_](group|qr)|wx[-_]group|"
                         r"alipay|paypal|star[-_]?history|starchart|contrib|visitor[-_]?count|visitor-badge|buymeacoffee|"
                         r"赞赏|打赏|捐赠|赞助|扫码|二维码|收款|微信|加群|交流群|公众号|广告|训练营|\.svg\b", hint):
                return
            if re.search(r"banner|hero|cover|封面", hint):
                rank = 1
            elif re.search(r"logo|icon|avatar|图标", hint):
                rank = 4
            elif re.search(r"preview|screenshot|overview|demo|showcase|dashboard|界面|截图|预览|展示", hint):
                rank = 2
            else:
                rank = 3
        else:
            return
        if not src or len(src) > 4096:
            return
        try:
            url = urljoin(self.url, src)
            target = urlsplit(url)
        except ValueError:
            return
        if target.scheme != "https" or target.netloc not in {
            "github.com", "raw.githubusercontent.com", "user-images.githubusercontent.com",
            "repository-images.githubusercontent.com", "camo.githubusercontent.com", "opengraph.githubassets.com",
            "private-user-images.githubusercontent.com",
        }:
            return
        if target.netloc == "github.com" and "/raw/" in target.path:
            url = "https://raw.githubusercontent.com" + target.path.replace("/raw/", "/", 1)
        self.ranks[url] = min(rank, self.ranks.get(url, rank))

    def candidates(self):
        # 预留一个名额给仓库自己的分享卡片，避免在大量无效的 README 图片上耗尽预算。
        ordered = sorted(self.ranks, key=self.ranks.get)
        return [u for u in ordered if self.ranks[u] < 5][:5] + [u for u in ordered if self.ranks[u] == 5][:1]


def github_cover(page, document, deadline, fetch=fetch_public):
    """在离线的 Chromium 中解码项目图并生成 16:9 JPEG，不在访客浏览器中请求第三方资源。"""
    from playwright.sync_api import Error

    if not re.fullmatch(r"https://github\.com/[\w-]+/[\w.-]+/?", document.url, re.ASCII):
        return None
    try:
        images = GitHubImages(document)
    except (ValueError, AssertionError):
        return None
    for url in images.candidates():
        if time.monotonic() >= deadline:
            break
        try:
            try:
                asset = fetch(url, deadline, 5*1024*1024)
            except (TimeoutError, HTTPException):
                asset = fetch(url, deadline, 5*1024*1024)
            kind = mime(asset)
            if kind not in ("image/png", "image/jpeg", "image/webp", "image/gif", "image/avif"):
                continue
            encoded = base64.b64encode(asset.body).decode("ascii")
            page.set_content('<body style="margin:0;background:#fafaf8">'
                             f'<img style="width:100%;height:100%;object-fit:contain" src="data:{kind};base64,{encoded}">',
                             timeout=3500)
            width, height = page.locator("img").evaluate("img => [img.naturalWidth,img.naturalHeight]", timeout=1500)
            if min(width,height) < 128 or max(width,height) < 240 or not .45 <= width/height <= 4:
                continue
            # 透明白色标志会消失在浅色底上。只对低对比度的透明图切换底色。
            page.locator("img").evaluate("""img => {
                const ctx = document.createElement('canvas').getContext('2d');
                ctx.drawImage(img, 0, 0, 64, 64);
                const pixels = ctx.getImageData(0,0,64,64).data;
                let clear=0, ink=0, dark=0;
                for (let i=0; i<pixels.length; i+=4) {
                    if (pixels[i+3]<32) clear++;
                    else {
                        ink++;
                        if (Math.min(pixels[i],pixels[i+1],pixels[i+2])<210) dark++;
                    }
                }
                if (clear>400 && ink>10 && dark<ink*.05) document.body.style.background='#243449';
            }""")
            for quality in (82, 54):
                jpeg = page.screenshot(type="jpeg", quality=quality, animations="disabled", timeout=3000)
                if 8 <= len(jpeg) <= MAX_IMAGE and visible_preview(page, jpeg):
                    # GitHub 的公开 README 附件也可能带短期签名，只记录无参数的来源。
                    return jpeg, url.split("?")[0], images.ranks[url]
        except (CaptureError, Error, OSError, ValueError, HTTPException):
            continue
    return None


def render_shell(browser, document, fetch, deadline):
    """空壳页只放行同源脚本与只读数据，浏览器自身仍禁止直接联网。"""
    origin = urlsplit(document.url)[:2]
    context = browser.new_context(viewport={"width": 1280, "height": 720},
                                  service_workers="block", accept_downloads=False)
    context.route_web_socket("**/*", lambda ws: ws.close())
    page = context.new_page()
    pending, budget, count = True, 12 * 1024 * 1024, 48
    types = {**ASSET_TYPES, "script": ("application/javascript", "text/javascript", "application/x-javascript"),
             "fetch": ("application/json",), "xhr": ("application/json",)}
    policy = ("default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'self' 'unsafe-inline'; "
              "img-src 'self' data:; font-src 'self' data:; base-uri 'none'; form-action 'none'; worker-src 'none'")

    def load(route):
        nonlocal pending, budget, count
        req = route.request
        if pending and req.is_navigation_request():
            pending = False
            return route.fulfill(content_type=document.content_type, body=document.body,
                                 headers={"Content-Security-Policy": policy})
        allowed = types.get(req.resource_type)
        if (not allowed or req.method != "GET" or urlsplit(req.url)[:2] != origin
                or count <= 0 or budget <= 0 or time.monotonic() >= deadline):
            return route.abort()
        count -= 1
        try:
            asset = fetch(req.url, deadline)
            if (urlsplit(asset.url)[:2] == origin and len(asset.body) <= budget
                    and mime(asset).startswith(allowed)):
                budget -= len(asset.body)
                return route.fulfill(content_type=asset.content_type, body=asset.body)
        except (CaptureError, OSError, ValueError, HTTPException):
            pass
        route.abort()

    context.route("**/*", load)
    page.goto(document.url, wait_until="domcontentloaded", timeout=25000)
    page.wait_for_function("""() => {
        const root = document.querySelector('main, #app, #root, #__next') || document.body;
        const text = root.innerText.trim();
        return (text.length > 20 || root.querySelector('canvas, img')) &&
            !root.querySelector('[aria-busy="true"]') &&
            !/^(loading|正在加载|正在读取)/i.test(text);
    }""", timeout=9000)
    page.wait_for_timeout(650)
    return page


def visible_preview(page, jpeg):
    # 在独立的空白页解码，忽略最上方导航栏，检查正文区域是否有足够的明暗变化。
    data = base64.b64encode(jpeg).decode("ascii")
    return page.evaluate("""async data => {
        const image = new Image();
        image.src = 'data:image/jpeg;base64,' + data;
        await image.decode();
        const ctx = document.createElement('canvas').getContext('2d');
        ctx.drawImage(image, 0, 0, 240, 135);
        const p = ctx.getImageData(0, 0, 240, 135).data;
        let edges = 0, body = 0;
        for (let i=4; i<p.length; i+=4) {
            if (i % 960 && Math.max(...[0,1,2].map(c=>Math.abs(p[i+c]-p[i+c-4]))) > 18) {
                edges++;
                if (i >= 960*18) body++;
            }
        }
        return body >= 65 || edges >= 120;
    }""", data)


def capture_page(url, fetch=fetch_public, executable_path=None):
    from playwright.sync_api import Error, sync_playwright

    deadline = time.monotonic() + 35
    try:
        try:
            document = fetch(url, deadline)
        except (TimeoutError, ConnectionError, HTTPException):
            # 只重试主文档的临时传输故障，不重试地址校验失败，也不重复调用模型。
            if time.monotonic() + 1 >= deadline:
                raise
            time.sleep(.5)
            document = fetch(url, deadline)
        if mime(document) != "text/html" or not document.body:
            raise CaptureError("收藏链接没有可渲染的 HTML。")

        # 浏览器只渲染抓取器交给它的响应，自身的代理配置和解析规则拒绝联网。
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(
                executable_path=executable_path, chromium_sandbox=True,
                args=["--proxy-server=http://toolstack-preview.invalid:9", "--proxy-bypass-list=<-loopback>",
                      "--host-resolver-rules=MAP * ~NOTFOUND", "--disable-background-networking", "--disable-quic", "--force-webrtc-ip-handling-policy=disable_non_proxied_udp"],
                timeout=12000,
            )
            try:
                context = browser.new_context(viewport={"width": 1280, "height": 720},
                                              java_script_enabled=False, service_workers="block", accept_downloads=False)
                context.route_web_socket("**/*", lambda web_socket: web_socket.close())
                page = context.new_page()
                cover = github_cover(page, document, min(deadline, time.monotonic()+13), fetch)
                main_pending, requests, remaining = True, 0, 8 * 1024 * 1024

                def load(route):
                    nonlocal main_pending, requests, remaining
                    request = route.request
                    if main_pending and request.is_navigation_request():
                        main_pending = False
                        route.fulfill(status=200, content_type=document.content_type, body=document.body)
                        return
                    allowed = ASSET_TYPES.get(request.resource_type, ())
                    if cover or request.method != "GET" or not allowed or requests >= 32 or remaining <= 0:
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
                if cover and title:
                    readme = page.locator("article").first
                    text = readme.inner_text(timeout=3000) if readme.count() else ""
                    summary = page.locator('meta[name="description"]').first
                    description = summary.get_attribute("content") if summary.count() else ""
                    return title, ((description or "") + "\n" + text).strip()[:4000], cover[0]
                excerpt = page.locator("body").inner_text(timeout=4000).strip()[:4000]
                probe = browser.new_page(service_workers="block")
                shell = page.locator("main, #app, #root, #__next").evaluate_all(
                    "nodes => nodes.some(el => !el.innerText.trim() && !el.querySelector('img,canvas,video,svg'))")
                for attempt in range(2):
                    if attempt:
                        context.close()
                        page = render_shell(browser, document, fetch, deadline)
                        title = page.title().strip()[:100]
                        excerpt = page.locator("body").inner_text(timeout=4000).strip()[:4000]
                    screenshot = page.screenshot(type="jpeg", quality=72, animations="disabled", timeout=8000)
                    if len(screenshot) > MAX_IMAGE:
                        screenshot = page.screenshot(type="jpeg", quality=40, animations="disabled", timeout=8000)
                    if not attempt and shell and len(excerpt) < 150:
                        if page.locator("script[src]").count():
                            continue
                        raise CaptureError("主内容尚未显示。")
                    if (8 <= len(screenshot) <= MAX_IMAGE and (title or excerpt)
                            and visible_preview(probe, screenshot)):
                        return title, excerpt, screenshot
                    if not page.locator("script[src]").count():
                        break
                raise CaptureError("正文区域空白或没有生成可用的预览。")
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
