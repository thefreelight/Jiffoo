-- Only routing and reconciliation metadata. No contact or address payload.
CREATE TABLE crosspilot_pickups (
 owner_id TEXT NOT NULL, store_id TEXT NOT NULL, order_ref TEXT NOT NULL, line_ref TEXT NOT NULL,
 reference TEXT NOT NULL UNIQUE, provider TEXT NOT NULL CHECK(provider IN ('kuaidi100','yunyang')), carrier TEXT NOT NULL, provider_task TEXT, tracking TEXT,
 state TEXT NOT NULL CHECK(state IN ('submitting','waiting','issued','uncertain','rejected','cancelled')),
 updated_at INTEGER NOT NULL,
 PRIMARY KEY(owner_id,store_id,order_ref),
 FOREIGN KEY(owner_id,store_id,order_ref,line_ref)
 REFERENCES crosspilot_account_orders(owner_id,store_id,order_ref,line_ref) ON DELETE CASCADE
);
-- A duplicate webhook must not re-arm a withdrawn or already claimed job.
CREATE TRIGGER crosspilot_pickup_ready AFTER UPDATE OF state ON crosspilot_pickups
WHEN NEW.state='issued' AND OLD.state<>'issued' AND NEW.tracking IS NOT NULL
BEGIN
 INSERT INTO crosspilot_shipment_requests(owner_id,store_id,order_ref,line_ref,request_id,carrier,tracking,state,updated_at)
 SELECT owner_id,store_id,order_ref,line_ref,NEW.reference,NEW.carrier,NEW.tracking,'queued',NEW.updated_at
 FROM crosspilot_account_orders WHERE owner_id=NEW.owner_id AND store_id=NEW.store_id AND order_ref=NEW.order_ref
 AND line_ref=NEW.line_ref AND json_extract(payload,'$.status')='paid' AND json_extract(payload,'$.writeback')=1
 AND (SELECT COUNT(*) FROM crosspilot_account_orders WHERE owner_id=NEW.owner_id AND store_id=NEW.store_id AND order_ref=NEW.order_ref)=1
 ON CONFLICT(owner_id,store_id,order_ref) DO NOTHING;
END;
CREATE TRIGGER crosspilot_pickup_cancel AFTER UPDATE OF state ON crosspilot_pickups
WHEN NEW.state='cancelled'
BEGIN
 DELETE FROM crosspilot_shipment_requests WHERE owner_id=NEW.owner_id AND store_id=NEW.store_id
 AND order_ref=NEW.order_ref AND tracking=NEW.tracking AND state='queued';
END;
INSERT OR REPLACE INTO runtime_metadata(key,value,updated_at) VALUES('core_schema_version','0103',CURRENT_TIMESTAMP);
