from contextlib import redirect_stderr, redirect_stdout
from http.client import IncompleteRead
import io
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import secrets
import threading
import unittest
from unittest.mock import Mock, patch
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from processor import process_one, sync_stars
from stars import GitHubStars
from receiver import extension_origin, make_server, read_config, setup
from shared_queue import QueueUnavailable, SharedQueue


class FakeSupabase:
    def __init__(self):
        self.calls = []
        self.auth_count = 0
        self.denied = False

    def open(self, req, timeout):
        headers = {key.lower():value for key,value in req.header_items()}
        assert headers["apikey"] == "sb_publishable_synthetic"
        payload = json.loads(req.data)
        self.calls.append((req.full_url, headers, payload))
        if req.full_url.endswith("/auth/v1/token?grant_type=password"):
            self.auth_count += 1
            return io.BytesIO(json.dumps({"access_token":f"test-jwt-{self.auth_count}","expires_in":3600}).encode())
        if self.denied:
            raise HTTPError(req.full_url,403,"denied",{},None)
        if headers["authorization"] == "Bearer test-jwt-1":
            raise HTTPError(req.full_url,401,"expired",{},None)
        return io.BytesIO(b'{"status":"queued","jobId":7}')


class SharedQueueTest(unittest.TestCase):
    def test_incomplete_rpc_keeps_queue_recoverable(self):
        queue = SharedQueue("https://project.test", "sb_publishable_synthetic", "desktop@test.example", "synthetic")
        queue.opener = Mock()
        queue.opener.open.side_effect = IncompleteRead(b'{"status":')
        with self.assertRaises(QueueUnavailable) as caught:
            queue.rpc("toolstack_collection_taxonomy", {})
        self.assertIsInstance(caught.exception.__cause__, IncompleteRead)
        queue.opener.open.assert_called_once()

    def assert_model_failure(self, error):
        queue = Mock()
        queue.claim.return_value = {"jobId":1, "leaseToken":"test", "url":"https://example.org"}
        queue.begin_analysis.return_value = queue.fail.return_value = True
        capture = Mock(return_value=("网页", "正文", bytes.fromhex("ffd8ff010203ffd9")))
        analyze = Mock(side_effect=error)
        with redirect_stderr(io.StringIO()) as output:
            self.assertEqual(process_one(queue, capture, analyze), "model_failed")
        analyze.assert_called_once()
        queue.fail.assert_called_once_with(1, "test", "model_failed")
        queue.complete_draft.assert_not_called()
        return output.getvalue()

    def test_incomplete_model_reply_does_not_replay_analysis(self):
        self.assert_model_failure(IncompleteRead(b'{"choices":'))

    def test_incomplete_stars_does_not_import_partial_list(self):
        stars = GitHubStars("fixture", 3, 60)
        stars.opener = Mock()
        stars.opener.open.side_effect = IncompleteRead(b'[{"id":1}')
        queue = Mock()
        queue.rpc.side_effect = [{"status":"claimed", "token":"test"}, {"status":"failed"}]
        self.assertEqual(stars.sync(queue)["status"], "failed")
        self.assertIsNone(queue.rpc.call_args.args[1]["p_items"])

    def test_model_error_reports_only_known_cause(self):
        for body, is_oom in [(b'{"error":{"type":"out_of_memory","message":"private"}}', True),
                             (b'{"error":"private"}', False), (b'private', False)]:
            with self.subTest(body=body):
                error = HTTPError("https://model.test", 503, "private", {}, io.BytesIO(body))
                output = self.assert_model_failure(error)
                self.assertIn("HTTP 503", output)
                self.assertEqual("内存不足" in output, is_oom)
                self.assertNotIn("private", output)

    def test_receiver_routes_bookmark_to_authenticated_rpc(self):
        queue = SharedQueue("https://project.test", "sb_publishable_synthetic", "desktop@test.example", "synthetic")
        upstream = FakeSupabase()
        queue.opener = upstream
        key = secrets.token_hex(32)
        with make_server({"mode":"shared","pairingKey":key}, 0, shared_queue=queue) as receiver:
            worker = threading.Thread(target=receiver.serve_forever, daemon=True)
            worker.start()
            self.addCleanup(receiver.server_close)
            self.addCleanup(receiver.shutdown)
            endpoint = f"http://127.0.0.1:{receiver.server_port}/hook"
            headers = {"Origin":extension_origin(),"Authorization":"Bearer "+key,"Content-Type":"application/json"}

            def submit(url):
                req=Request(endpoint,json.dumps({"url":url,"title":"Windows 采集"}).encode("utf-8"),headers)
                with urlopen(req,timeout=3) as reply:
                    return json.load(reply)

            self.assertEqual(submit("https://SAME.test:443/?x=1#fragment"), {"status":"queued"})
            self.assertEqual(upstream.auth_count, 2)
            last_url, last_headers, last_body = upstream.calls[-1]
            self.assertTrue(last_url.endswith("/rest/v1/rpc/toolstack_submit_collection"))
            self.assertEqual(last_headers["authorization"], "Bearer test-jwt-2")
            self.assertEqual(last_body, {"p_url":"https://same.test/?x=1","p_title":"Windows 采集"})
            self.assertEqual(submit("javascript:alert(1)"), {"status":"rejected"})
            self.assertEqual(len(upstream.calls), 4)
            upstream.denied = True
            with self.assertRaises(HTTPError) as denied:
                submit("https://keep-pending.test/")
            self.assertEqual(denied.exception.code, 503)
            self.assertEqual(upstream.auth_count, 2)
            receiver.shutdown()
            worker.join(timeout=2)

    def test_stars_rate_limit(self):
        for code, headers, wait in [
            (403, {"X-RateLimit-Remaining":"0", "X-RateLimit-Reset":"3400"}, 2400),
            (403, {"Retry-After":"60"}, 900),
            (429, {}, 900),
            (429, {"Retry-After":"604801"}, 604800),
            (403, {}, None),
        ]:
            with self.subTest(code=code, headers=headers):
                stars = GitHubStars("fixture", 3, 60)
                stars.opener = Mock()
                stars.opener.open.side_effect = HTTPError("https://api.github.com", code, "test", headers, None)
                stars.public_page = Mock(side_effect=ValueError("公开清单不完整"))
                queue = Mock()
                queue.rpc.side_effect = [{"status":"claimed","token":"test"}, {"status":"failed"}]
                output = io.StringIO()
                with patch("time.time", return_value=1000), redirect_stdout(output):
                    self.assertEqual(sync_stars(stars, queue), 1)
                self.assertEqual(queue.rpc.call_args.args, ("toolstack_finish_stars", {
                    "p_token":"test", "p_interval":60, "p_items":None, "p_retry_seconds":wait,
                }))
                self.assertIn("请稍后重新运行", output.getvalue())
                self.assertEqual("请求受限" in output.getvalue(), wait is not None)

    def test_shared_pairing_can_be_reloaded_and_updated(self):
        with TemporaryDirectory() as directory:
            path = Path(directory) / "collector.json"
            setup(path, shared=True)
            original = read_config(path)
            self.assertEqual(original["mode"], "shared")
            self.assertEqual(set(original), {"mode", "version", "pairingKey"})
            setup(path, shared=True)
            self.assertEqual(read_config(path), original)

    def test_declines_insecure_addresses_and_service_keys(self):
        with self.assertRaises(ValueError):
            SharedQueue("http://project.test", "sb_publishable_synthetic", "device", "synthetic")
        with self.assertRaises(ValueError):
            SharedQueue("https://project.test", "sb_secret_synthetic", "device", "synthetic")


if __name__ == "__main__":
    unittest.main()
