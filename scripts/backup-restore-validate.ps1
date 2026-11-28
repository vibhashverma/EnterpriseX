# Backup + restore validation. Dumps a database, restores it into a scratch database, and proves the copy is identical
# (row counts of every table, trial-balance totals, stock value, and an order-independent checksum of all journal lines).
# Also proves a corrupted dump is detected. Usage:
#   powershell -File scripts\backup-restore-validate.ps1 -Db enterprisex_analytics
param(
  [string]$Db = "enterprisex_analytics",
  [string]$HostName = "127.0.0.1",
  [int]$Port = 5442,
  [string]$User = "erp_admin",
  [string]$PgBin = "C:\Program Files\PostgreSQL\18\bin",
  [string]$OutDir = "backups"
)
$ErrorActionPreference = "Stop"
$Scratch = "${Db}_restore_check"
$null = New-Item -ItemType Directory -Force $OutDir
$Dump = Join-Path $OutDir ("{0}-{1}.dump" -f $Db, (Get-Date -Format "yyyyMMdd-HHmmss"))
function Q($db, $sql) { (& "$PgBin\psql.exe" -h $HostName -p $Port -U $User -d $db -At -c $sql) -join "`n" }

$checkSql = @"
select string_agg(s.table_schema||'.'||s.table_name||'='||(xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I.%I', s.table_schema, s.table_name), false, true, '')))[1]::text, ',' order by s.table_schema, s.table_name)
  from information_schema.tables s where s.table_schema in ('platform','finance','procurement','inventory','sales') and s.table_type='BASE TABLE'
union all select 'tb='||coalesce(sum(debit),0)||'/'||coalesce(sum(credit),0) from finance.account_balances
union all select 'stock='||coalesce(sum(value),0) from inventory.stock_balances
union all select 'journal_md5='||md5(string_agg(e.number||l.line_no||l.account_id||l.debit||l.credit, ',' order by e.number, l.line_no)) from finance.journal_lines l join finance.journal_entries e on e.id=l.entry_id
"@

$report = @()
$report += "Backup/restore validation  $(Get-Date -Format s)"
$report += "source db: $Db   dump: $Dump"

& "$PgBin\pg_dump.exe" -h $HostName -p $Port -U $User -Fc -f $Dump $Db
$size = (Get-Item $Dump).Length
$report += "pg_dump ok, $size bytes"

Q postgres "drop database if exists $Scratch with (force)" | Out-Null
Q postgres "create database $Scratch" | Out-Null
& "$PgBin\pg_restore.exe" -h $HostName -p $Port -U $User -d $Scratch --no-owner $Dump 2>&1 | Out-Null
# roles (erp_readonly) may be missing in a scratch cluster; GRANT errors are tolerated, data errors are not
$src = Q $Db $checkSql; $dst = Q $Scratch $checkSql
$same = ($src -eq $dst)
$report += "source  fingerprint: " + ($src -replace "`n", " | ").Substring(0, [Math]::Min(300, ($src -replace "`n", " | ").Length)) + " ..."
$report += "restore fingerprint: " + ($dst -replace "`n", " | ").Substring(0, [Math]::Min(300, ($dst -replace "`n", " | ").Length)) + " ..."
$report += "RESULT identical-after-restore: $same"

# integrity-failure check: a truncated dump must be rejected, not silently half-restored
$Bad = "$Dump.corrupt"
$bytes = [System.IO.File]::ReadAllBytes($Dump); [System.IO.File]::WriteAllBytes($Bad, $bytes[0..($bytes.Length - 200)])
Q postgres "drop database if exists ${Scratch}_bad with (force)" | Out-Null; Q postgres "create database ${Scratch}_bad" | Out-Null
$prev = $ErrorActionPreference; $ErrorActionPreference = "Continue"
& "$PgBin\pg_restore.exe" -h $HostName -p $Port -U $User -d "${Scratch}_bad" --no-owner --exit-on-error $Bad 2>$null | Out-Null
$badExit = $LASTEXITCODE; $ErrorActionPreference = $prev
$report += "RESULT corrupted-dump-rejected: $($badExit -ne 0) (pg_restore exit code $badExit)"

Q postgres "drop database if exists $Scratch with (force)" | Out-Null
Q postgres "drop database if exists ${Scratch}_bad with (force)" | Out-Null
Remove-Item $Bad -Force
$report | Tee-Object -FilePath "evidence\assessment-14-deployment\backup-restore-validation.txt"
if (-not $same -or $badExit -eq 0) { exit 1 }
