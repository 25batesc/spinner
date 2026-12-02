#!/bin/sh
# Tags the current commit as a release and pushes the tag.
# Usage: tools/release.sh [--dry-run] v0.2.0 "one line on what this release holds"
# Run it from the repository's root. The tree must be clean and CI green on the commit.
# Every package.json takes the version: the root's, each package's, each plugin's and the
# example plugin's. So `spinner --version`, the daemon's /health, the .app and every plugin
# agree with the tag.
# --dry-run prints each file with its version now and after, and the git commands a release
# runs. It writes no file and runs no git command that writes.
set -eu
usage='usage: tools/release.sh [--dry-run] vX.Y.Z "summary"'
dry_run=0
if [ "${1:-}" = "--dry-run" ]; then dry_run=1; shift; fi
version="${1:?$usage}"
summary="${2:?$usage}"
case "$version" in v[0-9]*.[0-9]*.[0-9]*) ;; *) echo "version must look like v0.2.0" >&2; exit 1 ;; esac
if [ -n "$(git status --porcelain)" ]; then
    if [ "$dry_run" -eq 0 ]; then echo "the tree is not clean" >&2; exit 1; fi
    echo "the tree is not clean: a release stops here, before it writes a file"
fi
bare="${version#v}"
# A release without a plugin has no such directory: a pattern that matches no file is left.
files=""
for file in package.json packages/*/package.json plugins/*/package.json \
    examples/plugins/*/package.json; do
    if [ -f "$file" ]; then files="$files $file"; fi
done
if [ "$dry_run" -eq 1 ]; then
    for file in $files; do
        node -e '
const fs = require("fs"); const [file, version] = process.argv.slice(1);
const pkg = JSON.parse(fs.readFileSync(file, "utf8"));
console.log(`would stamp ${file}: ${pkg.version} -> ${version}`);
' "$file" "$bare"
    done
    echo "would run: pnpm -r build && pnpm lint && pnpm -r test (on the stamped tree)"
    echo "would run: git add$files"
    echo "would run: git commit -q -m \"Release $version\" (body: $summary)"
    echo "would run: git tag -a $version -m \"$version: $summary\""
    echo "would run: git push && git push origin $version"
    echo "dry run: nothing was written"
    exit 0
fi
for file in $files; do
    node -e '
const fs = require("fs"); const [file, version] = process.argv.slice(1);
const pkg = JSON.parse(fs.readFileSync(file, "utf8")); pkg.version = version;
fs.writeFileSync(file, JSON.stringify(pkg, null, 4) + "\n");
' "$file" "$bare"
done
# The stamped tree is what the tag names, so it is what must pass: v1.0.0 was tagged on a
# commit whose own CI run failed, because one test named the version before it. A failed
# check puts the versions back and stops before any commit or tag.
if ! (pnpm -r build && pnpm lint && pnpm -r test); then
    # shellcheck disable=SC2086
    git checkout -- $files
    echo "the checks failed on the stamped tree; the versions are restored, nothing is tagged" >&2
    exit 1
fi
# The list is split on spaces: the paths are this repository's, and none holds one.
git add $files
git commit -q -m "Release $version

$summary"
git tag -a "$version" -m "$version: $summary"
git push && git push origin "$version"
echo "released $version at $(git rev-parse --short HEAD)"
