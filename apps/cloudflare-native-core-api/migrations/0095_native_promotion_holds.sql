-- A hold follows an unpaid order. Only a settled payment creates a use.
CREATE TABLE native_promotion_holds (
  order_id TEXT PRIMARY KEY REFERENCES native_order_metadata(order_id) ON DELETE CASCADE,
  promotion_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  reserved_at TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'held' CHECK (state IN ('held','released','redeemed')),
  FOREIGN KEY (promotion_id,user_id) REFERENCES native_promotion_claims(promotion_id,user_id)
);
CREATE UNIQUE INDEX native_promotion_one_hold ON native_promotion_holds(promotion_id,user_id) WHERE state='held';

-- Preserve the original clock on existing checkouts. Never reopen a paid or refunded use.
INSERT INTO native_promotion_holds(order_id,promotion_id,user_id,reserved_at,state)
SELECT u.order_id,u.promotion_id,u.user_id,
       COALESCE(json_extract(s.payload,'$.createdAt'),s.source_updated_at),
       CASE WHEN m.cancelled_at IS NOT NULL OR s.status='CANCELLED' THEN 'released' ELSE 'held' END
FROM native_promotion_uses u JOIN native_order_metadata m ON m.order_id=u.order_id
JOIN native_order_snapshots s ON s.id=u.order_id
WHERE m.payment_status='PENDING' AND s.status IN ('PENDING','CANCELLED');

DELETE FROM native_promotion_uses WHERE order_id IN (SELECT order_id FROM native_promotion_holds);
UPDATE native_order_metadata SET promotion_id=NULL WHERE order_id IN (SELECT order_id FROM native_promotion_holds);

CREATE TRIGGER native_promotion_hold_validate BEFORE INSERT ON native_promotion_holds
WHEN EXISTS (SELECT 1 FROM native_promotion_uses WHERE promotion_id=NEW.promotion_id AND user_id=NEW.user_id)
BEGIN
  SELECT RAISE(ABORT,'promotion_already_redeemed');
END;

-- During a rolling upgrade, even an older checkout writing a pending use reserves only.
CREATE TRIGGER native_promotion_pending_compat AFTER INSERT ON native_promotion_uses
WHEN EXISTS (SELECT 1 FROM native_order_metadata WHERE order_id=NEW.order_id AND payment_status='PENDING')
BEGIN
  DELETE FROM native_promotion_uses WHERE order_id=NEW.order_id;
  INSERT INTO native_promotion_holds(order_id,promotion_id,user_id,reserved_at)
    SELECT NEW.order_id,NEW.promotion_id,NEW.user_id,source_updated_at FROM native_order_snapshots WHERE id=NEW.order_id;
  UPDATE native_order_metadata SET promotion_id=NULL WHERE order_id=NEW.order_id;
END;

-- Validate in the same transaction as the provider event, not just before it.
CREATE TRIGGER native_promotion_payment_guard BEFORE UPDATE OF payment_status ON native_order_metadata
WHEN NEW.payment_status='PAID' AND EXISTS (
  SELECT 1 FROM native_promotion_holds WHERE order_id=NEW.order_id AND state='released'
)
BEGIN
  SELECT RAISE(ABORT,'promotion_hold_released');
END;

CREATE TRIGGER native_promotion_consume AFTER UPDATE OF payment_status ON native_order_metadata
WHEN NEW.payment_status='PAID' AND OLD.payment_status='PENDING'
  AND EXISTS (SELECT 1 FROM native_promotion_holds WHERE order_id=NEW.order_id AND state='held')
BEGIN
  INSERT INTO native_promotion_uses(promotion_id,user_id,order_id)
    SELECT promotion_id,user_id,order_id FROM native_promotion_holds WHERE order_id=NEW.order_id;
  UPDATE native_order_metadata SET promotion_id=(SELECT promotion_id FROM native_promotion_holds WHERE order_id=NEW.order_id)
    WHERE order_id=NEW.order_id;
  UPDATE native_promotion_holds SET state='redeemed' WHERE order_id=NEW.order_id;
END;

CREATE TRIGGER native_promotion_release_cancel AFTER UPDATE OF status ON native_order_snapshots
WHEN NEW.status='CANCELLED' AND EXISTS (
  SELECT 1 FROM native_order_metadata WHERE order_id=NEW.id AND payment_status='PENDING'
)
BEGIN
  UPDATE native_promotion_holds SET state='released' WHERE order_id=NEW.id AND state='held';
END;

CREATE TRIGGER native_promotion_close_sessions AFTER UPDATE OF state ON native_promotion_holds
WHEN NEW.state='released' AND OLD.state='held'
BEGIN
  UPDATE native_payment_sessions SET status='EXPIRED', updated_at=CURRENT_TIMESTAMP
    WHERE order_id=NEW.order_id AND status='PENDING';
END;

-- A released reservation can never reopen a payment URL. Only timeouts reach
-- this trigger with a still-pending snapshot. Explicit cancellations keep their reason.
CREATE TRIGGER native_promotion_timeout_close AFTER UPDATE OF state ON native_promotion_holds
WHEN NEW.state='released' AND OLD.state='held' AND EXISTS (
  SELECT 1 FROM native_order_snapshots WHERE id=NEW.order_id AND status='PENDING'
)
BEGIN
  UPDATE native_order_metadata SET cancelled_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),cancel_reason='Payment window expired'
    WHERE order_id=NEW.order_id AND payment_status='PENDING';
  UPDATE native_order_snapshots SET status='CANCELLED',source_updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),
    payload=json_set(payload,'$.status','CANCELLED','$.cancelReason','Payment window expired',
      '$.cancelledAt',strftime('%Y-%m-%dT%H:%M:%fZ','now'),'$.updatedAt',strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    WHERE id=NEW.order_id AND status='PENDING';
END;

CREATE INDEX native_promotion_hold_deadline ON native_promotion_holds(reserved_at) WHERE state='held';
UPDATE native_promotion_holds SET state='released'
 WHERE state='held' AND julianday(reserved_at)<=julianday('now','-1 day');
INSERT OR REPLACE INTO runtime_metadata(key,value,updated_at) VALUES ('core_schema_version','0095',CURRENT_TIMESTAMP);
