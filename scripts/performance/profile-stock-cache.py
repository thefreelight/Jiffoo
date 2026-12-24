"""Verify committed Golden v1 stock in public catalog views on Environment B."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from decimal import Decimal
from pathlib import Path
import re
import runpy
from urllib.parse import urlencode

PRODUCT = "perf-v1-product-4"
VARIANT = "perf-v1-variant-4-1"
ALLOWED = "('manual-payment','free-shipping','zero-tax','manual-fulfillment','console-email')"
ADDRESS = {"firstName": "Performance", "lastName": "Fixture", "phone": "+16175550100",
           "country": "US", "state": "MA", "city": "Boston", "postalCode": "02108",
           "addressLine1": "1 Fixture Street"}


def run(batch, expect_fresh):
    ops = runpy.run_path(str(Path(__file__).with_name("environment-b.py")))
    config, manifest = ops["access"]()
    sql, checked, shop = ops["sql"], ops["checked"], ops["SHOP"]
    key = f"perf-v1-stock-cache-{manifest['source'][:12]}-{batch}"
    if int(sql(f"""SELECT count(*) FROM orders WHERE "idempotencyKey"='{key}';""")):
        raise RuntimeError("This stock benchmark batch already exists")
    if int(sql(f"""SELECT count(*) FROM plugin_installations WHERE enabled AND "deletedAt" IS NULL AND "pluginSlug" NOT IN {ALLOWED};""")):
        raise RuntimeError("An unexpected provider is enabled")
    stock, price = sql(f"""SELECT stock,"salePrice" FROM product_variants WHERE id='{VARIANT}' AND "productId"='{PRODUCT}' AND "isActive";""").split("|")
    stock = int(stock)
    if not 1 <= stock <= 50:
        raise RuntimeError("The Golden v1 benchmark stock is outside its safe range")
    customer = ops["login"](config, "customer")
    quote = checked(shop, "/api/v1/checkout/quote", "POST", {"shippingAddress": ADDRESS}, customer)["data"]
    if [item["providerSlug"] for item in quote["paymentMethods"]] != ["manual-payment"]:
        raise RuntimeError("Unexpected payment options")
    shipping = next(item["id"] for item in quote["shippingOptions"] if item["providerSlug"] == "free-shipping" and item["amountMinor"] == 0)
    search = "Golden cedar 00004"
    paths = {
        "detail": f"/api/v1/products/{PRODUCT}",
        "slug": "/api/v1/products/by-slug/perf-v1-4",
        "list": "/api/v1/products?" + urlencode({"search": search}),
        "availability": "/api/v1/products?" + urlencode({"search": search, "inStock": "true", "minPrice": price, "maxPrice": price}),
        "search": "/api/v1/products/search?" + urlencode({"q": search}),
    }

    def snapshot():
        def fetch(entry):
            name, path = entry
            data = checked(shop, path)["data"]
            if name in ("detail", "slug"):
                assert data["id"] == PRODUCT
                return name, {"stock": data["stock"], "variantStock": next(v["stock"] for v in data["variants"] if v["id"] == VARIANT)}
            row = next((item for item in data["items"] if item["id"] == PRODUCT), None)
            return name, {"present": row is not None, "stock": row["stock"] if row else None, "total": data["total"]}
        with ThreadPoolExecutor(max_workers=len(paths)) as pool:
            return dict(pool.map(fetch, paths.items()))

    def database_stock():
        return int(sql(f"SELECT stock FROM product_variants WHERE id='{VARIANT}';"))

    before = snapshot()
    assert before["detail"]["variantStock"] == stock and before["availability"]["present"]
    payload = {"items": [{"productId": PRODUCT, "variantId": VARIANT, "quantity": stock}],
               "expectedTotal": str(Decimal(price) * stock), "shippingOptionId": shipping,
               "shippingAddress": ADDRESS, "paymentMethod": "manual-payment", "idempotencyKey": key}
    order = None
    try:
        order = checked(shop, "/api/v1/orders", "POST", payload, customer, statuses=(201,))["data"]["id"]
        deducted = snapshot()
        deducted_stock = database_stock()
    finally:
        # A timeout can happen after PostgreSQL committed. Recover the exact QA order.
        if order is None:
            order = sql(f"""SELECT id FROM orders WHERE "idempotencyKey"='{key}' AND status='PENDING';""")
        if order:
            checked(shop, f"/api/v1/orders/{order}/cancel", "POST",
                    {"cancelReason": "Environment B stock cache benchmark"}, customer)
    restored = snapshot()
    restored_stock = database_stock()
    status = sql(f"SELECT status FROM orders WHERE id='{order}';")
    assert deducted_stock == 0 and restored_stock == stock and status == "CANCELLED"
    fresh = (all(deducted[name]["variantStock"] == 0 and restored[name]["variantStock"] == stock for name in ("detail", "slug"))
             and all(deducted[name]["stock"] == before[name]["stock"] - stock and restored[name]["stock"] == before[name]["stock"] for name in ("list", "search"))
             and not deducted["availability"]["present"] and restored["availability"]["present"])
    ops["write_result"]("stock-cache-commit", {"source": manifest["source"], "backendImageId": manifest["services"]["api-1"]["imageId"],
         "variantStockDb": [stock, deducted_stock, restored_stock], "httpBefore": before, "httpAfterDeduction": deducted,
         "httpAfterRestore": restored, "orderStatus": status, "stockFreshAfterBothCommits": fresh})
    if expect_fresh and not fresh:
        raise SystemExit("A public catalog view did not reflect committed stock")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--batch", required=True)
    parser.add_argument("--expect-fresh", action="store_true")
    args = parser.parse_args()
    if not re.fullmatch(r"[a-z0-9]{1,16}", args.batch):
        parser.error("--batch must be 1-16 lowercase letters or digits")
    run(args.batch, args.expect_fresh)
