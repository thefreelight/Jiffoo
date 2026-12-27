import { tryNativeAffiliate } from './affiliate';
import { tryCreatorCrm } from './creator-crm';
import type { NativeRouteContext } from './index';
import type { NativeRouteHandler } from './route-dispatcher';

export const partnerRoutes: readonly NativeRouteHandler<NativeRouteContext>[] = [
  {
    name: 'creator-crm',
    domain: 'embedded-plugin',
    handle: ({ nativeRequest, env }) => tryCreatorCrm(nativeRequest, env),
  },
  {
    name: 'affiliate',
    domain: 'embedded-plugin',
    handle: ({ nativeRequest, env }) => tryNativeAffiliate(nativeRequest, env),
  },
];
