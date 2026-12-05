#!/usr/bin/env bash
# Runs ON the VM. Gives the one PUBLISHED demo account (procurement officer: cannot approve, pay, post or administer) its own
# password, so the other accounts keep the private generated one. The value is PUBLIC_DEMO_PASSWORD in /opt/enterprisex/.env.
set -euo pipefail
cd /opt/enterprisex
set -a; . ./.env; set +a
: "${PUBLIC_DEMO_PASSWORD:?set PUBLIC_DEMO_PASSWORD in .env}"
[ "$PUBLIC_DEMO_PASSWORD" != "$DEMO_PASSWORD" ] || { echo "the public password must differ from the private one" >&2; exit 1; }
docker compose exec -T -e NEW_PASSWORD="$PUBLIC_DEMO_PASSWORD" api node --import tsx --input-type=module -e '
const { hashPassword } = await import("./src/db/seed.ts");
const { default: pg } = await import("pg");
const c = new pg.Client({ connectionString: process.env.DATABASE_URL });
await c.connect();
const r = await c.query("update platform.users set password_hash=$1, failed_logins=0, locked_until=null where email=$2", [hashPassword(process.env.NEW_PASSWORD), "proc@acme.test"]);
await c.end();
console.log("public account updated:", r.rowCount);
'
