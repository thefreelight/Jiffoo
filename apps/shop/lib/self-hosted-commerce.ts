import type { ApiResponse, CartDTO, CartItemDTO } from 'shared';

export function isSelfHostedShop(): boolean {
  return process.env.NEXT_PUBLIC_JIFFOO_DEPLOYMENT === 'self-hosted';
}

type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';

export async function selfHostedRequest<T>(method: Method, path: string, body?: unknown): Promise<ApiResponse<T>> {
  const response = await fetch(`/bff${path}`, {
    method,
    credentials: 'same-origin',
    cache: 'no-store',
    ...(body === undefined ? {} : {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  });
  return response.json() as Promise<ApiResponse<T>>;
}

type CoreCartLine = Omit<CartItemDTO, 'price' | 'subtotal'> & {
  price: string;
  subtotal: string;
};
type CoreCart = Omit<CartDTO, 'items' | 'subtotal' | 'total' | 'discount'> & {
  items: CoreCartLine[];
  subtotal: string;
  total: string;
};

export async function selfHostedCart(method: Method, path: string, body?: unknown): Promise<ApiResponse<CartDTO>> {
  const { data, ...response } = await selfHostedRequest<CoreCart>(method, path, body);
  if (!data) return response;
  return {
    ...response,
    data: {
      ...data,
      // Existing theme components consume numbers for display. Checkout confirms Core's own decimal quote.
      items: data.items.map(item => ({ ...item, price: Number(item.price), subtotal: Number(item.subtotal) })),
      subtotal: Number(data.subtotal),
      total: Number(data.total),
      discount: 0,
    },
  };
}
