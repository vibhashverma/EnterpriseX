import os

import pytest
from fastapi.testclient import TestClient

from app.main import app

os.environ["SERVICE_TOKEN"] = "test-token"
H = {"X-Service-Token": "test-token"}
c = TestClient(app, raise_server_exceptions=False)


def test_health_open_and_ready():
    assert c.get("/health").json() == {"status": "ok"}
    assert c.get("/ready").status_code == 200


@pytest.mark.parametrize("hdr", [{}, {"X-Service-Token": "wrong"}])
def test_service_auth_required(hdr):
    r = c.post("/v1/tax/calculate", json={"lines": [{"qty": "1", "unit_price": "1"}]}, headers=hdr)
    assert r.status_code == 401 and r.json()["error"]["code"] == "UNAUTHENTICATED"


def test_tax_ok_and_rejects_floats():
    ok = c.post("/v1/tax/calculate", headers=H, json={"lines": [{"qty": "3", "unit_price": "3.3333"}], "default_rate": "10"})
    assert ok.status_code == 200 and ok.json()["totals"]["gross"] == "10.9999"
    bad = c.post("/v1/tax/calculate", headers=H, json={"lines": [{"qty": 1.5, "unit_price": "1"}]})
    assert bad.status_code == 422 and "floating point" in str(bad.json()["error"]["details"])
    assert c.post("/v1/tax/calculate", headers=H, json={"lines": []}).status_code == 422
    assert c.post("/v1/tax/calculate", headers=H, json={"lines": [{"qty": "1", "unit_price": "1", "rate": "500"}]}).status_code == 422


def test_error_envelope_has_request_id_and_no_internals():
    r = c.post("/v1/tax/calculate", headers={**H, "x-request-id": "rid-123"}, json={"nope": 1})
    assert r.status_code == 422 and r.json()["error"]["requestId"] == "rid-123" and r.headers["x-request-id"] == "rid-123"
    assert "Traceback" not in r.text


def test_journal_validate_endpoint():
    body = {"date": "2026-11-10", "lines": [{"account": "1000", "debit": "10"}, {"account": "4000", "credit": "9"}],
            "accounts": {"1000": {"type": "asset"}, "4000": {"type": "revenue"}},
            "periods": [{"start": "2026-11-01", "end": "2026-11-30", "status": "open"}]}
    r = c.post("/v1/journal/validate", headers=H, json=body).json()
    assert r["valid"] is False and r["issues"][0]["code"] == "UNBALANCED"
    body["lines"][1]["credit"] = "10"
    assert c.post("/v1/journal/validate", headers=H, json=body).json()["valid"] is True


REPORT = {"accounts": {"1000": {"name": "Bank", "type": "asset"}, "4000": {"name": "Rev", "type": "revenue"}},
          "lines": [{"account": "1000", "date": "2026-11-10", "debit": "5", "branch": "HQ"}, {"account": "4000", "date": "2026-11-10", "credit": "5", "branch": "HQ"}],
          "as_of": "2026-11-30", "date_from": "2026-11-01", "date_to": "2026-11-30"}


def test_reports_deterministic_and_scoped():
    a = c.post("/v1/reports/trial-balance", headers=H, json=REPORT).json()
    b = c.post("/v1/reports/trial-balance", headers=H, json=REPORT).json()
    assert a["checksum"] == b["checksum"] and a["balanced"] is True
    scoped = c.post("/v1/reports/trial-balance", headers=H, json={**REPORT, "branch_ids": ["WEST"]}).json()
    assert scoped["rows"] == []
    assert c.post("/v1/reports/profit-loss", headers=H, json=REPORT).json()["net_income"] == "5.0000"
    assert c.post("/v1/reports/balance-sheet", headers=H, json=REPORT).json()["balanced"] is True
    assert c.post("/v1/reports/profit-loss", headers=H, json={**REPORT, "date_from": None}).status_code == 422
    assert c.post("/v1/reports/trial-balance", headers=H, json={**REPORT, "lines": [{"account": "9", "date": "2026-11-01", "debit": "1"}]}).status_code == 422


def test_export_and_bank_import():
    e = c.post("/v1/export/journal", headers=H, json={"entries": [{"number": "JE-1", "date": "2026-11-01", "lines": [{"account": "1000", "debit": "1"}, {"account": "4000", "credit": "1"}]}]})
    assert e.status_code == 200 and e.text.startswith("entry_number,date")
    r = c.post("/v1/import/bank-csv", headers=H, json={"text": "date,amount,reference\n2026-11-01,5,A\nbad,5,B\n"}).json()
    assert r["accepted"] == 1 and r["rejected"] == 1


def test_reconcile_endpoints():
    r = c.post("/v1/reconcile/bank", headers=H, json={"bank": [{"id": "b", "date": "2026-11-01", "amount": "-5", "reference": "R"}],
                                                      "payments": [{"id": "p", "date": "2026-11-01", "amount": "5", "reference": "R"}]}).json()
    assert r["matches"][0]["rule"] == "reference+amount"
    assert c.post("/v1/reconcile/subledger", headers=H, json={"subledger_total": "1", "gl_balance": "1"}).json()["reconciled"] is True
    assert c.post("/v1/reconcile/subledger", headers=H, json={"subledger_total": 1.5, "gl_balance": "1"}).status_code == 422
