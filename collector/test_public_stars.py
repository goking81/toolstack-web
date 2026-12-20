import unittest
from unittest.mock import Mock, patch
from urllib.error import HTTPError

from capture import Response
from stars import GitHubStars


def profile(number, rows, after=""):
    body = f'Stars <span class="Counter">{number}</span>'
    for name in rows:
        body += f'<h3><a href="/Demo/{name}">Demo</a></h3><svg aria-label="star"></svg> 1,258 </span>'
    if after:
        body += f'<a rel="nofollow" href="{after}">Next</a>'
    return body.encode()


class PublicStarsTests(unittest.TestCase):
    def setUp(self):
        self.api = GitHubStars("demo", 500, 60)
        self.link = "https://github.com/demo?tab=stars"

    @patch("stars.time.sleep")
    @patch("stars.fetch_public")
    def test_all_pages_match(self, fetch, sleep):
        next_url = "https://github.com/demo?after=cursor&tab=stars"
        fetch.side_effect = [
            Response(self.link,"text/html",profile(31,range(30),next_url.replace("&","&amp;"))),
            Response(next_url,"text/html",profile(31,["Tool"]))]
        results = self.api.public_page()
        self.assertEqual(len(results),31)
        self.assertEqual(results[-1],{"url":"https://github.com/demo/tool","stars":1258})

    @patch("stars.fetch_public")
    def test_no_partial_or_unrelated_import(self, fetch):
        for payload in (profile(2,["a"]),profile(2,["a","A"]),profile(31,range(30)),
                        profile(31,range(30),"https://example.org/demo?after=x&amp;tab=stars"),
                        profile(1,[".."]),b"sign in"):
            fetch.return_value = Response(self.link,"text/html",payload)
            with self.assertRaises(ValueError):
                self.api.public_page()

    def test_only_primary_anonymous_limit_uses_the_public_profile(self):
        for code, headers, token, allowed in [
            (403,{"X-RateLimit-Remaining":"0","X-RateLimit-Reset":"8200"},None,True),
            (403,{"X-RateLimit-Remaining":"0"},"fixture",False),
            (403,{"Retry-After":"900","X-RateLimit-Remaining":"0"},None,False),
            (429,{"X-RateLimit-Remaining":"0"},None,False),
            (403,{},None,False)]:
            api = GitHubStars("demo",500,60,token)
            api.repositories = Mock(side_effect=HTTPError("https://api.github.com",code,"limit",headers,None))
            api.public_page = Mock(return_value=[{"url":"https://github.com/demo/tool","stars":5}])
            queue = Mock()
            queue.rpc.side_effect = [{"status":"claimed","token":"lease"},{"status":"completed" if allowed else "failed"}]
            with patch("stars.time.time",return_value=1000):
                api.sync(queue)
            self.assertEqual(api.public_page.called,allowed)
            self.assertEqual(queue.rpc.call_args.args[1]["p_interval"],120 if allowed else 60)
            self.assertEqual(bool(queue.rpc.call_args.args[1]["p_items"]),allowed)
