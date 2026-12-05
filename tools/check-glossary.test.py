#!/usr/bin/env python3
"""The test of tools/check-glossary.py. Usage: python3 tools/check-glossary.test.py"""
import importlib.util
import os
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location(
    "check_glossary", os.path.join(HERE, "check-glossary.py"),
)
check = importlib.util.module_from_spec(spec)
spec.loader.exec_module(check)


class Findings(unittest.TestCase):
    def test_finds_a_banned_phrase_in_prose_with_its_line(self):
        text = "The dock.\n\nThe right pane shows it.\nOpen the Preview Window."
        self.assertEqual(check.findings(text), [(3, "pane"), (4, "preview window")])

    def test_finds_each_phrase_of_the_list(self):
        for phrase in check.BANNED:
            self.assertEqual(check.findings(f"Then {phrase} here."), [(1, phrase)], phrase)

    def test_skips_code_a_links_target_and_quoted_words(self):
        text = "\n".join([
            "The token `--bg-pane` and the address `?pane=previews`.",
            "See [the dock](images/pane.png).",
            "Do not write \"pane\" for a panel.",
            "```",
            "pane = 1",
            "```",
        ])
        self.assertEqual(check.findings(text), [])

    def test_reads_whole_words_only(self):
        text = "A panel, a windowpane, the three-pane record and `spin up`."
        self.assertEqual(check.findings(text), [])

    def test_leaves_the_words_with_a_right_use(self):
        text = "Home, a build, the stack, an env file, an icon, a PR and this machine."
        self.assertEqual(check.findings(text), [])


class Main(unittest.TestCase):
    def test_passes_the_docs_of_this_repo(self):
        root = os.path.dirname(HERE)
        docs = sorted(
            os.path.join(root, "docs", name)
            for name in os.listdir(os.path.join(root, "docs")) if name.endswith(".md")
        )
        self.assertEqual(check.main([os.path.join(root, "README.md"), *docs]), 0)


if __name__ == "__main__":
    unittest.main()
