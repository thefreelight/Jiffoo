import { authenticateNativeUser, type NativeAuthEnv } from './auth';
import { BossRequestError, fetchBossSimPackages, switchBossSimPackage } from './boss-upstream';

/**
 * The plans one eSIM carries, read and switched for the signed-in customer.
 *
 * GET  /api/v1/esims/{iccid}/packages        — every plan on the eSIM, each with its own quota, validity and state
 * POST /api/v1/esims/{iccid}/packages/switch — make another of them the one in use
 *
 * `{iccid}` is the platform's card number, the one `/api/v1/esims` lists.
 * Both pass the signed-in customer's id to the platform and nothing a client
 * says about whose card it is: the platform answers another customer's card
 * as not found, and so does this.
 *
 * The platform's answer is passed on as it came, so a field it starts to
 * return reaches the app without another change here.
 */

type EsimPackagesEnv = NativeAuthEnv & { BOSS_API_KEY?: string; BOSS_BASE_URL?: string };

const PACKAGES_PATH = /^\/api\/v1\/esims\/([^/]+)\/packages$/;
const SWITCH_PATH = /^\/api\/v1\/esims\/([^/]+)\/packages\/switch$/;
/** Platform card numbers are digits. */
const ICCID_PATTERN = /^[0-9]{6,20}$/;
/** A switch names its target by a package id or an order number; neither is long. */
const TARGET_MAX_LENGTH = 128;
const BODY_MAX_BYTES = 4096;

function answer(status: number, body: unknown): Response {
  return Response.json(status < 400 ? { success: true, data: body } : { success: false, error: body }, {
    status,
    headers: { 'cache-control': 'no-store' },
  });
}

// One answer for "no such card", "somebody else's card" and "this store has no eSIM platform": a caller is not told which.
const NOT_FOUND = { code: 'NOT_FOUND', message: 'eSIM not found' };
const INVALID_TARGET = { code: 'VALIDATION_ERROR', message: 'Name the plan to switch to by packageId or orderNo' };

type CardRequest = { userId: string; iccid: string } | Response;

/** The signed-in customer and the well-formed card number the path names; a response when either is missing. */
async function cardRequest(request: Request, env: EsimPackagesEnv, pathIccid: string): Promise<CardRequest> {
  if (!env.BOSS_API_KEY) return answer(404, NOT_FOUND);
  const user = await authenticateNativeUser(request, env);
  if (!user) return answer(401, { code: '1101', message: 'Authentication required' });
  let iccid: string;
  try {
    iccid = decodeURIComponent(pathIccid);
  } catch {
    return answer(404, NOT_FOUND);
  }
  if (!ICCID_PATTERN.test(iccid)) return answer(404, NOT_FOUND);
  return { userId: user.id, iccid };
}

/**
 * A platform refusal in this store's own words. Of the codes the platform
 * documents for these two calls, only "not found" and the two switch refusals
 * are told apart; everything else — a key it will not take, a body that is not
 * its own, no answer at all — is "could not be read", and none of its text is
 * passed on to a customer.
 */
function platformFailure(error: unknown): Response {
  const code = error instanceof BossRequestError ? error.resultCode : null;
  if (code === '10404') return answer(404, NOT_FOUND);
  if (code === '20014') {
    return answer(409, {
      code: 'PACKAGE_SWITCH_BUSY',
      message: 'The eSIM platform is settling this eSIM\u2019s usage. Send the same request again in a few seconds.',
      retryable: true,
    });
  }
  if (code === '20015') {
    return answer(409, {
      code: 'PACKAGE_NOT_SWITCHABLE',
      message: 'That plan is used up or expired, so it cannot be switched to.',
      retryable: false,
    });
  }
  return answer(502, { code: 'UPSTREAM_UNAVAILABLE', message: 'The eSIM platform could not be reached just now', retryable: true });
}

/** The plan a switch names. Only the two target fields are kept: who owns the card is not the client's to say. */
async function readTarget(request: Request): Promise<{ packageId?: string; orderNo?: string } | Response> {
  const text = await request.text();
  if (text.length > BODY_MAX_BYTES) return answer(400, INVALID_TARGET);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return answer(400, INVALID_TARGET);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return answer(400, INVALID_TARGET);
  const source = parsed as Record<string, unknown>;
  const packageId = typeof source.packageId === 'string' ? source.packageId.trim() : '';
  const orderNo = typeof source.orderNo === 'string' ? source.orderNo.trim() : '';
  if ((!packageId && !orderNo) || packageId.length > TARGET_MAX_LENGTH || orderNo.length > TARGET_MAX_LENGTH) {
    return answer(400, INVALID_TARGET);
  }
  return { ...(packageId ? { packageId } : {}), ...(orderNo ? { orderNo } : {}) };
}

export async function tryNativeEsimPackages(request: Request, env: EsimPackagesEnv): Promise<Response | null> {
  const match = new URL(request.url).pathname.match(PACKAGES_PATH);
  if (!match || request.method !== 'GET') return null;
  const card = await cardRequest(request, env, match[1]!);
  if (card instanceof Response) return card;
  try {
    const data = await fetchBossSimPackages(env, card.iccid, card.userId);
    if (data?.found === false) return answer(404, NOT_FOUND);
    return answer(200, data);
  } catch (error) {
    console.warn('[BOSS] sim packages unavailable:', error instanceof Error ? error.message : String(error));
    return platformFailure(error);
  }
}

export async function tryNativeEsimPackageSwitch(request: Request, env: EsimPackagesEnv): Promise<Response | null> {
  const match = new URL(request.url).pathname.match(SWITCH_PATH);
  if (!match || request.method !== 'POST') return null;
  const card = await cardRequest(request, env, match[1]!);
  if (card instanceof Response) return card;
  const target = await readTarget(request);
  if (target instanceof Response) return target;
  try {
    return answer(200, await switchBossSimPackage(env, { iccid: card.iccid, userId: card.userId, ...target }));
  } catch (error) {
    console.warn('[BOSS] sim package switch refused:', error instanceof Error ? error.message : String(error));
    return platformFailure(error);
  }
}
