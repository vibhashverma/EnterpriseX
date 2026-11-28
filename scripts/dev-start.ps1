# Local development WITHOUT Docker (Windows / PowerShell). Starts: private PostgreSQL (5442), finance-service (8311), API (4310), worker.
# Refuses to start on a port conflict instead of touching other projects' services. Usage: powershell -File scripts\dev-start.ps1
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$pgBin = "C:\Program Files\PostgreSQL\18\bin"
$ports = @{ postgres = 5442; finance = 8311; api = 4310 }

function PortBusy([int]$p) { [bool](Get-NetTCPConnection -State Listen -LocalPort $p -ErrorAction SilentlyContinue) }
$pgRunning = PortBusy $ports.postgres
foreach ($k in @("finance", "api")) { if (PortBusy $ports[$k]) { throw "Port $($ports[$k]) ($k) is already in use. Stop that process or change the port; nothing was started." } }

# 1. PostgreSQL (own data directory inside the repo, trust auth on 127.0.0.1 only)
if (-not $pgRunning) {
  if (-not (Test-Path "$root\.pgdata\PG_VERSION")) { & "$pgBin\initdb.exe" -D "$root\.pgdata" -U erp_admin -A trust -E UTF8 --locale=C | Out-Null }
  Start-Process -FilePath "$pgBin\pg_ctl.exe" -ArgumentList @("-D", "$root\.pgdata", "-o", "-p $($ports.postgres) -c listen_addresses=127.0.0.1", "-l", "$root\.pgdata\server.log", "start") -WindowStyle Hidden
  Start-Sleep 4
}
& "$pgBin\psql.exe" -h 127.0.0.1 -p $ports.postgres -U erp_admin -d postgres -tc "select 1 from pg_database where datname='enterprisex'" | Out-String | ForEach-Object { if ($_ -notmatch "1") { & "$pgBin\psql.exe" -h 127.0.0.1 -p $ports.postgres -U erp_admin -d postgres -c "create database enterprisex" } }

# 2. Migrations + demo data (idempotent: skips seeding if already seeded)
Push-Location "$root\apps\api"; npm run migrate; npm run demo -- enterprisex; Pop-Location

# 3. Services (each in its own window so logs stay readable)
$env:DATABASE_URL = "postgres://erp_admin@127.0.0.1:5442/enterprisex"
Start-Process powershell -ArgumentList "-NoExit", "-Command", "cd '$root\apps\finance-service'; `$env:SERVICE_TOKEN='change-me-service-to-service-token'; `$env:ANALYTICS_DATABASE_URL='postgresql://erp_admin@127.0.0.1:5442/enterprisex'; python -m uvicorn app.main:app --host 127.0.0.1 --port 8311"
Start-Process powershell -ArgumentList "-NoExit", "-Command", "cd '$root\apps\api'; `$env:DATABASE_URL='$($env:DATABASE_URL)'; npm run dev"
Start-Process powershell -ArgumentList "-NoExit", "-Command", "cd '$root\apps\api'; `$env:DATABASE_URL='$($env:DATABASE_URL)'; npm run worker"

# 4. Health probes use 127.0.0.1 (localhost can resolve to IPv6 on Windows and miss an IPv4-only listener)
Start-Sleep 6
foreach ($u in @("http://127.0.0.1:8311/health", "http://127.0.0.1:4310/health", "http://127.0.0.1:4310/ready")) { "{0} -> {1}" -f $u, (Invoke-RestMethod $u | ConvertTo-Json -Compress) }
