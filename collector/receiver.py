"""ToolStack Windows 本机收藏接收器。接收结构参考小耳 Save（MIT）。"""
import argparse
import base64
from contextlib import closing
import hashlib
import hmac
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import re
import secrets
import sqlite3
import time
import sys
import threading
from urllib.parse import urlsplit, urlunsplit
from http.client import HTTPConnection

from shared_queue import QueueUnavailable, SharedQueue

ROOT = Path(__file__).resolve().parent
ADDRESS = "127.0.0.1"
PORT = 7331
MAX_PAYLOAD = 12_288
KEY = re.compile(r"[0-9a-f]{64}")


def extension_origin():
    manifest = json.loads((ROOT / "extension/manifest.json").read_text(encoding="utf-8"))
    raw = base64.b64decode(manifest["key"], validate=True)
    chars = "abcdefghijklmnop"
    return "chrome-extension://" + "".join(chars[int(n, 16)] for n in hashlib.sha256(raw).hexdigest()[:32])


def database(path):
    # mode=rw 避免路径写错时悄悄创建另一个库。
    return sqlite3.connect(Path(path).resolve().as_uri() + "?mode=rw", uri=True, timeout=5)


def check_database(path):
    with closing(database(path)) as db:
        db.execute("SELECT id,name,description,url,purpose,form,tags,created,stars,is_public,deleted FROM resources LIMIT 0")
        db.execute("SELECT kind,name FROM taxonomy LIMIT 0")
        db.execute("SELECT domain FROM blocklist LIMIT 0")


def setup(path, db_path=None, shared=False):
    mode = "shared" if shared else "local"
    if not shared:
        db_path = Path(db_path).resolve(strict=True)
        check_database(db_path)
    if path.exists():
        old = read_config(path)
        if (old.get("mode", "local") != mode
            or (not shared and Path(old["database"]).resolve() != db_path)):
            raise ValueError("现有采集配置用途不同。请另选安装目录。")
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    value = {"version": 1, "mode": mode, "pairingKey": secrets.token_hex(32)}
    if not shared:
        value["database"] = str(db_path)
    with path.open("x", encoding="utf-8") as file:
        json.dump(value, file, ensure_ascii=False, indent=2)
        file.write("\n")


def read_config(path):
    value = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(value, dict) or value.get("version") != 1 or not KEY.fullmatch(str(value.get("pairingKey", ""))):
        raise ValueError("配对文件无效。")
    mode = value.get("mode", "local")
    if mode not in ("local", "shared"):
        raise ValueError("采集模式无效。")
    if mode == "local" and not isinstance(value.get("database"), str):
        raise ValueError("数据库路径无效。")
    return value


def clean_url(value):
    if not isinstance(value, str) or not 1 <= len(value) <= 2048:
        raise ValueError("链接无效")
    if any(ord(ch) <= 32 or ord(ch) == 127 for ch in value) or "\\" in value:
        raise ValueError("链接无效")
    parts = urlsplit(value)
    if parts.scheme not in ("http", "https") or not parts.hostname or parts.username is not None or parts.password is not None:
        raise ValueError("只接收不含登录信息的 HTTP / HTTPS 链接")
    host = parts.hostname.rstrip(".").encode("idna").decode("ascii").lower()
    if not host or "%" in host:
        raise ValueError("域名无效")
    port = parts.port
    authority = f"[{host}]" if ":" in host else host
    if port is not None and port != (443 if parts.scheme == "https" else 80):
        authority += f":{port}"
    # 保留路径和查询，只移除浏览器页内锚点。
    return urlunsplit((parts.scheme, authority, parts.path or "/", parts.query, "")), host


def bookmark(body):
    if not isinstance(body, dict):
        raise ValueError()
    url, host = clean_url(body.get("url"))
    title = body.get("title", "")
    if not isinstance(title, str) or len(title) > 100:
        raise ValueError()
    title = title.strip() or host[:100]
    # JSON 能表示孤立代理字符，数据库文本不能。
    url.encode("utf-8")
    title.encode("utf-8")
    return url, host, title


