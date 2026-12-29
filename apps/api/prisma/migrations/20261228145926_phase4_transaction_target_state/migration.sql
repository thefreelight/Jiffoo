-- MANUAL: keep the single migration atomic if any historical assertion fails.
BEGIN;

-- CreateEnum
CREATE TYPE "OrderClassification" AS ENUM ('NORMAL', 'GIFT', 'TEST');

-- CreateEnum
CREATE TYPE "CheckoutQuoteSource" AS ENUM ('CART', 'ITEMS');

-- CreateEnum
CREATE TYPE "GuestOrderCredentialPurpose" AS ENUM ('RECOVER', 'CLAIM', 'ACCESS');

-- CreateEnum
CREATE TYPE "PurchaseOriginKind" AS ENUM ('PAGE', 'SERVICE_OFFER');

-- CreateEnum
CREATE TYPE "PromotionDiscountKind" AS ENUM ('FIXED', 'PERCENT');

-- CreateEnum
CREATE TYPE "PromotionRedemptionStatus" AS ENUM ('RESERVED', 'CONSUMED', 'RELEASED');

-- CreateEnum
CREATE TYPE "RefundOrigin" AS ENUM ('OFFLINE_RECORDED', 'PROVIDER_OBSERVED', 'PROVIDER_REQUESTED');

-- CreateEnum
CREATE TYPE "RefundObservationSource" AS ENUM ('WEBHOOK', 'QUERY', 'REQUEST_RESPONSE');

-- CreateEnum
CREATE TYPE "RefundObservationStatus" AS ENUM ('PENDING', 'SUCCEEDED', 'FAILED', 'CANCELLED', 'NOT_FOUND');

-- CreateEnum
CREATE TYPE "RefundObservationVerification" AS ENUM ('VERIFIED', 'REJECTED', 'MISMATCH');

