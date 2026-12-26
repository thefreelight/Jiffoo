import 'server-only';
import { cache } from 'react';
import { cookies } from 'next/headers';
import { serverCoreResponse } from './core-transport';
import { withAvailability } from './availability-boundary';
import { ACCESS_COOKIE } from './auth-contract';
import { CoreHttpError, coreAuthRejection, coreNotFound } from './core-errors';

const readAccountProfile = cache(async (): Promise<{ username: string; email: string; locale: string | null; emailVerified: boolean; hasPassword: boolean } | null> => {
  const token = (await cookies()).get(ACCESS_COOKIE)?.value;
  if (!token) return null;
  const response = await serverCoreResponse('/account/profile');
  if (await coreAuthRejection(response) || await coreNotFound(response)) return null;
  if (!response.ok) throw new CoreHttpError(response.status);
  const body = await response.json() as { data: { username: string; email: string; locale: string | null; emailVerified: boolean; hasPassword: boolean } };
  return body.data;
});

export function accountProfile() {
  return withAvailability(readAccountProfile);
}
