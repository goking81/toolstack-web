"""用临时 Supabase Auth、PostgREST 和两个 Windows 采集进程验证共享队列。"""
import argparse
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
import base64
import hashlib
import hmac
from io import BytesIO
import json
import os
from pathlib import Path
import secrets
import shutil
import ssl
import subprocess
import sys
from tempfile import TemporaryDirectory
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.error import HTTPError, URLError
from urllib.request import HTTPSHandler, ProxyHandler, Request, build_opener
from uuid import UUID

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "collector"))
from receiver import extension_origin
from shared_queue import NoRedirect, QueueUnavailable, SharedQueue

AUTH_IMAGE = "supabase/gotrue:v2.199.0"
REST_IMAGE = "postgrest/postgrest:v14.18"
DB_IMAGE = "postgres:15-alpine"
OPENER = build_opener(ProxyHandler({}))


def docker(*args, data=None, env=None, check=True):
    return subprocess.run(
        ["docker", *args], input=data, capture_output=True, text=True, encoding="utf-8",
        timeout=60, check=check, env=env,
    ).stdout.strip()


def http(url, payload=None, headers=None, opener=OPENER):
    headers = {**(headers or {})}
    if payload is not None:
        headers["Content-Type"] = "application/json"
    body = json.dumps(payload).encode("utf-8") if payload is not None else None
    try:
        response = opener.open(Request(url, body, headers), timeout=8)
    except HTTPError as error:
        response = error
    with response:
        raw = response.read(8 * 1024 * 1024)
        parsed = json.loads(raw) if raw else None
        return response.code, parsed


def ready(check, label):
    for _ in range(75):
        if check():
            return
        time.sleep(.2)
    raise RuntimeError(label + " did not become ready")


def jwt(secret, role):
    def b64(raw):
        return base64.urlsafe_b64encode(raw).rstrip(b"=")
    claims = json.dumps({"role":role,"aud":role,"exp":int(time.time()) + 600}).encode()
    data = b64(b'{"alg":"HS256","typ":"JWT"}') + b"." + b64(claims)
    return (data + b"." + b64(hmac.digest(secret.encode(), data, "sha256"))).decode()


def openssl():
    if binary := shutil.which("openssl"):
        return binary
    git = Path(shutil.which("git") or "")
    candidate = git.resolve().parents[1] / "usr" / "bin" / "openssl.exe"
    if candidate.is_file():
        return str(candidate)
    raise RuntimeError("OpenSSL is required for the temporary TLS certificate")


