-- CreateEnum
CREATE TYPE "FulfillmentUnitKind" AS ENUM ('PHYSICAL', 'DIGITAL', 'SERVICE');

-- CreateEnum
CREATE TYPE "FulfillmentUnitStatus" AS ENUM ('WAITING_FUNDS', 'READY', 'IN_PROGRESS', 'UNKNOWN', 'DELIVERED', 'FAILED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "FulfillmentExecutionStatus" AS ENUM ('PREPARED', 'SUBMITTED', 'UNKNOWN', 'SUCCEEDED', 'NOT_EXECUTED', 'FAILED_CONFIRMED');

-- CreateEnum
CREATE TYPE "FulfillmentObservationDisposition" AS ENUM ('APPLIED', 'REJECTED', 'CONFLICT', 'STALE');

-- CreateEnum
CREATE TYPE "PromotionApplicationScope" AS ENUM ('ORDER', 'ORDER_ITEM', 'FULFILLMENT_UNIT');

-- CreateEnum
CREATE TYPE "RefundPurpose" AS ENUM ('ORDER_REFUND', 'EXCESS_CAPTURE', 'EXTERNAL_RECONCILIATION');

-- CreateEnum
CREATE TYPE "RefundMode" AS ENUM ('PARTIAL', 'FULL');

-- AlterEnum
ALTER TYPE "OrderPaymentStatus" ADD VALUE 'NOT_REQUIRED';

-- AlterEnum
ALTER TYPE "RefundAllocationKind" ADD VALUE 'SHIPPING_TAX';

-- AlterTable
ALTER TABLE "orders" ADD COLUMN     "advancedOrderVersion" INTEGER;

-- AlterTable
ALTER TABLE "promotions" ADD COLUMN     "scope" "PromotionApplicationScope" NOT NULL DEFAULT 'ORDER_ITEM';

-- AlterTable
ALTER TABLE "refund_allocations" ADD COLUMN     "fulfillmentUnitId" TEXT;

-- AlterTable
ALTER TABLE "refunds" ADD COLUMN     "mode" "RefundMode",
ADD COLUMN     "originObservationId" UUID,
ADD COLUMN     "purpose" "RefundPurpose";

-- AlterTable
ALTER TABLE "shipment_items" ADD COLUMN     "fulfillmentUnitId" TEXT,
ADD COLUMN     "orderId" TEXT,
ADD COLUMN     "releasedAt" TIMESTAMPTZ(3);

-- AlterTable
ALTER TABLE "shipments" ADD COLUMN     "requestDigest" BYTEA,
ADD COLUMN     "requestKey" TEXT;

-- CreateTable
CREATE TABLE "fulfillment_units" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "orderItemId" TEXT NOT NULL,
    "ordinal" INTEGER NOT NULL,
    "kind" "FulfillmentUnitKind" NOT NULL,
    "status" "FulfillmentUnitStatus" NOT NULL DEFAULT 'WAITING_FUNDS',
    "revision" INTEGER NOT NULL DEFAULT 0,
    "grossMinor" BIGINT NOT NULL,
    "discountMinor" BIGINT NOT NULL,
    "merchandiseNetMinor" BIGINT NOT NULL,
    "itemTaxMinor" BIGINT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "fulfillment_units_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fulfillment_executions" (
    "id" TEXT NOT NULL,
    "fulfillmentUnitId" TEXT NOT NULL,
    "sequence" INTEGER NOT NULL,
    "requestKey" TEXT NOT NULL,
    "inputDigest" BYTEA NOT NULL,
    "providerScope" TEXT NOT NULL,
    "installationId" TEXT,
    "installationGeneration" BIGINT,
    "shipmentItemId" TEXT,
    "status" "FulfillmentExecutionStatus" NOT NULL DEFAULT 'PREPARED',
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "finalizedAt" TIMESTAMPTZ(3),

    CONSTRAINT "fulfillment_executions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fulfillment_observations" (
    "id" TEXT NOT NULL,
    "executionId" TEXT NOT NULL,
    "sourceScope" TEXT NOT NULL,
    "sourceEventKey" TEXT NOT NULL,
    "sourceRevision" BIGINT,
    "observedAt" TIMESTAMPTZ(3),
    "receivedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "evidenceDigest" BYTEA NOT NULL,
    "evidence" JSONB NOT NULL,
    "disposition" "FulfillmentObservationDisposition" NOT NULL,
    "outcome" "FulfillmentExecutionStatus",

    CONSTRAINT "fulfillment_observations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "fulfillment_units_orderId_status_idx" ON "fulfillment_units"("orderId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "fulfillment_units_orderItemId_ordinal_key" ON "fulfillment_units"("orderItemId", "ordinal");

-- CreateIndex
CREATE UNIQUE INDEX "fulfillment_units_id_orderId_orderItemId_key" ON "fulfillment_units"("id", "orderId", "orderItemId");

-- CreateIndex
CREATE UNIQUE INDEX "fulfillment_executions_requestKey_key" ON "fulfillment_executions"("requestKey");

-- CreateIndex
CREATE INDEX "fulfillment_executions_status_updatedAt_idx" ON "fulfillment_executions"("status", "updatedAt");

-- CreateIndex
CREATE UNIQUE INDEX "fulfillment_executions_fulfillmentUnitId_sequence_key" ON "fulfillment_executions"("fulfillmentUnitId", "sequence");

-- CreateIndex
CREATE INDEX "fulfillment_observations_executionId_receivedAt_idx" ON "fulfillment_observations"("executionId", "receivedAt");

-- CreateIndex
CREATE UNIQUE INDEX "fulfillment_observations_executionId_sourceScope_sourceEven_key" ON "fulfillment_observations"("executionId", "sourceScope", "sourceEventKey", "evidenceDigest");

-- CreateIndex
CREATE INDEX "refund_allocations_fulfillmentUnitId_kind_idx" ON "refund_allocations"("fulfillmentUnitId", "kind");

-- CreateIndex
CREATE UNIQUE INDEX "refunds_originObservationId_key" ON "refunds"("originObservationId");

-- CreateIndex
CREATE INDEX "shipment_items_fulfillmentUnitId_idx" ON "shipment_items"("fulfillmentUnitId");

-- CreateIndex
CREATE UNIQUE INDEX "shipment_items_id_fulfillmentUnitId_key" ON "shipment_items"("id", "fulfillmentUnitId");

-- CreateIndex
CREATE UNIQUE INDEX "shipments_id_orderId_key" ON "shipments"("id", "orderId");

-- CreateIndex
CREATE UNIQUE INDEX "shipments_orderId_requestKey_key" ON "shipments"("orderId", "requestKey");

-- AddForeignKey
ALTER TABLE "shipment_items" ADD CONSTRAINT "shipment_items_shipmentId_orderId_fkey" FOREIGN KEY ("shipmentId", "orderId") REFERENCES "shipments"("id", "orderId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "shipment_items" ADD CONSTRAINT "shipment_items_fulfillmentUnitId_orderId_orderItemId_fkey" FOREIGN KEY ("fulfillmentUnitId", "orderId", "orderItemId") REFERENCES "fulfillment_units"("id", "orderId", "orderItemId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "fulfillment_units" ADD CONSTRAINT "fulfillment_units_orderItemId_orderId_fkey" FOREIGN KEY ("orderItemId", "orderId") REFERENCES "order_items"("id", "orderId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "fulfillment_executions" ADD CONSTRAINT "fulfillment_executions_fulfillmentUnitId_fkey" FOREIGN KEY ("fulfillmentUnitId") REFERENCES "fulfillment_units"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "fulfillment_executions" ADD CONSTRAINT "fulfillment_executions_shipmentItemId_fulfillmentUnitId_fkey" FOREIGN KEY ("shipmentItemId", "fulfillmentUnitId") REFERENCES "shipment_items"("id", "fulfillmentUnitId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "fulfillment_observations" ADD CONSTRAINT "fulfillment_observations_executionId_fkey" FOREIGN KEY ("executionId") REFERENCES "fulfillment_executions"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_originObservationId_fkey" FOREIGN KEY ("originObservationId") REFERENCES "refund_observations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refund_allocations" ADD CONSTRAINT "refund_allocations_fulfillmentUnitId_orderId_orderItemId_fkey" FOREIGN KEY ("fulfillmentUnitId", "orderId", "orderItemId") REFERENCES "fulfillment_units"("id", "orderId", "orderItemId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- PostgreSQL-only invariants. The Core executor owns the transaction.
-- Existing enum columns are compared as text when using values added above.
CREATE UNIQUE INDEX shipment_items_one_effective_unit
  ON public.shipment_items ("fulfillmentUnitId")
  WHERE "fulfillmentUnitId" IS NOT NULL AND "releasedAt" IS NULL;
CREATE UNIQUE INDEX fulfillment_executions_one_open_per_unit
  ON public.fulfillment_executions ("fulfillmentUnitId")
  WHERE status IN ('PREPARED', 'SUBMITTED', 'UNKNOWN');
CREATE UNIQUE INDEX fulfillment_executions_one_success_per_unit
  ON public.fulfillment_executions ("fulfillmentUnitId")
  WHERE status = 'SUCCEEDED';

ALTER TABLE public.orders ADD CONSTRAINT orders_advanced_version_check
  CHECK ("advancedOrderVersion" IS NULL OR "advancedOrderVersion" = 1);
ALTER TABLE public.fulfillment_units ADD CONSTRAINT fulfillment_unit_shape_check
  CHECK (ordinal > 0 AND revision >= 0 AND "grossMinor" >= 0
    AND "discountMinor" BETWEEN 0 AND "grossMinor"
    AND "merchandiseNetMinor" BETWEEN 0 AND "grossMinor" - "discountMinor"
    AND "itemTaxMinor" >= 0);
ALTER TABLE public.fulfillment_executions ADD CONSTRAINT fulfillment_execution_shape_check
  CHECK (sequence > 0 AND btrim("requestKey") <> '' AND btrim("providerScope") <> ''
    AND octet_length("inputDigest") = 32
    AND ("installationId" IS NULL) = ("installationGeneration" IS NULL)
    AND ("installationId" IS NULL OR btrim("installationId") <> '')
    AND ("installationGeneration" IS NULL OR "installationGeneration" >= 0)
    AND (status IN ('SUCCEEDED','NOT_EXECUTED','FAILED_CONFIRMED')) = ("finalizedAt" IS NOT NULL));
ALTER TABLE public.fulfillment_observations ADD CONSTRAINT fulfillment_observation_shape_check
  CHECK (btrim("sourceScope") <> '' AND btrim("sourceEventKey") <> ''
    AND octet_length("evidenceDigest") = 32 AND jsonb_typeof(evidence) = 'object'
    AND (disposition = 'APPLIED') = (outcome IS NOT NULL));
ALTER TABLE public.shipments ADD CONSTRAINT shipment_request_shape_check
  CHECK (("requestKey" IS NULL AND "requestDigest" IS NULL)
    OR ("requestKey" IS NOT NULL AND btrim("requestKey") <> ''
      AND "requestDigest" IS NOT NULL AND octet_length("requestDigest") = 32));
ALTER TABLE public.shipment_items ADD CONSTRAINT shipment_item_unit_shape_check
  CHECK (("fulfillmentUnitId" IS NULL AND "orderId" IS NULL AND "releasedAt" IS NULL)
    OR ("fulfillmentUnitId" IS NOT NULL AND "orderId" IS NOT NULL AND quantity = 1));
ALTER TABLE public.refunds ADD CONSTRAINT refund_purpose_shape_check
  CHECK (("purpose" IS NOT DISTINCT FROM 'ORDER_REFUND') = ("mode" IS NOT NULL)
    AND ("purpose" IS NULL OR ("origin" = 'PROVIDER_OBSERVED') = ("originObservationId" IS NOT NULL))
    AND ("purpose" IS DISTINCT FROM 'EXTERNAL_RECONCILIATION' OR "origin" = 'PROVIDER_OBSERVED')
    AND ("purpose" IS DISTINCT FROM 'ORDER_REFUND' OR "origin" <> 'PROVIDER_OBSERVED'));

ALTER TABLE public.refund_allocations DROP CONSTRAINT refund_allocation_component_check;
ALTER TABLE public.refund_allocations ADD CONSTRAINT refund_allocation_component_check
  CHECK (amount > 0
    AND (kind::text IN ('ITEM_MERCHANDISE','ITEM_TAX')) = ("orderItemId" IS NOT NULL)
    AND ("fulfillmentUnitId" IS NULL OR "orderItemId" IS NOT NULL)
    AND (quantity IS NULL OR (quantity > 0 AND
      (("fulfillmentUnitId" IS NULL AND kind::text = 'ITEM_MERCHANDISE')
      OR ("fulfillmentUnitId" IS NOT NULL AND quantity = 1 AND kind::text IN ('ITEM_MERCHANDISE','ITEM_TAX')))))
    AND "componentKey" = kind::text || COALESCE(':' || "orderItemId", '')
      || COALESCE(':unit:' || "fulfillmentUnitId", ''));

ALTER TABLE public.promotion_redemptions DROP CONSTRAINT promotion_redemption_lifecycle_check;
ALTER TABLE public.promotion_redemptions ADD CONSTRAINT promotion_redemption_lifecycle_check
  CHECK ("promotionVersion" > 0 AND currency ~ '^[A-Z]{3}$' AND "discountAmount" > 0
    AND jsonb_typeof(allocation) IN ('array','object')
    AND ((status = 'RESERVED' AND "resolvedAt" IS NULL AND "captureId" IS NULL)
      OR (status = 'CONSUMED' AND "resolvedAt" IS NOT NULL)
      OR (status = 'RELEASED' AND "resolvedAt" IS NOT NULL AND "captureId" IS NULL)));

-- A guarded zero-value order has no capture. Monetary facts use the order's
-- original supported currency; this migration does not expand currency support.
CREATE FUNCTION public.core_order_minor_scale(currency_code text) RETURNS numeric
LANGUAGE sql IMMUTABLE STRICT AS $$
  SELECT CASE WHEN currency_code IN ('JPY','KRW','VND') THEN 1 ELSE 100 END::numeric
$$;

CREATE FUNCTION public.core_advanced_order_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'order_shipping_addresses' THEN
    IF EXISTS (SELECT 1 FROM public.orders WHERE id = OLD."orderId" AND "advancedOrderVersion" = 1) THEN
      RAISE EXCEPTION 'Advanced order address evidence is retained' USING ERRCODE = '23514';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'INSERT' AND NEW."advancedOrderVersion" IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'New orders require the advanced purchase snapshot' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW."advancedOrderVersion" IS DISTINCT FROM OLD."advancedOrderVersion"
    OR (OLD."advancedOrderVersion" = 1 AND
      (NEW.currency, NEW."subtotalAmount", NEW."discountAmount", NEW."shippingAmount",
       NEW."taxAmount", NEW."totalAmount", NEW."taxInclusive", NEW."unpaidExpiresAt", NEW."shippingMethod")
      IS DISTINCT FROM
      (OLD.currency, OLD."subtotalAmount", OLD."discountAmount", OLD."shippingAmount",
       OLD."taxAmount", OLD."totalAmount", OLD."taxInclusive", OLD."unpaidExpiresAt", OLD."shippingMethod"))) THEN
    RAISE EXCEPTION 'Advanced order transaction terms are immutable' USING ERRCODE = '23514';
  END IF;
  IF NEW."paymentStatus"::text = 'NOT_REQUIRED' AND
    (NEW."advancedOrderVersion" IS DISTINCT FROM 1 OR NEW."totalAmount" <> 0) THEN
    RAISE EXCEPTION 'Payment is not required only for an advanced zero-value order' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER advanced_order_guard BEFORE INSERT OR UPDATE ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.core_advanced_order_guard();
CREATE TRIGGER advanced_address_retention BEFORE DELETE ON public.order_shipping_addresses
  FOR EACH ROW EXECUTE FUNCTION public.core_advanced_order_guard();

CREATE FUNCTION public.core_accepted_capture_amount_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."eventType" = 'SUCCEEDED' AND NOT NEW."refundRequired" AND EXISTS (
    SELECT 1 FROM public.orders o WHERE o.id = NEW."orderId" AND o."advancedOrderVersion" = 1
      AND (o."totalAmount" <= 0 OR o."totalAmount" <> NEW.amount OR o.currency <> NEW.currency)
  ) THEN
    RAISE EXCEPTION 'Accepted capture must equal the original payable order total' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER advanced_accepted_capture_amount BEFORE INSERT OR UPDATE ON public.payment_ledger
  FOR EACH ROW EXECUTE FUNCTION public.core_accepted_capture_amount_guard();

CREATE FUNCTION public.core_fulfillment_identity_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR TG_TABLE_NAME = 'fulfillment_observations' THEN
    RAISE EXCEPTION 'Fulfillment facts are retained' USING ERRCODE = '23514';
  END IF;
  IF TG_TABLE_NAME = 'fulfillment_units' THEN
    IF (to_jsonb(NEW) - ARRAY['status','revision','updatedAt']) IS DISTINCT FROM
       (to_jsonb(OLD) - ARRAY['status','revision','updatedAt'])
       OR NEW.revision < OLD.revision
       OR (NEW.status IS DISTINCT FROM OLD.status AND NEW.revision <= OLD.revision)
       OR (OLD.status IN ('DELIVERED','CANCELLED') AND NEW.status IS DISTINCT FROM OLD.status) THEN
      RAISE EXCEPTION 'Invalid fulfillment unit identity or revision change' USING ERRCODE = '23514';
    END IF;
  ELSE
    IF (to_jsonb(NEW) - ARRAY['status','updatedAt','finalizedAt']) IS DISTINCT FROM
       (to_jsonb(OLD) - ARRAY['status','updatedAt','finalizedAt'])
       OR (OLD.status IN ('SUCCEEDED','NOT_EXECUTED','FAILED_CONFIRMED')
         AND (NEW.status, NEW."finalizedAt") IS DISTINCT FROM (OLD.status, OLD."finalizedAt"))
       OR (OLD.status IN ('SUBMITTED','UNKNOWN') AND NEW.status = 'PREPARED') THEN
      RAISE EXCEPTION 'Invalid fulfillment execution identity or terminal change' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER fulfillment_unit_identity BEFORE UPDATE OR DELETE ON public.fulfillment_units
  FOR EACH ROW EXECUTE FUNCTION public.core_fulfillment_identity_guard();
CREATE TRIGGER fulfillment_execution_identity BEFORE UPDATE OR DELETE ON public.fulfillment_executions
  FOR EACH ROW EXECUTE FUNCTION public.core_fulfillment_identity_guard();
CREATE TRIGGER fulfillment_observation_append_only BEFORE UPDATE OR DELETE ON public.fulfillment_observations
  FOR EACH ROW EXECUTE FUNCTION public.core_fulfillment_identity_guard();

CREATE FUNCTION public.core_shipment_unit_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  parent_id text;
  advanced integer;
  parent_status text;
  dispatched_at timestamptz;
BEGIN
  IF TG_TABLE_NAME = 'shipments' THEN
    SELECT "advancedOrderVersion" INTO advanced FROM public.orders WHERE id = NEW."orderId";
    IF advanced = 1 AND (NEW."requestKey" IS NULL OR NEW."requestDigest" IS NULL) THEN
      RAISE EXCEPTION 'Advanced shipment requires an idempotent request' USING ERRCODE = '23514';
    END IF;
    IF TG_OP = 'UPDATE' AND OLD."requestKey" IS NOT NULL AND (
      (NEW."orderId", NEW."requestKey", NEW."requestDigest") IS DISTINCT FROM
      (OLD."orderId", OLD."requestKey", OLD."requestDigest")
      OR (OLD."shippedAt" IS NOT NULL AND NEW."shippedAt" IS DISTINCT FROM OLD."shippedAt")
      OR (OLD.status::text IN ('SHIPPED','DELIVERED') AND NEW.status::text NOT IN ('SHIPPED','DELIVERED'))) THEN
      RAISE EXCEPTION 'Shipment identity and dispatch evidence are immutable' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF OLD."fulfillmentUnitId" IS NOT NULL THEN
      RAISE EXCEPTION 'Unit shipment evidence is retained' USING ERRCODE = '23514';
    END IF;
    RETURN OLD;
  END IF;
  SELECT s."orderId", o."advancedOrderVersion", s.status::text, s."shippedAt"
    INTO parent_id, advanced, parent_status, dispatched_at
  FROM public.shipments s JOIN public.orders o ON o.id = s."orderId"
  WHERE s.id = NEW."shipmentId" FOR UPDATE OF s;
  IF advanced = 1 AND (NEW."orderId" IS DISTINCT FROM parent_id OR NOT EXISTS (
    SELECT 1 FROM public.fulfillment_units u
    WHERE u.id = NEW."fulfillmentUnitId" AND u.kind = 'PHYSICAL'
      AND u."orderId" = parent_id AND u."orderItemId" = NEW."orderItemId"
      AND (TG_OP <> 'INSERT' OR u.status NOT IN ('WAITING_FUNDS','CANCELLED','DELIVERED'))
  )) THEN
    RAISE EXCEPTION 'Advanced shipment item must identify its physical unit' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'INSERT' AND NEW."fulfillmentUnitId" IS NOT NULL AND
    (NEW."releasedAt" IS NOT NULL OR parent_status <> 'PENDING' OR dispatched_at IS NOT NULL) THEN
    RAISE EXCEPTION 'Only a pending package can allocate a unit' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD."fulfillmentUnitId" IS NOT NULL AND (
    (to_jsonb(NEW) - ARRAY['releasedAt','updatedAt']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['releasedAt','updatedAt'])
    OR (NEW."releasedAt" IS DISTINCT FROM OLD."releasedAt" AND
      (OLD."releasedAt" IS NOT NULL OR NEW."releasedAt" IS NULL
        OR parent_status <> 'CANCELLED' OR dispatched_at IS NOT NULL))) THEN
    RAISE EXCEPTION 'Only pre-dispatch cancellation can release a shipment unit' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER shipment_request_guard BEFORE INSERT OR UPDATE ON public.shipments
  FOR EACH ROW EXECUTE FUNCTION public.core_shipment_unit_guard();
CREATE TRIGGER shipment_item_unit_guard BEFORE INSERT OR UPDATE OR DELETE ON public.shipment_items
  FOR EACH ROW EXECUTE FUNCTION public.core_shipment_unit_guard();

CREATE FUNCTION public.core_fulfillment_execution_shipment_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.fulfillment_units u WHERE u.id = NEW."fulfillmentUnitId"
       AND (u.kind = 'PHYSICAL') = (NEW."shipmentItemId" IS NOT NULL))
    OR (NEW."shipmentItemId" IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.shipment_items i WHERE i.id = NEW."shipmentItemId" AND i."releasedAt" IS NULL
    )) THEN
    RAISE EXCEPTION 'Fulfillment execution must use the active physical shipment allocation, when physical' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER fulfillment_execution_shipment_guard BEFORE INSERT ON public.fulfillment_executions
  FOR EACH ROW EXECUTE FUNCTION public.core_fulfillment_execution_shipment_guard();

CREATE FUNCTION public.core_check_execution_evidence() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.fulfillment_executions e WHERE e.id = NEW.id
       AND e.status IN ('SUCCEEDED','NOT_EXECUTED','FAILED_CONFIRMED') AND NOT EXISTS (
         SELECT 1 FROM public.fulfillment_observations o
         WHERE o."executionId" = e.id AND o.disposition = 'APPLIED' AND o.outcome = e.status
       )) THEN
    RAISE EXCEPTION 'Terminal execution must have matching applied evidence' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END
$$;
CREATE CONSTRAINT TRIGGER fulfillment_execution_evidence_required AFTER INSERT OR UPDATE ON public.fulfillment_executions
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.core_check_execution_evidence();

CREATE FUNCTION public.core_refund_snapshot_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  excess boolean;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Refund facts are retained' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'UPDATE' AND
    (NEW."orderId", NEW."paymentId", NEW."paymentLedgerId", NEW.amount, NEW.currency, NEW."purpose",
     NEW."mode", NEW."origin", NEW."originObservationId", NEW."idempotencyKey", NEW."requestFingerprint",
     NEW.metadata -> 'allocationBasis')
    IS DISTINCT FROM
    (OLD."orderId", OLD."paymentId", OLD."paymentLedgerId", OLD.amount, OLD.currency, OLD."purpose",
     OLD."mode", OLD."origin", OLD."originObservationId", OLD."idempotencyKey", OLD."requestFingerprint",
     OLD.metadata -> 'allocationBasis') THEN
    RAISE EXCEPTION 'Refund request and allocation basis are immutable' USING ERRCODE = '23514';
  END IF;
  IF NEW."purpose" IS NULL THEN
    IF TG_OP = 'INSERT' THEN
      RAISE EXCEPTION 'New refund requires a purpose' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  SELECT l."refundRequired" INTO excess FROM public.payment_ledger l WHERE l.id = NEW."paymentLedgerId";
  IF excess IS NULL OR excess <> (NEW."purpose" = 'EXCESS_CAPTURE') THEN
    RAISE EXCEPTION 'Refund purpose does not match capture class' USING ERRCODE = '23514';
  END IF;
  IF NEW."origin" = 'PROVIDER_OBSERVED' AND NOT EXISTS (
    SELECT 1 FROM public.refund_observations o
    JOIN public.payment_ledger l ON l.id = NEW."paymentLedgerId"
    WHERE o.id = NEW."originObservationId" AND o.verification = 'VERIFIED'
      AND o."observedStatus" IN ('PENDING','SUCCEEDED') AND o."captureId" = l.id
      AND o."providerKey" = NEW."providerKey" AND o."providerPaymentId" = l."providerPaymentId"
      AND o."providerRefundId" = NEW."providerRefundId" AND o.amount = NEW.amount AND o.currency = NEW.currency
  ) THEN
    RAISE EXCEPTION 'Observed refund requires verified evidence for its capture' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER refund_snapshot_guard BEFORE INSERT OR UPDATE OR DELETE ON public.refunds
  FOR EACH ROW EXECUTE FUNCTION public.core_refund_snapshot_guard();

CREATE FUNCTION public.core_refund_allocation_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  refund_purpose text;
  refund_mode text;
  advanced integer;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'Refund allocations are immutable' USING ERRCODE = '23514';
  END IF;
  SELECT r."purpose"::text, r."mode"::text, o."advancedOrderVersion"
    INTO refund_purpose, refund_mode, advanced
  FROM public.refunds r JOIN public.orders o ON o.id = r."orderId"
  WHERE r.id = NEW."refundId";
  IF refund_purpose IS NULL OR (refund_purpose <> 'ORDER_REFUND' AND NEW.kind::text <> 'UNALLOCATED')
    OR (refund_purpose = 'ORDER_REFUND' AND (
      NEW.kind::text = 'ORDER_TAX'
      OR (refund_mode = 'PARTIAL' AND NEW.kind::text = 'UNALLOCATED')
      OR (advanced = 1 AND NEW.kind::text IN ('ITEM_MERCHANDISE','ITEM_TAX') AND NEW."fulfillmentUnitId" IS NULL)
    )) THEN
    RAISE EXCEPTION 'Allocation kind or ownership does not match refund policy' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER refund_allocation_guard BEFORE INSERT OR UPDATE OR DELETE ON public.refund_allocations
  FOR EACH ROW EXECUTE FUNCTION public.core_refund_allocation_guard();

CREATE FUNCTION public.core_refund_request_purpose_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF (TG_OP = 'INSERT' OR NEW.status::text = 'SUBMITTING') AND NOT EXISTS (
    SELECT 1 FROM public.refunds r WHERE r.id = NEW."refundId"
      AND r."origin" = 'PROVIDER_REQUESTED'
      AND (r."purpose" IN ('ORDER_REFUND','EXCESS_CAPTURE')
        OR (TG_OP = 'UPDATE' AND r."purpose" IS NULL AND EXISTS (
          SELECT 1 FROM public.payment_ledger l WHERE l.id = r."paymentLedgerId"
            AND EXISTS (SELECT 1 FROM public.refund_allocations a WHERE a."refundId" = r.id)
            AND NOT EXISTS (SELECT 1 FROM public.refund_allocations a WHERE a."refundId" = r.id
              AND (l."refundRequired" <> (a.kind::text = 'UNALLOCATED')))
        )))
  ) THEN
    RAISE EXCEPTION 'Only approved outbound refund purposes can be submitted' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER refund_request_purpose_guard BEFORE INSERT OR UPDATE ON public.provider_refund_requests
  FOR EACH ROW EXECUTE FUNCTION public.core_refund_request_purpose_guard();

-- Deferred checks read the final transaction state, never an intermediate row order.
CREATE FUNCTION public.core_check_fulfillment_line() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  line_id text;
  line public.order_items%ROWTYPE;
  parent public.orders%ROWTYPE;
  totals record;
  scale numeric;
BEGIN
  line_id := CASE WHEN TG_TABLE_NAME = 'order_items' THEN to_jsonb(NEW)->>'id' ELSE to_jsonb(NEW)->>'orderItemId' END;
  SELECT * INTO STRICT line FROM public.order_items WHERE id = line_id;
  SELECT * INTO STRICT parent FROM public.orders WHERE id = line."orderId";
  IF parent."advancedOrderVersion" IS NULL AND TG_TABLE_NAME = 'order_items' THEN RETURN NULL; END IF;
  scale := public.core_order_minor_scale(parent.currency);
  SELECT count(*) AS n, max(ordinal) AS last_ordinal, sum("grossMinor") AS gross,
    sum("discountMinor") AS discount, sum("itemTaxMinor") AS tax,
    bool_and("merchandiseNetMinor" = "grossMinor" - "discountMinor" -
      CASE WHEN parent."taxInclusive" THEN "itemTaxMinor" ELSE 0 END) AS nets_match,
    bool_or(kind = 'PHYSICAL') AS physical
    INTO totals FROM public.fulfillment_units WHERE "orderItemId" = line_id;
  IF parent."advancedOrderVersion" IS DISTINCT FROM 1 OR line.quantity < 1 OR totals.n <> line.quantity
    OR totals.last_ordinal <> line.quantity OR line.currency <> parent.currency
    OR totals.gross <> line."lineTotal" * scale OR totals.discount <> line."discountAmount" * scale
    OR totals.tax <> line."taxAmount" * scale OR NOT totals.nets_match
    OR line."fulfillmentData" IS NOT NULL
    OR num_nonnulls(line."shippingFirstName", line."shippingLastName", line."shippingPhone",
       line."shippingEmail", line."shippingAddressLine1", line."shippingAddressLine2",
       line."shippingCity", line."shippingState", line."shippingCountry", line."shippingPostalCode") <> 0
    OR (totals.physical AND NOT EXISTS (
       SELECT 1 FROM public.order_shipping_addresses a WHERE a."orderId" = parent.id
    )) THEN
    RAISE EXCEPTION 'Order line does not match its immutable fulfillment unit plan' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END
$$;
CREATE CONSTRAINT TRIGGER fulfillment_line_units_required AFTER INSERT ON public.order_items
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.core_check_fulfillment_line();
CREATE CONSTRAINT TRIGGER fulfillment_unit_matches_line AFTER INSERT ON public.fulfillment_units
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.core_check_fulfillment_line();

CREATE FUNCTION public.core_promotion_snapshot_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  parent public.orders%ROWTYPE;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Promotion redemption evidence is retained' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'UPDATE' AND (
    (to_jsonb(NEW) - ARRAY['status','resolvedAt','captureId']) IS DISTINCT FROM
    (to_jsonb(OLD) - ARRAY['status','resolvedAt','captureId'])
    OR (OLD.status <> 'RESERVED' AND (NEW.status,NEW."resolvedAt",NEW."captureId")
       IS DISTINCT FROM (OLD.status,OLD."resolvedAt",OLD."captureId"))) THEN
    RAISE EXCEPTION 'Promotion redemption evidence is immutable' USING ERRCODE = '23514';
  END IF;
  SELECT * INTO STRICT parent FROM public.orders WHERE id = NEW."orderId";
  IF NEW.currency <> parent.currency OR (parent."advancedOrderVersion" = 1 AND (
      jsonb_typeof(NEW.allocation) <> 'object' OR NEW.allocation -> 'version' IS DISTINCT FROM '2'::jsonb))
    OR (NEW.status = 'CONSUMED' AND NEW."captureId" IS NULL AND
        (parent."advancedOrderVersion" IS DISTINCT FROM 1 OR parent."paymentStatus"::text <> 'NOT_REQUIRED'
          OR parent."totalAmount" <> 0))
    OR (NEW."captureId" IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.payment_ledger p
      WHERE p.id = NEW."captureId" AND p."orderId" = NEW."orderId"
        AND p."eventType" = 'SUCCEEDED' AND NOT p."refundRequired" AND p.currency = NEW.currency
    )) THEN
    RAISE EXCEPTION 'Promotion redemption is inconsistent with the original order or funding' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'INSERT' AND parent."advancedOrderVersion" = 1 AND NOT EXISTS (
    SELECT 1 FROM public.promotions p WHERE p.id = NEW."promotionId" AND p.version = NEW."promotionVersion"
      AND p.scope::text = NEW.allocation #>> '{source,scope}'
      AND p."ownerKey" = NEW.allocation #>> '{source,ownerKey}'
      AND p."campaignRef" = NEW.allocation #>> '{source,campaignRef}'
      AND p."eligibilityRevision" = NEW.allocation #>> '{source,eligibilityRevision}'
  ) THEN
    RAISE EXCEPTION 'Promotion allocation must match the published scope and revision' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER promotion_snapshot_guard BEFORE INSERT OR UPDATE OR DELETE ON public.promotion_redemptions
  FOR EACH ROW EXECUTE FUNCTION public.core_promotion_snapshot_guard();

