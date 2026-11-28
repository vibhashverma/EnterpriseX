"""Consolidated business analytics (read-only). Every query is a single aggregated statement (no N+1)
and is restricted to the caller's branch scope, which the Express API passes with each request."""
from __future__ import annotations

import os
from contextlib import contextmanager
from datetime import date
from decimal import Decimal

import psycopg2
import psycopg2.extras

from engine.money import ZERO, fmt

DEFINITIONS = {
    "revenue": "Sum of (credit - debit) on revenue accounts, posted journals dated in [date_from, date_to].",
    "cogs": "Sum of (debit - credit) on the COGS account (system_key=cogs) for the same journals.",
    "gross_margin_pct": "(revenue - cogs) / revenue * 100; null when revenue is 0.",
    "ar_outstanding": "Sum of (total - amount_paid) of customer invoices in status posted/partially_paid dated <= date_to. Uses the current paid amount, not a historical snapshot.",
    "ap_outstanding": "Same as ar_outstanding for vendor invoices.",
    "cash_balance": "Net debit balance of the bank account up to date_to. Bank lines carry no branch, so it is only reported to callers with org-wide scope.",
    "stock_value": "Sum of stock_balances.value (weighted-average cost) per warehouse/branch, as of now.",
    "inventory_turnover": "cogs / stock_value for the period (null when stock_value is 0). Not annualised.",
    "reserved_qty": "Sum of active reservations per warehouse.",
    "receipt_spend": "Sum of receipt line qty * unit_cost for posted receipts dated in the period, by vendor.",
    "open_po_value": "Sum of (qty - received_qty) * unit_price over lines of approved/partially_received POs.",
    "grni_value": "Sum of (received_qty - invoiced_qty) * unit_price over PO lines: goods received, not yet invoiced.",
    "match_exception_rate": "match_exception invoices / all non-reversed vendor invoices dated in the period.",
    "avg_days_to_pay": "Average of (payment_date - invoice_date) over payment allocations in the period.",
    "customer_revenue": "Sum of customer invoice subtotals dated in the period, by customer.",
    "fill_rate_pct": "Sum shipped_qty / sum ordered qty over confirmed, shipped or invoiced sales orders (excludes draft/cancelled).",
    "dso_days": "ar_outstanding / customer invoice subtotal in period * days in period; null when no invoicing.",
}


@contextmanager
def connect():
    dsn = os.environ.get("ANALYTICS_DATABASE_URL") or os.environ.get("DATABASE_URL")
    if not dsn:
        raise RuntimeError("ANALYTICS_DATABASE_URL is not configured")
    conn = psycopg2.connect(dsn, connect_timeout=5, options="-c statement_timeout=10000 -c default_transaction_read_only=on")
    try:
        yield conn
    finally:
        conn.close()


def _rows(cur, sql: str, params: dict):
    cur.execute(sql, params)
    out = []
    for r in cur.fetchall():
        out.append({k: (str(v) if isinstance(v, Decimal) else (v.isoformat() if isinstance(v, date) else (str(v) if v is not None and k.endswith("_id") else v))) for k, v in r.items()})
    return out


def _p(org: str, branch_ids: list[str] | None, d_from: str, d_to: str):
    return {"org": org, "all": branch_ids is None, "b": branch_ids or [], "f": d_from, "t": d_to}


SCOPE = "(%(all)s OR {col} = ANY(%(b)s::uuid[]))"


def _scope(col: str) -> str:
    return SCOPE.format(col=col)


