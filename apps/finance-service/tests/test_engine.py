import json
import random
from decimal import Decimal

import pytest

from engine import exports, journal, reconcile, reports, tax
from engine.money import D, MoneyError, fmt

ACCTS = {"1000": {"type": "asset"}, "4000": {"type": "revenue"}, "1100": {"type": "asset", "control": True},
         "9999": {"type": "asset", "postable": False}, "8888": {"type": "expense", "active": False}}
PERIODS = [{"name": "2026-11", "start": "2026-11-01", "end": "2026-11-30", "status": "open"},
           {"name": "2026-10", "start": "2026-10-01", "end": "2026-10-31", "status": "closed"}]


def issues(entry):
    return {i.code for i in journal.validate_journal(entry, ACCTS, PERIODS)}


def L(a, d="0", c="0"):
    return {"account": a, "debit": d, "credit": c}


class TestMoney:
    @pytest.mark.parametrize("bad", [1.5, True, float("nan"), None, [], "abc", "NaN", "Infinity"])
    def test_rejects_non_decimal(self, bad):
        with pytest.raises(MoneyError):
            D(bad)

    def test_exact_decimal_arithmetic(self):
        assert D("0.1") + D("0.2") == D("0.3")          # would fail with floats
        assert fmt(D("2.00005")) == "2.0001"             # half-up at 4dp
        assert fmt(D("-2.00005")) == "-2.0001"           # ties away from zero


class TestJournal:
    def test_valid(self):
        assert issues({"date": "2026-11-10", "lines": [L("1000", "10"), L("4000", c="10")]}) == set()

    def test_all_rules(self):
        assert "UNBALANCED" in issues({"date": "2026-11-10", "lines": [L("1000", "10"), L("4000", c="9.9999")]})
        assert "TOO_FEW_LINES" in issues({"date": "2026-11-10", "lines": [L("1000", "10")]})
        assert "LINE_SHAPE" in issues({"date": "2026-11-10", "lines": [L("1000", "5", "5"), L("4000", c="0")]})
        assert "NEGATIVE_AMOUNT" in issues({"date": "2026-11-10", "lines": [L("1000", "-1"), L("4000", c="-1")]})
        assert "UNKNOWN_ACCOUNT" in issues({"date": "2026-11-10", "lines": [L("0000", "1"), L("4000", c="1")]})
        assert "HEADER_ACCOUNT" in issues({"date": "2026-11-10", "lines": [L("9999", "1"), L("4000", c="1")]})
        assert "INACTIVE_ACCOUNT" in issues({"date": "2026-11-10", "lines": [L("8888", "1"), L("4000", c="1")]})
        assert "PERIOD_CLOSED" in issues({"date": "2026-10-10", "lines": [L("1000", "1"), L("4000", c="1")]})
        assert "NO_PERIOD" in issues({"date": "2030-01-01", "lines": [L("1000", "1"), L("4000", c="1")]})
        assert "BAD_DATE" in issues({"date": "10/11/2026", "lines": []})

    def test_control_account_manual_vs_system(self):
        e = {"date": "2026-11-10", "lines": [L("1100", "1"), L("4000", c="1")]}
        assert "CONTROL_ACCOUNT" in issues(e)
        assert "CONTROL_ACCOUNT" not in issues({**e, "source": "customer_invoice"})

    def test_float_amount_rejected(self):
        with pytest.raises(MoneyError):
            issues({"date": "2026-11-10", "lines": [L("1000", 1.1), L("4000", c="1.1")]})


