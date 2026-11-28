"""Prints EXPLAIN (ANALYZE, BUFFERS) for every analytics query against the demo database.
Run: python explain.py > ../../evidence/assessment-06-reporting/explain-analyze.txt"""
import os
import re

import psycopg2.extras

from app import analytics

os.environ.setdefault("ANALYTICS_DATABASE_URL", "postgresql://erp_admin@127.0.0.1:5442/enterprisex_analytics")
_orig = analytics._rows
current = {"domain": ""}


def explaining(cur, sql, params):
    cur.execute("EXPLAIN (ANALYZE, BUFFERS, COSTS OFF, TIMING ON) " + sql, params)
    plan = [r["QUERY PLAN"] for r in cur.fetchall()]
    first = re.sub(r"\s+", " ", sql.strip())[:110]
    ex = next((l for l in plan if "Execution Time" in l), "")
    scans = sorted({m for l in plan for m in re.findall(r"(Seq Scan|Index Scan|Index Only Scan|Bitmap Heap Scan)", l)})
    print(f"\n=== [{current['domain']}] {first}...\n    {ex.strip()} | scans: {', '.join(scans) or 'n/a'}")
    print("\n".join("    " + l for l in plan))
    return _orig(cur, sql, params)   # still return real rows so composite metrics keep working


if __name__ == "__main__":
    org = None
    with analytics.connect() as conn, conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
        cur.execute("SELECT id::text FROM platform.organizations LIMIT 1")
        org = cur.fetchone()["id"]
        analytics._rows = explaining
        for d in ("finance", "inventory", "procurement", "sales"):
            current["domain"] = d
            analytics.DOMAINS[d](cur, org, None, "2026-11-01", "2026-11-30")
        cur.execute("SELECT count(*) AS n FROM finance.journal_lines")
        print(f"\n# dataset size: {cur.fetchone()['n']} journal lines (demo scale; planners choose sequential scans on tiny tables)")
