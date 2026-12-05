#!/usr/bin/env python3
"""Check the prose of the given Markdown files for phrases the glossary bans.

The glossary of docs/WRITING.md gives each word one meaning and names, in its "Not" column,
what a doc must not say instead. This check holds the part of that column a pattern can
hold: a short list of exact phrases with no other use in a doc. A word that also has a
right use ("home", "build", "stack", "env", "icon", "PR") is not here: a person checks it.

Prose is the text outside code. A fenced block, a code span, a link's target and words in
double quotes are skipped: a quoted word is a mention of the word, or what somebody said.

Usage: python3 tools/check-glossary.py README.md docs/*.md
"""
import re
import sys

# The phrase, and what the glossary says in its place.
BANNED = {
    "pane": "panel (a thing in the dock), group (a set of tabs) or page",
    "panes": "panels, groups or pages",
    "tab group": "group",
    "preview window": "preview",
    "set up a project": "create a project",
    "pi session": "pi transcript (the file) or pi process",
    "session dir": "session directory",
    "env var": "variable",
    "start the stack": "spin up the stack",
    "starts the stack": "spins up the stack",
    "stop the stack": "spin down the stack",
    "stops the stack": "spins down the stack",
}

FENCE = re.compile(r"^(```|~~~)")
SKIPPED = re.compile(r"`[^`\n]*`|\]\([^)\n]*\)|\"[^\"\n]*\"|\u201c[^\u201d\n]*\u201d")
WORDS = re.compile(
    r"(?<![\w-])(" + "|".join(re.escape(phrase) for phrase in BANNED) + r")(?![\w-])",
    re.IGNORECASE,
)


def prose(line):
    """The line without its code spans, link targets and quoted words."""
    return SKIPPED.sub(" ", line)


def findings(text):
    """Every banned phrase in the prose of `text`, as (line number, phrase)."""
    found = []
    fenced = False
    for number, line in enumerate(text.splitlines(), start=1):
        if FENCE.match(line.strip()):
            fenced = not fenced
            continue
        if fenced:
            continue
        for match in WORDS.finditer(prose(line)):
            found.append((number, match.group(1).lower()))
    return found


def main(paths):
    bad = 0
    for path in paths:
        with open(path, encoding="utf-8") as file:
            for number, phrase in findings(file.read()):
                print(f"{path}:{number}: \"{phrase}\": write {BANNED[phrase]}")
                bad += 1
    print(f"{len(paths)} files, {bad} banned phrases")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
