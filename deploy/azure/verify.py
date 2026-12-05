"""Verifies a live deployment from outside: TLS, redirect, private ports, login rules, a real purchase-to-pay write path,
cross-module integrity and analytics. Usage: DEMO_PASSWORD=... python verify.py <public-dns-name>
Uses only synthetic data. Creates one small purchase order per run."""
import datetime
import json
import os
import socket
import ssl
import sys
import time
import urllib.error
import urllib.request

HOST = sys.argv[1]
BASE = f"https://{HOST}"
PW = os.environ["DEMO_PASSWORD"]
failures = []


def check(name, ok, detail=""):
    print(f"{'PASS' if ok else 'FAIL'}  {name}" + (f"  [{detail}]" if detail else ""))
    if not ok:
        failures.append(name)


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a, **k):
        return None


def call(path, method=None, body=None, token=None, headers=None, url=None, redirect=True):
    h = {"content-type": "application/json", **(headers or {})}
    if token:
        h["authorization"] = f"Bearer {token}"
    req = urllib.request.Request(url or BASE + path, data=None if body is None else json.dumps(body).encode(), method=method or ("POST" if body is not None else "GET"), headers=h)
    opener = urllib.request.build_opener() if redirect else urllib.request.build_opener(NoRedirect)
    try:
        with opener.open(req, timeout=30) as r:
            raw, code, hdr = r.read(), r.status, r.headers
    except urllib.error.HTTPError as e:
        raw, code, hdr = e.read(), e.code, e.headers
    try:
        return code, json.loads(raw), hdr
    except ValueError:
        return code, raw.decode("utf-8", "replace"), hdr


for _ in range(40):                       # certificate issuance and first start can take a minute
    try:
        if call("/login")[0] == 200:
            break
    except Exception:
        pass
    time.sleep(5)

# --- transport
ctx = ssl.create_default_context()
with socket.create_connection((HOST, 443), timeout=15) as s, ctx.wrap_socket(s, server_hostname=HOST) as t:
    cert = t.getpeercert()
    issuer = dict(x[0] for x in cert["issuer"]).get("organizationName", "?")
    check("HTTPS with a publicly trusted certificate", True, f"issuer={issuer}, expires={cert['notAfter']}, {t.version()}")
code, _, hdr = call("", url=f"http://{HOST}/login", redirect=False)
check("plain HTTP redirects to HTTPS", code in (301, 308) and hdr.get("location", "").startswith("https://"), f"{code} -> {hdr.get('location')}")
code, page, hdr = call("/login")
check("login page served", code == 200 and "EnterpriseX" in page)
check("security headers present", bool(hdr.get("strict-transport-security")) and hdr.get("x-content-type-options") == "nosniff")
check("login page shows no credential hint", "Demo#Pass123" not in page and "Demo accounts" not in page)
for port in (5432, 4100, 8100, 3310):
    try:
        socket.create_connection((HOST, port), timeout=6).close()
        check(f"port {port} not reachable from the internet", False)
    except OSError:
        check(f"port {port} not reachable from the internet", True)
check("/metrics blocked at the proxy", call("/metrics")[0] == 404)
check("anonymous API call is 401", call("/api/v1/auth/me")[0] == 401)

# --- authentication
code, _, _ = call("/api/v1/auth/login", body={"email": "proc@acme.test", "password": "Demo#Pass123"})
check("the public repository password is rejected", code == 401, str(code))
tok = {}
for who in ("proc", "warehouse", "finance", "manager", "admin"):
    pw = os.environ.get("PUBLIC_PASSWORD", PW) if who == "proc" else PW    # proc@ may be the published account
    code, b, hdr = call("/api/v1/auth/login", body={"email": f"{who}@acme.test", "password": pw})
    tok[who] = b.get("accessToken") if code == 200 else None
    if who == "proc":
        cookie = hdr.get("set-cookie", "")
        check("refresh cookie is HttpOnly, Secure, SameSite=Strict", all(x in cookie for x in ("HttpOnly", "Secure", "SameSite=Strict")))
check("deployment demo accounts can sign in", all(tok.values()))
code, b, _ = call("/api/v1/auth/refresh", method="POST", headers={"cookie": cookie.split(";")[0]})
check("session refresh works through the proxy", code == 200)

