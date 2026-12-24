\set ON_ERROR_STOP on
-- Run from psql against the approved exclusive benchmark database at each window boundary.
-- Keep artifacts private. The output deliberately excludes SQL text and bind values.
BEGIN READ ONLY;
SET LOCAL statement_timeout = '2s';
SELECT statement_timestamp() AS sampled_at,
       state, wait_event_type, wait_event, count(*) AS sessions,
       count(*) FILTER (WHERE cardinality(pg_blocking_pids(pid)) > 0) AS blocked
FROM pg_stat_activity
WHERE datname = current_database() AND pid <> pg_backend_pid()
GROUP BY state, wait_event_type, wait_event;

SELECT (to_regclass('pg_stat_statements') IS NOT NULL) AS has_statement_stats \gset
\if :has_statement_stats
SELECT statement_timestamp() AS sampled_at, queryid, calls, total_exec_time,
       rows, shared_blks_hit, shared_blks_read, temp_blks_written
FROM pg_stat_statements
WHERE dbid = (SELECT oid FROM pg_database WHERE datname = current_database())
  AND queryid IS NOT NULL;
\endif
ROLLBACK;
