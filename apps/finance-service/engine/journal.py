"""Journal validation: balanced, valid accounts, open period, account-type rules."""
from __future__ import annotations

from dataclasses import dataclass
from datetime import date

from .money import ZERO, D, fmt


@dataclass(frozen=True)
class Issue:
    code: str
    message: str
    line: int | None = None

    def as_dict(self):
        return {"code": self.code, "message": self.message, "line": self.line}


def validate_journal(entry: dict, accounts: dict[str, dict], periods: list[dict]) -> list[Issue]:
    """entry: {date, source, lines:[{account, debit, credit}]}.
    accounts: code -> {type, postable, active, control}. periods: [{start, end, status, name}].
    Returns all issues (empty list == valid). Business problems never raise."""
    issues: list[Issue] = []
    lines = entry.get("lines", [])
    if len(lines) < 2:
        issues.append(Issue("TOO_FEW_LINES", "a journal needs at least two lines"))
    deb = cred = ZERO
    for i, ln in enumerate(lines, 1):
        d, c = D(ln.get("debit", "0")), D(ln.get("credit", "0"))
        if d < 0 or c < 0:
            issues.append(Issue("NEGATIVE_AMOUNT", "amounts must not be negative", i))
        if (d > 0) == (c > 0):
            issues.append(Issue("LINE_SHAPE", "a line must have exactly one of debit or credit greater than zero", i))
        deb += d
        cred += c
        acct = accounts.get(ln.get("account"))
        if acct is None:
            issues.append(Issue("UNKNOWN_ACCOUNT", f"account {ln.get('account')!r} does not exist", i))
            continue
        if not acct.get("active", True):
            issues.append(Issue("INACTIVE_ACCOUNT", f"account {ln['account']} is inactive", i))
        if not acct.get("postable", True):
            issues.append(Issue("HEADER_ACCOUNT", f"account {ln['account']} is a header account", i))
        if entry.get("source", "manual") == "manual" and acct.get("control"):
            issues.append(Issue("CONTROL_ACCOUNT", f"control account {ln['account']} cannot be posted manually; use the subledger document", i))
    if deb != cred:
        issues.append(Issue("UNBALANCED", f"debits {fmt(deb)} != credits {fmt(cred)}"))
    try:
        when = date.fromisoformat(entry.get("date", ""))
    except ValueError:
        issues.append(Issue("BAD_DATE", "date must be ISO yyyy-mm-dd"))
        return issues
    p = next((p for p in periods if date.fromisoformat(p["start"]) <= when <= date.fromisoformat(p["end"])), None)
    if p is None:
        issues.append(Issue("NO_PERIOD", f"no financial period covers {when}"))
    elif p["status"] != "open":
        issues.append(Issue("PERIOD_CLOSED", f"period {p.get('name', '')} is {p['status']}"))
    return issues