# --- real write path: purchase-to-pay
today = datetime.date.today().isoformat()
_, lk, _ = call("/api/v1/lookups", token=tok["proc"])
br = next(x for x in lk["branches"] if x["code"] == "HQ")
dep = next(x for x in lk["departments"] if x["branch_id"] == br["id"] and x["code"] == "OPS")
wh = next(x for x in lk["warehouses"] if x["code"] == "WH-HQ")
item = next(x for x in lk["items"] if x["sku"] == "WID-001")
_, v, _ = call("/api/v1/procurement/vendors?q=V001", token=tok["proc"])
vendor = v["data"][0]["id"]
c, po, _ = call("/api/v1/procurement/purchase-orders", body={"vendorId": vendor, "branchId": br["id"], "departmentId": dep["id"], "warehouseId": wh["id"], "lines": [{"itemId": item["id"], "qty": "5", "unitPrice": "10"}]}, token=tok["proc"])
check("create purchase order", c == 201, po.get("number", str(po)[:120]))
c, s, _ = call(f"/api/v1/procurement/purchase-orders/{po['id']}/submit", method="POST", body={}, token=tok["proc"])
check("submit for approval", c == 200)
c, _, _ = call(f"/api/v1/procurement/approvals/{s['approvalId']}/decide", body={"decision": "approved"}, token=tok["manager"])
check("manager approves", c == 200)
_, d, _ = call(f"/api/v1/procurement/purchase-orders/{po['id']}", token=tok["proc"])
line = d["lines"][0]["id"]
c, r, _ = call(f"/api/v1/procurement/purchase-orders/{po['id']}/receipts", body={"date": today, "lines": [{"poLineId": line, "qty": "5"}]}, token=tok["warehouse"])
check("goods receipt posts stock and journal", c == 201, str(r.get("total")))
inv_body = {"poId": po["id"], "vendorInvoiceNo": f"AZ-{po['number']}", "invoiceDate": today, "lines": [{"poLineId": line, "qty": "5", "unitPrice": "10"}]}
c, i, _ = call("/api/v1/procurement/vendor-invoices", body=inv_body, token=tok["proc"])
check("three-way matched vendor invoice", c == 201, i.get("number", ""))
c, dup, _ = call("/api/v1/procurement/vendor-invoices", body={**inv_body, "vendorInvoiceNo": f"az {po['number']}"}, token=tok["proc"])
check("duplicate invoice variant rejected", c == 409)
c, p, _ = call("/api/v1/procurement/vendor-payments", body={"vendorId": vendor, "date": today, "allocations": [{"invoiceId": i["invoiceId"], "amount": "50"}]}, token=tok["finance"])
check("finance pays the invoice", c == 201, p.get("number", ""))
c, doc, _ = call("/api/v1/integrations/documents", body={"entity": "purchase_order", "entityId": po["id"], "filename": "note.txt", "contentType": "text/plain", "contentBase64": "c3ludGhldGlj"}, token=tok["proc"])
check("document storage is writable", c in (200, 201), str(c))

# --- consistency, analytics, docs
c, tb, _ = call("/api/v1/finance/trial-balance", token=tok["finance"])
check("trial balance balanced", c == 200 and tb["totals"]["balanced"], f"{tb['totals']['debit']} = {tb['totals']['credit']}")
c, integ, _ = call("/api/v1/admin/integrity", token=tok["admin"])
check("all integrity checks pass", c == 200 and integ["healthy"], f"{len(integ.get('checks', []))} checks, failing={integ.get('failing')}")
c, an, _ = call(f"/api/v1/finance/analytics/finance?from=2026-11-01&to={today}", token=tok["finance"])
check("analytics via finance-service with the read-only DB role", c == 200, str(an.get("totals", an))[:160])
c, rep, _ = call(f"/api/v1/finance/reports/balance-sheet?asOf={today}", token=tok["finance"])
check("deterministic balance sheet", c == 200 and rep["balanced"], rep.get("checksum", "")[:16] if c == 200 else str(c))
c, spec, _ = call("/api/docs/openapi.json")
check("API documentation served", c == 200 and len(spec["paths"]) > 60)

print(f"\n{'ALL CHECKS PASSED' if not failures else str(len(failures)) + ' CHECK(S) FAILED'}  {datetime.datetime.now().isoformat(timespec='seconds')}  {BASE}")
sys.exit(1 if failures else 0)
