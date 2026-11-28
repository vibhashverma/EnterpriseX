"""EnterpriseX finance-service (FastAPI). Stateless processing: journal validation, tax, reconciliation,
exports, deterministic reports. Owns no data; callers (the Express API) supply it per request."""
from __future__ import annotations

import hmac
import logging
import os
import uuid
from decimal import Decimal
from typing import Annotated, Literal

from fastapi import Depends, FastAPI, Header, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, PlainTextResponse
from pydantic import BaseModel, BeforeValidator, Field, WithJsonSchema

from app import analytics
from engine import exports, journal, reconcile, reports, tax
from engine.money import MoneyError

log = logging.getLogger("finance-service")


def _no_float(v):
    if isinstance(v, (float, bool)):
        raise ValueError("floating point numbers are not allowed; send a decimal string")
    return v


# Contract says "decimal string": JSON floats are rejected at runtime, so the schema must not advertise `number`.
Dec = Annotated[Decimal, BeforeValidator(_no_float), WithJsonSchema({"type": "string", "pattern": r"^-?\d+(\.\d+)?$", "example": "10.5000"})]
ISODate = Annotated[str, Field(pattern=r"^\d{4}-\d{2}-\d{2}$")]

app = FastAPI(title="EnterpriseX Finance Service", version="1.0.0")


def service_auth(x_service_token: str | None = Header(default=None)):
    expected = os.environ.get("SERVICE_TOKEN", "change-me-service-to-service-token")
    if not x_service_token or not hmac.compare_digest(x_service_token, expected):
        raise HTTPException(status_code=401, detail="invalid service token")


@app.middleware("http")
async def request_id(request: Request, call_next):
    rid = request.headers.get("x-request-id") or str(uuid.uuid4())
    request.state.rid = rid
    resp = await call_next(request)
    resp.headers["x-request-id"] = rid
    return resp


def _err(request: Request, status: int, code: str, message: str, details=None):
    return JSONResponse(status_code=status, content={"error": {"code": code, "message": message, "details": details, "requestId": getattr(request.state, "rid", None)}})


@app.exception_handler(RequestValidationError)
async def _validation(request: Request, exc: RequestValidationError):
    return _err(request, 422, "VALIDATION", "Invalid input", [{"path": ".".join(map(str, e["loc"])), "message": e["msg"]} for e in exc.errors()])


@app.exception_handler(HTTPException)
async def _http(request: Request, exc: HTTPException):
    return _err(request, exc.status_code, "UNAUTHENTICATED" if exc.status_code == 401 else "ERROR", str(exc.detail))


@app.exception_handler(MoneyError)
async def _money(request: Request, exc: MoneyError):
    return _err(request, 422, "VALIDATION", str(exc))


@app.exception_handler(ValueError)
async def _value(request: Request, exc: ValueError):
    return _err(request, 422, "VALIDATION", str(exc))


@app.exception_handler(Exception)
async def _unhandled(request: Request, exc: Exception):
    log.exception("unhandled", extra={"requestId": getattr(request.state, "rid", None)})   # details stay in logs, never in the response
    return _err(request, 500, "INTERNAL", "Unexpected error")


# ---- health -----------------------------------------------------------------------------------
@app.get("/health")
def health():
    return {"status": "ok"}


@app.get("/ready")
def ready():
    return {"status": "ready"}  # stateless: ready when the process can serve


# ---- schemas ----------------------------------------------------------------------------------
class JLine(BaseModel):
    account: str
    debit: Dec = Decimal("0")
    credit: Dec = Decimal("0")


class AccountRef(BaseModel):
    type: Literal["asset", "liability", "equity", "revenue", "expense"]
    postable: bool = True
    active: bool = True
    control: bool = False


class PeriodRef(BaseModel):
    name: str = ""
    start: ISODate
    end: ISODate
    status: Literal["open", "closed"]


class ValidateReq(BaseModel):
    date: str
    source: str = "manual"
    lines: list[JLine]
    accounts: dict[str, AccountRef]
    periods: list[PeriodRef]


class TaxLine(BaseModel):
    qty: Dec
    unit_price: Dec
    rate: Dec | None = None


class TaxReq(BaseModel):
    lines: list[TaxLine] = Field(min_length=1, max_length=5000)
    default_rate: Dec = Decimal("0")
    inclusive: bool = False
    rounding: Literal["line", "document"] = "line"


class BankLine(BaseModel):
    id: str
    date: ISODate
    amount: Dec
    reference: str = ""


class PayRef(BaseModel):
    id: str
    date: ISODate
    amount: Dec
    reference: str = ""


class BankReq(BaseModel):
    bank: list[BankLine] = Field(max_length=50000)
    payments: list[PayRef] = Field(max_length=50000)
    date_window_days: int = Field(default=5, ge=0, le=60)


class SubReq(BaseModel):
    subledger_total: Dec
    gl_balance: Dec
    tolerance: Dec = Decimal("0")


class AcctInfo(BaseModel):
    name: str
    type: Literal["asset", "liability", "equity", "revenue", "expense"]


