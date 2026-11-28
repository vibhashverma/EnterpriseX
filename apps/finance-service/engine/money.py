"""Decimal-only money handling. Floats are rejected at every boundary."""
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation

CENT = Decimal("0.0001")  # 4 dp, same scale as NUMERIC(20,4) in PostgreSQL
ZERO = Decimal("0")


class MoneyError(ValueError):
    pass


def D(v) -> Decimal:
    """Parse int/str/Decimal to Decimal. float and bool are rejected (binary rounding error)."""
    if isinstance(v, (bool, float)):
        raise MoneyError(f"floating point value not allowed: {v!r}")
    if isinstance(v, Decimal):
        d = v
    elif isinstance(v, (int, str)):
        try:
            d = Decimal(v.strip() if isinstance(v, str) else v)
        except InvalidOperation as e:
            raise MoneyError(f"not a decimal: {v!r}") from e
    else:
        raise MoneyError(f"unsupported type for money: {type(v).__name__}")
    if not d.is_finite():
        raise MoneyError("NaN/Infinity not allowed")
    return d


def q4(x: Decimal) -> Decimal:
    """Round half up to 4 dp (documented rule: commercial rounding, ties away from zero)."""
    return x.quantize(CENT, rounding=ROUND_HALF_UP)


def fmt(x: Decimal) -> str:
    return format(q4(x), "f")
