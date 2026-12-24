\set ON_ERROR_STOP on
BEGIN;
SET LOCAL statement_timeout = '90s';
SELECT 1 / CASE WHEN current_database() = 'jiffoo_core'
  AND (SELECT system_identifier::text FROM pg_control_system()) = :'performance_system_id'
  AND (SELECT count(*) FROM public.users WHERE email = 'performance-customer@example.test' AND role = 'USER') = 1
  THEN 1 ELSE 0 END AS environment_guard;

INSERT INTO public.categories(id, name, slug, "sortOrder", "createdAt", "updatedAt")
SELECT 'perf-v1-category-' || n, 'Performance category ' || n, 'perf-v1-category-' || n, n, timestamp '2025-01-01', timestamp '2025-01-01'
FROM generate_series(0,19) n ON CONFLICT (id) DO NOTHING;

INSERT INTO public.products(id, name, "spuCode", slug, description, "categoryId", "isActive", "productType", "requiresShipping", "createdAt", "updatedAt")
SELECT 'perf-v1-product-' || n, 'Golden ' || CASE WHEN n % 997 = 0 THEN 'quartzneedle' WHEN n % 5 = 0 THEN 'birch' ELSE 'cedar' END || ' ' || lpad(n::text,5,'0'),
  'PERF-V1-' || n, 'perf-v1-' || n, 'Synthetic retail catalog for controlled benchmark work', 'perf-v1-category-' || (n % 20),
  n % 25 <> 0, 'physical', true, timestamp '2025-01-01' + n * interval '1 minute', timestamp '2025-01-01'
FROM generate_series(1,10000) n ON CONFLICT (id) DO NOTHING;

INSERT INTO public.product_variants(id, "productId", name, "skuCode", "salePrice", stock, "sortOrder", "isActive", "createdAt", "updatedAt")
SELECT 'perf-v1-variant-' || n || '-' || v, 'perf-v1-product-' || n, 'Option ' || v, 'PERF-V1-' || n || '-' || v,
  1 + ((n + 17*v) % 4999)::numeric / 100, CASE WHEN (n + v) % 4 = 0 OR n % 41 = 0 THEN 0 ELSE 10 + n % 90 END,
  v, (n + v) % 31 <> 0, timestamp '2025-01-01', timestamp '2025-01-01'
FROM generate_series(1,10000) n CROSS JOIN LATERAL generate_series(1,CASE WHEN n % 50 = 1 THEN 40 ELSE 5 END) v
ON CONFLICT (id) DO NOTHING;

-- These are reporting fixtures, never a payment ledger or a fulfillment replay.
INSERT INTO public.orders(id, order_number, "userId", status, "paymentStatus", "subtotalAmount", "totalAmount",currency,"createdAt","updatedAt")
SELECT 'perf-v1-history-' || n, 'PERF-HIST-' || n, u.id,
  (CASE WHEN n % 9 = 0 THEN 'CANCELLED' WHEN n % 5 = 0 THEN 'SHIPPED' ELSE 'DELIVERED' END)::public."OrderStatus",
  (CASE WHEN n % 9 = 0 THEN 'PENDING' ELSE 'PAID' END)::public."OrderPaymentStatus",
  v."salePrice",v."salePrice",'USD', timestamp '2025-01-01' + n * interval '25 minutes',timestamp '2025-01-01'
FROM generate_series(1,30000) n
JOIN public.product_variants v ON v.id='perf-v1-variant-' || ((n*37 % 10000)+1) || '-1'
CROSS JOIN public.users u WHERE u.email='performance-customer@example.test'
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.order_items(id,"orderId","productId","variantId",quantity,"unitPrice","lineTotal",currency,"catalogSnapshot")
SELECT 'perf-v1-line-' || n, o.id, p.id, v.id, 1, v."salePrice", v."salePrice", 'USD',
  jsonb_build_object('source','order-time','productId',p.id,'variantId',v.id,'productName',p.name,
    'variantName',v.name,'skuCode',v."skuCode",'variantAttributes',v.attributes,'productType',p."productType",
    'productTypeData',p."typeData",'productImages','[]'::jsonb,'productTranslations','{}'::jsonb)
FROM generate_series(1,30000) n
JOIN public.orders o ON o.id='perf-v1-history-' || n
JOIN public.product_variants v ON v.id='perf-v1-variant-' || ((n*37 % 10000)+1) || '-1'
JOIN public.products p ON p.id=v."productId"
ON CONFLICT (id) DO NOTHING;

COMMIT;
SELECT json_build_object(
 'products',(SELECT count(*) FROM public.products WHERE id LIKE 'perf-v1-product-%'),
 'activeProducts',(SELECT count(*) FROM public.products WHERE id LIKE 'perf-v1-product-%' AND "isActive"),
 'variants',(SELECT count(*) FROM public.product_variants WHERE id LIKE 'perf-v1-variant-%'),
 'positiveStockVariants',(SELECT count(*) FROM public.product_variants WHERE id LIKE 'perf-v1-variant-%' AND stock > 0),
 'history',(SELECT count(*) FROM public.orders WHERE id LIKE 'perf-v1-history-%'),
 'lines',(SELECT count(*) FROM public.order_items WHERE id LIKE 'perf-v1-line-%')
);
