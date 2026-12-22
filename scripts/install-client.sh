#!/usr/bin/env bash
# Install the patched browser bundle into the active DSH Web profile.
# Only dist/client.js is replaced; the Host half is untouched and no Host
# restart is needed. Reload the Web page after this script prints success.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TARGET="${DSH_REMOTE_PLUGIN_DIR:-$HOME/.dsh/profiles/web/node_modules/ds-harness-remote}"

if [[ ! -f "$TARGET/dist/client.js" ]]; then
  echo "ds-harness-remote is not installed at: $TARGET" >&2
  echo "Set DSH_REMOTE_PLUGIN_DIR to its package directory and retry." >&2
  exit 1
fi
if [[ ! -f "$ROOT/dist/client.js" ]]; then
  echo "Build the patched bundle first: npm run build" >&2
  exit 1
fi

stamp="$(date +%Y%m%d-%H%M%S)"
backup="$TARGET/dist/client.js.bak.$stamp"
cp "$TARGET/dist/client.js" "$backup"
cp "$ROOT/dist/client.js" "$TARGET/dist/client.js"
node --check "$TARGET/dist/client.js"
echo "Installed patched client: $TARGET/dist/client.js"
echo "Original backup: $backup"
echo "Now reload the DSH Web page. No Host restart is required."