def collect(path, body):
    try:
        url, host, title = bookmark(body)
    except (ValueError, UnicodeError):
        return {"status": "rejected"}

    now = int(time.time() * 1000)
    with closing(database(path)) as db, db:
        db.execute("BEGIN IMMEDIATE")
        blocked = any(host == domain or host.endswith("." + domain) for domain, in db.execute("SELECT domain FROM blocklist"))
        resource_id = None
        if blocked:
            status = "blocked"
        else:
            existing = db.execute("SELECT id FROM resources WHERE url=? ORDER BY deleted, id LIMIT 1", (url,)).fetchone()
            if existing:
                status, resource_id = "duplicate", existing[0]
            else:
                purpose = db.execute("SELECT name FROM taxonomy WHERE kind='purpose' ORDER BY id LIMIT 1").fetchone()
                form = db.execute("SELECT name FROM taxonomy WHERE kind='form' ORDER BY (name = '网站') DESC, id LIMIT 1").fetchone()
                if not purpose or not form:
                    raise sqlite3.IntegrityError("缺少用途或形态")
                # 未分析的收藏以私有草稿入库，等待管理员核对。
                resource_id = db.execute(
                    """INSERT INTO resources (name,description,url,purpose,form,tags,created,stars,is_public,deleted)
                       VALUES (?,?,?,?,?,'[]',?,0,0,0)""",
                    (title, "从土司收藏夹收录，简介待补。", url, purpose[0], form[0], now),
                ).lastrowid
                status = "stored"

        db.execute("INSERT INTO collection_events (status,resource_id,title,url,created) VALUES(?,?,?,?,?)",
                   (status, resource_id, title, url, now))
        return {"status": status}


def make_server(config, port=PORT, shared_queue=None):
    if config.get("mode") == "shared":
        queue = shared_queue if shared_queue is not None else SharedQueue.from_environment()

        def submit(body):
            try:
                url, _, title = bookmark(body)
            except (ValueError, UnicodeError):
                return {"status": "rejected"}
            return queue.submit(url, title)
    else:
        db_path = config["database"]
        check_database(db_path)
        with closing(database(db_path)) as db, db:
            db.execute("""CREATE TABLE IF NOT EXISTS collection_events (
                id INTEGER PRIMARY KEY, status TEXT NOT NULL, resource_id INTEGER,
                title TEXT NOT NULL, url TEXT NOT NULL, created INTEGER NOT NULL)""")
            db.execute("CREATE INDEX IF NOT EXISTS collector_resources_url ON resources(url)")

        def submit(body):
            return collect(db_path, body)

    chrome_origin = extension_origin()
    # Edge 使用 extension://，仍然只信任由清单公钥计算出的本扩展 ID。
    origins = {chrome_origin, chrome_origin.removeprefix("chrome-")}
    expected = ("Bearer " + config["pairingKey"]).encode("utf-8")

    class Receiver(BaseHTTPRequestHandler):
        def setup(self):
            super().setup()
            self.connection.settimeout(6)

        def log_message(self, fmt, *args):
            # 访问日志不记录配对文件或收藏链接。
            pass

        def send_json(self, code, value=None):
            data = json.dumps(value).encode("utf-8") if value is not None else b""
            self.send_response(code)
            if self.valid_origin():
                self.send_header("Access-Control-Allow-Origin", self.headers["Origin"])
                self.send_header("Vary", "Origin")
            if code == 204:
                self.send_header("Access-Control-Allow-Methods", "POST")
                self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type")
                self.send_header("Access-Control-Allow-Private-Network", "true")
            else:
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(data)))
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            if data:
                self.wfile.write(data)

        def valid_host(self):
            return self.headers.get("Host") == f"{ADDRESS}:{self.server.server_port}"

        def valid_origin(self):
            return self.headers.get("Origin") in origins

        def do_GET(self):
            if not self.valid_host():
                return self.send_json(400, {"error": "host"})
            if self.path != "/health":
                return self.send_json(404, {"error": "unknown"})
            self.send_json(200, {"ok": True, "service": "toolstack-collector"})

        def do_OPTIONS(self):
            allowed = self.valid_host() and self.valid_origin() and self.path in ("/hook", "/pair")
            self.send_json(204 if allowed else 403)

        def do_POST(self):
            if not self.valid_host() or not self.valid_origin():
                return self.send_json(403, {"error": "origin"})
            if self.path not in ("/hook", "/pair"):
                return self.send_json(404, {"error": "unknown"})
            auth = self.headers.get("Authorization", "").encode("utf-8")
            if not hmac.compare_digest(auth, expected):
                return self.send_json(401, {"error": "pairing"})
            if self.headers.get_content_type() != "application/json":
                return self.send_json(415, {"error": "content type"})
            try:
                size = int(self.headers.get("Content-Length", ""))
                if not 1 <= size <= MAX_PAYLOAD or self.headers.get("Transfer-Encoding"):
                    return self.send_json(413, {"error": "body size"})
                body = json.loads(self.rfile.read(size))
            except (ValueError, OSError):
                return self.send_json(400, {"error": "body"})
            if self.path == "/pair":
                return self.send_json(200, {"ok": True})
            try:
                result = submit(body)
            except (sqlite3.Error, QueueUnavailable):
                return self.send_json(503, {"error": "database"})
            self.send_json(200, result)

    return ThreadingHTTPServer((ADDRESS, port), Receiver)


