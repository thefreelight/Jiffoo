import { describe, expect, it, vi } from 'vitest';
import { AuthClient } from 'shared/api/auth-client';
import { isCoreAuthRejection } from 'shared/api/auth-rejection';
import { isAuthRejection } from 'shared/api/client';
import { cases } from '../../../../scripts/fixtures/frontend-auth-rejection.json';
import { AdminApiError, unwrapApiResponse } from '../../lib/api';
import { resolveApiErrorMessage } from '../../lib/error-utils';

describe('Admin frontend auth rejection contract', () => {
  it.each(cases)('classifies the common Core response $id', ({ status, code, shopCore }) => {
    expect(isCoreAuthRejection(status, code)).toBe(shopCore);
  });

  it.each(cases)('classifies $id without making a session decision', ({ status, code, adminClient }) => {
    expect(isAuthRejection(status, code)).toBe(adminClient);
  });

  it('reports a missing refresh token locally without a refresh request or token clearing', async () => {
    const storage = {
      getItem: (key: string) => key === 'auth_token' ? 'fixture-access-token' : null,
      setItem: vi.fn(),
      removeItem: vi.fn(),
      clear: vi.fn(),
    };
    const client = new AuthClient({ baseURL: 'http://core.invalid' }, storage);
    const post = vi.spyOn(client, 'post').mockRejectedValue(new Error('Unexpected refresh request'));

    const response = await client.refreshAuthToken();

    expect(response).toMatchObject({ success: false, httpStatus: 401, error: { code: 'NO_REFRESH_TOKEN' } });
    expect(post).not.toHaveBeenCalled();
    expect(storage.removeItem).not.toHaveBeenCalled();
    expect(storage.clear).not.toHaveBeenCalled();
    expect(client.isAuthenticated()).toBe(true);
  });

  it('preserves a Core failure as a typed error while using Admin localized availability copy', () => {
    const response = {
      success: false,
      httpStatus: 503,
      error: { code: 'NO_REFRESH_TOKEN', message: 'PRIVATE_UPSTREAM_DIAGNOSTIC' },
    };
    const translate = vi.fn(key => key === 'common.errors.temporarilyUnavailable' ? 'Localized unavailable' : key);

    let error: unknown;
    try {
      unwrapApiResponse(response);
    } catch (caught) {
      error = caught;
    }

    expect(error).toBeInstanceOf(AdminApiError);
    expect(error).toMatchObject({ code: 'NO_REFRESH_TOKEN', status: 503, source: 'core' });
    expect(resolveApiErrorMessage(error, translate)).toBe('Localized unavailable');
    expect(translate).toHaveBeenCalledWith('common.errors.temporarilyUnavailable');
  });
});