def start_gateway(stack, path, publishable, auth, rest):
    cert, key = path / "cert.pem", path / "key.pem"
    subprocess.run(
        [openssl(), "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
         "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1",
         "-keyout", str(key), "-out", str(cert)],
        capture_output=True, check=True, timeout=15,
    )

    class Gateway(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def handle_request(self):
            # 只模拟网关的 publishable key 检查和路径分流。签发与验证 JWT 的均是真实服务。
            if self.headers.get("apikey") != publishable:
                self.send_error(401)
                return
            if self.path.startswith("/auth/v1/"):
                target = auth + self.path[len("/auth/v1"):]
            elif self.path.startswith("/rest/v1/"):
                target = rest + self.path[len("/rest/v1"):]
            else:
                self.send_error(404)
                return
            payload = None
            if self.command == "POST":
                payload = json.loads(self.rfile.read(int(self.headers.get("Content-Length", "0"))))
            headers = {name:self.headers[name] for name in ("Authorization", "Accept-Profile") if name in self.headers}
            status, data = http(target, payload, headers)
            body = json.dumps(data).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        do_POST = do_GET = handle_request

    server = stack.enter_context(ThreadingHTTPServer(("127.0.0.1",0),Gateway))
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(cert, key)
    server.socket = context.wrap_socket(server.socket,server_side=True)
    threading.Thread(target=server.serve_forever,daemon=True).start()
    stack.callback(server.shutdown)
    return f"https://127.0.0.1:{server.server_port}", cert


def verify_processor(client, old_client, old, new, sql):
    from capture import Response, capture_page
    from processor import ChatModel, process_one

    assert not old_client.begin_analysis(old["jobId"], old["leaseToken"])
    assert not client.finish(new["jobId"], new["leaseToken"], True)
    assert not client.complete_draft(new["jobId"], new["leaseToken"], {}, b"")
    draft = {"name":"土司采集验证","description":"整理和检索收藏链接。","purpose":"办公效率",
             "form":"网站","tags":["收藏","检索"]}
    seen = []

    class ModelFixture:
        def open(self, request, timeout):
            assert request.full_url == "https://models.toolstack.example:8443/v1/chat/completions" and timeout == 25
            payload = json.loads(request.data)
            assert payload["response_format"] == {"type":"json_object"}
            assert "thinking" not in payload
            assert payload["model"] == "fixture-only"
            assert json.loads(payload["messages"][1]["content"]) == {
                "title":"土司测试页面", "page_text":"一份可检索的工具清单。"
            }
            assert not client.begin_analysis(new["jobId"], new["leaseToken"])
            seen.append("model")
            try:
                client.complete_draft(new["jobId"], new["leaseToken"], draft, b"invalid-image")
            except QueueUnavailable:
                pass
            else:
                raise AssertionError("无效图片进入了草稿")
            assert sql("select state from toolstack_private.collection_jobs;") == "leased"
            assert sql("select count(*) from toolstack_private.collection_drafts;") == "0"
            return BytesIO(json.dumps({"choices":[{
                "finish_reason":"stop","message":{"content":json.dumps(draft)}
            }]}).encode("utf-8"))

    def fixture(url, _deadline):
        if url == new["url"]:
            html = ('<!doctype html><meta charset="utf-8"><title>土司测试页面</title>'
                    '<link rel="stylesheet" href="/preview.css"><body>一份可检索的工具清单。'
                    '<script>document.body.textContent = "脚本不该运行";</script></body>')
            return Response(url, "text/html; charset=utf-8", html.encode("utf-8"))
        assert url.endswith("/preview.css"), url
        seen.append("css")
        return Response(url, "text/css", b"body { background: #c8ded6; color: #152d25; font: 28px sans-serif; }")

    def screenshot(url):
        result = capture_page(url, fixture, os.environ.get("TOOLSTACK_TEST_BROWSER"))
        seen.append("screenshot")
        return result

    class ClaimedQueue:
        def claim(self):
            return new

        begin_analysis = client.begin_analysis
        complete_draft = client.complete_draft
        fail = client.fail

    model = ChatModel("fixture-key-unused", "fixture-only", "https://models.toolstack.example:8443/v1")
    model.opener = ModelFixture()
    assert process_one(ClaimedQueue(), screenshot, model.analyze) == "completed"
    assert seen == ["css", "screenshot", "model"], seen
    assert not client.complete_draft(new["jobId"], new["leaseToken"], draft, b"invalid-image")
    row = sql("select name, description, purpose, form, tags, octet_length(screenshot_jpeg), "
              "encode(substring(screenshot_jpeg from 1 for 3),'hex') from toolstack_private.collection_drafts;")
    name, description, purpose, form, tags, size, prefix = row.split("|")
    assert (name, description, purpose, form, tags, prefix) == (
        "土司采集验证", "整理和检索收藏链接。", "办公效率", "网站", "{收藏,检索}", "ffd8ff",
    ), row
    assert 8 < int(size) <= 393216, row
    print(f"PASS: Chromium JPEG ({size} bytes), structured model fixture, and atomic resource persistence.")


def run(processor=False, review=False, stars=False, scale=False, installer_only=False):
    tag = "toolstack-api-" + secrets.token_hex(4)
    secret, db_password, rest_password = (secrets.token_hex(24) for _ in range(3))
    publishable = "sb_publishable_" + secrets.token_hex(24)

    with ExitStack() as stack:
        tmp = Path(stack.enter_context(TemporaryDirectory(prefix="toolstack-supabase-api-")))
        docker("network","create",tag)
        stack.callback(docker,"network","rm",tag,check=False)

        def launch(name, image, settings, port=None):
            container = tag + "-" + name
            args = ["run","--detach","--rm","--name",container,"--network",tag,"--network-alias",name]
            if port:
                args += ["-p",f"127.0.0.1::{port}"]
            for key in settings:
                args += ["-e",key]
            docker(*args,image,env={**os.environ,**settings})
            stack.callback(docker,"stop",container,check=False)
            return container

        db = launch("db", DB_IMAGE, {"POSTGRES_PASSWORD":db_password})

        def sql(statement, check=True):
            return docker("exec","-i",db,"psql","-X","-Atq","-U","postgres","-v","ON_ERROR_STOP=1",
                          data=statement,check=check)

        ready(lambda:bool(sql("select current_setting('listen_addresses');",False)), "PostgreSQL")
        sql(f"""
          create role anon nologin;
          create role authenticated nologin;
          create role service_role nologin bypassrls;
          create role authenticator noinherit login password '{rest_password}';
          grant anon, authenticated to authenticator;
          create schema auth;
          grant usage on schema auth to anon, authenticated;
          create function auth.uid() returns uuid language sql stable as $$
            select (nullif(current_setting('request.jwt.claims',true),'')::jsonb ->> 'sub')::uuid;
          $$;
        """)
        auth = launch("auth", AUTH_IMAGE, {
            "GOTRUE_API_HOST":"0.0.0.0", "GOTRUE_API_PORT":"9999",
            "API_EXTERNAL_URL":"http://localhost:9999/auth/v1",
            "GOTRUE_SITE_URL":"http://localhost:9999", "GOTRUE_DB_DRIVER":"postgres",
            "GOTRUE_DB_DATABASE_URL":f"postgres://postgres:{db_password}@db:5432/postgres?sslmode=disable&search_path=auth",
            "GOTRUE_DB_NAMESPACE":"auth", "GOTRUE_JWT_SECRET":secret,
            "GOTRUE_JWT_AUD":"authenticated", "GOTRUE_JWT_DEFAULT_GROUP_NAME":"authenticated",
            "GOTRUE_JWT_ADMIN_ROLES":"service_role", "GOTRUE_EXTERNAL_EMAIL_ENABLED":"true",
            "GOTRUE_DISABLE_SIGNUP":"true", "GOTRUE_MAILER_AUTOCONFIRM":"true",
        }, 9999)

        def host(container, port):
            bind = docker("port",container,f"{port}/tcp")
            if not bind.startswith("127.0.0.1:"):
                raise RuntimeError("Unexpected test service bind")
            return "http://" + bind

        auth_host = host(auth, 9999)

        def health(url):
            try:
                return http(url)[0] == 200
            except (URLError,OSError,json.JSONDecodeError):
                return False

        ready(lambda:health(auth_host+"/health"), "Supabase Auth")
        migration = ROOT / "supabase/migrations/20261130090631_toolstack_shared_collection.sql"
        sql("begin;\n" + migration.read_text(encoding="utf-8") + "\ncommit;")
        if processor:
            drafts = ROOT / "supabase/migrations/20261201033024_toolstack_private_drafts.sql"
            sql("begin;\n" + drafts.read_text(encoding="utf-8") + "\ncommit;")
        if review:
            for name in ("20261201034522_toolstack_shared_review.sql", "20261201034523_toolstack_stars_sync.sql",
                         "20261201035255_toolstack_shared_library.sql", "20261212055310_toolstack_scoped_stars_and_settings.sql",
                         "20261212180000_toolstack_device_setup.sql", "20261217023322_toolstack_auto_publish_collections.sql",
                         "20261217080443_toolstack_github_collection_sources.sql", "20261217081235_toolstack_github_previews.sql",
                         "20261220034020_toolstack_stars_fallback.sql", "20261221122051_toolstack_refresh_preview.sql"):
                migration = ROOT / "supabase/migrations" / name
                sql("begin;\n" + migration.read_text(encoding="utf-8") + "\ncommit;")
        labels = ("a", "b", "unregistered", "reviewer") if review else ("a", "b", "unregistered")
        accounts = [(f"collector-{label}@toolstack.example",secrets.token_hex(16)) for label in labels]
        ids = []
        for email,password in accounts:
            status,user = http(auth_host+"/admin/users",{"email":email,"password":password,"email_confirm":True},
                               {"Authorization":"Bearer "+jwt(secret,"service_role")})
            if status not in (200,201):
                raise RuntimeError(f"Fixture account creation returned {status}: {user.get('msg','')}")
            ids.append(str(UUID(user["id"])))
        sql("insert into toolstack_private.collector_devices(user_id,label) values "
            f"('{ids[0]}','Windows A'),('{ids[1]}','Windows B');")
        if review:
            sql(f"insert into toolstack_private.collection_reviewers(user_id) values ('{ids[3]}');")
        rest = launch("rest", REST_IMAGE, {
            "PGRST_DB_URI":f"postgres://authenticator:{rest_password}@db:5432/postgres?sslmode=disable",
            "PGRST_DB_SCHEMAS":"public", "PGRST_DB_ANON_ROLE":"anon", "PGRST_JWT_SECRET":secret,
            "PGRST_SERVER_PORT":"3000", "PGRST_ADMIN_SERVER_PORT":"3001",
        }, 3000)
        rest_host = host(rest,3000)
        ready(lambda:health(rest_host+"/"), "PostgREST")
        url,cert = start_gateway(stack,tmp,publishable,auth_host,rest_host)
        if review:
            subprocess.run(["node", str(ROOT / "supabase/device_smoke.mjs")], check=True, timeout=300,
                           env={**os.environ, "SSL_CERT_FILE":str(cert), "NO_PROXY":"127.0.0.1"},
                           input=json.dumps({"auth":auth_host,"rest":rest_host,"key":publishable,
                                             "service":jwt(secret,"service_role"),"reviewer":accounts[3][0],
                                             "password":accounts[3][1],"url":url,
                                             "install":str(tmp / "安装 测试"),"installerOnly":installer_only}), text=True, encoding="utf-8")
            if installer_only:
                assert sql("select count(*) from toolstack_private.collection_jobs where from_stars and state='queued';") == "1"
                print("PASS: 云端独立发现一条公开仓库，重复执行不重复入队。")
                return
        https = build_opener(NoRedirect(),HTTPSHandler(context=ssl.create_default_context(cafile=str(cert))),ProxyHandler({}))

        def start_receiver(account):
            pairing = secrets.token_hex(32)
            code = (
                "import sys,json,receiver; c=json.load(sys.stdin); "
                "s=receiver.make_server(c,0); print(s.server_port,flush=True); s.serve_forever()"
            )
            email,password = account
            env = {**os.environ,"SSL_CERT_FILE":str(cert),"NO_PROXY":"127.0.0.1",
                   "TOOLSTACK_SUPABASE_URL":url,"TOOLSTACK_SUPABASE_PUBLISHABLE_KEY":publishable,
                   "TOOLSTACK_COLLECTOR_EMAIL":email,"TOOLSTACK_COLLECTOR_PASSWORD":password}
            process = subprocess.Popen([sys.executable,"-B","-X","utf8","-c",code],cwd=ROOT/"collector",
                                       stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True,encoding="utf-8",env=env)

            def stop():
                if process.poll() is None:
                    process.terminate()
                    process.wait(timeout=5)
                    process.stdout.close()
            stack.callback(stop)
            process.stdin.write(json.dumps({"mode":"shared","pairingKey":pairing}))
            process.stdin.close()
            line = process.stdout.readline().strip()
            if not line.isdigit():
                raise RuntimeError("Collector receiver failed to start")
            return f"http://127.0.0.1:{line}/hook", pairing, stop

        workers = [start_receiver(account) for account in accounts[:2]]

        def submit(index):
            endpoint,key,_ = workers[index]
            return http(endpoint,{"url":f"https://TOOLSTACK-dual.example:443/?x=1#{index}","title":"双设备联调"},
                        {"Origin":extension_origin(),"Authorization":"Bearer "+key})

        with ThreadPoolExecutor(max_workers=2) as pool:
            outcomes = list(pool.map(submit,range(2)))
        assert all(code==200 for code,_ in outcomes),outcomes
        outcomes = sorted(data["status"] for _,data in outcomes)
        assert outcomes==["duplicate","queued"],outcomes
        assert sql("select count(*) from toolstack_private.collection_jobs;")=="1"

        clients = [SharedQueue(url,publishable,email,password) for email,password in accounts]
        for client in clients:
            client.opener = https
        with ThreadPoolExecutor(max_workers=2) as pool:
            claims = list(pool.map(lambda client:client.claim(),clients[:2]))
        assert sum(job is not None for job in claims)==1
        winner = 0 if claims[0] else 1
        old = claims[winner]
        assert not clients[1-winner].finish(old["jobId"],old["leaseToken"],True)
        sql("update toolstack_private.collection_jobs set lease_until=clock_timestamp()-interval '1 second';")
        new = clients[1-winner].claim()
        assert new["jobId"]==old["jobId"] and new["attempt"]==2
        assert new["leaseToken"]!=old["leaseToken"]
        assert not clients[winner].finish(old["jobId"],old["leaseToken"],True)
        if processor:
            verify_processor(clients[1-winner], clients[winner], old, new, sql)
            if review:
                call = "toolstack_refresh_preview"
                params = {"item": new["jobId"], "ver": 0}
                assert clients[3].rpc(call, dict(params, op="request"))
                assert not clients[3].rpc(call, dict(params, op="request"))
                task = clients[0].rpc(call, {"op":"claim"})
                assert task["url"] == new["url"] and not clients[1].rpc(call, {"op":"claim"})
                assert clients[3].rpc(call, dict(params, op="status")) == "pending"
                result = {"op":"finish", "item":new["jobId"], "ticket":task["token"],
                          "image":sql("select replace(encode(screenshot_jpeg,'base64'),chr(10),'') from toolstack_private.collection_drafts;")}
                assert not clients[1].rpc(call, result)
                assert not clients[0].rpc(call, dict(result, image=None))
                assert not clients[0].rpc(call, result)
                sql("update toolstack_private.preview_requests set due=now();")
                result["ticket"] = clients[1].rpc(call, {"op":"claim"})["token"]
                assert clients[1].rpc(call, result) and not clients[1].rpc(call, result)
                assert clients[3].rpc(call, dict(params, op="status")) == "done"
                print("PASS: 补图排队、跨设备隔离、失败保留原图、重试和防止重复提交。")
        else:
            assert clients[1-winner].finish(new["jobId"],new["leaseToken"],True)
        assert sql("select state from toolstack_private.collection_jobs;")=="completed"

        sql("insert into toolstack_private.blocklist values ('blocked.example');")
        endpoint,key,_ = workers[0]
        status, blocked = http(endpoint,{"url":"https://sub.blocked.example/","title":"拦截联调"},
                               {"Origin":extension_origin(),"Authorization":"Bearer "+key})
        assert (status,blocked)==(200,{"status":"blocked"}),(status,blocked)
        assert sql("select count(*) from toolstack_private.collection_jobs;")=="1"

        # 保留会话缓存期限，替换令牌以验证真实 PostgREST 拒绝后自动重登。
        clients[0].token = "invalid-local-test-token"
        assert clients[0].claim() is None
        assert clients[0].token != "invalid-local-test-token"

        def auth_get(client):
            return {"apikey":publishable, "Authorization":"Bearer "+client.access_token()}

        unregistered=auth_get(clients[2])
        status,_=http(url+"/rest/v1/rpc/toolstack_claim_collection",{},unregistered,https)
        assert status==403,status
        status,_=http(url+"/rest/v1/rpc/toolstack_claim_collection",{},{"apikey":publishable},https)
        assert status in (401,403,404),status
        private_headers = {**auth_get(clients[0]),"Accept-Profile":"toolstack_private"}
        status,_ = http(url+"/rest/v1/collection_jobs",headers=private_headers,opener=https)
        assert status==406,status
        if processor:
            status,_ = http(url+"/rest/v1/collection_drafts",headers=private_headers,opener=https)
            assert status==406,status
            verify_processor_failures(clients[:2], sql)
        if review:
            for _, _, stop in workers:
                stop()
            origin = verify_review(stack, tmp, url, cert, publishable, accounts[3], clients, sql, old["jobId"])
        if stars:
            from stars_smoke import verify_stars
            verify_stars(clients, sql, origin)
        if scale:
            verify_search_scale(sql, origin)
        sql(f"update toolstack_private.collector_devices set active=false where user_id='{ids[0]}';")
        status,_=http(url+"/rest/v1/rpc/toolstack_claim_collection",{},auth_get(clients[0]),https)
        assert status==403,status
        print("PASS: two actual Auth identities; HTTPS collectors: one queued + one duplicate;")
        print("PASS: one live lease, transfer on expiry, stale completion rejected;")
        print("PASS: Blocklist and re-login after an invalid JWT.")
        print("PASS: unregistered, anonymous, private schema and revoked-device access blocked.")


def verify_processor_failures(clients, sql):
    from capture import fetch_public
    from processor import process_one

    first, second = clients

    def no_model(*_):
        raise AssertionError("该任务不应调用模型")

    assert first.submit("https://127.0.0.1/", "回环地址")["status"] == "queued"
    assert process_one(first, lambda url: fetch_public(url, time.monotonic() + 5), no_model) == "capture_failed"

    # 失败分支使用小型内存替身，成功分支已经用实际 Chromium 验证图片。
    def preview(_):
        return "测试页面", "页面正文", bytes.fromhex("ffd8ff000000ffd9")

    assert first.submit("https://invalid-model.toolstack.example/", "无效模型结果")["status"] == "queued"
    assert process_one(first, preview, lambda *_: {"description":"缺少分类"}) == "model_failed"

    assert first.submit("https://interrupted.toolstack.example/", "执行中断")["status"] == "queued"
    interrupted = first.claim()
    lease = interrupted["jobId"], interrupted["leaseToken"]
    assert first.begin_analysis(*lease)
    sql(f"update toolstack_private.collection_jobs set lease_until=clock_timestamp()-interval '1 second' where id={lease[0]};")
    assert process_one(second, preview, no_model) == "analysis_not_authorized"
    errors = sql("select failure_code from toolstack_private.collection_jobs where state='failed' order by id;")
    assert errors.splitlines() == ["capture_failed", "model_failed", "analysis_not_authorized"], errors
    assert sql("select count(*) from toolstack_private.collection_drafts;") == "1"
    print("PASS: loopback fetch blocked, invalid model output recorded, and expired attempt never calls model twice.")


def verify_review(stack, tmp, url, cert, publishable, reviewer, clients, sql, job_id):
    from playwright.sync_api import expect, sync_playwright

    # 本机 PostgreSQL 未加载托管端的 safeupdate，额外检查这三处更新的行条件。
    for function, table, count in (("toolstack_finish_stars", "stars_sync", 2),
                                   ("toolstack_library_settings", "library_settings", 1)):
        body = sql(f"select prosrc from pg_proc where pronamespace='public'::regnamespace and proname='{function}'")
        updates = [part for part in body.lower().split(";") if f"update toolstack_private.{table} " in part]
        assert len(updates) == count and all("where" in part.split("update toolstack_private.")[-1].split() for part in updates)
    for value in (True, False):
        assert clients[3].rpc("toolstack_library_settings", {"p_default_public":value})
        assert clients[3].rpc("toolstack_library_state", {})["defaultPublic"] is value

    password = secrets.token_hex(20)
    env = {
        **os.environ, "TOOLSTACK_ADMIN_PASSWORD":password, "TOOLSTACK_SUPABASE_URL":url,
        "TOOLSTACK_SUPABASE_PUBLISHABLE_KEY":publishable, "TOOLSTACK_REVIEW_EMAIL":reviewer[0],
        "TOOLSTACK_REVIEW_PASSWORD":reviewer[1], "TOOLSTACK_PORT":"0", "NODE_EXTRA_CA_CERTS":str(cert),
        "TOOLSTACK_DB_PATH":str(tmp/"website.sqlite"),
    }
    site = subprocess.Popen(["node", "server.cjs"], cwd=ROOT, stdout=subprocess.PIPE, text=True, encoding="utf-8", env=env)

    def stop_site():
        site.terminate()
        site.wait(timeout=5)
        site.stdout.close()
    stack.callback(stop_site)
    origin = "http://127.0.0.1:" + site.stdout.readline().strip().rsplit(":",1)[1].rstrip("/")

    try:
        clients[0].rpc("toolstack_review_state", {})
    except QueueUnavailable:
        pass
    else:
        raise AssertionError("采集设备获得了网站审核权限")
    assert clients[0].rpc("toolstack_shared_screenshot", {"p_job_id":job_id}) is None

    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(chromium_sandbox=True)
        try:
            admin = browser.new_page(viewport={"width":1280, "height":720})
            visitor = browser.new_page(viewport={"width":390, "height":844}, is_mobile=True, has_touch=True)
            errors = []
            admin.on("pageerror", lambda error:errors.append(str(error)))
            visitor.on("pageerror", lambda error:errors.append(str(error)))
            public_shot = origin + f"/shared/screenshots/{job_id}"
            private_shot = origin + f"/api/admin/shared/screenshots/{job_id}"
            assert visitor.request.get(public_shot).status == 200
            assert visitor.request.get(private_shot).status == 401
            assert visitor.request.get(origin+"/api/admin/shared").status == 401
            assert [r["id"] for r in visitor.request.get(origin+"/api/resources").json()["resources"]] == [job_id]
            visitor.route("**/api/resources", lambda route:route.fulfill(status=502, body="{}"), times=1)
            visitor.goto(origin)
            expect(visitor.get_by_text("土司采集验证", exact=True)).to_be_visible()
            admin.goto(origin+"/admin#collection")
            admin.get_by_label("管理员口令").fill(password)
            admin.get_by_role("button", name="登录", exact=True).press("Enter")
            expect(admin.get_by_text("已公开", exact=True)).to_be_visible()
            expect(admin.locator("summary")).to_contain_text("最近重复与拦截")
            review = admin.locator(f'button[data-review="{job_id}"]')
            review.press("Enter")
            drawer = admin.get_by_role("dialog", name="编辑资源")
            expect(drawer).to_be_visible()
            expect(drawer.get_by_label("资源名称")).to_be_focused()
            expect(drawer.get_by_role("img", name="资源截图")).to_be_visible()
            original = admin.request.get(private_shot).body()
            assert original.startswith(bytes.fromhex("ffd8ff"))
            drawer.get_by_role("button", name="重新截图").click()
            expect(drawer.get_by_text("已排队", exact=False)).to_be_visible()
            job = clients[0].rpc("toolstack_refresh_preview", {"op":"claim"})
            assert clients[0].rpc("toolstack_refresh_preview", {"op":"finish", "item":job["jobId"],
                "ticket":job["token"], "image":base64.b64encode(original).decode()})
            expect(drawer.get_by_text("截图已更新。")).to_be_visible(timeout=10000)
            admin.keyboard.press("Escape")
            expect(review).to_be_focused()
            review.press("Enter")
            drawer.get_by_label("资源名称").fill("土司审核验收")
            expect(drawer.get_by_label("公开资源")).to_be_checked()
            drawer.get_by_role("button", name="保存资源").press("Enter")
            expect(admin.get_by_text("已公开", exact=True)).to_be_visible()
            expect(review).to_be_focused()

            visitor.goto(origin)
            visitor.get_by_role("searchbox").fill("土司审核")
            expect(visitor.get_by_text("土司审核验收", exact=True)).to_be_visible()
            link = visitor.get_by_role("link").filter(has_text="土司审核验收")
            expect(link).to_have_attribute("target", "_blank")
            assert visitor.request.get(public_shot).status == 200
            review.press("Enter")
            drawer.get_by_label("公开资源").uncheck()
            drawer.get_by_role("button", name="保存资源").press("Enter")
            expect(admin.get_by_text("私有", exact=True)).to_be_visible()
            assert clients[0].submit("https://toolstack-dual.example/?x=1", "重复收藏")["status"] == "duplicate"
            visitor.reload()
            assert visitor.request.get(public_shot).status == 404
            assert visitor.request.get(origin+"/api/resources").json()["resources"] == []

            failed = int(sql("select id from toolstack_private.collection_jobs where host='invalid-model.toolstack.example';"))
            admin.get_by_role("link", name="系统设置").click()
            admin.get_by_label("添加共享域名").fill("toolstack.example")
            admin.locator("#blocklist").get_by_role("button", name="添加").click()
            remove = admin.get_by_role("button", name="移除共享域名 toolstack.example")
            expect(remove).to_be_visible()
            assert clients[1].submit("https://sub.toolstack.example/", "共享名单验证")["status"] == "blocked"
            admin.get_by_role("link", name="采集记录").click()
            retry = admin.locator(f'button[data-retry-job="{failed}"]')
            expect(retry).to_be_disabled()
            admin.get_by_role("link", name="系统设置").click()
            remove.click()
            expect(remove).to_have_count(0)
            admin.get_by_role("link", name="采集记录").click()
            retry.press("Enter")
            admin.get_by_role("button", name="确认重试").press("Enter")
            expect(admin.get_by_text("重试排队中", exact=False)).to_be_visible()
            retried = clients[1].claim()
            assert retried["jobId"] == failed
            assert clients[1].begin_analysis(failed, retried["leaseToken"])
            assert not clients[1].begin_analysis(failed, retried["leaseToken"])
            changed = clients[3].rpc("toolstack_retry_collection", {"p_job_id":failed, "p_retries":0})
            assert changed == "changed", changed
            verify_shared_library(admin, visitor, origin, clients[0])
            assert not errors, errors
            print(f"PASS: website screenshot, publication and withdrawal, keyboard focus, shared Blocklist and retry (Chromium {browser.version}).")
        finally:
            browser.close()
    return origin


def verify_shared_library(admin, visitor, origin, collector):
    from playwright.sync_api import expect

    admin.get_by_role("link", name="分类与标签").click()
    purpose_form = admin.locator('form[data-kind="purpose"]')
    purpose_form.get_by_label("新增用途").fill("测试分类")
    purpose_form.get_by_role("button", name="添加").click()
    expect(admin.get_by_role("button", name="重命名 测试分类")).to_be_visible()

    admin.get_by_role("link", name="资源管理").click()
    admin.get_by_role("button", name="添加资源").click()
    drawer = admin.get_by_role("dialog", name="添加资源")
    drawer.get_by_label("资源名称").fill("手动添加资源")
    drawer.get_by_label("资源链接").fill("https://manual.toolstack.example/")
    drawer.get_by_label("一句话中文简介").fill("验证管理员新增和批量操作。")
    drawer.get_by_label("用途").select_option("测试分类")
    drawer.get_by_label("形态").select_option("网站")
    drawer.get_by_label("标签", exact=False).fill("共享测试标签")
    expect(drawer.get_by_label("公开资源")).not_to_be_checked()
    drawer.get_by_role("button", name="保存资源").press("Enter")
    expect(admin.get_by_role("button", name="编辑 手动添加资源")).to_be_visible()
    assert visitor.request.get(origin+"/api/resources").json()["resources"] == []

    admin.get_by_role("link", name="分类与标签").click()
    admin.get_by_role("button", name="重命名 测试分类").click()
    dialog = admin.get_by_role("dialog", name="重命名用途")
    dialog.get_by_label("名称").fill("验收分类")
    dialog.get_by_role("button", name="确认", exact=True).click()
    expect(admin.get_by_role("button", name="重命名 验收分类")).to_be_visible()
    assert "验收分类" in collector.rpc("toolstack_collection_taxonomy", {})["purposes"]
    admin.get_by_role("button", name="删除 验收分类").click()
    confirmation = admin.get_by_role("dialog", name="删除用途")
    confirmation.get_by_role("button", name="确认", exact=True).click()
    expect(confirmation.get_by_role("alert")).to_contain_text("仍被资源使用")
    admin.keyboard.press("Escape")
    admin.get_by_role("button", name="重命名 共享测试标签").click()
    tag = admin.get_by_role("dialog", name="重命名标签")
    tag.get_by_label("名称").fill("验收标签")
    tag.get_by_role("button", name="确认", exact=True).click()
    expect(admin.get_by_role("button", name="重命名 验收标签")).to_be_visible()

    admin.get_by_role("link", name="资源管理").click()
    for name in ("土司审核验收", "手动添加资源"):
        admin.get_by_role("checkbox", name=f"选择 {name}", exact=True).check()
    admin.get_by_role("button", name="设为公开", exact=True).click()
    admin.get_by_role("dialog", name="设为公开").get_by_role("button", name="确认", exact=True).click()
    expect(admin.locator("button[data-toggle]").filter(has_text="● 公开")).to_have_count(2)
    public = visitor.request.get(origin+"/api/resources").json()["resources"]
    manual = next(row for row in public if row["name"] == "手动添加资源")
    assert manual["purpose"] == "验收分类" and manual["tags"] == ["验收标签"] and manual["screenshot"] is None, manual

    admin.get_by_role("button", name="取消选择").click()
    admin.get_by_role("checkbox", name="选择 手动添加资源", exact=True).check()
    admin.get_by_role("button", name="移至回收站").click()
    admin.get_by_role("dialog", name="移至回收站").get_by_role("button", name="确认", exact=True).click()
    expect(admin.get_by_role("button", name="编辑 手动添加资源")).to_have_count(0)
    assert [row["name"] for row in visitor.request.get(origin+"/api/resources").json()["resources"]] == ["土司审核验收"]
    admin.get_by_role("link", name="回收站").click()
    admin.get_by_role("button", name="恢复", exact=True).click()
    admin.get_by_role("dialog", name="恢复", exact=True).get_by_role("button", name="确认", exact=True).click()
    expect(admin.get_by_text("手动添加资源", exact=True)).to_have_count(0)
    assert len(visitor.request.get(origin+"/api/resources").json()["resources"]) == 2
    admin.get_by_role("link", name="资源管理").click()
    admin.get_by_role("checkbox", name="选择当前页").check()
    admin.get_by_role("button", name="设为私有", exact=True).click()
    admin.get_by_role("dialog", name="设为私有").get_by_role("button", name="确认", exact=True).click()
    expect(admin.locator("button[data-toggle]").filter(has_text="● 私有")).to_have_count(2)
    assert visitor.request.get(origin+"/api/resources").json()["resources"] == []
    print("PASS: unified library add, shared taxonomy rename and protection, public batch updates, trash and restore.")


def verify_search_scale(sql, origin):
    from math import ceil
    from playwright.sync_api import expect, sync_playwright

    sql("""
      with jobs as (
        insert into toolstack_private.collection_jobs (url,host,title,submitted_by,state)
        select 'https://toolstack-scale.example/'||i, 'toolstack-scale.example', '集成验收'||lpad(i::text,5,'0'),
            (select user_id from toolstack_private.collection_reviewers limit 1), 'completed'
        from generate_series(1,4997) i returning id,title
      )
      insert into toolstack_private.collection_drafts (job_id,name,description,purpose,form,tags,is_public)
      select id,title,'用于测量资源搜索。','编程开发','开源项目',array['开源组件'],true from jobs;
    """)
    queries = [query for n in range(20) for query in (
        f"集成验收{2500+n:05d}", "开源组件", "找不到这个工具", ""
    )]
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(chromium_sandbox=True)
        try:
            page = browser.new_page(viewport={"width":1280,"height":720}, device_scale_factor=1)
            api = []
            page.on("request", lambda req: api.append(req.url) if "/api/resources" in req.url else None)
            page.goto(origin+"/?measure=1")
            expect(page.locator("#result-count")).to_contain_text("5,000")
            expect(page.locator("#cards .card")).to_have_count(24)
            page.get_by_role("button", name="加载更多").click()
            expect(page.locator("#cards .card")).to_have_count(48)
            search = page.get_by_role("searchbox")
            samples = []
            for query in queries:
                search.fill(query)
                data = page.wait_for_function("""query => {
                  const saved = JSON.parse(document.body.dataset.lastSearch || 'null');
                  return saved?.query === query ? saved : false;
                }""", arg=query).json_value()
                samples.append(data)
                if query == queries[0]:
                    expect(page.locator("#cards .card h2")).to_have_text(query)
            assert len(api) == 1, api

            def percentile(field):
                return sorted(item[field] for item in samples)[ceil(len(samples)*.95)-1]

            match, paint = percentile("matchMs"), percentile("paintMs")
            assert match <= 50 and paint <= 100, (match, paint)
            print(f"PASS: 5,000 shared records, {len(samples)} input events (Chromium {browser.version}): "
                  f"matching P95 {match:.2f} ms, input-to-double-rAF P95 {paint:.2f} ms, no search API requests.")
        finally:
            browser.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--processor", action="store_true", help="增加 Chromium 截图与资源写入联调。")
    parser.add_argument("--review", action="store_true", help="增加网站共享审核、重试和读写权限联调。")
    parser.add_argument("--stars", action="store_true", help="增加 Stars 共享占用和同步联调。")
    parser.add_argument("--scale", action="store_true", help="全部联调以及 5000 条公开共享资源的即时搜索测量。")
    parser.add_argument("--installer-only", action="store_true", help="只验证 Windows 安装、升级和独立云端入队。")
    args = parser.parse_args()
    if args.installer_only:
        if os.environ.get("TOOLSTACK_TEST_INSTALLER") not in ("Full", "Lite"):
            parser.error("请指定 TOOLSTACK_TEST_INSTALLER 为 Full 或 Lite")
        run(processor=True, review=True, installer_only=True)
        raise SystemExit(0)
    stars = args.stars or args.scale
    run(args.processor or args.review or stars, args.review or stars, stars, args.scale)
