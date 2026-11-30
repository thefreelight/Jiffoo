-- A product copy override may now carry a name, a description, or both.
--
-- The Odoo catalog sync owns the catalog; each B-end overrides what its own
-- storefront shows. Description was the first field a storefront copy override
-- could carry (0070), and its column is NOT NULL — so a row could never hold a
-- name alone, which is the common case: a storefront that shows a product under
-- another name and keeps the synced description. SQLite cannot relax a column
-- constraint in place, so the table is rebuilt with both columns nullable. The
-- admin route deletes a row that would hold neither, so the product falls back
-- to the synced copy on the next read. Sync never writes this table.
--
-- Wrapping in a transaction: on D1 a multi-statement migration is batched, and
-- a failure part-way would otherwise leave the legacy table renamed.
ALTER TABLE native_product_copy_overrides RENAME TO native_product_copy_overrides_legacy;

CREATE TABLE native_product_copy_overrides (
  product_id TEXT PRIMARY KEY,
  description TEXT,
  name TEXT,
  updated_by TEXT,
  updated_at TEXT NOT NULL
);

INSERT INTO native_product_copy_overrides (product_id, description, updated_by, updated_at)
SELECT product_id, description, updated_by, updated_at FROM native_product_copy_overrides_legacy;

DROP TABLE native_product_copy_overrides_legacy;

INSERT OR REPLACE INTO runtime_metadata (key, value, updated_at)
VALUES ('core_schema_version', '0091', CURRENT_TIMESTAMP);
