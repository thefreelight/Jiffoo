-- Automatic delivery pool for product redemption codes.
-- Codes minted with delivery_pool = 1 sit in a per-product/variant stock pool
-- and are NOT redeemable until a paid order claims and delivers them via
-- issued_order_id. Existing rows default to delivery_pool = 0 (manual /
-- off-site distribution) so deployed stores see zero behavior change.

ALTER TABLE native_product_redemption_codes
  ADD COLUMN delivery_pool INTEGER NOT NULL DEFAULT 0 CHECK (delivery_pool IN (0, 1));
ALTER TABLE native_product_redemption_codes
  ADD COLUMN issued_order_id TEXT;
ALTER TABLE native_product_redemption_codes
  ADD COLUMN issued_order_item_id TEXT;
ALTER TABLE native_product_redemption_codes
  ADD COLUMN issued_at TEXT;
ALTER TABLE native_product_redemption_codes
  ADD COLUMN batch_label TEXT;

CREATE INDEX IF NOT EXISTS native_product_redemption_codes_pool_idx
  ON native_product_redemption_codes(delivery_pool, active, product_id, variant_id, issued_order_id);

CREATE INDEX IF NOT EXISTS native_product_redemption_codes_issued_order_idx
  ON native_product_redemption_codes(issued_order_id, issued_order_item_id);

INSERT OR REPLACE INTO runtime_metadata (key, value, updated_at)
VALUES ('core_schema_version', '0093', CURRENT_TIMESTAMP);
