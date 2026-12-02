#!/usr/bin/env bash
set -euo pipefail

root=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
target="${1:-${PAPERMORNING_SSH_TARGET:-}}"
local_port="${PAPERMORNING_TUNNEL_PORT:-43187}"
remote_port="${PAPERMORNING_REMOTE_PORT:-}"

if [[ "${1:-}" == '-h' || "${1:-}" == '--help' ]]; then
  printf 'Kullanım: ./start.sh [SSH hedefi]\n'
  printf 'Mevcut tüneli kullanır. Yeni tünel için SSH hedefini ve PAPERMORNING_REMOTE_PORT değerini belirtin.\n'
  exit 0
fi
if (( $# > 1 )) || [[ "$target" == -* || "$target" == *[[:space:]]* ]]; then
  printf 'SSH hedefini kullanıcı@sunucu veya SSH takma adı olarak girin.\n' >&2
  exit 2
fi
valid_port() {
  [[ "$1" =~ ^[0-9]{1,5}$ ]] && (( 10#$1 >= 1 && 10#$1 <= 65535 ))
}
if ! valid_port "$local_port"; then
  printf 'Geçersiz PAPERMORNING_TUNNEL_PORT değeri.\n' >&2
  exit 2
fi

api="http://127.0.0.1:$local_port"
control_dir=''

close_tunnel() {
  if [[ -n "$control_dir" ]]; then
    local socket="$control_dir/ssh"
    if [[ -S "$socket" ]]; then
      ssh -S "$socket" -O exit "$target" >/dev/null 2>&1 || true
    fi
    rmdir "$control_dir" 2>/dev/null || true
  fi
}
trap close_tunnel EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

api_healthy() {
  local response
  response=$(curl -fsS --connect-timeout 2 --max-time 4 "$api/api/health" 2>/dev/null) &&
    [[ "$response" =~ \"database\"[[:space:]]*:[[:space:]]*\"up\" ]]
}

if [[ -z "$target$remote_port" ]] && api_healthy; then
  printf 'Mevcut PaperMorning SSH tüneli kullanılıyor (yerel port %s).\n' "$local_port"
else
  if [[ -z "$target" ]] || ! valid_port "$remote_port"; then
    printf 'Yeni tünel için SSH hedefini ve PAPERMORNING_REMOTE_PORT değerini belirtin.\n' >&2
    exit 2
  fi
  control_dir=$(mktemp -d /tmp/pm-ssh.XXXXXXXX)
  printf 'PaperMorning SSH tüneli açılıyor.\n'
  if ! ssh -fNT -M -S "$control_dir/ssh" -o ControlPersist=no \
    -o ExitOnForwardFailure=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=10 \
    -o ServerAliveInterval=30 -o ServerAliveCountMax=3 \
    -L "127.0.0.1:$local_port:127.0.0.1:$remote_port" "$target"; then
    printf 'SSH tüneli açılamadı. SSH hedefini ve yerel portu kontrol edin. Gerekirse PAPERMORNING_TUNNEL_PORT ile yeni bir port seçin.\n' >&2
    exit 1
  fi
  if ! api_healthy; then
    printf 'Tünel açıldı ancak PaperMorning API sağlık kontrolü başarısız.\n' >&2
    exit 1
  fi
fi

catalog_status=$(curl -s --max-time 4 -o /dev/null -w '%{http_code}' "$api/api/preferences/catalog" || true)
if [[ "$catalog_status" == 404 ]]; then
  printf 'Yeni tercihler için API sürümünün güncellenmesi gerekiyor. Yayımlanmış sayılar açılabilir.\n' >&2
fi

PAPERMORNING_API="$api" "$root/apps/web/start.sh"
