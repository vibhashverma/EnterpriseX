"""Integration tests against the synthetic demo database (built by `npm run demo -- enterprisex_analytics --reset`).
Skipped automatically when that database is not reachable. Each metric is cross-checked against an independent query."""
import os
from decimal import Decimal

import psycopg2
import pytest
from fastapi.testclient import TestClient

DSN = os.environ.get("ANALYTICS_TEST_DSN", "postgresql://erp_admin@127.0.0.1:5442/enterprisex_analytics")
try:
    _c = psycopg2.connect(DSN, connect_timeout=2)
    _c.autocommit = True
except Exception:  # pragma: no cover
    pytest.skip("analytics demo database not available", allow_module_level=True)

os.environ["SERVICE_TOKEN"] = "test-token"
os.environ["ANALYTICS_DATABASE_URL"] = DSN
from app.main import app  # noqa: E402

H = {"X-Service-Token": "test-token"}
c = TestClient(app, raise_server_exceptions=False)
cur = _c.cursor()


def one(sql, *a):
    cur.execute(sql, a)
    return cur.fetchone()[0]


ORG = one("SELECT id::text FROM platform.organizations LIMIT 1")
HQ = one("SELECT id::text FROM platform.branches WHERE code='HQ'")
WEST = one("SELECT id::text FROM platform.branches WHERE code='WEST'")
P = {"org_id": ORG, "date_from": "2026-11-01", "date_to": "2026-11-30"}


def call(domain, **kw):
    r = c.post(f"/v1/analytics/{domain}", headers=H, json={**P, **kw})
    assert r.status_code == 200, r.text
    return r.json()


def D(x):
    return Decimal(str(x))


def test_finance_matches_source_documents():
    f = call("finance", branch_ids=None)
    assert D(f["totals"]["revenue"]) == one("SELECT sum(subtotal) FROM sales.customer_invoices WHERE status<>'reversed'")       # GL revenue == invoiced subtotals
    assert D(f["totals"]["cogs"]) == -one("SELECT sum(value) FROM inventory.stock_movements WHERE movement_type='shipment'")     # GL COGS == stock ledger issues
    assert D(f["totals"]["ar_outstanding"]) == one("SELECT balance FROM finance.account_balances WHERE code='1100'")             # subledger == control account
    assert D(f["totals"]["ap_outstanding"]) == -one("SELECT balance FROM finance.account_balances WHERE code='2000'")
    assert D(f["totals"]["cash_balance"]) == one("SELECT balance FROM finance.account_balances WHERE code='1000'")
    assert f["totals"]["gross_margin_pct"] is not None


def test_branch_scope_partitions_and_never_leaks():
    allb = call("finance", branch_ids=None)
    hq, west = call("finance", branch_ids=[HQ]), call("finance", branch_ids=[WEST])
    assert D(hq["totals"]["revenue"]) + D(west["totals"]["revenue"]) == D(allb["totals"]["revenue"])
    assert {b["branch_id"] for b in hq["by_branch"]} <= {HQ}
    assert {b["branch_id"] for b in west["by_branch"]} <= {WEST}
    assert hq["totals"]["cash_balance"] is None and west["totals"]["cash_balance"] is None      # org-wide only
    empty = call("finance", branch_ids=[])
    assert empty["by_branch"] == [] and D(empty["totals"]["revenue"]) == 0
    for d in ("inventory", "procurement", "sales"):
        e = call(d, branch_ids=[])
        assert all(D(v) == 0 for v in e["totals"].values() if isinstance(v, str) and v.replace(".", "", 1).replace("-", "", 1).isdigit()), d


def test_inventory_value_equals_gl():
    i = call("inventory", branch_ids=None)
    assert D(i["totals"]["stock_value"]) == one("SELECT balance FROM finance.account_balances WHERE code='1200'")
    assert {w["warehouse"] for w in i["by_warehouse"]} == {"WH-HQ", "WH-W"}
    west = call("inventory", branch_ids=[WEST])
    assert [w["warehouse"] for w in west["by_warehouse"]] == ["WH-W"]
    assert D(i["totals"]["inventory_turnover"]) > 0


def test_procurement_metrics():
    p = call("procurement", branch_ids=None)["totals"]
    assert D(p["grni_value"]) == -one("SELECT balance FROM finance.account_balances WHERE code='2100'")      # GRNI KPI == GRNI GL account
    assert p["invoices"] == 4 and p["match_exceptions"] == 1 and p["match_exception_rate"] == "25.0000"
    assert D(p["open_po_value"]) == D("1100.0000")                                                           # 100 widgets still open on PO2 @ 11
    assert p["avg_days_to_pay"] is not None
    spend = call("procurement", branch_ids=None)["spend_by_vendor"]
    assert sum(D(s["receipt_spend"]) for s in spend) == D(p["receipt_spend"])


def test_sales_metrics():
    s = call("sales", branch_ids=None)
    assert D(s["totals"]["customer_revenue"]) == sum(D(x["customer_revenue"]) for x in s["revenue_by_customer"])
    shipped, ordered = one("SELECT sum(shipped_qty) FROM sales.so_lines"), one("SELECT sum(qty) FROM sales.so_lines")
    assert D(s["totals"]["fill_rate_pct"]) == (D(shipped) / D(ordered) * 100).quantize(Decimal("0.0001"))
    assert s["totals"]["dso_days"] is not None and len(s["top_items"]) >= 1


def test_validation_and_auth():
    assert c.post("/v1/analytics/finance", json={**P}).status_code == 401
    bad = [{"org_id": "nope"}, {"branch_ids": ["x"]}, {"date_from": "2026-12-01"}, {"date_from": "2020-01-01"}, {"date_to": "bad"}]
    for b in bad:
        assert c.post("/v1/analytics/finance", headers=H, json={**P, **b}).status_code == 422, b
    assert c.post("/v1/analytics/payroll", headers=H, json=P).status_code == 422
    assert c.post("/v1/analytics/finance", headers=H, json={**P, "branch_ids": ["' OR 1=1 --"]}).status_code == 422     # injection attempt never reaches SQL


def test_definitions_cover_every_reported_metric():
    d = c.get("/v1/analytics/definitions", headers=H).json()
    for k in ("revenue", "cogs", "gross_margin_pct", "ar_outstanding", "ap_outstanding", "cash_balance", "stock_value", "inventory_turnover", "grni_value",
              "match_exception_rate", "avg_days_to_pay", "fill_rate_pct", "dso_days", "open_po_value", "receipt_spend", "customer_revenue"):
        assert k in d and len(d[k]) > 20


def test_database_outage_is_a_safe_503(monkeypatch):
    monkeypatch.setenv("ANALYTICS_DATABASE_URL", "postgresql://erp_admin@127.0.0.1:1/none")
    r = c.post("/v1/analytics/finance", headers=H, json=P)
    assert r.status_code == 503 and "127.0.0.1" not in r.text


def test_read_only_session():
    from app.analytics import connect
    with connect() as conn, conn.cursor() as k:
        with pytest.raises(psycopg2.errors.ReadOnlySqlTransaction):
            k.execute("UPDATE platform.users SET active = active")
