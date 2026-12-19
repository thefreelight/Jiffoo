import { apiClient } from '@/lib/api';

type Claim = { state: 'available' | 'claimed' | 'locked' | 'used' };
type Answer = { status: number; data?: Claim };

// Expose just the two fixed promotion operations, never a token or an arbitrary
// authenticated URL. Cart, checkout and the runtime now share one refresh lock.
export async function shopperPromotion(
  id: string,
  claim: boolean
): Promise<Answer> {
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) return { status: 400 };
  if (!apiClient.getToken()) return { status: 401 };
  const path = `/promotions/${id}/claim`;
  const response = claim
    ? await apiClient.post<Claim>(path, {})
    : await apiClient.get<Claim>(path);
  if (response.success && response.data)
    return { status: 200, data: response.data };
  return { status: response.error?.code === 'UNAUTHORIZED' ? 401 : 503 };
}