-- CreateEnum
CREATE TYPE "ProviderRefundRequestStatus" AS ENUM ('QUEUED', 'SUBMITTING', 'PENDING', 'UNKNOWN', 'SUCCEEDED', 'FAILED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "RefundAllocationKind" AS ENUM ('ITEM_MERCHANDISE', 'ITEM_TAX', 'SHIPPING', 'ORDER_TAX', 'UNALLOCATED');

-- DropForeignKey
ALTER TABLE "payment_ledger" DROP CONSTRAINT "payment_ledger_orderId_fkey";

-- DropForeignKey
ALTER TABLE "payment_ledger" DROP CONSTRAINT "payment_ledger_paymentId_fkey";

-- DropForeignKey
ALTER TABLE "refund_ledger" DROP CONSTRAINT "refund_ledger_orderId_fkey";

-- DropForeignKey
ALTER TABLE "refund_ledger" DROP CONSTRAINT "refund_ledger_paymentId_fkey";

-- DropForeignKey
ALTER TABLE "refund_ledger" DROP CONSTRAINT "refund_ledger_refundId_fkey";

-- DropForeignKey
ALTER TABLE "refunds" DROP CONSTRAINT "refunds_paymentLedgerId_fkey";

-- DropIndex
DROP INDEX "orders_userId_idempotencyKey_key";

-- DropIndex
DROP INDEX "refund_ledger_providerRefundId_key";

-- DropIndex
DROP INDEX "refunds_providerRefundId_key";

DROP INDEX "refunds_one_completed_per_capture";

-- AlterTable
ALTER TABLE "carts" ADD COLUMN     "guestPrincipalId" UUID,
ADD COLUMN     "revision" BIGINT NOT NULL DEFAULT 0,
ALTER COLUMN "userId" DROP NOT NULL;

-- AlterTable
ALTER TABLE "order_items" ADD COLUMN     "discountAmount" DECIMAL(18,2) NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "orders" ADD COLUMN     "checkoutQuoteId" UUID,
ADD COLUMN     "checkoutTerms" JSONB,
ADD COLUMN     "claimedAt" TIMESTAMPTZ(3),
ADD COLUMN     "classification" "OrderClassification",
ADD COLUMN     "discountAmount" DECIMAL(18,2) NOT NULL DEFAULT 0,
ADD COLUMN     "guestPrincipalId" UUID,
ADD COLUMN     "purchasePrincipalKey" TEXT,
ALTER COLUMN "userId" DROP NOT NULL;

-- MANUAL: preserve NULL historical classifications while setting the canonical insert default.
ALTER TABLE "orders" ALTER COLUMN "classification" SET DEFAULT 'NORMAL';

-- AlterTable
ALTER TABLE "payment_ledger" ADD COLUMN     "refundId" TEXT;

-- AlterTable
ALTER TABLE "plugin_purchase_origins" ADD COLUMN     "contractVersion" INTEGER,
ADD COLUMN     "externalReference" TEXT,
ADD COLUMN     "kind" "PurchaseOriginKind" NOT NULL DEFAULT 'PAGE',
ADD COLUMN     "offerDigest" BYTEA,
ADD COLUMN     "offerRef" TEXT,
ALTER COLUMN "pageId" DROP NOT NULL,
ALTER COLUMN "canonicalPath" DROP NOT NULL;

-- AlterTable
ALTER TABLE "refunds" ADD COLUMN     "completedAt" TIMESTAMPTZ(3),
ADD COLUMN     "completionObservationId" UUID,
ADD COLUMN     "manualReferenceNamespace" TEXT,
ADD COLUMN     "origin" "RefundOrigin" NOT NULL DEFAULT 'OFFLINE_RECORDED',
ADD COLUMN     "providerKey" UUID,
ADD COLUMN     "requestFingerprint" BYTEA;

-- AlterTable
ALTER TABLE "system_settings" ADD COLUMN     "guestCheckoutEnabled" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "closedAt" TIMESTAMPTZ(3);

-- CreateTable
CREATE TABLE "checkout_guest_principals" (
    "id" UUID NOT NULL,
    "sessionDigest" BYTEA NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "revokedAt" TIMESTAMPTZ(3),
    "cartMergedAt" TIMESTAMPTZ(3),
    "mergedIntoCustomerId" TEXT,

    CONSTRAINT "checkout_guest_principals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "checkout_quotes" (
    "id" UUID NOT NULL,
    "customerId" TEXT,
    "guestPrincipalId" UUID,
    "createdByStaffId" TEXT,
    "source" "CheckoutQuoteSource" NOT NULL,
    "cartId" TEXT,
    "cartRevision" BIGINT,
    "purchaseOriginId" TEXT,
    "snapshotVersion" INTEGER NOT NULL DEFAULT 1,
    "confirmationDigest" BYTEA NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "invalidatedAt" TIMESTAMPTZ(3),

    CONSTRAINT "checkout_quotes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "checkout_quote_payloads" (
    "quoteId" UUID NOT NULL,
    "snapshot" JSONB NOT NULL,

    CONSTRAINT "checkout_quote_payloads_pkey" PRIMARY KEY ("quoteId")
);

-- CreateTable
CREATE TABLE "guest_order_credentials" (
    "id" UUID NOT NULL,
    "orderId" TEXT NOT NULL,
    "purpose" "GuestOrderCredentialPurpose" NOT NULL,
    "digest" BYTEA NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "usedAt" TIMESTAMPTZ(3),
    "revokedAt" TIMESTAMPTZ(3),

    CONSTRAINT "guest_order_credentials_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customer_address_books" (
    "userId" TEXT NOT NULL,
    "revision" BIGINT NOT NULL DEFAULT 0,

    CONSTRAINT "customer_address_books_pkey" PRIMARY KEY ("userId")
);

-- CreateTable
CREATE TABLE "customer_addresses" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "version" BIGINT NOT NULL DEFAULT 1,
    "label" TEXT,
    "firstName" TEXT NOT NULL,
    "lastName" TEXT NOT NULL,
    "phone" TEXT,
    "addressLine1" TEXT NOT NULL,
    "addressLine2" TEXT,
    "city" TEXT NOT NULL,
    "state" TEXT,
    "postalCode" TEXT,
    "country" CHAR(2) NOT NULL,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "customer_addresses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "promotions" (
    "id" UUID NOT NULL,
    "installationId" TEXT,
    "ownerKey" TEXT NOT NULL,
    "campaignRef" TEXT NOT NULL,
    "eligibilityRevision" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "version" BIGINT NOT NULL DEFAULT 1,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "startsAt" TIMESTAMPTZ(3) NOT NULL,
    "endsAt" TIMESTAMPTZ(3),
    "currency" CHAR(3) NOT NULL,
    "discountKind" "PromotionDiscountKind" NOT NULL,
    "fixedAmount" DECIMAL(18,2),
    "rateBps" INTEGER,
    "minEligibleSubtotal" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "priority" INTEGER NOT NULL DEFAULT 0,
    "stackable" BOOLEAN NOT NULL DEFAULT false,
    "totalLimit" INTEGER,
    "perCustomerLimit" INTEGER,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "promotions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "promotion_redemptions" (
    "orderId" TEXT NOT NULL,
    "promotionId" UUID NOT NULL,
    "promotionVersion" BIGINT NOT NULL,
    "eligibilityUserId" TEXT,
    "status" "PromotionRedemptionStatus" NOT NULL DEFAULT 'RESERVED',
    "discountAmount" DECIMAL(18,2) NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "allocation" JSONB NOT NULL,
    "reservedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMPTZ(3),
    "captureId" TEXT,

    CONSTRAINT "promotion_redemptions_pkey" PRIMARY KEY ("orderId","promotionId")
);

-- CreateTable
CREATE TABLE "refund_observations" (
    "id" UUID NOT NULL,
    "providerKey" UUID NOT NULL,
    "captureId" TEXT,
    "source" "RefundObservationSource" NOT NULL,
    "providerEventId" TEXT,
    "providerPaymentId" TEXT,
    "providerRefundId" TEXT,
    "providerRequestKey" TEXT,
    "amount" DECIMAL(18,2),
    "currency" CHAR(3),
    "observedStatus" "RefundObservationStatus",
    "verification" "RefundObservationVerification" NOT NULL,
    "mismatchCode" TEXT,
    "evidenceDigest" BYTEA NOT NULL,
    "evidence" JSONB NOT NULL,
    "observedAt" TIMESTAMPTZ(3),
    "receivedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "refund_observations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "provider_refund_requests" (
    "id" UUID NOT NULL,
    "refundId" TEXT NOT NULL,
    "providerKey" UUID NOT NULL,
    "providerRequestKey" TEXT NOT NULL,
    "status" "ProviderRefundRequestStatus" NOT NULL DEFAULT 'QUEUED',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastAttemptAt" TIMESTAMPTZ(3),
    "nextReconcileAt" TIMESTAMPTZ(3) DEFAULT CURRENT_TIMESTAMP,
    "claimToken" UUID,
    "claimedBy" TEXT,
    "leaseUntil" TIMESTAMPTZ(3),
    "terminalAt" TIMESTAMPTZ(3),
    "failureCode" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "provider_refund_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "refund_allocations" (
    "refundId" TEXT NOT NULL,
    "componentKey" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "orderItemId" TEXT,
    "kind" "RefundAllocationKind" NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "quantity" INTEGER,

    CONSTRAINT "refund_allocations_pkey" PRIMARY KEY ("refundId","componentKey")
);

-- CreateIndex
CREATE UNIQUE INDEX "checkout_guest_principals_sessionDigest_key" ON "checkout_guest_principals"("sessionDigest");

-- CreateIndex
CREATE INDEX "checkout_guest_principals_expiresAt_idx" ON "checkout_guest_principals"("expiresAt");

-- CreateIndex
CREATE INDEX "checkout_guest_principals_mergedIntoCustomerId_idx" ON "checkout_guest_principals"("mergedIntoCustomerId");

-- CreateIndex
CREATE INDEX "checkout_quotes_customerId_createdAt_idx" ON "checkout_quotes"("customerId", "createdAt");

-- CreateIndex
CREATE INDEX "checkout_quotes_guestPrincipalId_createdAt_idx" ON "checkout_quotes"("guestPrincipalId", "createdAt");

-- CreateIndex
CREATE INDEX "checkout_quotes_purchaseOriginId_idx" ON "checkout_quotes"("purchaseOriginId");

-- CreateIndex
CREATE INDEX "checkout_quotes_expiresAt_idx" ON "checkout_quotes"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "guest_order_credentials_digest_key" ON "guest_order_credentials"("digest");

-- CreateIndex
CREATE INDEX "guest_order_credentials_orderId_purpose_expiresAt_idx" ON "guest_order_credentials"("orderId", "purpose", "expiresAt");

-- CreateIndex
CREATE INDEX "guest_order_credentials_expiresAt_idx" ON "guest_order_credentials"("expiresAt");

-- CreateIndex
CREATE INDEX "customer_addresses_userId_isDefault_idx" ON "customer_addresses"("userId", "isDefault");

-- CreateIndex
CREATE UNIQUE INDEX "promotions_code_key" ON "promotions"("code");

-- CreateIndex
CREATE INDEX "promotions_installationId_idx" ON "promotions"("installationId");

-- CreateIndex
CREATE UNIQUE INDEX "promotions_ownerKey_campaignRef_key" ON "promotions"("ownerKey", "campaignRef");

-- CreateIndex
CREATE INDEX "promotion_redemptions_promotionId_status_idx" ON "promotion_redemptions"("promotionId", "status");

-- CreateIndex
CREATE INDEX "promotion_redemptions_promotionId_eligibilityUserId_status_idx" ON "promotion_redemptions"("promotionId", "eligibilityUserId", "status");

-- CreateIndex
CREATE INDEX "promotion_redemptions_captureId_idx" ON "promotion_redemptions"("captureId");

-- CreateIndex
CREATE INDEX "refund_observations_providerKey_providerEventId_idx" ON "refund_observations"("providerKey", "providerEventId");

-- CreateIndex
CREATE INDEX "refund_observations_providerKey_providerPaymentId_idx" ON "refund_observations"("providerKey", "providerPaymentId");

-- CreateIndex
CREATE INDEX "refund_observations_providerKey_providerRefundId_idx" ON "refund_observations"("providerKey", "providerRefundId");

-- CreateIndex
CREATE INDEX "refund_observations_providerKey_providerRequestKey_idx" ON "refund_observations"("providerKey", "providerRequestKey");

-- CreateIndex
CREATE INDEX "refund_observations_captureId_receivedAt_idx" ON "refund_observations"("captureId", "receivedAt");

-- CreateIndex
CREATE UNIQUE INDEX "refund_observations_providerKey_source_evidenceDigest_key" ON "refund_observations"("providerKey", "source", "evidenceDigest");

-- CreateIndex
CREATE UNIQUE INDEX "provider_refund_requests_refundId_key" ON "provider_refund_requests"("refundId");

-- CreateIndex
CREATE INDEX "provider_refund_requests_status_nextReconcileAt_idx" ON "provider_refund_requests"("status", "nextReconcileAt");

-- CreateIndex
CREATE INDEX "provider_refund_requests_status_leaseUntil_idx" ON "provider_refund_requests"("status", "leaseUntil");

-- CreateIndex
CREATE UNIQUE INDEX "provider_refund_requests_refundId_providerKey_key" ON "provider_refund_requests"("refundId", "providerKey");

-- CreateIndex
CREATE UNIQUE INDEX "provider_refund_requests_providerKey_providerRequestKey_key" ON "provider_refund_requests"("providerKey", "providerRequestKey");

-- CreateIndex
CREATE INDEX "refund_allocations_orderItemId_orderId_idx" ON "refund_allocations"("orderItemId", "orderId");

-- CreateIndex
CREATE UNIQUE INDEX "carts_guestPrincipalId_key" ON "carts"("guestPrincipalId");

-- CreateIndex
CREATE UNIQUE INDEX "order_items_id_orderId_key" ON "order_items"("id", "orderId");

-- CreateIndex
CREATE UNIQUE INDEX "orders_checkoutQuoteId_key" ON "orders"("checkoutQuoteId");

-- CreateIndex
CREATE INDEX "orders_guestPrincipalId_createdAt_idx" ON "orders"("guestPrincipalId", "createdAt");

-- CreateIndex
CREATE INDEX "orders_classification_createdAt_id_idx" ON "orders"("classification", "createdAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "orders_purchasePrincipalKey_idempotencyKey_key" ON "orders"("purchasePrincipalKey", "idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "payment_ledger_refundId_key" ON "payment_ledger"("refundId");

-- CreateIndex
CREATE UNIQUE INDEX "payment_ledger_id_orderId_key" ON "payment_ledger"("id", "orderId");

-- CreateIndex
CREATE UNIQUE INDEX "payment_ledger_id_paymentId_orderId_currency_key" ON "payment_ledger"("id", "paymentId", "orderId", "currency");

-- CreateIndex
CREATE UNIQUE INDEX "payment_ledger_refundId_paymentId_orderId_currency_key" ON "payment_ledger"("refundId", "paymentId", "orderId", "currency");

-- CreateIndex
CREATE UNIQUE INDEX "plugin_purchase_origins_pluginSlug_externalReference_key" ON "plugin_purchase_origins"("pluginSlug", "externalReference");

-- CreateIndex
CREATE UNIQUE INDEX "refunds_completionObservationId_key" ON "refunds"("completionObservationId");

-- CreateIndex
CREATE INDEX "refunds_paymentLedgerId_status_idx" ON "refunds"("paymentLedgerId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "refunds_providerKey_providerRefundId_key" ON "refunds"("providerKey", "providerRefundId");

-- CreateIndex
CREATE UNIQUE INDEX "refunds_manualReferenceNamespace_reference_key" ON "refunds"("manualReferenceNamespace", "reference");

-- CreateIndex
CREATE UNIQUE INDEX "refunds_id_orderId_key" ON "refunds"("id", "orderId");

-- CreateIndex
CREATE UNIQUE INDEX "refunds_id_paymentId_orderId_currency_key" ON "refunds"("id", "paymentId", "orderId", "currency");

-- CreateIndex
CREATE UNIQUE INDEX "refunds_id_providerKey_key" ON "refunds"("id", "providerKey");

-- AddForeignKey
ALTER TABLE "checkout_guest_principals" ADD CONSTRAINT "checkout_guest_principals_mergedIntoCustomerId_fkey" FOREIGN KEY ("mergedIntoCustomerId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "checkout_quotes" ADD CONSTRAINT "checkout_quotes_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "checkout_quotes" ADD CONSTRAINT "checkout_quotes_createdByStaffId_fkey" FOREIGN KEY ("createdByStaffId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "checkout_quotes" ADD CONSTRAINT "checkout_quotes_guestPrincipalId_fkey" FOREIGN KEY ("guestPrincipalId") REFERENCES "checkout_guest_principals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "checkout_quotes" ADD CONSTRAINT "checkout_quotes_purchaseOriginId_fkey" FOREIGN KEY ("purchaseOriginId") REFERENCES "plugin_purchase_origins"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "checkout_quote_payloads" ADD CONSTRAINT "checkout_quote_payloads_quoteId_fkey" FOREIGN KEY ("quoteId") REFERENCES "checkout_quotes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "guest_order_credentials" ADD CONSTRAINT "guest_order_credentials_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_address_books" ADD CONSTRAINT "customer_address_books_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_addresses" ADD CONSTRAINT "customer_addresses_userId_fkey" FOREIGN KEY ("userId") REFERENCES "customer_address_books"("userId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_guestPrincipalId_fkey" FOREIGN KEY ("guestPrincipalId") REFERENCES "checkout_guest_principals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_checkoutQuoteId_fkey" FOREIGN KEY ("checkoutQuoteId") REFERENCES "checkout_quotes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "carts" ADD CONSTRAINT "carts_guestPrincipalId_fkey" FOREIGN KEY ("guestPrincipalId") REFERENCES "checkout_guest_principals"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_paymentLedgerId_paymentId_orderId_currency_fkey" FOREIGN KEY ("paymentLedgerId", "paymentId", "orderId", "currency") REFERENCES "payment_ledger"("id", "paymentId", "orderId", "currency") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_providerKey_fkey" FOREIGN KEY ("providerKey") REFERENCES "payment_provider_accounts"("providerKey") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_completionObservationId_fkey" FOREIGN KEY ("completionObservationId") REFERENCES "refund_observations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_ledger" ADD CONSTRAINT "payment_ledger_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_ledger" ADD CONSTRAINT "payment_ledger_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_ledger" ADD CONSTRAINT "payment_ledger_refundId_paymentId_orderId_currency_fkey" FOREIGN KEY ("refundId", "paymentId", "orderId", "currency") REFERENCES "refunds"("id", "paymentId", "orderId", "currency") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refund_ledger" ADD CONSTRAINT "refund_ledger_refundId_paymentId_orderId_currency_fkey" FOREIGN KEY ("refundId", "paymentId", "orderId", "currency") REFERENCES "refunds"("id", "paymentId", "orderId", "currency") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refund_ledger" ADD CONSTRAINT "refund_ledger_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refund_ledger" ADD CONSTRAINT "refund_ledger_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "promotions" ADD CONSTRAINT "promotions_installationId_fkey" FOREIGN KEY ("installationId") REFERENCES "plugin_installations"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "promotion_redemptions" ADD CONSTRAINT "promotion_redemptions_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "promotion_redemptions" ADD CONSTRAINT "promotion_redemptions_promotionId_fkey" FOREIGN KEY ("promotionId") REFERENCES "promotions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "promotion_redemptions" ADD CONSTRAINT "promotion_redemptions_eligibilityUserId_fkey" FOREIGN KEY ("eligibilityUserId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "promotion_redemptions" ADD CONSTRAINT "promotion_redemptions_captureId_orderId_fkey" FOREIGN KEY ("captureId", "orderId") REFERENCES "payment_ledger"("id", "orderId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refund_observations" ADD CONSTRAINT "refund_observations_providerKey_fkey" FOREIGN KEY ("providerKey") REFERENCES "payment_provider_accounts"("providerKey") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refund_observations" ADD CONSTRAINT "refund_observations_captureId_fkey" FOREIGN KEY ("captureId") REFERENCES "payment_ledger"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "provider_refund_requests" ADD CONSTRAINT "provider_refund_requests_refundId_providerKey_fkey" FOREIGN KEY ("refundId", "providerKey") REFERENCES "refunds"("id", "providerKey") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "provider_refund_requests" ADD CONSTRAINT "provider_refund_requests_providerKey_fkey" FOREIGN KEY ("providerKey") REFERENCES "payment_provider_accounts"("providerKey") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refund_allocations" ADD CONSTRAINT "refund_allocations_refundId_orderId_fkey" FOREIGN KEY ("refundId", "orderId") REFERENCES "refunds"("id", "orderId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refund_allocations" ADD CONSTRAINT "refund_allocations_orderItemId_orderId_fkey" FOREIGN KEY ("orderItemId", "orderId") REFERENCES "order_items"("id", "orderId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- BEGIN MANUAL: assertions and deterministic transforms for existing rows.
-- Existing checkout keys belong to the original account, not a rewritten owner.
UPDATE "orders"
SET "purchasePrincipalKey" = 'ACCOUNT:' || "userId"
WHERE "idempotencyKey" IS NOT NULL;

-- Both accepted offline paths recorded the same key and a refund:<id> marker.
-- Stop on unrecognized accounting history; never fabricate provider evidence.
DO $phase4_history$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "refunds" r
    LEFT JOIN "payment_ledger" c ON c."id" = r."paymentLedgerId"
    WHERE c."id" IS NULL
      OR c."eventType" <> 'SUCCEEDED'
      OR (c."paymentId", c."orderId", c."currency") IS DISTINCT FROM
         (r."paymentId", r."orderId", r."currency")
      OR r."providerRefundId" IS NOT NULL
  ) OR EXISTS (
    SELECT 1 FROM "refunds" r
    JOIN "payment_ledger" c ON c."id" = r."paymentLedgerId"
    WHERE r."status" = 'COMPLETED'
    GROUP BY c."id", c."amount"
    HAVING sum(r."amount") > c."amount"
  ) THEN
    RAISE EXCEPTION 'Phase 4: unrecognized historical refund source or capture balance';
  END IF;

  IF EXISTS (
    SELECT 1 FROM "refund_ledger" j
    LEFT JOIN "refunds" r ON r."id" = j."refundId"
    WHERE r."id" IS NULL
      OR (j."paymentId", j."orderId", j."currency") IS DISTINCT FROM
         (r."paymentId", r."orderId", r."currency")
      OR (j."eventType" = 'SUCCEEDED'
          AND (r."status" <> 'COMPLETED' OR j."amount" <> r."amount"))
  ) OR EXISTS (
    SELECT 1 FROM "refunds" r WHERE r."status" = 'COMPLETED'
    AND (
      (SELECT count(*) FROM "refund_ledger" j
       WHERE j."refundId" = r."id" AND j."eventType" = 'SUCCEEDED') <> 1
      OR
      (SELECT count(*) FROM "payment_ledger" p
       WHERE p."eventType" = 'REFUNDED'
         AND p."providerEventId" = 'refund:' || r."id"
         AND (p."paymentId", p."orderId", p."currency", p."amount", p."idempotencyKey")
             IS NOT DISTINCT FROM
             (r."paymentId", r."orderId", r."currency", r."amount", r."idempotencyKey")) <> 1
    )
  ) OR EXISTS (
    SELECT 1 FROM "payment_ledger" p WHERE p."eventType" = 'REFUNDED'
    AND NOT EXISTS (
      SELECT 1 FROM "refunds" r
      WHERE r."status" = 'COMPLETED' AND p."providerEventId" = 'refund:' || r."id"
        AND (p."paymentId", p."orderId", p."currency", p."amount", p."idempotencyKey")
            IS NOT DISTINCT FROM
            (r."paymentId", r."orderId", r."currency", r."amount", r."idempotencyKey")
    )
  ) THEN
    RAISE EXCEPTION 'Phase 4: historical refund journals do not pair exactly';
  END IF;
END;
$phase4_history$;

UPDATE "refunds" r SET "completedAt" = j."createdAt" AT TIME ZONE 'UTC'
FROM "refund_ledger" j
WHERE r."id" = j."refundId" AND j."eventType" = 'SUCCEEDED';

UPDATE "payment_ledger" p SET "refundId" = r."id"
FROM "refunds" r
WHERE r."status" = 'COMPLETED' AND p."eventType" = 'REFUNDED'
  AND p."providerEventId" = 'refund:' || r."id";

-- Reuse recorded totals and references without inventing line allocations.
INSERT INTO "refund_allocations" ("refundId", "componentKey", "orderId", "kind", "amount")
SELECT "id", 'UNALLOCATED', "orderId", 'UNALLOCATED', "amount"
FROM "refunds" WHERE "status" = 'COMPLETED';

UPDATE "refunds"
SET "manualReferenceNamespace" = 'CAPTURE:' || "paymentLedgerId"
WHERE "reference" IS NOT NULL AND btrim("reference") <> '';
-- END MANUAL: historical transforms.

-- BEGIN MANUAL: PostgreSQL invariants not represented by Prisma.
ALTER TABLE "carts" ADD CONSTRAINT "carts_single_owner_check"
  CHECK (num_nonnulls("userId", "guestPrincipalId") = 1 AND "revision" >= 0);

ALTER TABLE "checkout_guest_principals" ADD CONSTRAINT "guest_principal_lifecycle_check"
  CHECK ("expiresAt" > "createdAt" AND octet_length("sessionDigest") = 32
    AND ("mergedIntoCustomerId" IS NULL OR "cartMergedAt" IS NOT NULL)
    AND ("cartMergedAt" IS NULL OR "revokedAt" IS NOT NULL));

ALTER TABLE "checkout_quotes" ADD CONSTRAINT "checkout_quote_shape_check"
  CHECK (num_nonnulls("customerId", "guestPrincipalId") = 1
    AND ("createdByStaffId" IS NULL OR "customerId" IS NOT NULL)
    AND ("purchaseOriginId" IS NULL OR "customerId" IS NOT NULL)
    AND (("source" = 'CART' AND "cartId" IS NOT NULL AND "cartRevision" IS NOT NULL AND "cartRevision" >= 0)
         OR ("source" = 'ITEMS' AND "cartId" IS NULL AND "cartRevision" IS NULL))
    AND "snapshotVersion" > 0 AND octet_length("confirmationDigest") = 32
    AND "expiresAt" > "createdAt");

ALTER TABLE "checkout_quote_payloads" ADD CONSTRAINT "checkout_quote_payload_shape_check"
  CHECK (jsonb_typeof("snapshot") = 'object');

ALTER TABLE "guest_order_credentials" ADD CONSTRAINT "guest_order_credential_shape_check"
  CHECK ("expiresAt" > "createdAt" AND octet_length("digest") = 32);

ALTER TABLE "orders" ADD CONSTRAINT "orders_purchase_identity_check"
  CHECK (("guestPrincipalId" IS NULL AND "userId" IS NOT NULL AND "claimedAt" IS NULL)
    OR ("guestPrincipalId" IS NOT NULL AND "checkoutQuoteId" IS NOT NULL
        AND ("userId" IS NULL) = ("claimedAt" IS NULL)));

ALTER TABLE "orders" ADD CONSTRAINT "orders_quote_purchase_check"
  CHECK (("idempotencyKey" IS NULL OR "purchasePrincipalKey" IS NOT NULL)
    AND ("checkoutQuoteId" IS NULL OR
      ("idempotencyKey" IS NOT NULL AND "idempotencyFingerprint" IS NOT NULL
       AND "customerEmail" IS NOT NULL AND btrim("customerEmail") <> ''
       AND "classification" IS NOT NULL AND "checkoutTerms" IS NOT NULL
       AND jsonb_typeof("checkoutTerms") = 'object'
       AND "discountAmount" >= 0 AND "discountAmount" <= "subtotalAmount")));

ALTER TABLE "order_items" ADD CONSTRAINT "order_items_discount_check"
  CHECK ("discountAmount" = 0 OR ("discountAmount" > 0 AND "discountAmount" <= "lineTotal"));

ALTER TABLE "plugin_purchase_origins" ADD CONSTRAINT "plugin_purchase_origin_kind_check"
  CHECK (("kind" = 'PAGE' AND "pageId" IS NOT NULL AND "canonicalPath" IS NOT NULL
          AND "externalReference" IS NULL AND "offerRef" IS NULL AND "offerDigest" IS NULL)
    OR ("kind" = 'SERVICE_OFFER' AND "pageId" IS NULL AND "canonicalPath" IS NULL
        AND "contractVersion" IS NOT NULL AND "contractVersion" > 0
        AND "externalReference" IS NOT NULL AND btrim("externalReference") <> ''
        AND "offerRef" IS NOT NULL AND btrim("offerRef") <> ''
        AND "offerDigest" IS NOT NULL AND octet_length("offerDigest") = 32));

-- Allow zero defaults. Address creation and deletion never promote another entry.
CREATE UNIQUE INDEX "customer_addresses_one_explicit_default"
  ON "customer_addresses"("userId") WHERE "isDefault";
ALTER TABLE "customer_address_books" ADD CONSTRAINT "address_book_revision_check" CHECK ("revision" >= 0);
ALTER TABLE "customer_addresses" ADD CONSTRAINT "customer_address_version_country_check"
  CHECK ("version" > 0 AND "country" ~ '^[A-Z]{2}$');

ALTER TABLE "promotions" ADD CONSTRAINT "promotion_pricing_check"
  CHECK ("version" > 0 AND "currency" ~ '^[A-Z]{3}$'
    AND "code" <> '' AND "code" = upper(btrim("code"))
    AND ("endsAt" IS NULL OR "endsAt" > "startsAt")
    AND "minEligibleSubtotal" >= 0
    AND ("totalLimit" IS NULL OR "totalLimit" > 0)
    AND ("perCustomerLimit" IS NULL OR "perCustomerLimit" > 0)
    AND (("discountKind" = 'FIXED' AND "fixedAmount" IS NOT NULL AND "fixedAmount" > 0 AND "rateBps" IS NULL)
      OR ("discountKind" = 'PERCENT' AND "fixedAmount" IS NULL AND "rateBps" IS NOT NULL AND "rateBps" BETWEEN 1 AND 10000)));

ALTER TABLE "promotion_redemptions" ADD CONSTRAINT "promotion_redemption_lifecycle_check"
  CHECK ("promotionVersion" > 0 AND "currency" ~ '^[A-Z]{3}$'
    AND "discountAmount" > 0 AND jsonb_typeof("allocation") = 'array'
    AND (("status" = 'RESERVED' AND "resolvedAt" IS NULL AND "captureId" IS NULL)
      OR ("status" = 'CONSUMED' AND "resolvedAt" IS NOT NULL AND "captureId" IS NOT NULL)
      OR ("status" = 'RELEASED' AND "resolvedAt" IS NOT NULL AND "captureId" IS NULL)));

ALTER TABLE "refunds" ADD CONSTRAINT "refund_provenance_check"
  CHECK ("amount" > 0 AND "currency" ~ '^[A-Z]{3}$'
    AND ("status" = 'COMPLETED') = ("completedAt" IS NOT NULL)
    AND ("providerRefundId" IS NULL OR "providerKey" IS NOT NULL)
    AND ("completionObservationId" IS NULL OR "status" = 'COMPLETED')
    AND ("manualReferenceNamespace" IS NULL OR
         ("origin" = 'OFFLINE_RECORDED' AND "reference" IS NOT NULL AND btrim("reference") <> ''))
    AND (("origin" = 'OFFLINE_RECORDED' AND "completionObservationId" IS NULL)
      OR ("origin" <> 'OFFLINE_RECORDED' AND "providerKey" IS NOT NULL
          AND ("status" <> 'COMPLETED' OR ("completionObservationId" IS NOT NULL AND "providerRefundId" IS NOT NULL)))));

-- Offline completion still needs an external reference. Provider completion
-- instead requires a verified fact bound to this exact refund and capture.
ALTER TABLE "refunds" DROP CONSTRAINT "refunds_offline_reference_check";
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_offline_reference_check"
  CHECK ("origin" <> 'OFFLINE_RECORDED' OR "status" <> 'COMPLETED'
    OR ("reference" IS NOT NULL AND btrim("reference") <> ''));

-- The existing trigger continues to protect capture identity on inserts and updates.
-- Individual refund bounds belong here; cumulative bounds use Payment service locks.
CREATE OR REPLACE FUNCTION public.payment_capture_refund_guard() RETURNS trigger
LANGUAGE plpgsql AS $phase4_refund_guard$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.payment_ledger l
    WHERE l.id = NEW."paymentLedgerId" AND l."eventType" = 'SUCCEEDED'
      AND l."paymentId" = NEW."paymentId" AND l."orderId" = NEW."orderId"
      AND l.currency = NEW.currency AND NEW.amount > 0 AND NEW.amount <= l.amount
      AND (NEW."providerKey" IS NULL OR NEW."providerKey" = l."providerKey")
  ) THEN
    RAISE EXCEPTION 'Refund must match its successful capture and be positive and no greater than its amount' USING ERRCODE = '23514';
  END IF;
  IF NEW."origin" <> 'OFFLINE_RECORDED' AND NEW."status" = 'COMPLETED' AND NOT EXISTS (
    SELECT 1 FROM public.refund_observations o
    JOIN public.payment_ledger l ON l.id = NEW."paymentLedgerId"
    WHERE o.id = NEW."completionObservationId" AND o."verification" = 'VERIFIED'
      AND o."observedStatus" = 'SUCCEEDED' AND o."providerKey" = NEW."providerKey"
      AND o."providerPaymentId" = l."providerPaymentId"
      AND (o."captureId" IS NULL OR o."captureId" = l.id)
      AND o."providerRefundId" = NEW."providerRefundId"
      AND o.amount = NEW.amount AND o.currency = NEW.currency
  ) THEN
    RAISE EXCEPTION 'Completed provider refund requires a matching verified provider fact' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$phase4_refund_guard$;

ALTER TABLE "payment_ledger" ADD CONSTRAINT "payment_ledger_refund_entry_check"
  CHECK (("eventType" = 'REFUNDED') = ("refundId" IS NOT NULL));
CREATE UNIQUE INDEX "refund_ledger_single_success"
  ON "refund_ledger"("refundId") WHERE "eventType" = 'SUCCEEDED';

ALTER TABLE "refund_observations" ADD CONSTRAINT "refund_observation_shape_check"
  CHECK (octet_length("evidenceDigest") = 32 AND jsonb_typeof("evidence") = 'object'
    AND ("amount" IS NULL OR "amount" > 0)
    AND ("currency" IS NULL OR "currency" ~ '^[A-Z]{3}$')
    AND ("verification" <> 'VERIFIED' OR "observedStatus" IS NOT NULL)
    AND ("verification" <> 'VERIFIED' OR "observedStatus" <> 'SUCCEEDED' OR
         ("providerPaymentId" IS NOT NULL AND "providerRefundId" IS NOT NULL
          AND "amount" IS NOT NULL AND "currency" IS NOT NULL AND "observedAt" IS NOT NULL)));

ALTER TABLE "provider_refund_requests" ADD CONSTRAINT "provider_refund_request_recovery_check"
  CHECK (btrim("providerRequestKey") <> '' AND "attempts" >= 0
    AND num_nonnulls("claimToken", "claimedBy", "leaseUntil") IN (0, 3)
    AND ("status" IN ('SUCCEEDED', 'FAILED', 'CANCELLED')) = ("terminalAt" IS NOT NULL)
    AND ("terminalAt" IS NULL OR ("nextReconcileAt" IS NULL AND "claimToken" IS NULL))
    AND ("status" <> 'SUBMITTING' OR ("attempts" > 0 AND "lastAttemptAt" IS NOT NULL AND "claimToken" IS NOT NULL))
    AND ("status" NOT IN ('QUEUED', 'PENDING', 'UNKNOWN') OR "nextReconcileAt" IS NOT NULL));

ALTER TABLE "refund_allocations" ADD CONSTRAINT "refund_allocation_component_check"
  CHECK ("amount" > 0
    AND ("kind" IN ('ITEM_MERCHANDISE', 'ITEM_TAX')) = ("orderItemId" IS NOT NULL)
    AND ("quantity" IS NULL OR ("kind" = 'ITEM_MERCHANDISE' AND "quantity" > 0))
    AND "componentKey" = "kind"::text || COALESCE(':' || "orderItemId", ''));

-- Snapshots are write-once; retention may delete the temporary quote payload.
CREATE FUNCTION "phase4_protect_checkout_snapshot"() RETURNS trigger
LANGUAGE plpgsql AS $phase4_snapshot$
BEGIN
  CASE TG_TABLE_NAME
    WHEN 'checkout_quote_payloads' THEN
      IF NEW."snapshot" IS DISTINCT FROM OLD."snapshot" THEN
        RAISE EXCEPTION 'Checkout quote payload is immutable';
      END IF;
    WHEN 'orders' THEN
      IF (NEW."customerEmail", NEW."checkoutTerms", NEW."checkoutQuoteId",
          NEW."guestPrincipalId", NEW."purchasePrincipalKey", NEW."idempotencyKey", NEW."idempotencyFingerprint")
         IS DISTINCT FROM
         (OLD."customerEmail", OLD."checkoutTerms", OLD."checkoutQuoteId",
          OLD."guestPrincipalId", OLD."purchasePrincipalKey", OLD."idempotencyKey", OLD."idempotencyFingerprint") THEN
        RAISE EXCEPTION 'Order contact and purchase snapshot are immutable';
      END IF;
    WHEN 'order_shipping_addresses' THEN
      IF (to_jsonb(NEW) - 'updatedAt') IS DISTINCT FROM (to_jsonb(OLD) - 'updatedAt') THEN
        RAISE EXCEPTION 'Order shipping address snapshot is immutable';
      END IF;
    WHEN 'order_items' THEN
      IF (to_jsonb(NEW) - 'fulfillmentStatus') IS DISTINCT FROM (to_jsonb(OLD) - 'fulfillmentStatus') THEN
        RAISE EXCEPTION 'Order line purchase snapshot is immutable';
      END IF;
  END CASE;
  RETURN NEW;
END;
$phase4_snapshot$;
CREATE TRIGGER "checkout_quote_payload_immutable" BEFORE UPDATE ON "checkout_quote_payloads"
  FOR EACH ROW EXECUTE FUNCTION "phase4_protect_checkout_snapshot"();
CREATE TRIGGER "order_checkout_snapshot_immutable" BEFORE UPDATE ON "orders"
  FOR EACH ROW EXECUTE FUNCTION "phase4_protect_checkout_snapshot"();
CREATE TRIGGER "order_shipping_snapshot_immutable" BEFORE UPDATE ON "order_shipping_addresses"
  FOR EACH ROW EXECUTE FUNCTION "phase4_protect_checkout_snapshot"();
CREATE TRIGGER "order_line_snapshot_immutable" BEFORE UPDATE ON "order_items"
  FOR EACH ROW EXECUTE FUNCTION "phase4_protect_checkout_snapshot"();
-- END MANUAL: PostgreSQL invariants.

COMMIT;
