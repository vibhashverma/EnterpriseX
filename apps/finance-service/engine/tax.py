"""Configurable (synthetic, educational) tax calculation. Not real tax advice."""
from __future__ import annotations

from collections import defaultdict

from .money import ZERO, D, fmt, q4

ROUNDING_MODES = ("line", "document")


def calculate(lines: list[dict], default_rate: str = "0", inclusive: bool = False, rounding: str = "line") -> dict:
    """lines: [{qty, unit_price, rate?}] -> net/tax/gross per line and totals.

    inclusive=True: unit_price already contains tax (net = gross / (1 + rate)).
    rounding='line': round each line to 4 dp, then sum. 'document': sum unrounded values, round once.
    In every mode net + tax == gross exactly (tax is the balancing figure when inclusive)."""
    if rounding not in ROUNDING_MODES:
        raise ValueError(f"rounding must be one of {ROUNDING_MODES}")
    raw = []
    for ln in lines:
        qty, price = D(ln["qty"]), D(ln["unit_price"])
        rate = D(ln.get("rate", default_rate))
        if qty <= 0 or price < 0 or not (ZERO <= rate <= 100):
            raise ValueError("qty must be > 0, unit_price >= 0, 0 <= rate <= 100")
        base = qty * price
        if inclusive:
            gross = base
            net = gross / (1 + rate / 100)
            tax = gross - net
        else:
            net = base
            tax = net * rate / 100
            gross = net + tax
        raw.append((rate, net, tax, gross))

    out_lines, by_rate = [], defaultdict(lambda: [ZERO, ZERO, ZERO])
    t_net = t_tax = t_gross = ZERO
    for rate, net, tax, gross in raw:
        if rounding == "line":
            if inclusive:
                g = q4(gross)
                n = q4(net)
                tx = g - n
            else:
                n = q4(net)
                tx = q4(n * rate / 100)
                g = n + tx
        else:
            n, tx, g = net, tax, gross
        out_lines.append({"net": fmt(n), "tax": fmt(tx), "gross": fmt(g), "rate": fmt(rate)})
        t_net += n
        t_tax += tx
        t_gross += g
        b = by_rate[rate]
        b[0] += n
        b[1] += tx
        b[2] += g
    if rounding == "document":
        if inclusive:
            t_gross = q4(t_gross)
            t_net = q4(t_net)
            t_tax = t_gross - t_net
        else:
            t_net = q4(t_net)
            t_tax = q4(t_tax)
            t_gross = t_net + t_tax
    return {
        "lines": out_lines,
        "totals": {"net": fmt(t_net), "tax": fmt(t_tax), "gross": fmt(t_gross)},
        "by_rate": [{"rate": fmt(r), "net": fmt(v[0]), "tax": fmt(v[1]), "gross": fmt(v[2])} for r, v in sorted(by_rate.items())],
        "rounding": rounding,
        "inclusive": inclusive,
    }
