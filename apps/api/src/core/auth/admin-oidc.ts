import { createHash, randomBytes } from 'node:crypto';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { z } from 'zod';
import { CacheService } from '@/core/cache/service';

const text = z.string().min(1);
const https = text.url().refine(value => {
  const url = new URL(value);
  return url.protocol === 'https:' && !url.username && !url.password &&
    !value.includes('?') && !value.includes('#') && (url.href === value || url.origin === value);
});
const settings = z.object({
  issuer: https,
  authorizationEndpoint: https,
  tokenEndpoint: https,
  jwksUri: https,
  redirectUri: https.refine(value => /^\/(en|zh-Hans|zh-Hant)\/auth\/login$/.test(new URL(value).pathname)),
  clientId: text,
  clientSecret: text,
  mappings: z.array(z.object({ issuer: text, subject: text, adminId: text }).strict()).nonempty(),
}).strict();

type Config = z.infer<typeof settings>;
type Callback = { state: string; binding: string; code: string; iss?: string };

export function adminOidcConfig(): Config | null {
  if (!process.env.ADMIN_OIDC_CONFIG) return null;
  try {
    const config = settings.parse(JSON.parse(process.env.ADMIN_OIDC_CONFIG));
    if (!process.env.ADMIN_URL || new URL(config.redirectUri).origin !== new URL(process.env.ADMIN_URL).origin) return null;
    const subjects = new Set<string>();
    for (const mapping of config.mappings) {
      if (mapping.issuer !== config.issuer || subjects.has(mapping.subject)) return null;
      subjects.add(mapping.subject);
    }
    return config;
  } catch {
    return null;
  }
}

const random = () => randomBytes(32).toString('base64url');
const digest = (value: string) => createHash('sha256').update(value).digest('base64url');
const ttl = 300;

// The binding travels only in JSON and the tab's sessionStorage. State alone,
// even if copied from the redirect URL, cannot redeem a transaction.
function transactionKey(config: Config, state: string, binding: string) {
  return 'admin:oidc:' + digest(JSON.stringify([config.issuer, config.clientId, config.redirectUri, state, binding]));
}

export async function startAdminOidc(config: Config) {
  const state = random(), nonce = random(), verifier = random(), binding = random();
  const url = new URL(config.authorizationEndpoint);
  url.search = new URLSearchParams({
    response_type: 'code', scope: 'openid', client_id: config.clientId,
    redirect_uri: config.redirectUri, state, nonce,
    code_challenge_method: 'S256', code_challenge: digest(verifier),
  }).toString();
  const result = await CacheService.getRedisClient().set(
    transactionKey(config, state, binding), JSON.stringify({ nonce, verifier }), 'EX', ttl, 'NX',
  );
  if (!result) throw new Error('OIDC transaction unavailable');
  return { authorizationUrl: url.href, binding };
}

let keys: { uri: string; resolve: ReturnType<typeof createRemoteJWKSet> } | undefined;
function signingKeys(uri: string) {
  if (keys?.uri !== uri) {
    keys = { uri, resolve: createRemoteJWKSet(new URL(uri), { timeoutDuration: 5000 }) };
  }
  return keys.resolve;
}

const encode = (value: string) => new URLSearchParams({ v: value }).toString().slice(2);

export async function redeemAdminOidc(config: Config, input: Callback): Promise<string> {
  const saved = await CacheService.getRedisClient().getdel(transactionKey(config, input.state, input.binding));
  if (!saved || (input.iss !== undefined && input.iss !== config.issuer)) throw new Error('Invalid transaction');
  const { nonce, verifier } = z.object({ nonce: text, verifier: text }).parse(JSON.parse(saved));
  const credentials = Buffer.from(encode(config.clientId) + ':' + encode(config.clientSecret)).toString('base64');
  const response = await fetch(config.tokenEndpoint, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
    headers: { Authorization: 'Basic ' + credentials, Accept: 'application/json' },
    body: new URLSearchParams({
      grant_type: 'authorization_code', code: input.code,
      redirect_uri: config.redirectUri, code_verifier: verifier,
    }),
  });
  if (!response.ok) throw new Error('Code exchange failed');
  const { id_token } = z.object({ id_token: text }).parse(await response.json());
  const { payload } = await jwtVerify(id_token, signingKeys(config.jwksUri), {
    algorithms: ['RS256'], issuer: config.issuer, audience: config.clientId,
    requiredClaims: ['iat', 'exp', 'sub', 'nonce'], maxTokenAge: ttl,
  });
  const audiences = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (audiences.length !== 1 || (payload.azp !== undefined && payload.azp !== config.clientId)
    || payload.nonce !== nonce) throw new Error('Invalid ID token');
  const mapping = config.mappings.find(item => item.issuer === payload.iss && item.subject === payload.sub);
  if (!mapping) throw new Error('Unmapped identity');
  return mapping.adminId;
}
