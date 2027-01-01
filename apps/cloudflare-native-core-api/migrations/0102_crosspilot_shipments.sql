CREATE TABLE crosspilot_shipment_requests (
  owner_id TEXT NOT NULL,
  store_id TEXT NOT NULL,
  order_ref TEXT NOT NULL,
  line_ref TEXT NOT NULL,
  request_id TEXT NOT NULL UNIQUE,
  carrier TEXT NOT NULL,
  tracking TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('queued','claimed','verifying','success','failed')),
  device TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(owner_id,store_id,order_ref),
  FOREIGN KEY(owner_id,store_id,order_ref,line_ref)
    REFERENCES crosspilot_account_orders(owner_id,store_id,order_ref,line_ref) ON DELETE CASCADE
);
CREATE INDEX cp_shipment_poll ON crosspilot_shipment_requests(owner_id,store_id,state,updated_at);
INSERT OR REPLACE INTO runtime_metadata(key,value,updated_at) VALUES('core_schema_version','0102',CURRENT_TIMESTAMP);
