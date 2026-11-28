"""Deterministic report generation: identical input => identical output and checksum."""
from __future__ import annotations

import hashlib
import json
from collections import defaultdict
from decimal import Decimal

from .money import ZERO, D, fmt


def checksum(payload: dict) -> str:
    return hashlib.sha256(json.dumps(payload, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def _totals(accounts: dict[str, dict], lines: list[dict], date_from: str | None, date_to: str | None, branch_ids: set[str] | None):
    t: dict[str, list[Decimal]] = defaultdict(lambda: [ZERO, ZERO])
    for ln in lines:
        if date_from and ln["date"] < date_from:
            continue
        if date_to and ln["date"] > date_to:
            continue
        if branch_ids is not None and ln.get("branch") not in branch_ids:
            continue
        if ln["account"] not in accounts:
            raise ValueError(f"unknown account {ln['account']}")
        t[ln["account"]][0] += D(ln.get("debit", "0"))
        t[ln["account"]][1] += D(ln.get("credit", "0"))
    return t


def _seal(name: str, body: dict) -> dict:
    body["report"] = name
    body["checksum"] = checksum(body)
    return body


def trial_balance(accounts, lines, as_of=None, branch_ids=None) -> dict:
    t = _totals(accounts, lines, None, as_of, branch_ids)
    rows, td, tc = [], ZERO, ZERO
    for code in sorted(t):
        d, c = t[code]
        td += d
        tc += c
        rows.append({"account": code, "name": accounts[code]["name"], "type": accounts[code]["type"],
                     "debit": fmt(d), "credit": fmt(c), "balance": fmt(d - c)})
    return _seal("trial_balance", {"as_of": as_of, "rows": rows, "total_debit": fmt(td), "total_credit": fmt(tc), "balanced": td == tc})


def profit_and_loss(accounts, lines, date_from: str, date_to: str, branch_ids=None) -> dict:
    t = _totals(accounts, lines, date_from, date_to, branch_ids)
    rev, exp, rr, er = ZERO, ZERO, [], []
    for code in sorted(t):
        d, c = t[code]
        ty = accounts[code]["type"]
        if ty == "revenue":
            rev += c - d
            rr.append({"account": code, "name": accounts[code]["name"], "amount": fmt(c - d)})
        elif ty == "expense":
            exp += d - c
            er.append({"account": code, "name": accounts[code]["name"], "amount": fmt(d - c)})
    return _seal("profit_and_loss", {"from": date_from, "to": date_to, "revenue": rr, "expenses": er,
                                      "total_revenue": fmt(rev), "total_expenses": fmt(exp), "net_income": fmt(rev - exp)})


def balance_sheet(accounts, lines, as_of: str, branch_ids=None) -> dict:
    t = _totals(accounts, lines, None, as_of, branch_ids)
    sec = {"asset": [], "liability": [], "equity": []}
    tot = {"asset": ZERO, "liability": ZERO, "equity": ZERO}
    earn = ZERO
    for code in sorted(t):
        d, c = t[code]
        ty = accounts[code]["type"]
        if ty == "asset":
            amt = d - c
        elif ty in ("liability", "equity"):
            amt = c - d
        elif ty == "revenue":
            earn += c - d
            continue
        else:
            earn -= d - c
            continue
        sec[ty].append({"account": code, "name": accounts[code]["name"], "amount": fmt(amt)})
        tot[ty] += amt
    liab_eq = tot["liability"] + tot["equity"] + earn
    return _seal("balance_sheet", {"as_of": as_of, "assets": sec["asset"], "liabilities": sec["liability"], "equity": sec["equity"],
                                    "current_earnings": fmt(earn), "total_assets": fmt(tot["asset"]),
                                    "total_liabilities_and_equity": fmt(liab_eq), "balanced": tot["asset"] == liab_eq})
