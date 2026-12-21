"""在断网的 Chromium 中验证截图质量和动态页回退。"""
import unittest
from importlib.util import find_spec
from unittest.mock import Mock, patch

from capture import CaptureError, Response, capture_page
from processor import refresh_preview


class PreviewTest(unittest.TestCase):
    @patch("processor.capture_isolated")
    def test_refresh(self, capture):
        for result, expected in [(("标题", "简介", b"jpeg"), "anBlZw=="), (CaptureError(), None)]:
            queue = Mock()
            queue.rpc.side_effect = [{"jobId":1, "url":"https://tool.example/", "token":"ticket"}, bool(expected)]
            capture.side_effect = [result]
            refresh_preview(queue)
            queue.rpc.assert_called_with("toolstack_refresh_preview", {
                "op":"finish", "item":1, "ticket":"ticket", "image":expected})

    @unittest.skipUnless(find_spec("playwright"), "需要完整模式的 Chromium")
    def test_shell(self):
        origin = "https://example.test"
        seen = []
        def fetch(url, deadline):
            seen.append(url)
            if len(seen) == 1:
                raise TimeoutError()
            if url == origin + "/":
                return Response(url, "text/html", b'<title>SPA</title><header>Menu</header><main></main>'
                                b'<script src="https://other.test/blocked.js"></script><script src="/app.js"></script>')
            if url == origin + "/app.js":
                return Response(url, "text/javascript", b"""
                    fetch('/write',{method:'POST'}).catch(()=>{});
                    fetch('/data').then(r=>r.json()).then(d=>setTimeout(()=>{
                      document.querySelector('main').innerHTML='<h1 style="margin:140px">'+d.name+'</h1>';
                    },400));
                """)
            if url == origin + "/data":
                return Response(url, "application/json", b'{"name":"A real page full of useful tools"}')
            raise CaptureError()
        _, excerpt, jpeg = capture_page(origin+"/", fetch)
        self.assertIn("real page", excerpt)
        self.assertTrue(jpeg.startswith(b"\xff\xd8"))
        self.assertEqual(seen, [origin+"/",origin+"/",origin+"/app.js",origin+"/data"])

    @unittest.skipUnless(find_spec("playwright"), "需要完整模式的 Chromium")
    def test_blank(self):
        with self.assertRaises(CaptureError):
            capture_page("https://example.test/", lambda url, deadline:
                         Response(url, "text/html", b"<title>Blank</title><body></body>"))
