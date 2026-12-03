"""The Activity overview's falls, worked out on the server: first week against last, the day use changed most."""
from app.core.data import falls_of

DAYS = [f"2026-01-{i + 1:02d}" for i in range(20)]


def test_a_fall_names_its_day_and_a_quiet_table_is_not_judged():
    busy, quiet = [20.0 if i < 10 else 5.0 for i in range(20)], [1.0] + [0.0] * 19
    falls = falls_of({"A": busy, "B": quiet}, DAYS)
    assert [f["fqn"] for f in falls] == ["A"]
    assert round(falls[0]["pct"]) == -75 and falls[0]["step"] == DAYS[10]
    assert falls_of({"A": busy[:10]}, DAYS[:10]) == []
