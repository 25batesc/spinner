#!/bin/sh
# Starts a plugin from the example (docs/PLUGINS.md, "The 10-minute path").
# Usage: tools/new-plugin.sh greeter
# Copies examples/plugins/hello to plugins/<id> and writes the id in place of the example's
# in every file and file name, in its three spellings: hello, Hello, HELLO. The id here is
# lower-case letters and digits, because it also becomes part of identifiers; a plugin id
# may hold a dash, and such a plugin is renamed by hand. Then: pnpm install, pnpm -r build,
# restart the daemon, and switch the plugin on in Settings, Integrations.
set -eu
id="${1:?usage: tools/new-plugin.sh <id>   (lower-case letters and digits, a letter first)}"
if ! printf '%s' "$id" | grep -Eq '^[a-z][a-z0-9]{0,31}$'; then
    echo "the id must be 1 to 32 lower-case letters and digits, a letter first" >&2
    exit 1
fi
root="$(cd "$(dirname "$0")/.." && pwd)"
source_dir="$root/examples/plugins/hello"
target="$root/plugins/$id"
if [ -e "$target" ]; then echo "plugins/$id exists already" >&2; exit 1; fi
if [ "$id" = "hello" ]; then echo "pick an id other than the example's" >&2; exit 1; fi

mkdir -p "$root/plugins"
cp -R "$source_dir" "$target"
rm -rf "$target/node_modules" "$target/dist"

# The id in every file. The example sits one directory deeper than a plugin does.
find "$target" -type f | while IFS= read -r file; do
    ID="$id" perl -pi -e '
        s/HELLO/\U$ENV{ID}\E/g; s/Hello/\u$ENV{ID}/g; s/hello/$ENV{ID}/g;
        s{\.\./\.\./\.\./(tsconfig\.base\.json|docs/)}{../../$1}g;
    ' "$file"
done

# The id in every file name. A plugin has no directory named after it, so files suffice.
find "$target" -type f \( -name '*hello*' -o -name '*Hello*' \) | while IFS= read -r file; do
    name="$(basename "$file" | ID="$id" perl -pe 's/Hello/\u$ENV{ID}/g; s/hello/$ENV{ID}/g')"
    mv "$file" "$(dirname "$file")/$name"
done

echo "made plugins/$id from examples/plugins/hello"
echo "next: pnpm install && pnpm -r build, restart the daemon, switch it on in Settings"
