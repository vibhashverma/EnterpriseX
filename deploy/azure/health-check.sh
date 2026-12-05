#!/usr/bin/env bash
# Runs ON the VM from cron. Appends one line: container health plus the API's operational gauges (stuck workflows, dead jobs, outbox lag).
set -uo pipefail
cd /opt/enterprisex
bad=$(docker compose ps -a --format '{{.Service}} {{.State}} {{.Health}}' | grep -v '^migrate ' | grep -Ev ' running (healthy)?$' || true)
gauges=$(docker compose exec -T api sh -c 'wget -qO- --header="x-service-token: $SERVICE_TOKEN" http://127.0.0.1:4100/metrics' 2>/dev/null | grep -v '^#' | tr '\n' ' ')
status=OK; [ -n "$bad" ] && status="UNHEALTHY: $(echo "$bad" | tr '\n' ';')"; [ -z "$gauges" ] && status="$status METRICS-UNAVAILABLE"
echo "$(date -Is) $status $gauges"