class TestTax:
    def test_exclusive_line_matches_express_formula(self):
        # Express/PG: round(round(qty*price,4)*rate/100,4)
        r = tax.calculate([{"qty": "3", "unit_price": "3.3333"}], default_rate="10")
        assert r["totals"] == {"net": "9.9999", "tax": "1.0000", "gross": "10.9999"}

    def test_inclusive(self):
        r = tax.calculate([{"qty": "1", "unit_price": "110"}], default_rate="10", inclusive=True)
        assert r["totals"] == {"net": "100.0000", "tax": "10.0000", "gross": "110.0000"}

    def test_line_vs_document_rounding_differs_but_each_is_consistent(self):
        lines = [{"qty": "1", "unit_price": "0.33335"}] * 3
        a = tax.calculate(lines, default_rate="7", rounding="line")
        b = tax.calculate(lines, default_rate="7", rounding="document")
        for r in (a, b):
            t = r["totals"]
            assert D(t["net"]) + D(t["tax"]) == D(t["gross"])
        # 3 x 0.33335 @7%: per-line half-up gives 1.0002 net, summing first then rounding gives 1.0001
        assert a["totals"]["net"] == "1.0002" and b["totals"]["net"] == "1.0001"

    def test_mixed_rates_breakdown(self):
        r = tax.calculate([{"qty": "1", "unit_price": "100", "rate": "10"}, {"qty": "2", "unit_price": "50", "rate": "0"}])
        assert [b["rate"] for b in r["by_rate"]] == ["0.0000", "10.0000"]
        assert r["totals"]["gross"] == "210.0000"

    @pytest.mark.parametrize("bad", [{"qty": "0", "unit_price": "1"}, {"qty": "1", "unit_price": "-1"}, {"qty": "1", "unit_price": "1", "rate": "101"}, {"qty": 1.5, "unit_price": "1"}])
    def test_invalid(self, bad):
        with pytest.raises((ValueError, MoneyError)):
            tax.calculate([bad])

    def test_invariant_random(self):
        rnd = random.Random(7)
        for _ in range(300):
            lines = [{"qty": str(rnd.randint(1, 50)), "unit_price": f"{rnd.randint(1, 99999) / 100:.4f}"} for _ in range(rnd.randint(1, 8))]
            for incl in (False, True):
                for mode in ("line", "document"):
                    t = tax.calculate(lines, default_rate=str(rnd.choice([0, 5, 7.5, 10, 18])), inclusive=incl, rounding=mode)["totals"]
                    assert D(t["net"]) + D(t["tax"]) == D(t["gross"])


class TestReconcile:
    def test_matching_rules_and_ambiguity(self):
        bank = [{"id": "b1", "date": "2026-11-20", "amount": "-660", "reference": "VP-1"},
                {"id": "b2", "date": "2026-11-21", "amount": "-100", "reference": ""},
                {"id": "b3", "date": "2026-11-22", "amount": "-50", "reference": ""},
                {"id": "b4", "date": "2026-11-22", "amount": "-999", "reference": ""}]
        pays = [{"id": "p1", "date": "2026-11-20", "amount": "660", "reference": "VP-1"},
                {"id": "p2", "date": "2026-11-20", "amount": "100", "reference": "x"},
                {"id": "p3", "date": "2026-11-21", "amount": "50", "reference": "y"},
                {"id": "p4", "date": "2026-11-22", "amount": "50", "reference": "z"},
                {"id": "p5", "date": "2026-11-01", "amount": "7", "reference": ""}]
        r = reconcile.reconcile_bank(bank, pays)
        assert {(m["bank_id"], m["payment_id"], m["rule"]) for m in r["matches"]} == {("b1", "p1", "reference+amount"), ("b2", "p2", "amount+date")}
        assert r["ambiguous"] == [{"bank_id": "b3", "candidates": ["p3", "p4"]}]           # never guessed
        assert r["unmatched_bank"] == ["b4"] and r["unmatched_payments"] == ["p5", "p3", "p4"]   # ordered by (date, id)

    def test_deterministic_under_input_order(self):
        rnd = random.Random(3)
        bank = [{"id": f"b{i}", "date": "2026-11-20", "amount": str(i), "reference": f"R{i}"} for i in range(50)]
        pays = [{"id": f"p{i}", "date": "2026-11-20", "amount": str(i), "reference": f"R{i}"} for i in range(50)]
        a = reconcile.reconcile_bank(bank, pays)
        rnd.shuffle(bank); rnd.shuffle(pays)
        assert reconcile.reconcile_bank(bank, pays) == a

    def test_subledger(self):
        assert reconcile.reconcile_subledger("100", "100")["reconciled"] is True
        r = reconcile.reconcile_subledger("100.50", "100")
        assert r["difference"] == "0.5000" and r["reconciled"] is False
        assert reconcile.reconcile_subledger("100.50", "100", tolerance="1")["reconciled"] is True


