# What a friend would need

`Spinner.app` today is a window on this checkout. A friend cannot download it and use it.

## What blocks a download

- The app starts the daemon from this checkout, with the Node that built it. A friend needs
  the repo, Node and pnpm.
- `pi` must be installed and logged in. The daemon finds it on `PATH` or in `SPINNER_PI`.
  On this machine it lives at `~/.local/bin`.
- `git` and `gh` must be installed, and `gh` must be logged in. Docker is required for stacks.
- The app is unsigned. Gatekeeper blocks it. A friend has to open it from the Finder's
  context menu, or clear the quarantine flag.

## Smallest honest path

1. Put the daemon, the CLI, the built UI and the pi extension inside the app, with a Node
   runtime.
   - Electron's own Node, through `ELECTRON_RUN_AS_NODE`: already in the app. Extra size
     about 0 (guess: the Electron binary is already there, on the order of 200 MB). A
     package that expects a stock Node can fail (guess).
   - A bundled Node binary: about 40 MB compressed, 80 MB unpacked (guess, Node 24, arm64).
     More reliable for `node` and for `pi`.
2. A first-run check that `pi`, `git` and `gh` exist, with links to their install pages, and
   a dialog that names the one that is missing.
3. A signed and notarized `.dmg`. This needs an Apple Developer ID, about 99 USD a year.
   That is the operator's decision. Without it, Gatekeeper still blocks the download.
4. Auto-update is not part of the smallest path. A friend can replace the app. An updater
   is a later decision, after signing exists (guess: a few days).

Bundling the checkout and a Node binary is a few days of work (guess). Signing and a disk
image is about a day after the Apple account exists (guess). `pi` and `gh` logins stay on
the friend's machine. Spinner cannot bundle those.
