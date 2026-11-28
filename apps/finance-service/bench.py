"""Correctness + performance benchmark for the deterministic report engine.
Run: python bench.py   (writes nothing; prints results to capture as evidence)"""
import random
import time

from engine import reports, tax

ACC = {str(1000 + i): {"name": f"A{i}", "type": ["asset", "liability", "equity", "revenue", "expense"][i % 5]} for i in range(200)}


def make(n, seed=1):
    rnd = random.Random(seed)
    codes = list(ACC)
    lines = []
    for _ in range(n // 2):
        a, b = rnd.choice(codes), rnd.choice(codes)
        amt = f"{rnd.randint(1, 10_000_000) / 100:.2f}"
        day = f"2026-11-{rnd.randint(1, 28):02d}"
        lines.append({"account": a, "date": day, "debit": amt, "branch": "HQ"})
        lines.append({"account": b, "date": day, "credit": amt, "branch": "HQ"})
    return lines


if __name__ == "__main__":
    for n in (10_000, 100_000, 400_000):
        lines = make(n)
        t = time.perf_counter()
        r1 = reports.trial_balance(ACC, lines, "2026-11-30")
        dt = time.perf_counter() - t
        r2 = reports.trial_balance(ACC, list(reversed(lines)), "2026-11-30")
        assert r1["balanced"] and r1["checksum"] == r2["checksum"]
        print(f"trial_balance n={n:>7} lines: {dt * 1000:8.1f} ms  ({n / dt:,.0f} lines/s)  balanced=True  deterministic=True")
    t = time.perf_counter()
    tax.calculate([{"qty": "3", "unit_price": "3.3333"}] * 50_000, default_rate="10")
    print(f"tax.calculate 50,000 lines: {(time.perf_counter() - t) * 1000:.1f} ms")
