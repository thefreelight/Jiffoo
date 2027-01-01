-- Legacy order rows cannot be attributed to individual customers. Leave them untouched.
CREATE TABLE crosspilot_account_orders (
  owner_id TEXT NOT NULL REFERENCES native_users(id) ON DELETE CASCADE,
  store_id TEXT NOT NULL,
  order_ref TEXT NOT NULL,
  line_ref TEXT NOT NULL,
  payload TEXT NOT NULL CHECK(json_valid(payload)),
  PRIMARY KEY(owner_id, store_id, order_ref, line_ref)
);
INSERT OR REPLACE INTO runtime_metadata(key,value,updated_at)
VALUES('core_schema_version','0101',CURRENT_TIMESTAMP);
