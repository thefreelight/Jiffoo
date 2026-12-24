import { sendMappedError } from '@/utils/api-errors';
/**
 * Product Routes
 */

import { createHash } from 'crypto';
import { FastifyInstance, FastifyReply } from 'fastify';
import { ProductService } from './service';
import { DEFAULT_LOCALE, type Locale } from '@/utils/i18n';
import { sendSuccess, sendError } from '@/utils/response';
import { productSchemas } from './schemas';
import { CacheService } from '@/core/cache/service';
import { sendKnownError } from '@/utils/api-errors';

function setHttpCache(reply: FastifyReply, data: any, categoryCache = false) {
  const etag = `"${createHash('md5').update(JSON.stringify(data)).digest('hex')}"`;
  reply.header('Cache-Control', categoryCache ? 'public, max-age=60, stale-while-revalidate=120' : 'public, no-cache');
  reply.header('ETag', etag);
  return etag;
}

export async function productRoutes(fastify: FastifyInstance) {
  // Get products list
  fastify.get('/', {
    schema: {
      tags: ['products'],
      summary: 'Get products list',
      description: 'Get paginated list of products with optional filters and sorting',
      ...productSchemas.listProducts,
      response: {
        304: { type: 'null' },
        ...((productSchemas.listProducts as any).response || {}),
      },
    }
  }, async (request, reply) => {
    try {
      const { page, limit, locale, ...filters } = request.query as any;
      const result = await ProductService.getPublicProducts(
        page || 1,
        limit || 10,
        filters,
        locale || DEFAULT_LOCALE
      );
      const etag = setHttpCache(reply, result);
      if (request.headers['if-none-match'] === etag) {
        return reply.code(304).send();
      }
      return sendSuccess(reply, result);
    } catch (error) { return sendMappedError(reply, error); }
  });

  // Get categories
  fastify.get('/categories', {
    schema: {
      tags: ['products'],
      summary: 'Get product categories',
      description: 'Get list of all product categories',
      ...productSchemas.getCategories,
      response: {
        304: { type: 'null' },
        ...((productSchemas.getCategories as any).response || {}),
      },
    }
  }, async (request, reply) => {
    try {
      const { page, limit, locale } = request.query as { page?: number; limit?: number; locale?: Locale };
      const categories = await ProductService.getCategories(page, limit, locale || DEFAULT_LOCALE);
      const etag = setHttpCache(reply, categories, true);
      if (request.headers['if-none-match'] === etag) {
        return reply.code(304).send();
      }
      return sendSuccess(reply, categories);
    } catch (error) { return sendMappedError(reply, error); }
  });

  fastify.get('/by-slug/:slug', {
    schema: {
      tags: ['products'],
      summary: 'Get active product by slug',
      ...productSchemas.getProductBySlug,
    },
  }, async (request, reply) => {
    const { slug } = request.params as { slug: string };
    const { locale } = request.query as { locale?: Locale };
    const product = await ProductService.getProductBySlug(slug, locale || DEFAULT_LOCALE);
    if (product) reply.header('Cache-Control', 'public, no-cache');
    return product ? sendSuccess(reply, product) : sendError(reply, 404, 'NOT_FOUND', 'Product not found');
  });

  // Search products
  fastify.get('/search', {
    schema: {
      tags: ['products'],
      summary: 'Search products',
      description: 'Search products by keyword query',
      ...productSchemas.searchProducts,
      response: {
        304: { type: 'null' },
        ...((productSchemas.searchProducts as any).response || {}),
      },
    }
  }, async (request, reply) => {
    try {
      const { q, page, limit, locale } = request.query as any;
      const products = await ProductService.searchProducts(
        q,
        page || 1,
        limit || 10,
        locale || DEFAULT_LOCALE
      );
      const etag = setHttpCache(reply, products);
      if (request.headers['if-none-match'] === etag) {
        return reply.code(304).send();
      }
      return sendSuccess(reply, products);
    } catch (error) { return sendMappedError(reply, error); }
  });

  // Get product by ID (Must be last to avoid collision with static routes)
  fastify.get('/:id', {
    schema: {
      tags: ['products'],
      summary: 'Get product by ID',
      description: 'Get detailed information about a specific product',
      ...productSchemas.getProduct,
      response: {
        304: { type: 'null' },
        ...((productSchemas.getProduct as any).response || {}),
      },
    }
  }, async (request, reply) => {
    try {
      const { id } = request.params as any;
      const { locale } = request.query as any;
      const product = await ProductService.getProductById(id, locale || DEFAULT_LOCALE);
      if (!product) {
        return sendError(reply, 404, 'NOT_FOUND', 'Product not found');
      }
      const etag = setHttpCache(reply, product);
      if (request.headers['if-none-match'] === etag) {
        return reply.code(304).send();
      }
      return sendSuccess(reply, product);
    } catch (error) { return sendMappedError(reply, error); }
  });
}