ACC = {"1000": {"name": "Bank", "type": "asset"}, "2000": {"name": "AP", "type": "liability"}, "3000": {"name": "Equity", "type": "equity"},
       "4000": {"name": "Revenue", "type": "revenue"}, "5000": {"name": "COGS", "type": "expense"}}
LINES = [
    {"account": "1000", "date": "2026-11-01", "debit": "1000", "branch": "HQ"}, {"account": "3000", "date": "2026-11-01", "credit": "1000", "branch": "HQ"},
    {"account": "1000", "date": "2026-11-10", "debit": "220", "branch": "HQ"}, {"account": "4000", "date": "2026-11-10", "credit": "220", "branch": "HQ"},
    {"account": "5000", "date": "2026-11-11", "debit": "100", "branch": "WEST"}, {"account": "2000", "date": "2026-11-11", "credit": "100", "branch": "WEST"},
]


class TestReports:
    def test_trial_balance_balanced_and_deterministic(self):
        a = reports.trial_balance(ACC, LINES, "2026-11-30")
        b = reports.trial_balance(ACC, list(reversed(LINES)), "2026-11-30")
        assert a["balanced"] and a["total_debit"] == "1320.0000"
        assert a == b and a["checksum"] == b["checksum"]                                  # identical input => identical checksum
        c = reports.trial_balance(ACC, LINES[:-1], "2026-11-30")
        assert c["checksum"] != a["checksum"]

    def test_pl_and_balance_sheet_tie_out(self):
        pl = reports.profit_and_loss(ACC, LINES, "2026-11-01", "2026-11-30")
        assert pl["net_income"] == "120.0000"
        bs = reports.balance_sheet(ACC, LINES, "2026-11-30")
        assert bs["balanced"] and bs["current_earnings"] == "120.0000" and bs["total_assets"] == "1220.0000"

    def test_branch_scope_limits_data(self):
        tb = reports.trial_balance(ACC, LINES, branch_ids={"WEST"})
        assert {r["account"] for r in tb["rows"]} == {"5000", "2000"}
        assert reports.trial_balance(ACC, LINES, branch_ids=set())["rows"] == []        # empty scope sees nothing

    def test_unknown_account_is_an_error(self):
        with pytest.raises(ValueError):
            reports.trial_balance(ACC, [{"account": "7777", "date": "2026-11-01", "debit": "1"}])


class TestExports:
    ENTRIES = [{"number": "JE-2", "date": "2026-11-02", "description": 'say "hi", ok', "lines": [{"account": "1000", "debit": "5"}, {"account": "4000", "credit": "5"}]},
               {"number": "JE-1", "date": "2026-11-01", "lines": [{"account": "1000", "debit": "1.5"}, {"account": "4000", "credit": "1.5"}]}]

    def test_csv_deterministic_sorted_quoted(self):
        out = exports.journal_csv(self.ENTRIES)
        assert out.splitlines()[0] == "entry_number,date,account,debit,credit,description"
        assert out.splitlines()[1].startswith("JE-1,2026-11-01,1000,1.5000,0.0000")
        assert '"say ""hi"", ok"' in out
        assert out == exports.journal_csv(list(reversed(self.ENTRIES)))

    def test_json_roundtrip(self):
        assert json.loads(exports.journal_json(self.ENTRIES))[0]["number"] == "JE-1"

    def test_bank_import_row_level_errors(self):
        text = "date,amount,reference\n2026-11-01,-10.50,A1\n2026-13-01,5,B\n2026-11-02,abc,C\n2026-11-03,3,\n2026-11-01,-10.50,A1\n2026-11-04,1.5,ok\n"
        r = exports.parse_bank_csv(text)
        assert [x["reference"] for x in r["rows"]] == ["A1", "ok"]
        assert [(e["row"], e["field"]) for e in r["errors"]] == [(3, "date"), (4, "amount"), (5, "reference"), (6, "row")]
        assert exports.parse_bank_csv("a,b\n1,2")["errors"][0]["field"] == "header"
