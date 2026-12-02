#!/usr/bin/env bash
set -euo pipefail

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
cd "$root"

node_supported() {
  command -v node >/dev/null && command -v npm >/dev/null &&
    node -e 'const [major, minor] = process.versions.node.split(".").map(Number); process.exit(major > 22 || (major === 22 && minor >= 18) ? 0 : 1)' &&
    [[ "$(npm --version)" =~ ^([1-9][0-9]+)\. ]]
}

if ! node_supported; then
  # Finder and non-interactive shells may miss the newer Node installation loaded by nvm.
  for node_bin in "${NVM_DIR:-$HOME/.nvm}"/versions/node/*/bin; do
    if [[ -x "$node_bin/node" && -x "$node_bin/npm" ]] && PATH="$node_bin:$PATH" node_supported; then
      export PATH="$node_bin:$PATH"
      break
    fi
  done
fi
if ! node_supported; then
  printf 'Web arayüzü için Node.js 22.18+ ve npm 10+ gerekiyor.\n' >&2
  exit 1
fi

export PAPERMORNING_API="${PAPERMORNING_API:-http://127.0.0.1:${PAPERMORNING_TUNNEL_PORT:-43187}}"
web_port="${PAPERMORNING_WEB_PORT:-4179}"

if [[ ! -x node_modules/.bin/vite && ! -x apps/web/node_modules/.bin/vite ]]; then
  npm ci
fi

printf 'PaperMorning web: http://localhost:%s\n' "$web_port"
exec npm run web:dev -- --host localhost --port "$web_port" --strictPort
