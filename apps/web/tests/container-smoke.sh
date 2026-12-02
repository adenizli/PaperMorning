#!/usr/bin/env bash
set -euo pipefail

origin=${1:-http://localhost:8080}
temp=$(mktemp -d)
trap 'rm -rf "$temp"' EXIT

curl --retry 20 --retry-connrefused --retry-delay 2 --retry-all-errors -fsS "$origin/api/health" |
  grep -Fq '"database":"up"'
curl -fsS "$origin/issues/00000000-0000-4000-8000-000000000001/outlook" |
  grep -Fq '<div id="root"></div>'
test "$(curl -sS -o /dev/null -w '%{http_code}' "$origin/api/me")" = 401
test "$(curl -sS -o /dev/null -w '%{http_code}' "$origin/api/nonexistent")" = 404
curl -fsS "$origin/api/auth/register" -H "Origin: $origin" -H 'Content-Type: application/json' \
  --data '{"username":"web-smoke","email":"web-smoke@example.test","password":"smoke-fixture-pass"}' >/dev/null
curl -fsS "$origin/api/auth/login" -D "$temp/headers" -c "$temp/cookies" \
  -H "Origin: $origin" -H 'Content-Type: application/json' \
  --data '{"identifier":"web-smoke","password":"smoke-fixture-pass"}' |
  grep -Fq '"username":"web-smoke"'
grep -Eiq '^set-cookie: .*Path=/api;.*HttpOnly; Secure; SameSite=Strict' "$temp/headers"
grep -Eiq '^cache-control: private, no-store' "$temp/headers"
curl -fsS "$origin/api/me" -b "$temp/cookies" | grep -Fq '"username":"web-smoke"'
curl -fsS "$origin/api/issues" -b "$temp/cookies" | grep -Fxq '[]'
curl -fsS "$origin/api/preferences/catalog" -b "$temp/cookies" | grep -Fq 'Robotik'
test "$(curl -sS -o /dev/null -w '%{http_code}' "$origin/api/auth/logout" \
  -b "$temp/cookies" -H 'Origin: https://other.example' -X POST)" = 403
test "$(curl -sS -o /dev/null -w '%{http_code}' "$origin/api/auth/logout" \
  -b "$temp/cookies" -c "$temp/cookies" -H "Origin: $origin" -X POST)" = 204
test "$(curl -sS -o /dev/null -w '%{http_code}' "$origin/api/me" -b "$temp/cookies")" = 401
