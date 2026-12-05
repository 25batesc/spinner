# Contributing

Spinner is a pnpm workspace: the base app under `packages/`, the plugins under `plugins/`,
and the example plugin under `examples/plugins/`. The [README](README.md) has the
prerequisites.

## Build and test

```sh
pnpm install
pnpm -r build
pnpm -r typecheck
pnpm lint
pnpm --filter @spinner/daemon test     # one package at a time
python3 tools/doc-metrics.py --fail    # the docs
python3 tools/check-glossary.py README.md docs/*.md   # the glossary's banned phrases
```

Node 24 and pnpm 10. Run the packages' tests one after the other. `pnpm -r test` runs them
side by side, and a daemon test can then pass its time limit on a loaded machine. Run a
file that timed out again, alone.

Tests start real daemons on temporary homes. A plugin's tests use the fake GitHub and the
fake pi of the daemon's test kit.

## The checks CI runs

`.github/workflows/ci.yml` runs two jobs on Ubuntu for each push to `main` and each pull
request. Run the first job's steps before you send a change:

```sh
pnpm install --frozen-lockfile
pnpm -r build
pnpm lint
pnpm -r test                           # or each package in turn, as above
python3 tools/doc-metrics.py --fail
python3 tools/check-glossary.test.py
python3 tools/check-glossary.py README.md docs/*.md
```

The second job, `stack`, needs Docker. It runs the sample stack through the CLI (`new`,
`seed rebuild`, `up`, `close`), then `tools/stack-proof.sh examples/sample-stack`, then the
daemon's stack and pipeline tests. Run it when you change the stack runner.

Two more checks are not in CI yet. Run them when you touch what they cover:

```sh
tools/check-plugin-template.sh                     # the example plugin still copies and loads
python3 tools/check-links.py README.md docs/*.md   # every relative link names a file
```

## Where a change goes

| The change | Where |
|---|---|
| A new integration | a plugin: `plugins/<id>/`. Start with `tools/new-plugin.sh <id>` and [docs/PLUGINS.md](docs/PLUGINS.md). |
| A point a plugin needs and the seam lacks | `packages/protocol/src/plugin.ts` and `packages/daemon/src/plugins/`, or `packages/ui/src/plugins.ts`. Read "Proposing a new extension point" first. |
| The session protocol | a dated entry under *Decisions* in [docs/SESSION_PROTOCOL.md](docs/SESSION_PROTOCOL.md), then the code |
| The UI | follow [docs/DESIGN.md](docs/DESIGN.md): tokens, the `ui-` classes, no literal colour |
| The docs | follow [docs/WRITING.md](docs/WRITING.md) |

The base names no plugin, and a plugin imports only the public surface. Two tests in
`packages/daemon/src/plugins/` hold both rules. A third test there, `private-names.test.ts`,
fails when a file names an employer or a private ticket ([docs/WRITING.md](docs/WRITING.md),
rule 13). Use the fictional names: `acme`, `webshop`, team key `ENG`, `/Users/op`.

`docs/history/` is the record of how the project built itself. Do not edit it to match the
product of today.

## The code rules

- Lines of at most 100 columns and a 4-space indent. ESLint checks the length.
- `snake_case` in the daemon and the protocol, `camelCase` in the UI.
- An assert is for a programmer error. Handle an operating limit and say it in a sentence.
- Bound every loop and every timer with a named constant.
- Test through public behaviour. A comment says why, in a full sentence.
- Old `session.yaml`, settings and layouts still load. Never delete a person's data.

## Send it

Open a pull request against `main`. Say what the change does and how you checked it. Run
the build, the typecheck, the lint and the tests of the packages you touched before you
ask for a review.
