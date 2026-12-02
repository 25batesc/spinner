#!/usr/bin/env python3
"""Check that every relative link of the given Markdown files names a file that exists.

Usage: python3 tools/check-links.py README.md docs/*.md
"""
import os
import re
import sys

LINK = re.compile(r"!?\[[^\]]*\]\(([^)\s]+)(?:\s+\"[^\"]*\")?\)")
bad = 0
for path in sys.argv[1:]:
    text = re.sub(r"```.*?```", "", open(path, encoding="utf-8").read(), flags=re.S)
    for target in LINK.findall(text):
        if re.match(r"[a-z]+:|#", target):
            continue
        file = os.path.join(os.path.dirname(path), target.split("#")[0].replace("%20", " "))
        if not os.path.exists(file):
            print(f"{path}: {target}")
            bad += 1
print(f"{len(sys.argv) - 1} files, {bad} broken links")
sys.exit(1 if bad else 0)
