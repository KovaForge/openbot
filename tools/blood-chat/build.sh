#!/bin/bash
set -euo pipefail
root=$(cd "$(dirname "$0")/../.." && pwd)
out="$root/src/renderer/src/blood-chat/generated"
mkdir -p "$out"
(cd "$root/tools/blood-chat" && BLOOD_TOOLCHAIN=0.0.28 blood --frozen build blood_chat -o "$out/blood_chat.wasm" \
  --emit cdylib --target wasm32-unknown-unknown --opt s)
(cd "$root" && mise x bun@1.4.2 -- bun run vitest run src/renderer/src/blood-chat/escaping.test.ts)
[ "${1:-}" = wasm ] && exit 0
cd "$root"
mise x bun@1.4.2 -- bun run build
mise x bun@1.4.2 -- bun build src/preload/blood-chat.ts --target=node --format=cjs --external electron --minify --outfile out/preload/blood-chat.cjs
mise x bun@1.4.2 -- bun build src/preload/blood-mission.ts --target=node --format=cjs --external electron --minify --outfile out/preload/blood-mission.cjs
