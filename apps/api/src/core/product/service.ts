/**
 * Product Service (Single Merchant Version)
 *
 * Product service for the self-hosted Core.
 */

import { Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import { prisma } from '@/config/database';
import { Locale, DEFAULT_LOCALE } from '@/utils/i18n';
import { CacheService } from '@/core/cache/service';
import { InventoryService, type InventoryStockReadTx } from '@/core/inventory/service';
import { systemSettingsService } from '@/core/settings/service';

/**
 * Read surface of a product variant used by the sellable catalog projection.
 */
export interface CatalogVariantProjection {
  id: string;
  productId: string;
  name: string;
  salePrice: number;
  isActive: boolean;
  attributes: unknown;
  skuCode: string | null;
  stock: number;
}

/**
 * Read surface of a product used by the sellable catalog projection.
 */
export interface CatalogProductProjection {
  id: string;
  name: string;
  productType: string;
  isActive: boolean;
  requiresShipping: boolean;
  typeData: unknown;
  /** The localized product names the product domain owns. */
  translations: Array<{ locale: string; name: string }>;
  /** Every variant of the product, ordered by sort order. */
  variants: CatalogVariantProjection[];
  /** The variants that may be sold: the active ones, in the same order. */
  sellableVariants: CatalogVariantProjection[];
}

/**
 * Transaction surface required by the catalog projection. Both the plain Prisma
 * client and a transaction client satisfy it.
 *
 * The projection also reports the stock of the variants, and the inventory
 * module owns that column, so the read surface covers the variant read as well:
 * a caller that hands in a transaction reads the stock inside that transaction.
 */
export type CatalogReadTx = {
  product: {
    findMany(args: any): Promise<any>;
  };
} & InventoryStockReadTx;

interface ProductSearchFilters {
  search?: string;
  category?: string;
  minPrice?: number;
  maxPrice?: number;
  inStock?: boolean;
  sortBy?: string;
  sortOrder?: 'asc' | 'desc';
}

function parseImageList(typeData: unknown): string[] {
  const parsedTypeData = parseTypeData(typeData);
  const images = parsedTypeData.images;
  return Array.isArray(images)
    ? images.filter((item): item is string => typeof item === 'string')
    : [];
}

function parseAttributes(attributes: unknown): Record<string, unknown> {
  if (!attributes) {
    return {};
  }

  if (typeof attributes === 'string') {
    try {
      const parsed = JSON.parse(attributes) as Record<string, unknown>;
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }

  return typeof attributes === 'object' ? (attributes as Record<string, unknown>) : {};
}

function parseTypeData(typeData: unknown): Record<string, unknown> {
  if (!typeData) {
    return {};
  }

  if (typeof typeData === 'string') {
    try {
      const parsed = JSON.parse(typeData) as Record<string, unknown>;
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }

  return typeof typeData === 'object' ? (typeData as Record<string, unknown>) : {};
}

/**
 * Apply translation to a product
 *
 * If the requested locale is not the default locale and a translation exists,
 * replaces the product's name and description with the translated versions.
 * Falls back to default locale values if translation is not found.
 *
 * @param product Product object to translate
 * @param translations Array of product translations
 * @param locale Target locale for translation
 */
function applyTranslation(
  product: { id: string; name: string; description: string | null;[key: string]: any },
  translations: Array<{ productId: string; locale: string; name: string; description: string | null }>,
  locale: Locale
): typeof product {
  const translation = translations.find(
    (t) => t.productId === product.id && t.locale === locale
  );

  if (!translation) {
    return product;
  }

  return {
    ...product,
    name: translation.name || product.name,
    description: translation.description ?? product.description,
  };
}

/**
 * Product Service
 *
 * Manages product catalog operations including retrieval, search, and filtering.
 * Supports internationalization with locale-based translations.
 * Single merchant version without multi-tenancy logic.
 */
export class ProductService {

  /**
   * Read the stock levels of a set of variants.
   *
   * The stock belongs to the inventory module, so it is read through the public
   * stock reader of that module. The client is passed on, so a caller that holds
   * a transaction observes the stock of its own snapshot.
   *
   * @param variantIds Identifiers of the variants
   * @param client Client the stock is read through (the global client by default)
   */
  private static async getVariantStockMap(
    variantIds: string[],
    client: InventoryStockReadTx = prisma
  ): Promise<Map<string, number>> {
    return InventoryService.getAvailableStockByVariantIds(variantIds, client);
  }

  /**
   * The stock level of a set of variants.
   *
   * The catalogue is owned by the product domain, so a module that needs the
   * stock of a variant reads it through this projection, the same way it
   * reads the price of a variant. The stock itself is owned by the inventory
   * module, which exposes it through its own public service.
   *
   * @param variantIds Identifiers of the variants
   * @param client Client the stock is read through (the global client by default)
   */
  static async getVariantStockLevels(
    variantIds: string[],
    client: InventoryStockReadTx = prisma
  ): Promise<Map<string, number>> {
    return this.getVariantStockMap(variantIds, client);
  }

  /** Prices and fulfillment inputs for the variants in a checkout cart. */
  static async getCheckoutCatalog(variantIds: string[]) {
    const variants = await prisma.productVariant.findMany({
      where: { id: { in: [...new Set(variantIds)] } },
      select: { id: true, productId: true, salePrice: true, product: { select: { productType: true, requiresShipping: true } } },
    });
    // Use the same catalog price representation as Cart and Order. Changing it
    // also requires changing the authoritative order pricing and persistence.
    return new Map(variants.map(row => [row.id, { productId: row.productId, price: new Prisma.Decimal(Number(row.salePrice)).toFixed(), fulfillment: row.product }]));
  }

  /**
   * Read projection for the sellable catalog.
   *
   * The product domain owns the catalog tables, so every module that has to decide
   * whether a variant may be sold and at which price reads it through this single
   * projection instead of querying `products` and `product_variants` directly. The
   * projection returns the requested products with all their variants, the variants
   * that may be sold and the current stock level, which the inventory module owns
   * and therefore exposes through its own public service.
   *
   * @param tx Transaction client (or the plain client) the caller reads through.
   * The stock of the variants is read through the same client, so a catalogue
   * read inside a transaction observes the stock of that transaction.
   * @param productIds Identifiers of the requested products
   * @returns Map of product identifier to its catalog projection
   */
  static async getSellableCatalog(
    tx: CatalogReadTx,
    productIds: string[]
  ): Promise<Map<string, CatalogProductProjection>> {
    const catalog = new Map<string, CatalogProductProjection>();
    const requestedIds = Array.from(new Set(productIds.filter((id) => Boolean(id))));
    if (requestedIds.length === 0) return catalog;

    const products = await tx.product.findMany({
      where: { id: { in: requestedIds } },
      include: { variants: true },
    }) as Array<{
      id: string;
      name: string;
      productType: string;
      isActive: boolean;
      requiresShipping: boolean;
      typeData: unknown;
      variants: Array<{
        id: string;
        productId: string;
        name: string;
        salePrice: unknown;
        isActive: boolean;
        attributes: unknown;
        skuCode: string | null;
        sortOrder: number;
        createdAt: Date | string;
      }>;
    }>;

    const translated = await tx.product.findMany({
      where: { id: { in: requestedIds } },
      select: { id: true, translations: true },
    }) as Array<{ id: string; translations: Array<{ locale: string; name: string }> }>;
    const translationsByProduct = new Map(translated.map(product => [product.id, product.translations ?? []]));

    const stockMap = await this.getVariantStockMap(
      products.flatMap((product) => product.variants.map((variant) => variant.id)),
      tx
    );

    for (const product of products) {
      const variants: CatalogVariantProjection[] = [...product.variants]
        .sort((left, right) => (left.sortOrder ?? 0) - (right.sortOrder ?? 0)
          || new Date(left.createdAt).getTime() - new Date(right.createdAt).getTime())
        .map((variant) => ({
        id: variant.id,
        productId: variant.productId,
        name: variant.name,
        salePrice: Number(variant.salePrice),
        isActive: variant.isActive,
        attributes: variant.attributes,
        skuCode: variant.skuCode ?? null,
        stock: stockMap.get(variant.id) ?? 0,
      }));
      catalog.set(product.id, {
        id: product.id,
        name: product.name,
        productType: product.productType,
        isActive: product.isActive,
        requiresShipping: product.requiresShipping,
        typeData: product.typeData,
        translations: translationsByProduct.get(product.id) ?? [],
        variants,
        sellableVariants: variants.filter((variant) => variant.isActive),
      });
    }

    return catalog;
  }

  /**
   * Get public product list with pagination, filtering, and localization
   *
   * Supports advanced filtering by search query, category, price range, and stock availability.
   * Applies internationalization by fetching and applying product translations for the requested locale.
   * Calculates display price from default or first variant, and aggregates total stock across all variants.
   *
   * @param page Page number for pagination (1-indexed)
   * @param limit Number of items per page
   * @param filters Search and filter criteria (search, category, price range, stock, sorting)
   * @param locale Target locale for product translations (defaults to DEFAULT_LOCALE)
   */
  static async getPublicProducts(
    page = 1,
    limit = 10,
    filters: ProductSearchFilters = {},
    locale: Locale = DEFAULT_LOCALE
  ) {
    const snapshot = await CacheService.catalogStockSnapshot();
    // Sort filter keys for stable cache key regardless of parameter order
    const sortedFilter: Record<string, string | number | boolean | undefined> = {};
    for (const k of Object.keys(filters).sort()) {
      if (filters[k as keyof ProductSearchFilters] !== undefined) {
        sortedFilter[k] = filters[k as keyof ProductSearchFilters];
      }
    }
    const filterKey = JSON.stringify(sortedFilter);
    const filterHash = createHash('sha256').update(filterKey).digest('hex');
    const membership = filters.inStock ? snapshot?.membership : undefined;
    const cacheKey = `pub:products:list:stock:v${snapshot?.product}:${locale}:${page}:${limit}:${filterHash}:${membership ?? '-'}:${snapshot?.recovery}`;
    const cached = snapshot && await CacheService.readCatalogStock<Record<string, unknown>>(cacheKey, snapshot.clock, membership);
    if (cached) return cached;

    const skip = (page - 1) * limit;

    // Build where clause
    const where: Prisma.ProductWhereInput = {
      isActive: true,
    };

    if (filters.search) {
      where.OR = [
        { name: { contains: filters.search, mode: 'insensitive' } },
        { description: { contains: filters.search, mode: 'insensitive' } }
      ];
    }

    if (filters.category) {
      where.categoryId = filters.category;
    }

    // Price filters need to check variants in the new schema
    if (filters.minPrice !== undefined || filters.maxPrice !== undefined) {
      where.variants = {
        some: {
          salePrice: {
            ...(filters.minPrice !== undefined ? { gte: filters.minPrice } : {}),
            ...(filters.maxPrice !== undefined ? { lte: filters.maxPrice } : {})
          },
          isActive: true
        }
      };
    }

    if (filters.inStock) {
      // Apply price and availability to the same variant without materializing IDs in Node.
      where.variants = {
        some: {
          ...(where.variants?.some || {}),
          ...InventoryService.availableVariantPredicate(),
        }
      };
    }

    // Build orderBy
    // Note: sorting by price or stock is more complex now as they are in variants
    // For now, we keep sorting by basic product fields
    let orderBy: Prisma.ProductOrderByWithRelationInput;
    if (filters.sortBy && ['name', 'createdAt', 'updatedAt'].includes(filters.sortBy)) {
      orderBy = { [filters.sortBy]: filters.sortOrder || 'asc' };
    } else {
      orderBy = { createdAt: 'desc' };
    }

    // Query products
    const [products, total] = await Promise.all([
      prisma.product.findMany({
        where,
        skip,
        take: limit,
        orderBy,
        select: {
          id: true,
          slug: true,
          name: true,
          description: true,
          category: { select: { name: true, slug: true, translations: { where: { locale } } } },
          typeData: true,
          createdAt: true,
          updatedAt: true,
          variants: {
            where: { isActive: true },
            select: {
              id: true,
              name: true,
              skuCode: true,
              salePrice: true,
              isActive: true,
              attributes: true
            }
          }
        }
      }),
      prisma.product.count({ where })
    ]);

    // Get translations if needed
    let translations: Array<{ productId: string; locale: string; name: string; description: string | null }> = [];
    if (locale !== await systemSettingsService.getShopLocale()) {
      translations = await prisma.productTranslation.findMany({
        where: {
          productId: { in: products.map(p => p.id) },
          locale
        }
      });
    }

    // Apply translations and format response
    const filteredProducts = products as any[];

    const stockMap = await this.getVariantStockMap(
      filteredProducts.flatMap((product) => product.variants.map((variant) => variant.id))
    );

    const useCategoryTranslation = locale !== await systemSettingsService.getShopLocale();
    const formattedProducts = (filteredProducts as any[]).map(product => {
      const translated = applyTranslation(product as any, translations, locale);

      const displayPrice = product.variants.length > 0
        ? Math.min(...product.variants.map(v => Number(v.salePrice)))
        : 0;
      const totalStock = product.variants.reduce((sum, v) => sum + (stockMap.get(v.id) ?? 0), 0);

      return {
        ...translated,
        categoryName: (useCategoryTranslation && product.category?.translations[0]?.name) || product.category?.name || null,
        categorySlug: product.category?.slug || null,
        // In the new schema images are likely in metadata or typeData,
        // using typeData as fallback if we had images before
        typeData: parseTypeData(product.typeData),
        images: parseImageList(product.typeData),
        price: displayPrice,
        stock: totalStock,
      };
    });

    const result = {
      items: formattedProducts,
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit)
    };

    if (snapshot) await CacheService.writeCatalogStock(cacheKey, snapshot.clock, products.map(product => product.id), result, 30);

    return result;
  }

  /**
   * Get single product details by ID with localization
   *
   * Retrieves a product with all active variants and applies locale-specific translations.
   * Calculates display price from default variant and aggregates total stock.
   * Parses typeData to extract product images.
   * Returns consumer-facing DTO without internal Prisma fields.
   *
   * @param productId Unique identifier of the product
   * @param locale Target locale for product translations (defaults to DEFAULT_LOCALE)
   */
  static async getProductById(
    productId: string,
    locale: Locale = DEFAULT_LOCALE
  ) {
    return this.getProductDetail({ id: productId }, locale);
  }

  static async getProductBySlug(slug: string, locale: Locale = DEFAULT_LOCALE) {
    return this.getProductDetail({ slug }, locale);
  }

  private static async getProductDetail(
    identifier: { id?: string; slug?: string },
    locale: Locale
  ) {
    const snapshot = await CacheService.catalogStockSnapshot();
    const cacheKey = `pub:products:detail:stock:v${snapshot?.product}:${identifier.id === undefined ? 'slug' : 'id'}:${identifier.id ?? identifier.slug}:${locale}:${snapshot?.recovery}`;
    const cached = snapshot && await CacheService.readCatalogStock<Record<string, unknown>>(cacheKey, snapshot.clock);
    if (cached) return cached;

    const product = await prisma.product.findFirst({
      where: { ...identifier, isActive: true },
      include: {
        category: { include: { translations: { where: { locale } } } },
        variants: {
          where: { isActive: true }
        }
      }
    });

    if (!product) {
      return null;
    }

    const filteredProduct = product;

    // Get translation if needed
    let translation = null;
    if (locale !== await systemSettingsService.getShopLocale()) {
      translation = await prisma.productTranslation.findUnique({
        where: {
          productId_locale: { productId: product.id, locale }
        }
      });
    }

    const displayPrice = filteredProduct.variants.length > 0
      ? Math.min(...filteredProduct.variants.map(v => Number(v.salePrice)))
      : 0;
    const stockMap = await this.getVariantStockMap(
      filteredProduct.variants.map((variant) => variant.id)
    );
    const totalStock = filteredProduct.variants.reduce((sum, v) => sum + (stockMap.get(v.id) ?? 0), 0);

    // Parse typeData for images
    let images: string[] = [];
    images = parseImageList(product.typeData);

    // Return consumer-facing DTO (no Prisma fields, no typeData)
    const categoryTranslation = locale === await systemSettingsService.getShopLocale() ? null : product.category?.translations[0];
    const dto = {
      id: filteredProduct.id,
      slug: filteredProduct.slug,
      name: translation?.name || filteredProduct.name,
      description: translation?.description || filteredProduct.description,
      categoryName: categoryTranslation?.name || product.category?.name || null,
      categorySlug: product.category?.slug || null,
      typeData: parseTypeData(filteredProduct.typeData),
      images,
      price: displayPrice,
      stock: totalStock,
      requiresShipping: filteredProduct.requiresShipping,
      variants: filteredProduct.variants.map(v => ({
        id: v.id,
        name: v.name,
        skuCode: v.skuCode,
        salePrice: Number(v.salePrice),
        stock: stockMap.get(v.id) ?? 0,
        isActive: v.isActive,
        attributes: parseAttributes(v.attributes)
      }))
    };

    if (snapshot) await CacheService.writeCatalogStock(cacheKey, snapshot.clock, [product.id], dto, 60);
    return dto;
  }

  /**
   * Get product category list
   *
   * Retrieves all product categories sorted by sortOrder.
   * Includes product count for each category.
   */
  static async getCategories(page = 1, limit = 20, locale: Locale = DEFAULT_LOCALE) {
    const safePage = Math.max(1, Number(page) || 1);
    const safeLimit = Math.min(100, Math.max(1, Number(limit) || 20));
    const version = await CacheService.getProductVersion();
    const cacheKey = `pub:products:categories:v${version}:${locale}:${safePage}:${safeLimit}`;
    const cached = await CacheService.get<Record<string, unknown>>(cacheKey);
    if (cached) return cached;

    const skip = (safePage - 1) * safeLimit;

    const [categories, total] = await Promise.all([
      prisma.category.findMany({
        skip,
        take: safeLimit,
        orderBy: { sortOrder: 'asc' },
        select: {
          id: true,
          name: true,
          slug: true,
          description: true,
          translations: { where: { locale }, select: { name: true, description: true } },
          _count: {
            select: { products: { where: { isActive: true } } }
          }
        }
      }),
      prisma.category.count(),
    ]);

    const useTranslation = locale !== await systemSettingsService.getShopLocale();
    const result = {
      items: categories.map((c) => ({
        id: c.id,
        name: (useTranslation && c.translations[0]?.name) || c.name,
        slug: c.slug,
        description: useTranslation ? (c.translations[0]?.description ?? c.description) : c.description,
        productCount: c._count.products,
      })),
      page: safePage,
      limit: safeLimit,
      total,
      totalPages: Math.ceil(total / safeLimit),
    };

    await CacheService.set(cacheKey, result, { ttl: 120 });
    return result;
  }

  /**
   * Search products by query with localization
   *
   * Performs case-insensitive search across product names and descriptions.
   * Applies internationalization by fetching and applying translations for the requested locale.
   * Calculates display price from default variant and aggregates total stock.
   * Parses typeData to extract product images.
   * Returns consumer-facing DTOs without internal Prisma fields.
   *
   * @param query Search query string (searches name and description)
   * @param limit Maximum number of results to return
   * @param locale Target locale for product translations (defaults to DEFAULT_LOCALE)
   */
  static async searchProducts(
    query: string,
    page = 1,
    limit = 10,
    locale: Locale = DEFAULT_LOCALE
  ) {
    const safePage = Math.max(1, Number(page) || 1);
    const safeLimit = Math.min(100, Math.max(1, Number(limit) || 10));

    // Read-through cache
    const snapshot = await CacheService.catalogStockSnapshot();
    const qHash = createHash('sha256').update(query || '').digest('hex');
    const searchCacheKey = `pub:products:search:stock:v${snapshot?.product}:${locale}:${safePage}:${safeLimit}:${qHash}:${snapshot?.recovery}`;
    const cached = snapshot && await CacheService.readCatalogStock<Record<string, unknown>>(searchCacheKey, snapshot.clock);
    if (cached) return cached;

    const skip = (safePage - 1) * safeLimit;

    const where = {
      isActive: true,
      OR: [
        { name: { contains: query, mode: 'insensitive' as const } },
        { description: { contains: query, mode: 'insensitive' as const } }
      ]
    };

    const [products, total] = await Promise.all([
      prisma.product.findMany({
        where,
        skip,
        take: safeLimit,
        include: {
          category: { include: { translations: { where: { locale } } } },
          variants: {
            where: { isActive: true }
          }
        }
      }),
      prisma.product.count({ where })
    ]);

    // Get translations if needed
    let translations: Array<{ productId: string; locale: string; name: string; description: string | null }> = [];
    if (locale !== await systemSettingsService.getShopLocale()) {
      translations = await prisma.productTranslation.findMany({
        where: {
          productId: { in: products.map(p => p.id) },
          locale
        }
      });
    }

    // Return minimal ProductSearchItem DTO (no Prisma fields)
    const filteredProducts = products as any[];

    const stockMap = await this.getVariantStockMap(
      filteredProducts.flatMap((product) => product.variants.map((variant) => variant.id))
    );

    const useCategoryTranslation = locale !== await systemSettingsService.getShopLocale();
    const items = (filteredProducts as any[]).map(product => {
      const translation = translations.find(t => t.productId === product.id);
      const displayPrice = product.variants.length > 0
        ? Math.min(...product.variants.map(v => Number(v.salePrice)))
        : 0;
      const totalStock = product.variants.reduce((sum, v) => sum + (stockMap.get(v.id) ?? 0), 0);

      // Parse typeData for images
      let images: string[] = [];
      images = parseImageList(product.typeData);

      return {
        id: product.id,
        slug: product.slug,
        name: translation?.name || product.name,
        description: translation?.description || product.description,
        categoryName: (useCategoryTranslation && product.category?.translations[0]?.name) || product.category?.name || null,
        categorySlug: product.category?.slug || null,
        typeData: parseTypeData(product.typeData),
        images,
        price: displayPrice,
        stock: totalStock,
        variants: product.variants.map(v => ({
          id: v.id,
          name: v.name,
          skuCode: v.skuCode,
          salePrice: Number(v.salePrice),
          stock: stockMap.get(v.id) ?? 0,
          isActive: v.isActive,
          attributes: parseAttributes(v.attributes)
        }))
      };
    });

    const searchResult = {
      items,
      page: safePage,
      limit: safeLimit,
      total,
      totalPages: Math.ceil(total / safeLimit),
    };

    if (snapshot) await CacheService.writeCatalogStock(searchCacheKey, snapshot.clock, products.map(product => product.id), searchResult, 20);
    return searchResult;
  }
}