class RLine(BaseModel):
    account: str
    date: ISODate
    debit: Dec = Decimal("0")
    credit: Dec = Decimal("0")
    branch: str | None = None


class ReportReq(BaseModel):
    accounts: dict[str, AcctInfo]
    lines: list[RLine] = Field(max_length=500000)
    as_of: ISODate | None = None
    date_from: ISODate | None = None
    date_to: ISODate | None = None
    branch_ids: list[str] | None = None   # caller's authorization scope; None = all


class ExportEntry(BaseModel):
    number: str
    date: ISODate
    description: str = ""
    lines: list[JLine]


class ExportReq(BaseModel):
    entries: list[ExportEntry] = Field(max_length=100000)
    format: Literal["csv", "json"] = "csv"


class BankCsv(BaseModel):
    text: str = Field(max_length=5_000_000)


def _plain(m: BaseModel) -> dict:
    return m.model_dump(mode="python")


# ---- endpoints --------------------------------------------------------------------------------
@app.post("/v1/journal/validate", dependencies=[Depends(service_auth)])
def validate(req: ValidateReq):
    d = _plain(req)
    issues = journal.validate_journal({"date": d["date"], "source": d["source"], "lines": d["lines"]}, d["accounts"], d["periods"])
    return {"valid": not issues, "issues": [i.as_dict() for i in issues]}


@app.post("/v1/tax/calculate", dependencies=[Depends(service_auth)])
def calc_tax(req: TaxReq):
    d = _plain(req)
    lines = [{k: v for k, v in ln.items() if v is not None} for ln in d["lines"]]
    return tax.calculate(lines, default_rate=d["default_rate"], inclusive=d["inclusive"], rounding=d["rounding"])


@app.post("/v1/reconcile/bank", dependencies=[Depends(service_auth)])
def rec_bank(req: BankReq):
    d = _plain(req)
    return reconcile.reconcile_bank(d["bank"], d["payments"], d["date_window_days"])


@app.post("/v1/reconcile/subledger", dependencies=[Depends(service_auth)])
def rec_sub(req: SubReq):
    return reconcile.reconcile_subledger(req.subledger_total, req.gl_balance, req.tolerance)


def _scope(req: ReportReq):
    return set(req.branch_ids) if req.branch_ids is not None else None


@app.post("/v1/reports/trial-balance", dependencies=[Depends(service_auth)])
def r_tb(req: ReportReq):
    d = _plain(req)
    return reports.trial_balance(d["accounts"], d["lines"], req.as_of, _scope(req))


@app.post("/v1/reports/profit-loss", dependencies=[Depends(service_auth)])
def r_pl(req: ReportReq):
    if not (req.date_from and req.date_to):
        raise HTTPException(422, "date_from and date_to are required")
    d = _plain(req)
    return reports.profit_and_loss(d["accounts"], d["lines"], req.date_from, req.date_to, _scope(req))


@app.post("/v1/reports/balance-sheet", dependencies=[Depends(service_auth)])
def r_bs(req: ReportReq):
    if not req.as_of:
        raise HTTPException(422, "as_of is required")
    d = _plain(req)
    return reports.balance_sheet(d["accounts"], d["lines"], req.as_of, _scope(req))


@app.post("/v1/export/journal", dependencies=[Depends(service_auth)])
def export_journal(req: ExportReq):
    d = _plain(req)["entries"]
    if req.format == "csv":
        return PlainTextResponse(exports.journal_csv(d), media_type="text/csv")
    return PlainTextResponse(exports.journal_json(d), media_type="application/json")


@app.post("/v1/import/bank-csv", dependencies=[Depends(service_auth)])
def import_bank(req: BankCsv):
    res = exports.parse_bank_csv(req.text)
    return {"accepted": len(res["rows"]), "rejected": len(res["errors"]), **res}


# ---- analytics (read-only, branch-scoped) -----------------------------------------------------
UUID = r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$"


class AnalyticsReq(BaseModel):
    org_id: Annotated[str, Field(pattern=UUID)]
    branch_ids: list[Annotated[str, Field(pattern=UUID)]] | None = Field(default=None, max_length=500)  # None = org-wide; [] = sees nothing
    date_from: ISODate
    date_to: ISODate


@app.get("/v1/analytics/definitions", dependencies=[Depends(service_auth)])
def metric_definitions():
    return analytics.DEFINITIONS


@app.post("/v1/analytics/{domain}", dependencies=[Depends(service_auth)])
def run_analytics(domain: Literal["finance", "inventory", "procurement", "sales"], req: AnalyticsReq):
    from datetime import date as _d
    if _d.fromisoformat(req.date_from) > _d.fromisoformat(req.date_to):
        raise HTTPException(422, "date_from must not be after date_to")
    if (_d.fromisoformat(req.date_to) - _d.fromisoformat(req.date_from)).days > 800:
        raise HTTPException(422, "period must not exceed 800 days")
    try:
        return analytics.run(domain, req.org_id, req.branch_ids, req.date_from, req.date_to)
    except analytics.psycopg2.OperationalError:
        raise HTTPException(503, "analytics database unavailable")