def finance(cur, org, branch_ids, d_from, d_to):
    p = _p(org, branch_ids, d_from, d_to)
    pl = _rows(cur, f"""
        SELECT coalesce(l.branch_id::text,'unassigned') AS branch_id,
               sum(CASE WHEN a.type='revenue' THEN l.credit - l.debit ELSE 0 END) AS revenue,
               sum(CASE WHEN a.system_key='cogs' THEN l.debit - l.credit ELSE 0 END) AS cogs
          FROM finance.journal_lines l
          JOIN finance.journal_entries e ON e.id = l.entry_id AND e.status='posted' AND e.entry_date BETWEEN %(f)s AND %(t)s
          JOIN finance.accounts a ON a.id = l.account_id AND a.org_id = %(org)s
         WHERE {_scope('l.branch_id')} GROUP BY 1 ORDER BY 1""", p)
    ar = _rows(cur, f"""SELECT so.branch_id AS branch_id, sum(i.total - i.amount_paid) AS ar FROM sales.customer_invoices i
        JOIN sales.sales_orders so ON so.id = i.so_id WHERE i.org_id=%(org)s AND i.status IN ('posted','partially_paid') AND i.invoice_date <= %(t)s
        AND {_scope('so.branch_id')} GROUP BY 1""", p)
    ap = _rows(cur, f"""SELECT po.branch_id AS branch_id, sum(i.total - i.amount_paid) AS ap FROM procurement.vendor_invoices i
        JOIN procurement.purchase_orders po ON po.id = i.po_id WHERE i.org_id=%(org)s AND i.status IN ('posted','partially_paid') AND i.invoice_date <= %(t)s
        AND {_scope('po.branch_id')} GROUP BY 1""", p)
    by = {}
    for r in pl:
        rev, cogs = Decimal(r["revenue"]), Decimal(r["cogs"])
        by[r["branch_id"]] = {"branch_id": r["branch_id"], "revenue": fmt(rev), "cogs": fmt(cogs), "gross_margin_pct": fmt((rev - cogs) / rev * 100) if rev else None, "ar_outstanding": "0.0000", "ap_outstanding": "0.0000"}
    for key, rows in (("ar_outstanding", ar), ("ap_outstanding", ap)):
        for r in rows:
            b = by.setdefault(r["branch_id"], {"branch_id": r["branch_id"], "revenue": "0.0000", "cogs": "0.0000", "gross_margin_pct": None, "ar_outstanding": "0.0000", "ap_outstanding": "0.0000"})
            b[key] = fmt(Decimal(r["ar" if key == "ar_outstanding" else "ap"]))
    branches = [by[k] for k in sorted(by)]
    tot = {k: fmt(sum((Decimal(b[k]) for b in branches), ZERO)) for k in ("revenue", "cogs", "ar_outstanding", "ap_outstanding")}
    tot["gross_margin_pct"] = fmt((Decimal(tot["revenue"]) - Decimal(tot["cogs"])) / Decimal(tot["revenue"]) * 100) if Decimal(tot["revenue"]) else None
    cash = None
    if branch_ids is None:   # bank lines carry no branch: only org-wide callers may see cash
        row = _rows(cur, """SELECT coalesce(sum(l.debit - l.credit),0) AS c FROM finance.journal_lines l
            JOIN finance.journal_entries e ON e.id = l.entry_id AND e.status='posted' AND e.entry_date <= %(t)s
            JOIN finance.accounts a ON a.id = l.account_id AND a.org_id = %(org)s AND a.system_key = 'bank'""", p)[0]
        cash = fmt(Decimal(row["c"]))
    return {"period": {"from": d_from, "to": d_to}, "totals": {**tot, "cash_balance": cash}, "by_branch": branches}


def inventory(cur, org, branch_ids, d_from, d_to):
    p = _p(org, branch_ids, d_from, d_to)
    wh = _rows(cur, f"""
        SELECT w.branch_id AS branch_id, w.id AS warehouse_id, w.code AS warehouse, sum(b.qty) AS qty, sum(b.value) AS value, coalesce(max(r.q),0) AS reserved_qty
          FROM inventory.stock_balances b JOIN platform.warehouses w ON w.id = b.warehouse_id JOIN platform.branches br ON br.id = w.branch_id AND br.org_id = %(org)s
          LEFT JOIN (SELECT warehouse_id, sum(qty) q FROM inventory.reservations WHERE status='active' GROUP BY warehouse_id) r ON r.warehouse_id = w.id
         WHERE {_scope('w.branch_id')} GROUP BY w.branch_id, w.id, w.code ORDER BY w.code""", p)
    cogs = Decimal(finance(cur, org, branch_ids, d_from, d_to)["totals"]["cogs"])
    value = sum((Decimal(w["value"]) for w in wh), ZERO)
    return {"period": {"from": d_from, "to": d_to}, "totals": {"stock_value": fmt(value), "cogs": fmt(cogs), "inventory_turnover": fmt(cogs / value) if value else None},
            "by_warehouse": wh}


