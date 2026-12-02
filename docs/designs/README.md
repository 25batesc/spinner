# Design docs

This directory holds the design document the product follows today, [talk-change-ship.md](talk-change-ship.md). The two designs of the EGM lifecycle, which Spinner removed on 2026-11-23, are in [docs/history/designs/](../history/designs/). Those two follow the Elephant-Goldfish Model (EGM, Google, Apache-2.0, https://github.com/google/elephant-goldfish-model): an Elephant drafts the spec, fresh-context Goldfish reviewers audit it, the operator resolves the findings and approves. `tools/doc-metrics.py` skips both directories, because the docs follow EGM's document standards instead of `WRITING.md`.

| Doc | Status | Decided |
|---|---|---|
| [talk-change-ship.md](talk-change-ship.md) | Approved by the operator on 2026-11-12; built in steps | Talk, change, test, ship: the fast path is the default; a session holds several changes; a plan is a document in a library |
| [egm-adoption.md](../history/designs/egm-adoption.md) | Reviewed, version 3; approved by the operator on 2026-11-02 | Spinner adopts EGM: the design doc becomes the session's spec; 6 build sessions; removed on 2026-11-23 |