def check_receiver(config, port=PORT):
    # 用当前安装的配对密钥核实两个浏览器来源，不能只检查端口是否监听。
    chrome = extension_origin()
    for origin in (chrome, chrome.removeprefix("chrome-")):
        with closing(HTTPConnection(ADDRESS, port, timeout=4)) as conn:
            conn.request("POST", "/pair", b"{}", {"Origin":origin, "Content-Type":"application/json",
                                                 "Authorization":"Bearer " + config["pairingKey"]})
            response = conn.getresponse()
            if response.status != 200 or json.loads(response.read(1024)).get("ok") is not True:
                raise ValueError("本机配对不匹配")


def main():
    parser = argparse.ArgumentParser(description="ToolStack Windows 本机采集")
    parser.add_argument("action", choices=("setup", "serve", "check", "verify"))
    parser.add_argument("--config", type=Path, required=True)
    parser.add_argument("--tray", action="store_true", help="托盘退出后停止接收")
    parser.add_argument("--process", action="store_true", help="收件时同时处理共享任务")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--db", type=Path)
    mode.add_argument("--shared", action="store_true")
    args = parser.parse_args()
    try:
        if args.action == "setup":
            if not args.db and not args.shared:
                parser.error("setup 需要 --db 或 --shared")
            setup(args.config, args.db, args.shared)
            print("配对文件已就绪：" + str(args.config))
        else:
            config = read_config(args.config)
            if args.action == "serve":
                with make_server(config) as server:
                    print(f"ToolStack 本机采集器已启动：http://{ADDRESS}:{PORT}/health", flush=True)
                    if not args.process and not args.tray:
                        return server.serve_forever()
                    if args.process and config.get("mode") != "shared":
                        raise ValueError("本机模式不支持共享处理")
                    stop = threading.Event()
                    if args.tray:
                        # 托盘退出或意外关闭时，输入管道断开，等当前任务完成后退出。
                        def watch_tray():
                            try:
                                sys.stdin.readline()
                            finally:
                                stop.set()
                        threading.Thread(target=watch_tray, daemon=True).start()
                    threading.Thread(target=server.serve_forever, daemon=True).start()
                    try:
                        if args.process:
                            from processor import main as process
                            raise SystemExit(process(["--watch"], stop=stop))
                        stop.wait()
                    finally:
                        server.shutdown()
            else:
                if config.get("mode") == "shared":
                    choices = SharedQueue.from_environment().rpc("toolstack_collection_taxonomy", {})
                    if not isinstance(choices, dict) or not choices.get("purposes") or not choices.get("forms"):
                        raise QueueUnavailable("共享分类不可用")
                else:
                    check_database(config["database"])
                if args.action == "check":
                    check_receiver(config)
                    print("本机接收器和配对检查通过。")
                print("资源库连接检查通过。")
    except KeyboardInterrupt:
        pass
    except QueueUnavailable:
        raise SystemExit("无法读取共享分类，请检查网络及后台设备状态。")
    except (ValueError, OSError, sqlite3.Error) as error:
        print(f"本机采集器操作失败（{type(error).__name__}）。请检查数据库、配对文件或 7331 端口。")
        raise SystemExit(1)


if __name__ == "__main__":
    main()
