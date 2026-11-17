"""Every fake account obeys Snowflake's documented rules (tests/fake_snowflake/rules.py).

Fake data that agrees with the app's own reading of a view hides the app's bugs; these rules come
from docs.snowflake.com, so a fake row with the wrong unit or a total that does not tie fails here.
"""
import datetime as dt
import re

import pytest

from tests.fake_snowflake import demo_scenarios, rules
from tools import sql_smoke

AS_OF = dt.date(2026, 9, 21)


# worst_case holds the database storage feed 5 days behind, as a lagging feed does, so the tables
# (read today) can outgrow the database's last billed day.
_EXPECTED = {"worst_case": {"tables_fit_in_their_database"}}


def _clean(con, skip=()) -> None:
    broken = rules.violations(con, [n for n in rules.RULES if n not in skip])
    assert not broken, "\n".join(f"{k}: {v['count']} rows, e.g. {v['sample']} -- {v['why']} ({v['docs']})"
                                 for k, v in broken.items())


def test_the_base_account_obeys_snowflakes_rules():
    _clean(sql_smoke.build_fake_db(AS_OF))


@pytest.mark.parametrize("scenario", [None, *demo_scenarios.SCENARIOS])
def test_the_demo_account_and_every_scenario_obey_snowflakes_rules(scenario):
    con = sql_smoke.build_fake_db(AS_OF, demo=True)
    skip = set()
    if scenario:
        demo_scenarios.apply(con, scenario, AS_OF)
        # A view the scenario empties on purpose stands for "the export sees nothing", not an account fact.
        emptied = demo_scenarios.SCENARIOS[scenario].empty
        skip = {n for n, (_, _, sql) in rules.RULES.items() if any(re.search(rf"\.{v}\b", sql) for v in emptied)}
        skip |= _EXPECTED.get(scenario, set())
    _clean(con, skip)


def test_a_wrong_unit_is_caught():
    # the old fake: storage $ per day priced per TB-day x 30, as the app once misread it
    con = sql_smoke.build_fake_db(AS_OF)
    con.execute(f"UPDATE {rules.OU}.USAGE_IN_CURRENCY_DAILY SET usage_in_currency = usage_in_currency * 30.4 "
                "WHERE LOWER(rating_type) = 'storage'")
    assert "invoice_storage_is_tb_stored_times_price" in rules.violations(con)
