#!/usr/bin/env bash
# Migration governance: append-only and contiguous. Usage: scripts/check-migrations.sh [base-ref]
# Fails if an already-merged migration is modified/renamed/deleted, or numbering has a gap/duplicate
# (two branches that both add "010_*" collide here, forcing the later one to renumber).
set -euo pipefail
base="${1:-origin/main}"
dir=database/migrations

mb=$(git merge-base "$base" HEAD 2>/dev/null || git rev-list --max-parents=0 HEAD | tail -1)
bad=$(git diff --name-status "$mb" -- "$dir" | awk '$1 != "A"' || true)
if [ -n "$bad" ]; then
  echo "ERROR: existing migrations must not be modified, renamed or deleted (add a new migration instead):"
  echo "$bad"
  exit 1
fi

n=0; status=0
for f in $(ls "$dir" | grep -E '^[0-9]{3}_.+\.sql$' | sort); do
  n=$((n + 1))
  num=$((10#${f:0:3}))
  if [ "$num" -ne "$n" ]; then echo "ERROR: expected migration number $(printf '%03d' $n) but found $f"; status=1; fi
done
[ "$status" -eq 0 ] && echo "migrations OK: $n files, contiguous, append-only vs $base"
exit $status
