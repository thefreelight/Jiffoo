import { phase4OpenApi } from '@jiffoo/shared';

type ObjectMap = Record<string, any>;

export const guestOrderSecuritySchemes = {
  guestSessionCookie: { type: 'apiKey', in: 'cookie', name: 'jiffoo_guest_checkout' },
  guestSessionHeader: { type: 'apiKey', in: 'header', name: 'X-Checkout-Guest' },
  guestOrderCookie: { type: 'apiKey', in: 'cookie', name: 'jiffoo_guest_order_access' },
  guestOrderHeader: { type: 'apiKey', in: 'header', name: 'X-Checkout-Guest-Access' },
} as const;

/** Overlay the authoritative wire contracts without changing Fastify's response serialization. */
export function integratePhase4OpenApi<T extends object>(document: T): T {
  const target = document as ObjectMap;
  const phase = phase4OpenApi as ObjectMap;
  const expand = (value: any): any => {
    if (Array.isArray(value)) return value.map(expand);
    if (!value || typeof value !== 'object') return value;
    if (typeof value.$ref === 'string' && value.$ref.startsWith('#/components/')) {
      return expand(value.$ref.slice(2).split('/').reduce((found: any, key: string) => found[key], phase));
    }
    const next = Object.fromEntries(Object.entries(value).map(([key, child]) => [key, expand(child)]));
    if ('const' in next) { next.enum = [next.const]; delete next.const; }
    if (Array.isArray(next.type) && next.type.length === 2 && next.type.includes('null')) {
      next.type = next.type.find((entry: string) => entry !== 'null'); next.nullable = true;
    }
    if (next.allOf?.some((part: ObjectMap) => part.required?.includes('success') && part.required?.includes('data'))) {
      const { allOf, ...rest } = next;
      return { ...rest, type: 'object', required: ['success', 'data'],
        properties: Object.assign({}, ...allOf.map((part: ObjectMap) => part.properties ?? {})) };
    }
    return next;
  };
  target.components ??= {};
  Object.assign(target.components.securitySchemes ??= {}, phase.components.securitySchemes);
  for (const [path, operations] of Object.entries(phase.paths as ObjectMap)) {
    const actual = target.paths?.['/api/v1' + path] ?? target.paths?.['/api/v1' + path + '/'];
    if (!actual) continue;
    for (const [method, operation] of Object.entries(operations as ObjectMap)) {
      if (!actual[method] || method === 'parameters') continue;
      const wire = expand(operation);
      actual[method].security = wire.security ?? phase.security;
      if (wire.requestBody) actual[method].requestBody = wire.requestBody;
      for (const [status, response] of Object.entries(wire.responses as ObjectMap)) {
        if (response.content) actual[method].responses[status] = response;
      }
      if (path === '/payments/webhook/refunds/{provider}') {
        actual[method].responses['200'] = {
          description: 'Adapter acknowledgement or the standard receipt.',
          content: {
            'application/json': { schema: { type: 'object', required: ['success', 'data'],
              properties: { success: { type: 'boolean', enum: [true] },
                data: { type: 'object', properties: { received: { type: 'boolean' } } } } } },
            'text/plain': { schema: { type: 'string' } },
          },
        };
      }
    }
  }
  return document;
}
