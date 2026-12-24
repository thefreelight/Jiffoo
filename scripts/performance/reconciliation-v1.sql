\set ON_ERROR_STOP on
BEGIN;
SET LOCAL statement_timeout = '10s';
SELECT 1 / CASE WHEN current_database() = 'jiffoo_core'
  AND (SELECT system_identifier::text FROM pg_control_system()) = :'performance_system_id'
  AND :'batch' IN ('r1','r2','r3')
  AND EXISTS (SELECT 1 FROM public.payment_provider_accounts WHERE namespace='jiffoo-manual' AND "merchantAccount"='store' AND environment='live')
  AND (SELECT count(*) FROM public.plugin_installations WHERE enabled AND "deletedAt" IS NULL AND "pluginSlug" NOT IN ('manual-payment','free-shipping','zero-tax','manual-fulfillment','console-email')) = 0
  THEN 1 ELSE 0 END AS environment_guard;

INSERT INTO public.orders(id,order_number,"userId",status,"paymentStatus","subtotalAmount","totalAmount",currency,"paymentMethod","createdAt","updatedAt")
SELECT 'perf-v1-recon-'|| :'batch' ||'-'|| n, 'PERF-RECON-'|| :'batch' ||'-'|| n,u.id,'PENDING','PENDING',7,7,'USD','manual-payment',
  (statement_timestamp() AT TIME ZONE 'UTC')-interval '2 hours',statement_timestamp() AT TIME ZONE 'UTC'
FROM generate_series(1,8) n CROSS JOIN public.users u WHERE u.email='performance-customer@example.test'
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.payments(id,"orderId","providerKey","paymentMethod","sessionId","idempotencyKey",amount,currency,status,"createdAt","updatedAt","nextReconcileAt")
SELECT o.id,o.id,a."providerKey",'manual-payment','manual_'||o.id||'_'||o.id,o.id,7,'USD','PENDING',o."createdAt",
  statement_timestamp() AT TIME ZONE 'UTC',statement_timestamp()
FROM public.orders o CROSS JOIN public.payment_provider_accounts a
WHERE o.id LIKE 'perf-v1-recon-'|| :'batch' ||'-%' AND a.namespace='jiffoo-manual' AND a."merchantAccount"='store' AND a.environment='live'
ON CONFLICT (id) DO NOTHING;
COMMIT;