CREATE FUNCTION public.core_check_advanced_order_money() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  parent public.orders%ROWTYPE;
  redemption public.promotion_redemptions%ROWTYPE;
  scale numeric;
  shipping_net numeric;
  shipping_tax numeric;
  totals record;
  allocation_total numeric;
  allocation_rows bigint;
  matched_rows bigint;
  source_scope text;
BEGIN
  SELECT * INTO STRICT parent FROM public.orders
    WHERE id = CASE WHEN TG_TABLE_NAME = 'orders' THEN to_jsonb(NEW)->>'id' ELSE to_jsonb(NEW)->>'orderId' END;
  IF parent."advancedOrderVersion" IS NULL THEN RETURN NULL; END IF;
  scale := public.core_order_minor_scale(parent.currency);
  IF parent."checkoutTerms"->'version' IS DISTINCT FROM '2'::jsonb
    OR COALESCE(parent."checkoutTerms"->>'shippingNetMinor','') !~ '^(0|[1-9][0-9]{0,18})$'
    OR COALESCE(parent."checkoutTerms"->>'shippingTaxMinor','') !~ '^(0|[1-9][0-9]{0,18})$' THEN
    RAISE EXCEPTION 'Order requires an original shipping and tax allocation' USING ERRCODE = '23514';
  END IF;
  shipping_net := (parent."checkoutTerms"->>'shippingNetMinor')::numeric;
  shipping_tax := (parent."checkoutTerms"->>'shippingTaxMinor')::numeric;
  SELECT count(*) AS n, sum("grossMinor") AS gross, sum("discountMinor") AS discount,
    sum("itemTaxMinor") AS tax, sum("merchandiseNetMinor"::numeric + "itemTaxMinor") AS merchandise
    INTO totals FROM public.fulfillment_units WHERE "orderId" = parent.id;
  IF totals.n = 0 OR totals.gross <> parent."subtotalAmount" * scale
    OR totals.discount <> parent."discountAmount" * scale
    OR totals.tax + shipping_tax <> parent."taxAmount" * scale
    OR shipping_net + (CASE WHEN parent."taxInclusive" THEN shipping_tax ELSE 0 END) <> parent."shippingAmount" * scale
    OR totals.merchandise + shipping_net + shipping_tax <> parent."totalAmount" * scale THEN
    RAISE EXCEPTION 'Order monetary allocations do not conserve original terms' USING ERRCODE = '23514';
  END IF;
  FOR redemption IN SELECT * FROM public.promotion_redemptions WHERE "orderId" = parent.id LOOP
    source_scope := redemption.allocation #>> '{source,scope}';
    IF COALESCE(source_scope,'') NOT IN ('ORDER','ORDER_ITEM','FULFILLMENT_UNIT')
      OR redemption.allocation #>> '{source,promotionVersion}' IS DISTINCT FROM redemption."promotionVersion"::text
      OR COALESCE(redemption.allocation #>> '{source,ownerKey}','') = ''
      OR COALESCE(redemption.allocation #>> '{source,campaignRef}','') = ''
      OR COALESCE(redemption.allocation #>> '{source,eligibilityRevision}','') = ''
      OR jsonb_typeof(redemption.allocation -> 'qualification') IS DISTINCT FROM 'object'
      OR jsonb_typeof(redemption.allocation -> 'ruleSnapshot') IS DISTINCT FROM 'object'
      OR jsonb_typeof(redemption.allocation -> 'selectedUnits') IS DISTINCT FROM 'array' THEN
      RAISE EXCEPTION 'Incomplete original promotion evidence' USING ERRCODE = '23514';
    END IF;
    SELECT count(*), count(DISTINCT u.id),
      sum(CASE WHEN x."amountMinor" ~ '^(0|[1-9][0-9]{0,18})$' THEN x."amountMinor"::numeric ELSE -1 END)
      INTO allocation_rows, matched_rows, allocation_total
    FROM jsonb_to_recordset(redemption.allocation -> 'selectedUnits') x("unitId" text, "orderItemId" text, "amountMinor" text)
    LEFT JOIN public.fulfillment_units u ON u.id = x."unitId" AND u."orderId" = parent.id
      AND u."orderItemId" = x."orderItemId";
    IF allocation_rows = 0 OR matched_rows <> allocation_rows
      OR allocation_total IS DISTINCT FROM redemption."discountAmount" * scale
      OR EXISTS (SELECT 1 FROM jsonb_to_recordset(redemption.allocation -> 'selectedUnits') x("amountMinor" text)
        WHERE COALESCE(x."amountMinor",'') !~ '^(0|[1-9][0-9]{0,18})$') THEN
      RAISE EXCEPTION 'Promotion allocation must match its original units and amount' USING ERRCODE = '23514';
    END IF;
    IF source_scope = 'FULFILLMENT_UNIT' AND EXISTS (
      SELECT 1 FROM jsonb_to_recordset(redemption.allocation -> 'selectedUnits') x("orderItemId" text)
      JOIN public.order_items i ON i.id = x."orderItemId"
      GROUP BY i."variantId"
      HAVING count(*) > CASE
        WHEN (redemption.allocation #>> ARRAY['qualification','maxEligibleQuantityBySku', i."variantId"]) ~ '^[1-9][0-9]{0,9}$'
        THEN (redemption.allocation #>> ARRAY['qualification','maxEligibleQuantityBySku', i."variantId"])::numeric ELSE 0 END
    ) THEN
      RAISE EXCEPTION 'Selected promotion units exceed the frozen SKU allowance' USING ERRCODE = '23514';
    END IF;
  END LOOP;
  IF EXISTS (
    SELECT 1 FROM public.fulfillment_units u LEFT JOIN (
      SELECT x."unitId", sum(x."amountMinor"::numeric) AS amount
      FROM public.promotion_redemptions p
      CROSS JOIN LATERAL jsonb_to_recordset(p.allocation -> 'selectedUnits') x("unitId" text,"amountMinor" text)
      WHERE p."orderId" = parent.id GROUP BY x."unitId"
    ) credits ON credits."unitId" = u.id
    WHERE u."orderId" = parent.id AND u."discountMinor" <> COALESCE(credits.amount,0)
  ) THEN
    RAISE EXCEPTION 'Unit discounts must reconcile to their original promotion sources' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END
$$;
CREATE CONSTRAINT TRIGGER advanced_order_money_conserved AFTER INSERT ON public.orders
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.core_check_advanced_order_money();
CREATE CONSTRAINT TRIGGER advanced_line_money_conserved AFTER INSERT ON public.order_items
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.core_check_advanced_order_money();
CREATE CONSTRAINT TRIGGER promotion_allocation_conserved AFTER INSERT ON public.promotion_redemptions
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.core_check_advanced_order_money();

CREATE FUNCTION public.core_check_shipment_units() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  package public.shipments%ROWTYPE;
BEGIN
  SELECT * INTO STRICT package FROM public.shipments WHERE id = NEW.id;
  IF package."requestKey" IS NOT NULL AND (
    NOT EXISTS (SELECT 1 FROM public.shipment_items i WHERE i."shipmentId" = package.id)
    OR EXISTS (SELECT 1 FROM public.shipment_items i WHERE i."shipmentId" = package.id AND
      (i."fulfillmentUnitId" IS NULL OR (i."releasedAt" IS NOT NULL) <> (package.status::text = 'CANCELLED')))
  ) THEN
    RAISE EXCEPTION 'Advanced shipment requires effective units or a recorded pre-dispatch release' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END
$$;
CREATE CONSTRAINT TRIGGER shipment_effective_units_required AFTER INSERT OR UPDATE ON public.shipments
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.core_check_shipment_units();

-- Ordered refund reservation is still owned by the Core payment service.
-- These checks are a backstop for writes to that domain, using its capture lock.
CREATE FUNCTION public.core_check_refund_components() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  subject_id text;
  refund_row public.refunds%ROWTYPE;
  parent public.orders%ROWTYPE;
  capture public.payment_ledger%ROWTYPE;
  allocations numeric;
  occupied numeric;
  ambiguous numeric;
  scale numeric;
  request_is_new boolean := TG_TABLE_NAME = 'refunds' AND TG_OP = 'INSERT';
  invalid_count bigint;
  residual numeric;
  unallocated numeric;
  known_safe numeric;
BEGIN
  subject_id := CASE WHEN TG_TABLE_NAME = 'refunds' THEN to_jsonb(NEW)->>'id' ELSE to_jsonb(NEW)->>'refundId' END;
  SELECT * INTO STRICT refund_row FROM public.refunds WHERE id = subject_id;
  IF refund_row."purpose" IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO STRICT parent FROM public.orders WHERE id = refund_row."orderId" FOR UPDATE;
  PERFORM 1 FROM public.payments WHERE id = refund_row."paymentId" FOR UPDATE;
  SELECT * INTO STRICT capture FROM public.payment_ledger WHERE id = refund_row."paymentLedgerId" FOR UPDATE;
  SELECT sum(amount), COALESCE(sum(amount) FILTER (WHERE kind::text = 'UNALLOCATED'),0)
    INTO allocations, unallocated FROM public.refund_allocations WHERE "refundId" = subject_id;
  IF allocations IS DISTINCT FROM refund_row.amount THEN
    RAISE EXCEPTION 'Refund allocations must sum to the refund amount' USING ERRCODE = '23514';
  END IF;
  IF refund_row.status NOT IN ('PENDING','COMPLETED') THEN RETURN NULL; END IF;
  SELECT COALESCE(sum(r.amount),0) INTO occupied FROM public.refunds r
    WHERE r."paymentLedgerId" = capture.id AND r.id <> subject_id AND r.status IN ('PENDING','COMPLETED');
  IF refund_row.amount + occupied > capture.amount THEN
    RAISE EXCEPTION 'Refunds exceed the successful capture' USING ERRCODE = '23514';
  END IF;
  IF refund_row."purpose" <> 'ORDER_REFUND' THEN RETURN NULL; END IF;
  IF request_is_new AND refund_row."mode" = 'FULL' AND refund_row.amount <> capture.amount - occupied THEN
    RAISE EXCEPTION 'Full refund must reserve the remaining accepted capture balance' USING ERRCODE = '23514';
  END IF;
  scale := public.core_order_minor_scale(parent.currency);
  WITH legacy_shipping AS (
    SELECT parent."taxAmount" - COALESCE(sum(i."taxAmount"),0) AS tax
    FROM public.order_items i WHERE i."orderId" = parent.id AND parent."advancedOrderVersion" IS NULL
    HAVING count(*) > 0 AND bool_and(i.currency = parent.currency AND i."taxAmount" >= 0)
      AND sum(i."lineTotal") = parent."subtotalAmount" AND sum(i."discountAmount") = parent."discountAmount"
      AND parent."taxAmount" >= sum(i."taxAmount")
      AND parent."totalAmount" = parent."subtotalAmount" - parent."discountAmount" + parent."shippingAmount"
        + CASE WHEN parent."taxInclusive" THEN 0 ELSE parent."taxAmount" END
      AND (NOT parent."taxInclusive" OR parent."shippingAmount" >= parent."taxAmount" - sum(i."taxAmount"))
  ), budgets AS (
    SELECT v.key, v.amount
    FROM public.fulfillment_units u CROSS JOIN LATERAL (VALUES
      ('ITEM_MERCHANDISE:' || u."orderItemId" || ':unit:' || u.id, u."merchandiseNetMinor" / scale),
      ('ITEM_TAX:' || u."orderItemId" || ':unit:' || u.id, u."itemTaxMinor" / scale)
    ) v(key,amount) WHERE u."orderId" = parent.id
    UNION ALL
    SELECT v.key, v.amount FROM public.order_items i CROSS JOIN LATERAL (VALUES
      ('ITEM_MERCHANDISE:' || i.id, i."lineTotal" - i."discountAmount" - CASE WHEN parent."taxInclusive" THEN i."taxAmount" ELSE 0 END),
      ('ITEM_TAX:' || i.id, i."taxAmount")
    ) v(key,amount) WHERE parent."advancedOrderVersion" IS NULL AND i."orderId" = parent.id AND i.currency = parent.currency
    UNION ALL
    SELECT 'SHIPPING', (parent."checkoutTerms"->>'shippingNetMinor')::numeric / scale WHERE parent."advancedOrderVersion" = 1
    UNION ALL
    SELECT 'SHIPPING_TAX', (parent."checkoutTerms"->>'shippingTaxMinor')::numeric / scale WHERE parent."advancedOrderVersion" = 1
    UNION ALL
    SELECT 'SHIPPING', parent."shippingAmount" - CASE WHEN parent."taxInclusive" THEN tax ELSE 0 END FROM legacy_shipping
    UNION ALL
    SELECT 'SHIPPING_TAX', tax FROM legacy_shipping
  ), prior AS (
    SELECT CASE WHEN a.kind::text = 'ORDER_TAX' AND EXISTS (SELECT 1 FROM legacy_shipping)
       THEN 'SHIPPING_TAX' ELSE a."componentKey" END AS key, sum(a.amount) AS amount
    FROM public.refund_allocations a JOIN public.refunds r ON r.id = a."refundId"
    WHERE r."paymentLedgerId" = capture.id AND r.id <> subject_id AND r.status IN ('PENDING','COMPLETED')
    GROUP BY 1
  ), request AS (
    SELECT a."componentKey" AS key, a.amount, a.quantity, a."fulfillmentUnitId" AS unit_id, a."orderItemId" AS line_id
    FROM public.refund_allocations a WHERE a."refundId" = subject_id AND a.kind::text <> 'UNALLOCATED'
  ), exposure AS (
    SELECT COALESCE(sum(p.amount),0) AS amount
    FROM prior p LEFT JOIN budgets b ON b.key = p.key WHERE b.key IS NULL
  )
  SELECT (SELECT amount FROM exposure),
    (SELECT count(*) FROM request a LEFT JOIN budgets b ON b.key = a.key
     LEFT JOIN prior p ON p.key = a.key LEFT JOIN public.order_items i ON i.id = a.line_id
     WHERE b.key IS NULL OR a.amount > greatest(0,b.amount - COALESCE(p.amount,0)
       - CASE WHEN request_is_new THEN (SELECT amount FROM exposure) ELSE 0 END)
       OR (a.quantity IS NOT NULL AND (
         (a.unit_id IS NULL AND a.quantity + COALESCE((
           SELECT sum(prior_item.quantity)
           FROM public.refund_allocations prior_item JOIN public.refunds r ON r.id = prior_item."refundId"
           WHERE prior_item."orderItemId" = a.line_id AND r."paymentLedgerId" = capture.id
             AND r.id <> subject_id AND r.status IN ('PENDING','COMPLETED')
         ),0) > i.quantity)
         OR (a.unit_id IS NOT NULL AND 1 < (
           SELECT count(*) FROM public.refund_allocations unit_item JOIN public.refunds r ON r.id = unit_item."refundId"
           WHERE unit_item."fulfillmentUnitId" = a.unit_id AND unit_item.quantity IS NOT NULL
             AND r."paymentLedgerId" = capture.id AND r.status IN ('PENDING','COMPLETED')
         ))
       ))),
    (SELECT COALESCE(sum(greatest(0,b.amount - COALESCE(p.amount,0) - (SELECT amount FROM exposure))),0)
       FROM budgets b LEFT JOIN prior p ON p.key = b.key)
    INTO ambiguous, invalid_count, known_safe;
  IF invalid_count <> 0 THEN
    RAISE EXCEPTION 'Refund exceeds the original component budget or repeats unit quantity' USING ERRCODE = '23514';
  END IF;
  IF unallocated > 0 THEN
    residual := CASE WHEN request_is_new THEN greatest(0,refund_row.amount - known_safe) ELSE unallocated END;
    IF refund_row."mode" <> 'FULL' OR residual <> unallocated
      OR (request_is_new AND parent."advancedOrderVersion" = 1 AND ambiguous = 0)
      OR jsonb_typeof(refund_row.metadata -> 'allocationBasis') IS DISTINCT FROM 'object' THEN
      RAISE EXCEPTION 'Only evidenced, unassignable full-refund remainder may lack allocation' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NULL;
END
$$;
CREATE CONSTRAINT TRIGGER refund_amount_and_components AFTER INSERT OR UPDATE OF status ON public.refunds
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.core_check_refund_components();
CREATE CONSTRAINT TRIGGER refund_allocation_total AFTER INSERT ON public.refund_allocations
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.core_check_refund_components();
