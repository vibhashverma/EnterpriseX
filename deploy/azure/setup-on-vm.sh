#!/usr/bin/env bash
# Runs ON the VM from /opt/enterprisex. Idempotent: secrets are generated once and kept; data is seeded only into an empty database.
# Usage: bash deploy/azure/setup-on-vm.sh <public-dns-name>
set -euo pipefail
site="${1:?public dns name}"
cd /opt/enterprisex

if [ ! -f .env ]; then
  umask 077
  rnd() { openssl rand -hex 32; }
  cat > .env <<EOF
NODE_ENV=production
POSTGRES_USER=erp_admin
POSTGRES_PASSWORD=$(rnd)
POSTGRES_DB=enterprisex
ANALYTICS_RO_USER=erp_readonly
ANALYTICS_RO_PASSWORD=$(rnd)
JWT_ACCESS_SECRET=$(rnd)
SERVICE_TOKEN=$(rnd)
WEBHOOK_SECRET=$(rnd)
DEMO_PASSWORD=Ex-$(openssl rand -hex 9)!
SITE_ADDRESS=$site
EOF
  echo "generated new secrets in /opt/enterprisex/.env (mode 600, never leaves the VM except the demo password)"
fi
set -a; . ./.env; set +a

echo "== build images"
docker compose build

echo "== database + migrations (separate step, before the application starts)"
docker compose up -d postgres
docker compose run --rm migrate

echo "== enable the read-only analytics role"
printf "ALTER ROLE %s LOGIN PASSWORD '%s';\n" "$ANALYTICS_RO_USER" "$ANALYTICS_RO_PASSWORD" \
  | docker compose exec -T postgres psql -q -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"

echo "== synthetic demo data (skipped if already seeded)"
docker compose run --rm -e DEMO_PASSWORD="$DEMO_PASSWORD" \
  -e DEMO_ADMIN_URL="postgres://$POSTGRES_USER:$POSTGRES_PASSWORD@postgres:5432/postgres" \
  migrate node --import tsx src/db/demo.ts "$POSTGRES_DB"

echo "== start everything"
docker compose up -d --remove-orphans
if [ -n "${PUBLIC_DEMO_PASSWORD:-}" ]; then
  echo "== published demo account"
  docker compose up -d --wait api
  bash deploy/azure/set-public-account.sh
fi
docker compose ps
