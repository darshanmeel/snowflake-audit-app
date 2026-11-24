// web/src/components/check_visual.ts -- the picture the design names for a check. Only a wish: the check's own
// columns decide whether it can be drawn (check_picture.tsx), and a check not listed here gets its picture
// from its columns alone.
export type Picture = "heat" | "waits" | "linked" | "change" | "days" | "bars";

const WISH: Record<Exclude<Picture, "bars">, string> = {
  heat: `
    cost_by_hour_of_day query_queuing_waits sf_chg_by_warehouse_and_user_daily sf_cost_warehouse_idle_credits_daily
    sf_use_access_hours sf_use_table_readers`,
  waits: `
    sf_query_blocked_lock_waits sf_task_start_delay sf_wh_consolidation_candidates`,
  linked: `
    access_broad_grants sf_acc_grant_links sf_acc_readonly_roles_write sf_cost_data_transfer_egress
    sf_gov_ai_agent_data_access sf_gov_integrations_exposure sf_gov_role_hygiene sf_gov_shares_and_listings
    sf_gov_shares_sensitive_columns sf_govx_external_stage_credentials sf_lin_blast_radius sf_lin_copied_links
    sf_lin_declared_links sf_lin_table_flows sf_obj_broken_views sf_secx_network_rule_exposure sf_secx_secrets_hygiene
    sf_secx_sensitive_lineage_untagged sf_task_graph_health sf_use_related_tables sf_use_table_procedures`,
  change: `
    cost_chargeback_by_warehouse cost_period_over_period sf_acct_observability_cost sf_ai_notebook_runtime_by_notebook
    sf_ai_provisioned_throughput_use sf_chg_idle_allocation sf_cost_listing_auto_fulfillment
    sf_cost_marketplace_paid_listings sf_load_bulk_copy_vs_snowpipe sf_load_streaming_cost
    sf_org_listing_auto_fulfillment sf_org_spend_by_account sf_org_spend_by_account_and_service
    sf_org_storage_by_account sf_org_warehouse_spend_across_accounts sf_perf_high_frequency_tail_latency
    sf_perf_query_shape_regression sf_perf_table_pruning_regression sf_qry_daily_by_warehouse sf_task_cost
    sf_task_duration_regression sf_use_table_perf_daily sf_wh_auto_suspend_tuning sf_wh_gen2_fit sf_wh_oversized`,
  days: `
    cost_daily_by_resource cost_daily_spikes cost_dollarized_by_service_day cost_monthly_actuals
    overview_daily_credits_trend query_cache_coldstart query_failed_queries_daily query_local_spillage
    sf_ai_services_spend_trend sf_audit_grant_activity sf_audit_object_ddl_timeline sf_cost_cloud_services_billed
    sf_cost_contract_balance_burn sf_cost_month_end_forecast sf_cost_resource_monitor_projection
    sf_cost_source_freshness sf_gov_data_egress sf_gov_dmf_expectation_failures
    sf_org_cloud_services_billed_by_account sf_org_daily_spikes_by_account sf_pipe_inactive sf_query_failed_by_error
    sf_query_long_running sf_query_repeated_expensive sf_query_shape_daily sf_sec_new_login_sources
    sf_sec_privileged_grant_changes sf_sec_security_config_changes sf_sec_stale_users sf_storage_dropped_not_purged
    sf_storage_lifecycle_policy_failures sf_storage_monthly_by_type sf_storage_retention_policy sf_storage_stage_bytes
    sf_task_alerts sf_task_runs_daily sf_task_suspended_or_stale sf_task_warehouse_vs_serverless sf_use_table_churn
    sf_use_table_daily sf_wh_last_activity sf_wh_resize_left_upsized sf_wh_run_intervals sf_wh_spend_monthly
    sf_wh_state_daily`,
};

export const CHECK_VISUAL: Record<string, Picture> = Object.fromEntries(
  (Object.keys(WISH) as Exclude<Picture, "bars">[]).flatMap((k) => WISH[k].trim().split(/\s+/).map((id) => [id, k])),
);
