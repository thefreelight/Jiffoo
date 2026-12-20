-- Allow 'yunyang' as a shipping provider_key and 'CANCELLED' as a provider order state.
CREATE TABLE native_shipping_provider_orders_v2 (
  id TEXT PRIMARY KEY,
  provider_key TEXT NOT NULL CHECK (provider_key IN ('kuaidi100', 'fourpx', 'yunyang')),
  merchant_reference TEXT NOT NULL,
  order_id TEXT NOT NULL,
  operation TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('PROCESSING', 'COMPLETED', 'FAILED', 'UNKNOWN', 'CANCELLED')),
  external_order_id TEXT,
  tracking_number TEXT,
  response_json TEXT,
  error_code TEXT,
  error_message TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(provider_key, operation, merchant_reference)
);

INSERT INTO native_shipping_provider_orders_v2
  (id, provider_key, merchant_reference, order_id, operation, request_hash, state, external_order_id, tracking_number, response_json, error_code, error_message, created_at, updated_at)
SELECT
  id, provider_key, merchant_reference, order_id, operation, request_hash, state, external_order_id, tracking_number, response_json, error_code, error_message, created_at, updated_at
FROM native_shipping_provider_orders;

DROP TABLE native_shipping_provider_orders;
ALTER TABLE native_shipping_provider_orders_v2 RENAME TO native_shipping_provider_orders;

CREATE INDEX IF NOT EXISTS native_shipping_provider_orders_state_idx
  ON native_shipping_provider_orders(provider_key, state, updated_at);

CREATE TABLE native_shipping_provider_webhook_events_v2 (
  id TEXT PRIMARY KEY,
  provider_key TEXT NOT NULL CHECK (provider_key IN ('kuaidi100', 'fourpx', 'yunyang')),
  event_hash TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  matched_order_id TEXT,
  processing_state TEXT NOT NULL DEFAULT 'PROCESSING' CHECK (processing_state IN ('PROCESSING', 'APPLIED', 'UNMATCHED', 'FAILED')),
  last_error TEXT,
  received_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(provider_key, event_hash)
);

INSERT INTO native_shipping_provider_webhook_events_v2
  (id, provider_key, event_hash, payload_json, matched_order_id, processing_state, last_error, received_at, updated_at)
SELECT
  id, provider_key, event_hash, payload_json, matched_order_id, processing_state, last_error, received_at, updated_at
FROM native_shipping_provider_webhook_events;

DROP TABLE native_shipping_provider_webhook_events;
ALTER TABLE native_shipping_provider_webhook_events_v2 RENAME TO native_shipping_provider_webhook_events;

INSERT OR REPLACE INTO runtime_metadata (key, value, updated_at)
VALUES ('core_schema_version', '0097', CURRENT_TIMESTAMP);
