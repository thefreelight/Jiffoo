/**
 * Admin Products Endpoints Tests
 *
 * Coverage:
 * - GET /api/v1/admin/products/
 * - POST /api/v1/admin/products/
 * - GET /api/v1/admin/products/:id
 * - PUT /api/v1/admin/products/:id
 * - DELETE /api/v1/admin/products/:id
 * - GET /api/v1/admin/products/categories
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createTestApp } from '../helpers/create-test-app';
import {
  createUserWithToken,
  createAdminWithToken,
  deleteAllTestUsers,
} from '../helpers/auth';
import { createTestProduct, deleteAllTestProducts } from '../helpers/fixtures';
import { getTestPrisma } from '../helpers/db';
import { AdminProductService } from '@/core/admin/product-management/service';
import { productIds, productNeighbors } from '@/core/admin/product-management/list-query';
import { CacheService } from '@/core/cache/service';
import { systemSettingsService } from '@/core/settings/service';
import { v4 as uuidv4 } from 'uuid';

describe('Admin Products Endpoints', () => {
  let app: FastifyInstance;
  let userToken: string;
  let adminToken: string;
  let testProduct: Awaited<ReturnType<typeof createTestProduct>>;

  beforeAll(async () => {
    app = await createTestApp();

    const { token: uToken } = await createUserWithToken();
    const { token: aToken } = await createAdminWithToken();

    userToken = uToken;
    adminToken = aToken;

    testProduct = await createTestProduct({
      name: 'Admin Test Product',
      price: 129.99,
      stock: 50,
      category: 'electronics',
    });
  });

  afterAll(async () => {
    await deleteAllTestProducts();
    await deleteAllTestUsers();
    await app.close();
  });

  describe('Authentication & Authorization', () => {
    it('returns a conflict without deleting cart references, then deletes after removal', async () => {
      const db = getTestPrisma();
      const { user, token } = await createUserWithToken();
      const product = await createTestProduct({ name: 'Cart referenced Test Product' });
      const cart = await db.cart.create({ data: { userId: user.id, items: { create: {
        productId: product.id, variantId: product.variants[0].id, quantity: 1,
      } } } });
      try {
        const headers = { authorization: `Bearer ${adminToken}` };
        const url = `/api/v1/admin/products/${product.id}`;
        const rejected = await app.inject({ method: 'DELETE', url, headers });
        expect(rejected.statusCode).toBe(409);
        expect(rejected.json().error.code).toBe('CONFLICT');
        expect(await db.product.findUnique({ where: { id: product.id } })).not.toBeNull();
        expect(await db.cartItem.count({ where: { cartId: cart.id } })).toBe(1);
        const removed = await app.inject({ method: 'DELETE', url: '/api/v1/cart', headers: { authorization: `Bearer ${token}` } });
        expect(removed.statusCode).toBe(200);
        expect((await app.inject({ method: 'DELETE', url, headers })).statusCode).toBe(200);
        expect((await app.inject({ method: 'DELETE', url, headers })).statusCode).toBe(404);
      } finally {
        await db.cart.delete({ where: { id: cart.id } });
      }
    });

    it('GET /api/v1/admin/products/ should return 401 without token', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/api/v1/admin/products/',
      });

      expect(response.statusCode).toBe(401);
    });

    it('GET /api/v1/admin/products/ should return 403 for regular user', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/api/v1/admin/products/',
        headers: { authorization: `Bearer ${userToken}` },
      });

      expect(response.statusCode).toBe(403);
    });

    it('GET /api/v1/admin/products/ should return 200 for admin', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/api/v1/admin/products/',
        headers: { authorization: `Bearer ${adminToken}` },
      });
      expect(response.statusCode).toBe(200);
    });
  });

  describe('GET /api/v1/admin/products/', () => {
    it('uses the same availability definition for filters, counts and active price ranges', async () => {
      const db = getTestPrisma();
      const suffix = uuidv4();
      const category = await db.category.create({ data: { name: 'Status category', slug: `status-${suffix}` } });
      const ids: string[] = [];
      try {
        const states = [
          { name: 'Hidden', isActive: false, variants: [{ name: 'Standard', salePrice: 12, stock: 4, isActive: true }] },
          { name: 'Unavailable', isActive: true, variants: [{ name: 'Standard', salePrice: 12, stock: 4, isActive: false }] },
          { name: 'Empty', isActive: true, variants: [{ name: 'Standard', salePrice: 12, stock: 0, isActive: true }] },
          { name: 'Stocked', isActive: true, variants: [{ name: 'Small', salePrice: 12, stock: 0, isActive: true }, { name: 'Large', salePrice: 24, stock: 4, isActive: true }, { name: 'Hidden', salePrice: 1, stock: 99, isActive: false }] },
          { name: 'No variants', isActive: true, variants: [] },
        ];
        for (const state of states) {
          const product = await db.product.create({ data: { ...state, spuCode: `${suffix}-${state.name}`, name: `${suffix} ${state.name}`, slug: `${suffix}-${state.name}`, categoryId: category.id, variants: { create: state.variants.map((variant, index) => ({ ...variant, skuCode: `${suffix}-${state.name}-${index}` })) } } });
          ids.push(product.id);
        }
        await CacheService.incrementProductVersion();
        const headers = { authorization: `Bearer ${adminToken}` };
        const list = async (query: string) => {
          const response = await app.inject({ method: 'GET', url: '/api/v1/admin/products/?limit=100' + query, headers });
          expect(response.statusCode).toBe(200); return response.json().data;
        };
        for (const [status, expected] of [['inactive', [ids[0], ids[1], ids[4]]], ['active', [ids[2], ids[3]]], ['outOfStock', [ids[2]]]] as const) {
          const filtered = await list(`&status=${status}&search=${suffix}&categoryId=${category.id}`);
          expect(filtered.items.map((item: { id: string }) => item.id).sort()).toEqual([...expected].sort());
          expect(filtered.total).toBe(expected.length);
          const global = await list(`&status=${status}`);
          const stats = await app.inject({ method: 'GET', url: '/api/v1/admin/products/stats', headers });
          expect(stats.statusCode).toBe(200);
          expect(stats.json().data.statusCounts[status]).toBe(global.total);
        }
        const all = await list(`&search=${suffix}`);
        expect(all.total).toBe(5);
        const withoutStock = await list(`&inStock=false&search=${suffix}`);
        expect(withoutStock.items.map((item: { id: string }) => item.id).sort()).toEqual([ids[1], ids[2], ids[4]].sort());
        expect(withoutStock.total).toBe(3);
        const available = await list(`&status=active&inStock=true&search=${suffix}`);
        expect(available.items.map((item: { id: string }) => item.id)).toEqual([ids[3]]);
        expect(available.total).toBe(1);
        for (const sortBy of ['price', 'stock'] as const) {
          const ascendingIds = await productIds({ search: suffix }, { sortBy, sortOrder: 'asc' }, 100);
          const descendingIds = await productIds({ search: suffix }, { sortBy, sortOrder: 'desc' }, 100);
          expect(ascendingIds).toHaveLength(5);
          expect(descendingIds).toEqual([...ascendingIds].reverse());
          if (sortBy === 'price') expect(ascendingIds[0]).toBe(ids[4]);
          else expect(ascendingIds.slice(0, 2).sort()).toEqual([ids[2], ids[4]].sort());
          const position = ascendingIds.indexOf(ids[4]);
          expect(await productNeighbors(ids[4], { search: suffix, sortBy, sortOrder: 'asc' })).toMatchObject({
            total: 5, position: position + 1,
            previousId: ascendingIds[position - 1] ?? null,
            nextId: ascendingIds[position + 1] ?? null,
          });
        }
        expect(all.items.find((item: { id: string }) => item.id === ids[3])).toMatchObject({ variantsCount: 3, variantsActiveCount: 2, priceMin: 12, priceMax: 24, price: 12, stock: 4, isActive: true });
        expect((await list(`&status=outOfStock&inStock=true&search=${suffix}`)).total).toBe(0);
        expect((await list(`&status=active&categoryId=${category.id}&search=not-${suffix}`)).total).toBe(0);
        const stats = (await app.inject({ method: 'GET', url: '/api/v1/admin/products/stats', headers })).json().data;
        expect(stats.statusCounts.all).toBe((await list('')).total);
        expect(stats.statusCounts.all).toBe(stats.statusCounts.active + stats.statusCounts.inactive);
        expect((await app.inject({ method: 'GET', url: '/api/v1/admin/products/?status=invalid', headers })).statusCode).toBe(400);
      } finally {
        await db.product.deleteMany({ where: { id: { in: ids } } });
        await db.category.delete({ where: { id: category.id } });
        await CacheService.incrementProductVersion();
      }
    });
    it('should return products list', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/api/v1/admin/products/',
        headers: { authorization: `Bearer ${adminToken}` },
      });

      expect(response.statusCode).toBe(200);

      const body = response.json();
      expect(body).toHaveProperty('data');
      // Response format is { items: [...], page, limit, total, totalPages }
      expect(Array.isArray(body.data.items)).toBe(true);
    });

    it('should support pagination', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/api/v1/admin/products/?page=1&limit=5',
        headers: { authorization: `Bearer ${adminToken}` },
      });

      expect(response.statusCode).toBe(200);
    });

    it('should support search', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/api/v1/admin/products/?search=Admin',
        headers: { authorization: `Bearer ${adminToken}` },
      });

      expect(response.statusCode).toBe(200);
    });

    it('should support category filter', async () => {
      const response = await app.inject({
        method: 'GET',
        url: `/api/v1/admin/products/?categoryId=${testProduct.categoryId}`,
        headers: { authorization: `Bearer ${adminToken}` },
      });

      expect(response.statusCode).toBe(200);
    });

    it('should support price filters', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/api/v1/admin/products/?minPrice=50&maxPrice=200',
        headers: { authorization: `Bearer ${adminToken}` },
      });

      expect(response.statusCode).toBe(200);
    });

    it('should support stock filter', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/api/v1/admin/products/?inStock=true',
        headers: { authorization: `Bearer ${adminToken}` },
      });

      expect(response.statusCode).toBe(200);
    });

    it('should support sorting', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/api/v1/admin/products/?sortBy=createdAt&sortOrder=desc',
        headers: { authorization: `Bearer ${adminToken}` },
      });

      expect(response.statusCode).toBe(200);
    });
  });

  describe('POST /api/v1/admin/products/', () => {
    it('should return 401 without token', async () => {
      const response = await app.inject({
        method: 'POST',
        url: '/api/v1/admin/products/',
        payload: {
          name: 'New Product',
          variants: [{ name: 'Default', basePrice: 99.99, stock: 100 }],
        },
      });

      expect(response.statusCode).toBe(401);
    });

    it('should return 403 for regular user', async () => {
      const response = await app.inject({
        method: 'POST',
        url: '/api/v1/admin/products/',
        headers: { authorization: `Bearer ${userToken}` },
        payload: {
          name: 'New Product',
          variants: [{ name: 'Default', basePrice: 99.99, stock: 100 }],
        },
      });

      expect(response.statusCode).toBe(403);
    });

    it('should return 400 for missing name', async () => {
      const response = await app.inject({
        method: 'POST',
        url: '/api/v1/admin/products/',
        headers: { authorization: `Bearer ${adminToken}` },
        payload: {
          variants: [{ name: 'Base Variant', salePrice: 99.99, stock: 100 }],
        },
      });

      expect(response.statusCode).toBe(400);
    });

    it('should return 400 for missing variants', async () => {
      const response = await app.inject({
        method: 'POST',
        url: '/api/v1/admin/products/',
        headers: { authorization: `Bearer ${adminToken}` },
        payload: {
          name: 'New Product',
        },
      });

      expect(response.statusCode).toBe(400);
    });

    it('should return 400 for empty variants', async () => {
      const response = await app.inject({
        method: 'POST',
        url: '/api/v1/admin/products/',
        headers: { authorization: `Bearer ${adminToken}` },
        payload: {
          name: 'New Product',
          variants: [],
        },
      });

      expect(response.statusCode).toBe(400);
    });

    it('should create product with valid data', async () => {
      const uniqueId = uuidv4().substring(0, 8);

      const response = await app.inject({
        method: 'POST',
        url: '/api/v1/admin/products/',
        headers: { authorization: `Bearer ${adminToken}` },
        payload: {
          name: `Admin Created Product ${uniqueId}`,
          description: 'A product created by admin',
          images: ['https://example.com/image.jpg'],
          categoryId: testProduct.categoryId,
          variants: [
            {
              name: 'Base Variant',
              salePrice: 149.99,
              stock: 75,
              isActive: true,
            },
          ],
        },
      });

      expect([200, 201]).toContain(response.statusCode);

      if (response.statusCode === 200 || response.statusCode === 201) {
        const body = response.json();
        expect(body.data).toHaveProperty('id');
      }
    });

    it('should return 400 for a negative cost price', async () => {
      const name = `Admin Negative Cost Price Product ${uuidv4().substring(0, 8)}`;

      const response = await app.inject({
        method: 'POST',
        url: '/api/v1/admin/products/',
        headers: { authorization: `Bearer ${adminToken}` },
        payload: {
          name,
          variants: [
            {
              name: 'Base Variant',
              salePrice: 149.99,
              costPrice: -1,
              stock: 75,
              isActive: true,
            },
          ],
        },
      });

      expect(response.statusCode).toBe(400);
      expect(response.json().error.code).toBe('VALIDATION_ERROR');

      // The refused product is not written.
      const db = getTestPrisma();
      expect(await db.product.count({ where: { name } })).toBe(0);
    });
  });

  describe('GET /api/v1/admin/products/:id', () => {
    it('should return 401 without token', async () => {
      const response = await app.inject({
        method: 'GET',
        url: `/api/v1/admin/products/${testProduct.id}`,
      });

      expect(response.statusCode).toBe(401);
    });

    it('should return 403 for regular user', async () => {
      const response = await app.inject({
        method: 'GET',
        url: `/api/v1/admin/products/${testProduct.id}`,
        headers: { authorization: `Bearer ${userToken}` },
      });

      expect(response.statusCode).toBe(403);
    });

    it('should return product details for admin', async () => {
      const response = await app.inject({
        method: 'GET',
        url: `/api/v1/admin/products/${testProduct.id}`,
        headers: { authorization: `Bearer ${adminToken}` },
      });

      expect(response.statusCode).toBe(200);

      const body = response.json();
      expect(body.data).toHaveProperty('id');
      expect(body.data.id).toBe(testProduct.id);
      expect(body.data).toHaveProperty('isActive');
      expect(body.data.variants[0]).toHaveProperty('costPrice');
    });

    it('should return 404 for non-existent product', async () => {
      const fakeProductId = uuidv4();

      const response = await app.inject({
        method: 'GET',
        url: `/api/v1/admin/products/${fakeProductId}`,
        headers: { authorization: `Bearer ${adminToken}` },
      });

      expect(response.statusCode).toBe(404);
    });
  });

  describe('Admin product type contract', () => {
    const createUrl = '/api/v1/admin/products/';

    it('persists supported types, returns them in detail, and preserves the type on partial update', async () => {
      const headers = { authorization: `Bearer ${adminToken}` };
      const created = await app.inject({ method: 'POST', url: createUrl, headers, payload: {
        name: 'Digital type contract', productType: 'digital', requiresShipping: false,
        variants: [{ name: 'Standard', salePrice: 12, stock: 4 }],
      } });
      expect(created.statusCode).toBe(201);
      expect(created.json().data).toMatchObject({ productType: 'digital', requiresShipping: false });
      const { id } = created.json().data;
      const url = `${createUrl}${id}`;
      const detail = () => app.inject({ method: 'GET', url, headers });
      const update = (payload: object) => app.inject({ method: 'PUT', url, headers, payload });
      expect((await detail()).json().data.productType).toBe('digital');
      expect((await detail()).json().data.productType).toBe('digital');
      expect((await update({ name: 'Digital type contract edited' })).json().data.productType).toBe('digital');

      const changed = await update({ productType: 'physical', requiresShipping: true });
      expect(changed.statusCode).toBe(200);
      expect(changed.json().data).toMatchObject({ productType: 'physical', requiresShipping: true });
      expect((await detail()).json().data).toMatchObject({ productType: 'physical', requiresShipping: true });
      expect(await getTestPrisma().product.findUnique({ where: { id } })).toMatchObject({ productType: 'physical' });
    });

    it('rejects unsupported types on creation and update without changing the product', async () => {
      const headers = { authorization: `Bearer ${adminToken}` };
      const name = `Invalid type ${uuidv4()}`;
      const url = `${createUrl}${testProduct.id}`;
      const before = await getTestPrisma().product.findUnique({ where: { id: testProduct.id } });
      for (const productType of ['unsupported', '', null]) {
        const created = await app.inject({ method: 'POST', url: createUrl, headers, payload: {
          name, productType, variants: [{ name: 'Standard', salePrice: 12, stock: 4 }],
        } });
        const updated = await app.inject({ method: 'PUT', url, headers, payload: { productType } });
        for (const response of [created, updated]) {
          expect(response.statusCode).toBe(400);
          expect(response.json().error.code).toBe('VALIDATION_ERROR');
        }
      }
      expect(await getTestPrisma().product.count({ where: { name } })).toBe(0);
      expect(await getTestPrisma().product.findUnique({ where: { id: testProduct.id } })).toEqual(before);
    });
  });

  describe('PUT /api/v1/admin/products/:id', () => {
    it('deactivates with a partial payload without changing variants, images, translations or category', async () => {
      const db = getTestPrisma();
      const item = await createTestProduct({ category: 'partial-update', images: ['/uploads/example.jpg'] });
      try {
        await db.productTranslation.create({ data: { productId: item.id, locale: 'zh-Hans', name: '商品名称', description: '商品描述' } });
        const before = await db.product.findUniqueOrThrow({ where: { id: item.id }, include: { variants: true, translations: true } });
        const response = await app.inject({ method: 'PUT', url: `/api/v1/admin/products/${item.id}`, headers: { authorization: `Bearer ${adminToken}` }, payload: { isActive: false } });
        expect(response.statusCode).toBe(200);
        const after = await db.product.findUniqueOrThrow({ where: { id: item.id }, include: { variants: true, translations: true } });
        expect(after.isActive).toBe(false);
        for (const field of ['variants', 'typeData', 'translations', 'categoryId', 'name', 'description'] as const) expect(after[field]).toEqual(before[field]);
        const shop = await app.inject({ method: 'GET', url: `/api/v1/products?search=${encodeURIComponent(item.name)}` });
        expect(shop.statusCode).toBe(200);
        expect(shop.json().data.items.some((product: { id: string }) => product.id === item.id)).toBe(false);
      } finally {
        await db.product.delete({ where: { id: item.id } });
        await CacheService.incrementProductVersion();
      }
    });
    it('should return 401 without token', async () => {
      const response = await app.inject({
        method: 'PUT',
        url: `/api/v1/admin/products/${testProduct.id}`,
        payload: {
          name: 'Updated Product Name',
          variants: [{ name: 'Default', basePrice: 99.99, stock: 100 }],
        },
      });

      expect(response.statusCode).toBe(401);
    });

    it('should return 403 for regular user', async () => {
      const response = await app.inject({
        method: 'PUT',
        url: `/api/v1/admin/products/${testProduct.id}`,
        headers: { authorization: `Bearer ${userToken}` },
        payload: {
          name: 'Updated Product Name',
          variants: [{ name: 'Default', basePrice: 99.99, stock: 100 }],
        },
      });

      expect(response.statusCode).toBe(403);
    });

    it('rejects stale editor stock without overwriting the saved product', async () => {
      const item = await createTestProduct({ stock: 7 });
      const variant = item.variants[0];
      const write = (stock: number, name: string) => app.inject({
        method: 'PUT',
        url: `/api/v1/admin/products/${item.id}`,
        headers: { authorization: `Bearer ${adminToken}` },
        payload: { name, variants: [{ id: variant.id, name: variant.name, salePrice: Number(variant.salePrice), stock, expectedStock: 7 }] },
      });
      expect((await write(8, 'First editor')).statusCode).toBe(200);
      const stale = await write(9, 'Stale editor');
      expect(stale.statusCode).toBe(409);
      expect(stale.json().error.code).toBe('CONFLICT');
      const stored = await app.inject({ method: 'GET', url: `/api/v1/admin/products/${item.id}`, headers: { authorization: `Bearer ${adminToken}` } });
      expect(stored.json().data).toMatchObject({ name: 'First editor', variants: [expect.objectContaining({ stock: 8 })] });
    });

    it('should update product for admin', async () => {
      const firstVariant = testProduct.variants[0];
      const response = await app.inject({
        method: 'PUT',
        url: `/api/v1/admin/products/${testProduct.id}`,
        headers: { authorization: `Bearer ${adminToken}` },
        payload: {
          name: `Updated Admin Product ${uuidv4().substring(0, 8)}`,
          variants: [
            {
              id: firstVariant.id,
              name: firstVariant.name,
              salePrice: 159.99,
              stock: firstVariant.stock,
              isActive: firstVariant.isActive,
            },
          ],
        },
      });

      expect(response.statusCode).toBe(200);
    });

    it('should return 404 or 400 for non-existent product', async () => {
      const fakeProductId = uuidv4();

      const response = await app.inject({
        method: 'PUT',
        url: `/api/v1/admin/products/${fakeProductId}`,
        headers: { authorization: `Bearer ${adminToken}` },
        payload: {
          name: 'Updated Name',
          variants: [{ name: 'Base Variant', salePrice: 99.99, stock: 10 }],
        },
      });

      expect([404, 400, 500]).toContain(response.statusCode);
    });
  });

  describe('DELETE /api/v1/admin/products/:id', () => {
    let productToDelete: Awaited<ReturnType<typeof createTestProduct>>;

    beforeAll(async () => {
      productToDelete = await createTestProduct({
        name: 'Product To Delete',
        price: 99.99,
        stock: 10,
      });
    });

    it('should return 401 without token', async () => {
      const response = await app.inject({
        method: 'DELETE',
        url: `/api/v1/admin/products/${productToDelete.id}`,
      });

      expect(response.statusCode).toBe(401);
    });

    it('should return 403 for regular user', async () => {
      const response = await app.inject({
        method: 'DELETE',
        url: `/api/v1/admin/products/${productToDelete.id}`,
        headers: { authorization: `Bearer ${userToken}` },
      });

      expect(response.statusCode).toBe(403);
    });

    it('should delete product for admin', async () => {
      const response = await app.inject({
        method: 'DELETE',
        url: `/api/v1/admin/products/${productToDelete.id}`,
        headers: { authorization: `Bearer ${adminToken}` },
      });

      expect(response.statusCode).toBe(200);
    });

    it('should return 404 for non-existent product', async () => {
      const fakeProductId = uuidv4();

      const response = await app.inject({
        method: 'DELETE',
        url: `/api/v1/admin/products/${fakeProductId}`,
        headers: { authorization: `Bearer ${adminToken}` },
      });

      expect([404, 400]).toContain(response.statusCode);
    });
  });

  describe('Category writes', () => {
    it.each(['', 'Uppercase', 'two words', 'category/name', 'bad_slug', 'category%2Fname', '\u5546\u54c1', 'bad?slug', 'bad\n', 'bad\r'])('rejects invalid slug %j over HTTP and direct service calls', async (slug) => {
      const db = getTestPrisma();
      const category = await AdminProductService.createCategory({ name: 'Slug validation', slug: `slug-validation-${uuidv4()}` });
      const headers = { authorization: `Bearer ${adminToken}` };
      try {
        const created = await app.inject({ method: 'POST', url: '/api/v1/admin/products/categories', headers, payload: { name: 'Rejected category', slug } });
        expect(created.statusCode).toBe(400);
        expect(created.json().error.code).toBe('VALIDATION_ERROR');
        const updated = await app.inject({ method: 'PUT', url: `/api/v1/admin/products/categories/${category!.id}`, headers, payload: { slug } });
        expect(updated.statusCode).toBe(400);
        expect(updated.json().error.code).toBe('VALIDATION_ERROR');
        await expect(AdminProductService.createCategory({ name: 'Rejected category', slug })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
        await expect(AdminProductService.updateCategory(category!.id, { slug })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
        expect(await AdminProductService.getCategoryById(category!.id)).toMatchObject({ slug: category!.slug });
        expect(await db.category.count({ where: { name: 'Rejected category' } })).toBe(0);
      } finally {
        await AdminProductService.deleteCategory(category!.id);
      }
    });

    it('creates and updates lowercase numeric hyphenated slugs', async () => {
      const headers = { authorization: `Bearer ${adminToken}` };
      const slug = `category-123-${uuidv4()}`;
      const created = await app.inject({ method: 'POST', url: '/api/v1/admin/products/categories', headers, payload: { name: 'Valid category', slug } });
      expect(created.statusCode).toBe(201);
      const category = created.json().data;
      try {
        expect(category.slug).toBe(slug);
        const updated = await app.inject({ method: 'PUT', url: `/api/v1/admin/products/categories/${category.id}`, headers, payload: { slug: `${slug}-updated` } });
        expect(updated.statusCode).toBe(200);
        expect(updated.json().data.slug).toBe(`${slug}-updated`);
      } finally {
        await AdminProductService.deleteCategory(category.id);
      }
    });

    it('keeps existing invalid slugs readable and allows updates that omit slug', async () => {
      const db = getTestPrisma();
      const category = await db.category.create({ data: { name: 'Existing category', slug: `Existing Category ${uuidv4()}` } });
      const headers = { authorization: `Bearer ${adminToken}` };
      const url = `/api/v1/admin/products/categories/${category.id}`;
      try {
        const read = await app.inject({ method: 'GET', url, headers });
        expect(read.statusCode).toBe(200);
        expect(read.json().data.slug).toBe(category.slug);
        const updated = await app.inject({ method: 'PUT', url, headers, payload: { name: 'Renamed existing category' } });
        expect(updated.statusCode).toBe(200);
        expect(updated.json().data).toMatchObject({ name: 'Renamed existing category', slug: category.slug });
        await expect(AdminProductService.updateCategory(category.id, { description: 'Updated description' })).resolves.toMatchObject({ slug: category.slug, description: 'Updated description' });
      } finally {
        await AdminProductService.deleteCategory(category.id);
      }
    });
  });

  describe('GET /api/v1/admin/products/categories', () => {
    it('searches category names and slugs before pagination with matching totals', async () => {
      const db = getTestPrisma();
      const marker = `category-search-${uuidv4()}`;
      const first = await db.category.create({ data: { name: `${marker} name`, slug: `${marker}-one` } });
      const second = await db.category.create({ data: { name: 'Unrelated category', slug: `${marker}-two` } });
      try {
        const request = (page: number, search: string) => app.inject({ method: 'GET',
          url: `/api/v1/admin/products/categories?page=${page}&limit=1&search=${encodeURIComponent(search)}`,
          headers: { authorization: `Bearer ${adminToken}` } });
        const one = await request(1, `  ${marker.toUpperCase()}  `);
        const two = await request(2, marker);
        expect(one.statusCode).toBe(200);
        expect(two.statusCode).toBe(200);
        expect(one.json().data.total).toBe(2);
        expect(two.json().data.total).toBe(2);
        expect(one.json().data.items).toHaveLength(1);
        expect(two.json().data.items).toHaveLength(1);
        expect(new Set([one.json().data.items[0].id, two.json().data.items[0].id])).toEqual(new Set([first.id, second.id]));
        const empty = await request(1, `${marker}-missing`);
        expect(empty.json().data.total).toBe(0);
        expect(empty.json().data.items).toEqual([]);
        const tooLong = await request(1, 'x'.repeat(201));
        expect(tooLong.statusCode).toBe(400);
      } finally {
        await db.category.deleteMany({ where: { id: { in: [first.id, second.id] } } });
      }
    });

    it('should return 401 without token', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/api/v1/admin/products/categories',
      });

      expect(response.statusCode).toBe(401);
    });

    it('should return 403 for regular user', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/api/v1/admin/products/categories',
        headers: { authorization: `Bearer ${userToken}` },
      });

      expect(response.statusCode).toBe(403);
    });

    it('should return categories for admin', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/api/v1/admin/products/categories',
        headers: { authorization: `Bearer ${adminToken}` },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(Array.isArray(body.data.items)).toBe(true);
    });
  });

  describe('The prices of a product and the currency of the store', () => {
    let currencyBefore: string;

    beforeAll(async () => {
      currencyBefore = await systemSettingsService.getShopCurrency();
    });

    afterAll(async () => {
      // The currency of the store is restored, so the next file of the shard
      // reads the currency it expects.
      await systemSettingsService.setSetting('localization.currency', currencyBefore);
      await CacheService.incrementProductVersion();
    });

    it('refuses a price with a fraction in a store whose currency has none', async () => {
      const db = getTestPrisma();
      await systemSettingsService.setSetting('localization.currency', 'JPY');
      const name = `JPY Fractional Price Test Product ${uuidv4().substring(0, 8)}`;

      const response = await app.inject({
        method: 'POST',
        url: '/api/v1/admin/products/',
        headers: { authorization: `Bearer ${adminToken}` },
        payload: {
          name,
          variants: [{ name: 'Base Variant', salePrice: 100.5, stock: 10 }],
        },
      });

      expect(response.statusCode).toBe(400);
      expect(response.json().error.code).toBe('VALIDATION_ERROR');
      // The refusal names the currency and the field of the refused price.
      const issue = response.json().error.details.issues[0];
      expect(issue.path).toBe('variants.0.salePrice');
      expect(issue.code).toBe('PRICE_NOT_REPRESENTABLE_IN_JPY');
      // The refused write leaves nothing behind.
      expect(await db.product.count({ where: { name } })).toBe(0);
      expect(await db.productVariant.count({ where: { product: { name } } })).toBe(0);
    });

    it('refuses a cost price with a fraction in a store whose currency has none', async () => {
      const db = getTestPrisma();
      await systemSettingsService.setSetting('localization.currency', 'JPY');
      const name = `JPY Fractional Cost Price Test Product ${uuidv4().substring(0, 8)}`;

      const response = await app.inject({
        method: 'POST',
        url: '/api/v1/admin/products/',
        headers: { authorization: `Bearer ${adminToken}` },
        payload: {
          name,
          variants: [{ name: 'Base Variant', salePrice: 100, costPrice: 12.5, stock: 10 }],
        },
      });

      expect(response.statusCode).toBe(400);
      expect(response.json().error.code).toBe('VALIDATION_ERROR');
      expect(response.json().error.details.issues[0].path).toBe('variants.0.costPrice');
      expect(await db.product.count({ where: { name } })).toBe(0);
      expect(await db.productVariant.count({ where: { product: { name } } })).toBe(0);
    });

    it('accepts a whole price in a store whose currency has none', async () => {
      const db = getTestPrisma();
      await systemSettingsService.setSetting('localization.currency', 'JPY');
      const name = `JPY Whole Price Test Product ${uuidv4().substring(0, 8)}`;

      const response = await app.inject({
        method: 'POST',
        url: '/api/v1/admin/products/',
        headers: { authorization: `Bearer ${adminToken}` },
        payload: {
          name,
          variants: [{ name: 'Base Variant', salePrice: 100, stock: 10 }],
        },
      });

      expect([200, 201]).toContain(response.statusCode);
      const product = await db.product.findFirst({ where: { name }, include: { variants: true } });
      expect(product?.variants[0]?.salePrice.toNumber()).toBe(100);
    });

    it('accepts a price with two decimals and refuses a price with three in a store whose currency has two', async () => {
      const db = getTestPrisma();
      await systemSettingsService.setSetting('localization.currency', 'USD');
      const accepted = `USD Two Decimals Test Product ${uuidv4().substring(0, 8)}`;

      const written = await app.inject({
        method: 'POST',
        url: '/api/v1/admin/products/',
        headers: { authorization: `Bearer ${adminToken}` },
        payload: {
          name: accepted,
          variants: [{ name: 'Base Variant', salePrice: 10.5, stock: 10 }],
        },
      });

      expect([200, 201]).toContain(written.statusCode);
      const product = await db.product.findFirst({ where: { name: accepted }, include: { variants: true } });
      expect(product?.variants[0]?.salePrice.toNumber()).toBe(10.5);

      const refused = `USD Three Decimals Test Product ${uuidv4().substring(0, 8)}`;
      const rejected = await app.inject({
        method: 'POST',
        url: '/api/v1/admin/products/',
        headers: { authorization: `Bearer ${adminToken}` },
        payload: {
          name: refused,
          variants: [{ name: 'Base Variant', salePrice: 10.505, stock: 10 }],
        },
      });

      expect(rejected.statusCode).toBe(400);
      expect(rejected.json().error.code).toBe('VALIDATION_ERROR');
      expect(await db.product.count({ where: { name: refused } })).toBe(0);
      expect(await db.productVariant.count({ where: { product: { name: refused } } })).toBe(0);
    });

    it('refuses an update with a price the currency cannot represent and keeps the stored price', async () => {
      const db = getTestPrisma();
      await systemSettingsService.setSetting('localization.currency', 'JPY');
      const item = await createTestProduct({ name: 'JPY Update Price Test Product', price: 100, stock: 5 });
      try {
        const variant = item.variants[0];
        const response = await app.inject({
          method: 'PUT',
          url: `/api/v1/admin/products/${item.id}`,
          headers: { authorization: `Bearer ${adminToken}` },
          payload: {
            variants: [{ id: variant.id, name: variant.name, salePrice: 100.5, stock: variant.stock }],
          },
        });

        expect(response.statusCode).toBe(400);
        expect(response.json().error.code).toBe('VALIDATION_ERROR');
        const stored = await db.productVariant.findUnique({ where: { id: variant.id } });
        expect(stored?.salePrice.toNumber()).toBe(100);
      } finally {
        await db.product.delete({ where: { id: item.id } });
        await CacheService.incrementProductVersion();
      }
    });
  });
});
