"""Contract between the Express API (consumer) and the FastAPI service (provider).
The Express client sends exactly these paths/fields; if the provider's schema drifts, this test fails."""
from app.main import app

SPEC = app.openapi()
EXPECTED = {
    "/v1/journal/validate": {"date", "lines", "accounts", "periods"},
    "/v1/tax/calculate": {"lines"},
    "/v1/reconcile/bank": {"bank", "payments"},
    "/v1/reconcile/subledger": {"subledger_total", "gl_balance"},
    "/v1/reports/trial-balance": {"accounts", "lines"},
    "/v1/reports/profit-loss": {"accounts", "lines"},
    "/v1/reports/balance-sheet": {"accounts", "lines"},
    "/v1/export/journal": {"entries"},
    "/v1/import/bank-csv": {"text"},
    "/v1/analytics/{domain}": {"org_id", "date_from", "date_to"},
}


def _body_schema(path):
    ref = SPEC["paths"][path]["post"]["requestBody"]["content"]["application/json"]["schema"]["$ref"]
    return SPEC["components"]["schemas"][ref.split("/")[-1]]


def test_every_consumer_endpoint_exists_and_accepts_the_fields_it_sends():
    for path, fields in EXPECTED.items():
        props = set(_body_schema(path)["properties"])
        assert fields <= props, f"{path} lacks {fields - props}"


def test_money_fields_are_not_declared_as_floats():
    text = str(SPEC)
    assert "'type': 'number'" not in text, "a money field is exposed as a float in the contract"


def test_all_business_endpoints_require_the_service_token():
    secured = [p for p in SPEC["paths"] if p.startswith("/v1")]
    assert len(secured) >= 10
    for p in secured:
        for op in SPEC["paths"][p].values():
            names = [prm["name"] for prm in op.get("parameters", [])]
            assert "x-service-token" in names, p
