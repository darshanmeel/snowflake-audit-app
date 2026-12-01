-- query_id: sf_sec_trust_center_findings
-- title: Open Trust Center findings by scanner and severity
-- domain: governance_access   tier: standard
-- entity: findings = scanner_id
-- windowed: no
-- reads: SNOWFLAKE.ACCOUNT_USAGE.TRUST_CENTER_FINDINGS
-- requires: IMPORTED PRIVILEGES on the SNOWFLAKE database
-- params: none
-- confidence: needs_confirmation
-- confidence_note: Not yet run on a live account.
-- read_this: one row = one Trust Center scanner, from its latest finding: severity, state and how many
--   entities (users, roles, integrations ...) are at risk. finding_identifier names the finding; the
--   advice text is in Trust Center itself. The same view as sf_sec_trust_center_finding_age, so the open
--   counts agree.
-- healthy: status = OK when the latest run of the scanner found nothing at risk or the severity is LOW.
-- investigate_if: WARN for MEDIUM findings with entities at risk; CRITICAL for HIGH or CRITICAL
--   findings with entities at risk.
-- actions: 1) open each CRITICAL scanner in Snowsight > Trust Center and follow its advice (free); 2) enable the CIS Benchmarks
--   and Threat Intelligence packages in Trust Center so scanners keep running (config)
-- next: none
-- caveats: findings exist only where Trust Center runs; with no scanner run the view is empty, which is
--   not "nothing at risk". Findings reflect the last scanner run, not live state. ACCOUNT_USAGE lags up to
--   3 hours.
WITH f AS (
  SELECT scanner_id, scanner_id AS scanner_name, scanner_package_id AS scanner_package, UPPER(severity) AS severity,
         COALESCE(at_risk_entity_count, 0) AS at_risk_count, finding_identifier,
         UPPER(COALESCE(state, 'OPEN')) AS state, COALESCE(updated_on, created_on) AS finding_time
  FROM SNOWFLAKE.ACCOUNT_USAGE.TRUST_CENTER_FINDINGS
  QUALIFY ROW_NUMBER() OVER (PARTITION BY scanner_id ORDER BY COALESCE(updated_on, created_on) DESC NULLS LAST) = 1
)
SELECT 0 AS window_days, __ACCOUNT_ID__ AS account_id, scanner_id, scanner_name, scanner_package, severity,
       state, at_risk_count, finding_identifier, finding_time,
       IFF(at_risk_count > 0, at_risk_count || ' at risk (' || COALESCE(severity, '?') || ')', NULL) AS reasons,
       CAST(NULL AS VARCHAR) AS not_assessed_reason,
       CASE
         WHEN at_risk_count = 0 OR state LIKE 'RESOLVED%' OR state IN ('CLOSED', 'SUPPRESSED') THEN 'OK'
         WHEN severity IN ('CRITICAL', 'HIGH') THEN 'CRITICAL'
         WHEN severity = 'MEDIUM' THEN 'WARN'
         ELSE 'OK'
       END AS status
FROM f
ORDER BY CASE status WHEN 'CRITICAL' THEN 0 WHEN 'WARN' THEN 1 ELSE 2 END, at_risk_count DESC
