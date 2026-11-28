"""Reconciliation: bank statement lines <-> payments, and subledger <-> GL control account."""
from __future__ import annotations

from datetime import date

from .money import D, fmt


def reconcile_bank(bank: list[dict], payments: list[dict], date_window_days: int = 5) -> dict:
    """Deterministic 1:1 matching.
    Pass 1: same reference and amount. Pass 2: same amount with exactly one candidate inside the date window.
    More than one candidate => reported as 'ambiguous' and never guessed."""
    pays = sorted(payments, key=lambda p: (p["date"], p["id"]))
    lines = sorted(bank, key=lambda b: (b["date"], b["id"]))
    used_p: set[str] = set()
    used_b: set[str] = set()
    matches = []

    def amt(x):
        return abs(D(x["amount"]))

    for b in lines:
        for p in pays:
            if p["id"] in used_p:
                continue
            if b.get("reference") and b["reference"] == p.get("reference") and amt(b) == amt(p):
                matches.append({"bank_id": b["id"], "payment_id": p["id"], "rule": "reference+amount"})
                used_p.add(p["id"])
                used_b.add(b["id"])
                break
    ambiguous = []
    for b in lines:
        if b["id"] in used_b:
            continue
        cands = [p for p in pays if p["id"] not in used_p and amt(p) == amt(b)
                 and abs((date.fromisoformat(p["date"]) - date.fromisoformat(b["date"])).days) <= date_window_days]
        if len(cands) == 1:
            matches.append({"bank_id": b["id"], "payment_id": cands[0]["id"], "rule": "amount+date"})
            used_p.add(cands[0]["id"])
            used_b.add(b["id"])
        elif len(cands) > 1:
            ambiguous.append({"bank_id": b["id"], "candidates": [c["id"] for c in cands]})
    amb_ids = {a["bank_id"] for a in ambiguous}
    return {
        "matches": matches,
        "ambiguous": ambiguous,
        "unmatched_bank": [b["id"] for b in lines if b["id"] not in used_b and b["id"] not in amb_ids],
        "unmatched_payments": [p["id"] for p in pays if p["id"] not in used_p],
    }


def reconcile_subledger(subledger_total, gl_balance, tolerance="0") -> dict:
    diff = D(subledger_total) - D(gl_balance)
    return {"subledger": fmt(D(subledger_total)), "gl": fmt(D(gl_balance)), "difference": fmt(diff),
            "reconciled": abs(diff) <= D(tolerance)}
