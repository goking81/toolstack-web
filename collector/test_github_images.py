"""仓库预览的来源、优先级和降级行为。"""
import unittest

from capture import GitHubImages, Response


class GitHubImageTests(unittest.TestCase):
    def candidates(self, html):
        doc = Response("https://github.com/team/tool", "text/html", html.encode("utf-8"))
        return GitHubImages(doc).candidates()

    def test_prefer_project_art_then_readme_over_generated_card(self):
        self.assertEqual(self.candidates("""
            <meta property="og:image" content="https://opengraph.githubassets.com/abc/team/tool">
            <meta property="og:image" content="https://repository-images.githubusercontent.com/123/art">
            <img src="/team/tool/raw/main/header.png">
            <article>
              <img src="/team/tool/raw/main/icon.png">
              <img src="/team/tool/raw/main/dashboard.png" alt="Overview of daily visitors">
              <img src="/team/tool/raw/main/hero.jpg">
              <img src="/team/tool/raw/main/hero.jpg">
            </article>
        """), [
            "https://repository-images.githubusercontent.com/123/art",
            "https://raw.githubusercontent.com/team/tool/main/hero.jpg",
            "https://raw.githubusercontent.com/team/tool/main/dashboard.png",
            "https://raw.githubusercontent.com/team/tool/main/icon.png",
            "https://opengraph.githubassets.com/abc/team/tool",
        ])

    def test_ignore_badges_promotions_and_untrusted_hosts(self):
        self.assertEqual(self.candidates("""
            <article>
              <img src="https://camo.githubusercontent.com/logo" data-canonical-src="https://img.shields.io/test">
              <img src="/team/tool/raw/main/feedback-group-qr.png">
              <img src="/team/tool/raw/main/%E6%89%AB%E7%A0%81.png">
              <img src="/team/tool/raw/main/join-us.png">
              <img src="/team/tool/raw/main/example_us_teacher_id.png">
              <img src="/team/tool/raw/main/banner.jpg" alt="赞赏码">
              <img src="https://raw.githubusercontent.com.example.com/image.png">
              <img src="http://127.0.0.1/private.jpg">
              <img src="https://github.com@untrusted.example.org/hero.jpg">
            </article>
        """), [])

    def test_long_readme_has_bounded_candidates_and_a_fallback(self):
        previews = "".join(f'<img src="/team/tool/raw/main/demo-{i}.png">' for i in range(100))
        result = self.candidates('<meta property="og:image" content="https://opengraph.githubassets.com/share">'
                                 + "<article>" + previews + "</article>")
        self.assertEqual(len(result), 6)
        self.assertEqual(result[-1], "https://opengraph.githubassets.com/share")
