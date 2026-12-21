import { NextRequest, NextResponse } from 'next/server';

/** Referral capture is independent from the destination page or theme. */
export async function GET(request: NextRequest, { params }: { params: Promise<{ slug: string; code: string }> }) {
  if (process.env.JIFFOO_DEPLOYMENT !== 'self-hosted') {
    return NextResponse.json({ success: false, error: { code: 'NOT_FOUND' } }, { status: 404 });
  }
  const { slug, code } = await params;
  const origin = new URL(process.env.STOREFRONT_URL!).origin;
  let destination = '/en';
  const next = request.nextUrl.searchParams.get('next');
  if (next && /^\/(en|zh-Hans|zh-Hant)(\/|$)/.test(next) && !/[\\\u0000-\u001f]/.test(next)) {
    const target = new URL(next, origin);
    if (target.origin === origin) destination = target.pathname + target.search;
  }
  const response = NextResponse.redirect(new URL(destination, origin), 303);
  response.headers.set('Cache-Control', 'no-store');
  response.headers.set('Referrer-Policy', 'no-referrer');
  if (!/^[a-z][a-z0-9-]{0,99}$/.test(slug) || !code || code.length > 128) return response;
  try {
    const upstream = await fetch(new URL(`/api/v1/attribution/${slug}/capture`, process.env.API_SERVICE_URL!), {
      method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin },
      body: JSON.stringify({ code, previousToken: request.cookies.get('shop_attribution')?.value }),
      cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(6000),
    });
    if (!upstream.ok) return response;
    const body = await upstream.json() as { success?: boolean; data?: { token: string; expiresAt: string } | null };
    if (body.success && body.data && typeof body.data.token === 'string' && body.data.token.length <= 4096) {
      const expires = new Date(body.data.expiresAt);
      if (Number.isFinite(expires.getTime()) && expires.getTime() > Date.now()) response.cookies.set('shop_attribution', body.data.token, { httpOnly: true, secure: new URL(origin).protocol === 'https:', sameSite: 'lax', path: '/', expires });
    }
  } catch { /* An unavailable referral provider must not block the storefront. */ }
  return response;
}
