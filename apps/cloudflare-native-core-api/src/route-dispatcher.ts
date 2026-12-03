export type NativeRouteDomain =
  | 'core'
  | 'storefront'
  | 'commerce'
  | 'admin'
  | 'embedded-plugin'
  | 'embedded-product'
  | 'native-plugin-module';

export interface NativeRouteHandler<Ctx> {
  readonly name: string;
  readonly domain: NativeRouteDomain;
  readonly handle: (ctx: Ctx) => Response | null | Promise<Response | null>;
}

/**
 * Evaluates native route handlers in declared priority order and returns the
 * first non-null Response. Preserves exact precedence while making route
 * ownership explicit by domain.
 */
export async function dispatchNativeRoute<Ctx>(
  handlers: readonly NativeRouteHandler<Ctx>[],
  ctx: Ctx,
): Promise<Response | null> {
  for (const handler of handlers) {
    const response = await handler.handle(ctx);
    if (response) return response;
  }
  return null;
}
