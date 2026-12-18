-- A single-use offer is saved once per account. The order batch reserves its
-- use atomically so two concurrent checkouts cannot both take the discount.
CREATE TABLE native_promotion_claims (
  promotion_id TEXT NOT NULL REFERENCES native_promotions(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES native_users(id) ON DELETE CASCADE,
  claimed_at TEXT NOT NULL,
  PRIMARY KEY (promotion_id, user_id)
);
CREATE TABLE native_promotion_uses (
  promotion_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  order_id TEXT NOT NULL UNIQUE REFERENCES native_order_snapshots(id),
  PRIMARY KEY (promotion_id, user_id),
  FOREIGN KEY (promotion_id, user_id) REFERENCES native_promotion_claims(promotion_id, user_id)
);
INSERT OR REPLACE INTO runtime_metadata (key, value, updated_at)
VALUES ('core_schema_version', '0094', CURRENT_TIMESTAMP);
