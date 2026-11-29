-- The facts reports on orders by source and on crawlers are built from: the
-- visit that placed each order, and the pages crawlers asked for. The core
-- keeps both and draws no conclusion from them; neither keeps anything personal.

-- CreateTable
CREATE TABLE "traffic_orders" (
    "orderId" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "createdAt" BIGINT NOT NULL,
    CONSTRAINT "traffic_orders_pkey" PRIMARY KEY ("orderId")
);
-- CreateTable
CREATE TABLE "traffic_crawler_daily" (
    "day" INTEGER NOT NULL,
    "host" TEXT NOT NULL,
    "bot" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "hits" INTEGER NOT NULL DEFAULT 1,
    "lastHitAt" BIGINT NOT NULL,
    CONSTRAINT "traffic_crawler_daily_pkey" PRIMARY KEY ("day","host","bot","path")
);
-- CreateIndex
CREATE INDEX "traffic_orders_sessionId_idx" ON "traffic_orders"("sessionId");
-- CreateIndex
CREATE INDEX "traffic_orders_createdAt_idx" ON "traffic_orders"("createdAt");
-- AddForeignKey
ALTER TABLE "traffic_orders" ADD CONSTRAINT "traffic_orders_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "traffic_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