def procurement(cur, org, branch_ids, d_from, d_to):
    p = _p(org, branch_ids, d_from, d_to)
    spend = _rows(cur, f"""
        SELECT v.id AS vendor_id, v.name AS vendor, sum(rl.qty * rl.unit_cost) AS receipt_spend FROM procurement.goods_receipts g
          JOIN procurement.receipt_lines rl ON rl.receipt_id = g.id JOIN procurement.purchase_orders po ON po.id = g.po_id JOIN procurement.vendors v ON v.id = po.vendor_id
         WHERE g.org_id=%(org)s AND g.status='posted' AND g.receipt_date BETWEEN %(f)s AND %(t)s AND {_scope('po.branch_id')} GROUP BY v.id, v.name ORDER BY receipt_spend DESC""", p)
    po = _rows(cur, f"""
        SELECT coalesce(sum(CASE WHEN po.status IN ('approved','partially_received') THEN (l.qty - l.received_qty) * l.unit_price ELSE 0 END),0) AS open_po_value,
               coalesce(sum((l.received_qty - l.invoiced_qty) * l.unit_price),0) AS grni_value
          FROM procurement.po_lines l JOIN procurement.purchase_orders po ON po.id = l.po_id WHERE po.org_id=%(org)s AND {_scope('po.branch_id')}""", p)[0]
    inv = _rows(cur, f"""
        SELECT count(*) FILTER (WHERE i.status <> 'reversed') AS invoices, count(*) FILTER (WHERE i.status='match_exception') AS exceptions
          FROM procurement.vendor_invoices i JOIN procurement.purchase_orders po ON po.id = i.po_id
         WHERE i.org_id=%(org)s AND i.invoice_date BETWEEN %(f)s AND %(t)s AND {_scope('po.branch_id')}""", p)[0]
    dtp = _rows(cur, f"""
        SELECT avg(pm.payment_date - i.invoice_date) AS d FROM procurement.vendor_payment_allocations a JOIN procurement.vendor_payments pm ON pm.id = a.payment_id AND pm.status='posted'
          JOIN procurement.vendor_invoices i ON i.id = a.invoice_id JOIN procurement.purchase_orders po ON po.id = i.po_id
         WHERE pm.org_id=%(org)s AND pm.payment_date BETWEEN %(f)s AND %(t)s AND {_scope('po.branch_id')}""", p)[0]["d"]
    n = int(inv["invoices"] or 0)
    return {"period": {"from": d_from, "to": d_to},
            "totals": {"receipt_spend": fmt(sum((Decimal(s["receipt_spend"]) for s in spend), ZERO)), "open_po_value": fmt(Decimal(po["open_po_value"])), "grni_value": fmt(Decimal(po["grni_value"])),
                       "invoices": n, "match_exceptions": int(inv["exceptions"] or 0), "match_exception_rate": fmt(Decimal(inv["exceptions"] or 0) / n * 100) if n else None,
                       "avg_days_to_pay": fmt(Decimal(dtp)) if dtp is not None else None},
            "spend_by_vendor": spend}


def sales(cur, org, branch_ids, d_from, d_to):
    p = _p(org, branch_ids, d_from, d_to)
    cust = _rows(cur, f"""
        SELECT c.id AS customer_id, c.name AS customer, sum(i.subtotal) AS customer_revenue, count(*) AS invoices FROM sales.customer_invoices i
          JOIN sales.sales_orders so ON so.id = i.so_id JOIN sales.customers c ON c.id = i.customer_id
         WHERE i.org_id=%(org)s AND i.invoice_date BETWEEN %(f)s AND %(t)s AND i.status <> 'reversed' AND {_scope('so.branch_id')} GROUP BY c.id, c.name ORDER BY customer_revenue DESC""", p)
    fill = _rows(cur, f"""
        SELECT coalesce(sum(l.shipped_qty),0) AS shipped, coalesce(sum(l.qty),0) AS ordered FROM sales.so_lines l JOIN sales.sales_orders so ON so.id = l.so_id
         WHERE so.org_id=%(org)s AND so.status IN ('confirmed','partially_shipped','shipped','invoiced','closed') AND {_scope('so.branch_id')}""", p)[0]
    ar = _rows(cur, f"""SELECT coalesce(sum(i.total - i.amount_paid),0) AS ar FROM sales.customer_invoices i JOIN sales.sales_orders so ON so.id = i.so_id
        WHERE i.org_id=%(org)s AND i.status IN ('posted','partially_paid') AND i.invoice_date <= %(t)s AND {_scope('so.branch_id')}""", p)[0]["ar"]
    top = _rows(cur, f"""SELECT it.sku, it.name, sum(l.shipped_qty * l.unit_price) AS shipped_value FROM sales.so_lines l JOIN sales.sales_orders so ON so.id = l.so_id
        JOIN inventory.items it ON it.id = l.item_id WHERE so.org_id=%(org)s AND {_scope('so.branch_id')} GROUP BY it.sku, it.name HAVING sum(l.shipped_qty) > 0 ORDER BY shipped_value DESC LIMIT 10""", p)
    rev = sum((Decimal(c["customer_revenue"]) for c in cust), ZERO)
    days = (date.fromisoformat(d_to) - date.fromisoformat(d_from)).days + 1
    ordered = Decimal(fill["ordered"])
    return {"period": {"from": d_from, "to": d_to},
            "totals": {"customer_revenue": fmt(rev), "ar_outstanding": fmt(Decimal(ar)),
                       "fill_rate_pct": fmt(Decimal(fill["shipped"]) / ordered * 100) if ordered else None,
                       "dso_days": fmt(Decimal(ar) / rev * days) if rev else None},
            "revenue_by_customer": cust, "top_items": top}


DOMAINS = {"finance": finance, "inventory": inventory, "procurement": procurement, "sales": sales}


def run(domain: str, org: str, branch_ids: list[str] | None, d_from: str, d_to: str) -> dict:
    with connect() as conn, conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
        return DOMAINS[domain](cur, org, branch_ids, d_from, d_to)
