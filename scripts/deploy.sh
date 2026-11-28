#!/usr/bin/env bash
# Controlled deploy over SSH to a single Docker host. Usage: scripts/deploy.sh <staging|production> <git-ref> [backup|migrate|rollout|all]
# NOT EXECUTED: no host was available. Secrets come from the CI environment, never from the repo.
set -euo pipefail
env_name="${1:?environment}"; ref="${2:?git ref}"; step="${3:-all}"
if [ "$env_name" = "production" ]; then host="${PROD_HOST:?}"; user="${PROD_USER:?}"; key="${PROD_SSH_KEY:?}"; else host="${STAGING_HOST:?}"; user="${STAGING_USER:?}"; key="${STAGING_SSH_KEY:?}"; fi
keyfile=$(mktemp); trap 'rm -f "$keyfile"' EXIT; printf '%s\n' "$key" > "$keyfile"; chmod 600 "$keyfile"
ssh_() { ssh -i "$keyfile" -o StrictHostKeyChecking=yes "$user@$host" "cd /opt/enterprisex && $*"; }
case "$step" in
  backup)  ssh_ "docker compose exec -T postgres pg_dump -U \$POSTGRES_USER -Fc \$POSTGRES_DB > backups/pre-$ref-\$(date +%F-%H%M).dump" ;;
  migrate) ssh_ "git fetch --tags && git checkout $ref && docker compose build migrate && docker compose run --rm migrate" ;;
  rollout) ssh_ "docker compose up -d --build api worker finance-service proxy" ;;
  all)     "$0" "$env_name" "$ref" backup; "$0" "$env_name" "$ref" migrate; "$0" "$env_name" "$ref" rollout ;;
  *) echo "unknown step $step"; exit 2 ;;
esac
