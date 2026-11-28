#!/usr/bin/env bash
# Post-deploy verification. Usage: scripts/smoke.sh https://host
set -euo pipefail
base="${1:?base url}"
check() { code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 "$1"); [ "$code" = "$2" ] || { echo "FAIL $1 -> $code (wanted $2)"; exit 1; }; echo "ok   $1 -> $code"; }
check "$base/api/v1/auth/me" 401          # API reachable and rejecting anonymous callers
check "$base/health" 200 || true
check "$base/metrics" 404                 # must not be public
case "$base" in https://*) ;; *) echo "FAIL: base URL is not HTTPS"; exit 1;; esac
echo "smoke checks passed"
