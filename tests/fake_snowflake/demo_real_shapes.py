"""An account shaped like a real export: the patterns a real account showed that the demo data lacked.

Each one once made the app read wrong, so the scenario keeps them in front of the tests:
- warehouse resumes and suspends logged as STARTED only (no COMPLETED row): idle waste never took out the
  60 s each resume bills;
- one error code written two ways, with and without its leading zeros (091093 and 91093);
- AI functions billed on their own line (AI_FUNCTIONS), with almost nothing on AI_SERVICES, so the
  features exceed the AI services bill line;
- admins who sign in with SSO or a key pair: no password and no MFA, which is not a gap.
- rating and billing types written in upper case on the invoice and the rate sheet.
The export side (today kept as a partial day, one 30-day window, only some warehouses in SHOW) is set on
the scenario in demo_scenarios.py.
"""
from __future__ import annotations

import datetime as dt

from tests.fake_snowflake import schema as fake_schema

AU = f"{fake_schema.SNOWFLAKE_DB}.account_usage"
OU = f"{fake_schema.SNOWFLAKE_DB}.organization_usage"
AI_SERVICES_KEPT = 0.05  # the share of AI spend left on the AI_SERVICES line


def apply(con, as_of: dt.date) -> None:
    # One action, one STARTED row: the COMPLETED twins go.
    con.execute(f"""DELETE FROM {AU}.WAREHOUSE_EVENTS_HISTORY
        WHERE event_name IN ('RESUME_WAREHOUSE', 'SUSPEND_WAREHOUSE') AND COALESCE(event_state, 'COMPLETED') <> 'STARTED'""")
    # Half of each failed code written in full, six digits, the other half without the zeros.
    con.execute(f"""UPDATE {AU}.QUERY_HISTORY SET error_code = LPAD(error_code, 6, '0')
        WHERE execution_status = 'FAIL' AND error_code IS NOT NULL AND hash(query_id) % 2 = 0""")
    # AI functions on their own bill line; the AI services line keeps a sliver, in credits and in currency.
    con.execute(f"""UPDATE {OU}.USAGE_IN_CURRENCY_DAILY SET service_type = 'AI_FUNCTIONS'
        WHERE service_type = 'AI_SERVICES' AND LOWER(usage_type) = 'ai services'""")
    con.execute(f"""UPDATE {AU}.METERING_DAILY_HISTORY SET credits_used_compute = credits_used_compute * {AI_SERVICES_KEPT},
        credits_used = credits_used * {AI_SERVICES_KEPT}, credits_billed = credits_billed * {AI_SERVICES_KEPT}
        WHERE service_type = 'AI_SERVICES'""")
    for view in ("USAGE_IN_CURRENCY_DAILY", "RATE_SHEET_DAILY"):
        con.execute(f"UPDATE {OU}.{view} SET rating_type = UPPER(rating_type), billing_type = UPPER(billing_type)")
    # Admins on SSO: no password, no MFA.
    con.execute(f"""UPDATE {AU}.USERS SET has_password = FALSE, has_mfa = FALSE
        WHERE name IN (SELECT grantee_name FROM {AU}.GRANTS_TO_USERS WHERE role = 'ACCOUNTADMIN' AND deleted_on IS NULL)
          AND has_password AND NOT COALESCE(has_mfa, FALSE)""")
