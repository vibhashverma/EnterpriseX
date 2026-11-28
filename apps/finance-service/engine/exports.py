"""Accounting exports (journal CSV/JSON) and validated bank-statement import with row-level errors."""
from __future__ import annotations

import csv
import io
import json
from datetime import date

from .money import D, MoneyError, fmt

JOURNAL_COLUMNS = ["entry_number", "date", "account", "debit", "credit", "description"]


def journal_csv(entries: list[dict]) -> str:
    """Deterministic: sorted by (date, number), LF endings, 4-dp decimals."""
    out = io.StringIO()
    w = csv.writer(out, lineterminator="\n")
    w.writerow(JOURNAL_COLUMNS)
    for e in sorted(entries, key=lambda e: (e["date"], e["number"])):
        for ln in e["lines"]:
            w.writerow([e["number"], e["date"], ln["account"], fmt(D(ln.get("debit", "0"))), fmt(D(ln.get("credit", "0"))), e.get("description", "")])
    return out.getvalue()


def journal_json(entries: list[dict]) -> str:
    norm = [{"number": e["number"], "date": e["date"], "description": e.get("description", ""),
             "lines": [{"account": ln["account"], "debit": fmt(D(ln.get("debit", "0"))), "credit": fmt(D(ln.get("credit", "0")))} for ln in e["lines"]]}
            for e in sorted(entries, key=lambda e: (e["date"], e["number"]))]
    return json.dumps(norm, sort_keys=True, indent=2)


def parse_bank_csv(text: str, max_rows: int = 10000) -> dict:
    """Header: date,amount,reference. Returns {rows, errors:[{row, field, message}]}. A bad row never aborts the batch."""
    rows, errors = [], []
    rd = csv.DictReader(io.StringIO(text))
    if rd.fieldnames is None or {"date", "amount", "reference"} - set(rd.fieldnames):
        return {"rows": [], "errors": [{"row": 0, "field": "header", "message": "expected header: date,amount,reference"}]}
    seen = set()
    for i, r in enumerate(rd, start=2):
        if i - 1 > max_rows:
            errors.append({"row": i, "field": "file", "message": f"more than {max_rows} rows"})
            break
        try:
            date.fromisoformat((r["date"] or "").strip())
        except ValueError:
            errors.append({"row": i, "field": "date", "message": "must be yyyy-mm-dd"})
            continue
        try:
            amt = D(r["amount"])
        except MoneyError as e:
            errors.append({"row": i, "field": "amount", "message": str(e)})
            continue
        if not (r["reference"] or "").strip():
            errors.append({"row": i, "field": "reference", "message": "required"})
            continue
        key = (r["date"].strip(), fmt(amt), r["reference"].strip())
        if key in seen:
            errors.append({"row": i, "field": "row", "message": "duplicate of an earlier row"})
            continue
        seen.add(key)
        rows.append({"date": key[0], "amount": key[1], "reference": key[2]})
    return {"rows": rows, "errors": errors}
