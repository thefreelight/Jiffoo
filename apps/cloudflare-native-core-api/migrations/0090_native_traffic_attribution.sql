-- Traffic attribution primitives (core, plugin-agnostic).
--
-- Two facts the core keeps for products built on the traffic collection; the
-- core draws no conclusion from either.
--
-- native_traffic_orders ties an order to the visit that placed it: an order id
-- and a visit row, nothing personal. It is written where an order is created,
-- only while collection is on, and only when the buyer's latest visit was
-- active in the last day. A visitor who is not counted has no visit to tie.
-- When a visit is pruned, its links go with it.
--
-- native_traffic_crawler_daily counts a crawler's page requests per UTC day,
-- storefront host, crawler and path. Only crawlers named in the rules document
-- (crawlerBots) are kept; the core's own defaults name none.
--
-- Timestamps are epoch milliseconds; day is YYYYMMDD in UTC.

CREATE TABLE IF NOT EXISTS native_traffic_orders (
  order_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES native_traffic_sessions(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS native_traffic_orders_session_idx
  ON native_traffic_orders(session_id);

CREATE TABLE IF NOT EXISTS native_traffic_crawler_daily (
  day INTEGER NOT NULL,
  host TEXT NOT NULL,
  bot TEXT NOT NULL,
  path TEXT NOT NULL,
  hits INTEGER NOT NULL DEFAULT 1 CHECK (hits >= 1),
  last_hit_at INTEGER NOT NULL,
  PRIMARY KEY (day, host, bot, path)
);

INSERT OR REPLACE INTO runtime_metadata (key, value, updated_at)
VALUES ('core_schema_version', '0090', CURRENT_TIMESTAMP);
