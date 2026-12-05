#!/usr/bin/env bash
# Runs ON the VM. Dumps the live database, restores it into a scratch database and proves the copy is identical
# (rows per table, trial balance, stock value, journal checksum). Keeps the newest 14 dumps.
set -euo pipefail
cd /opt/enterprisex
set -a; . ./.env; set +a
dir=/opt/enterprisex-backups
stamp=$(date +%F-%H%M%S)
dump="$dir/enterprisex-$stamp.dump"
scratch=restore_check
pg() { docker compose exec -T postgres "$@"; }

umask 077
pg pg_dump -U "$POSTGRES_USER" -Fc "$POSTGRES_DB" > "$dump"
pg psql -q -U "$POSTGRES_USER" -d postgres -c "drop database if exists $scratch with (force)" -c "create database $scratch"
pg pg_restore -U "$POSTGRES_USER" -d "$scratch" --no-owner < "$dump"

sql="select string_agg(s.table_schema||'.'||s.table_name||'='||(xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I.%I', s.table_schema, s.table_name), false, true, '')))[1]::text, ',' order by s.table_schema, s.table_name)
 from information_schema.tables s where s.table_schema in ('platform','finance','procurement','inventory','sales') and s.table_type='BASE TABLE'
 union all select 'tb='||coalesce(sum(debit),0)||'/'||coalesce(sum(credit),0) from finance.account_balances
 union all select 'stock='||coalesce(sum(value),0) from inventory.stock_balances
 union all select 'journal_md5='||md5(coalesce(string_agg(e.number||l.line_no||l.account_id||l.debit||l.credit, ',' order by e.number, l.line_no),'')) from finance.journal_lines l join finance.journal_entries e on e.id=l.entry_id"
src=$(pg psql -At -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "$sql")
dst=$(pg psql -At -U "$POSTGRES_USER" -d "$scratch" -c "$sql")
pg psql -q -U "$POSTGRES_USER" -d postgres -c "drop database $scratch with (force)"

echo "backup $(date -Is)  file=$dump  bytes=$(stat -c %s "$dump")"
echo "$src" | sed -n '2,4p'
if [ "$src" = "$dst" ]; then echo "RESULT identical-after-restore: true"; else echo "RESULT identical-after-restore: FALSE"; exit 1; fi
ls -1t "$dir"/enterprisex-*.dump | tail -n +15 | xargs -r rm --
