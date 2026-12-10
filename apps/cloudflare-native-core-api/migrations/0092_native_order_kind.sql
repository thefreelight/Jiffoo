-- What an order is for the store's figures. The default is a sale. A gift
-- (a sample, a review unit, a replacement) and a test are orders too — they
-- are fulfilled and they take stock — but they are not sales, so the figures
-- that count sales leave them out and show them beside the sales instead.
--
-- The kind lives on the payment record and only an administrator sets it;
-- every change is one row in native_order_audit. An order without a payment
-- record has paid nothing and is not a sale whatever it is called.
ALTER TABLE native_order_metadata ADD COLUMN order_kind TEXT NOT NULL DEFAULT 'normal';

INSERT OR REPLACE INTO runtime_metadata (key, value, updated_at)
VALUES ('core_schema_version', '0092', CURRENT_TIMESTAMP);
