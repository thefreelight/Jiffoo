import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '@simplewebauthn/server';
import { createTypedUpdateResponses, errorResponseSchema } from '@/types/common-dto';
import { ApiError, sendMappedError } from '@/utils/api-errors';
import { sendSuccess } from '@/utils/response';
import { authMiddleware, verifiedRequestSession } from './middleware';
import { listPasskeys, loginOptions, registrationOptions, registerPasskey, relyingParty, removePasskey, type Surface } from './passkeys';
import { authSchemas } from './schemas';
import { AuthService } from './service';

type Context = { surface: Surface };
type Proof<T> = Context & { transactionId: string; credential: T };
const object = (properties: Record<string, unknown>) => ({
  type: 'object', properties, required: Object.keys(properties), additionalProperties: false,
});
const surface = { type: 'string', enum: ['admin', 'shop'] };
const transactionId = { type: 'string', pattern: '^[A-Za-z0-9_-]{43}$' };
const password = { type: 'string', minLength: 1, maxLength: 1024 };
const id = { type: 'string', minLength: 1, maxLength: 128 };
const proof = object({
  surface, transactionId,
  credential: {
    type: 'object', required: ['id', 'type', 'rawId', 'response'], additionalProperties: true,
    properties: {
      id: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,1400}$' },
      type: { type: 'string', enum: ['public-key'] },
      rawId: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,1400}$' },
      response: { type: 'object', additionalProperties: true },
    },
  },
});
const options = object({ transactionId, options: { type: 'object', additionalProperties: true } });
const completed = object({ completed: { type: 'boolean' } });
const list = object({ passkeys: { type: 'array', items: object({ id, createdAt: { type: 'string', format: 'date-time' } }) } });
const config = (summary: string, body: object, result?: object, authenticated = false) => ({
  bodyLimit: 65536,
  ...(authenticated ? { onRequest: [authMiddleware] } : {}),
  schema: {
    tags: ['auth'], summary, body,
    ...(authenticated ? { security: [{ bearerAuth: [] }] } : {}),
    response: {
      ...(result ? createTypedUpdateResponses(result) : authSchemas.login.response),
      400: errorResponseSchema, 403: errorResponseSchema, 429: errorResponseSchema,
    },
  },
});

function principal(request: FastifyRequest, surface: Surface) {
  const session = verifiedRequestSession(request);
  const bearer = request.headers.authorization;
  if (!session || !bearer || request.user?.role !== (surface === 'admin' ? 'ADMIN' : 'USER')) throw new ApiError('FORBIDDEN');
  return { userId: session.userId, sessionVersion: session.sessionVersion, bearer };
}

async function respond<T>(request: FastifyRequest, reply: FastifyReply, surface: Surface, action: (p: ReturnType<typeof relyingParty>) => Promise<T>) {
  reply.header('Cache-Control', 'no-store');
  try {
    return sendSuccess(reply, await action(relyingParty(surface, request.headers.origin)));
  } catch (error) {
    if (error instanceof ApiError && error.code === 'INVALID_PASSWORD') return sendMappedError(reply, error);
    // Never log credential data, raw verifier errors or password material.
    return sendMappedError(reply, new ApiError('FORBIDDEN'));
  }
}

export function registerPasskeyRoutes(app: FastifyInstance) {
  app.post<{ Body: Context }>('/passkeys/login/options', config('Start passkey sign-in', object({ surface }), options),
    (req, reply) => respond(req, reply, req.body.surface, loginOptions));
  app.post<{ Body: Proof<AuthenticationResponseJSON> }>('/passkeys/login/verify', config('Complete passkey sign-in', proof),
    (req, reply) => respond(req, reply, req.body.surface, p => AuthService.loginPasskey(p, req.body.transactionId, req.body.credential)));
  app.post<{ Body: Context & { password: string } }>('/passkeys/register/options',
    config('Start passkey registration', object({ surface, password }), options, true),
    (req, reply) => respond(req, reply, req.body.surface, p => registrationOptions(p, principal(req, p.surface), req.body.password)));
  app.post<{ Body: Proof<RegistrationResponseJSON> }>('/passkeys/register/verify',
    config('Complete passkey registration', proof, completed, true),
    (req, reply) => respond(req, reply, req.body.surface, p => registerPasskey(p, principal(req, p.surface), req.body.transactionId, req.body.credential)));
  app.post<{ Body: Context }>('/passkeys/list', config('List my passkeys', object({ surface }), list, true),
    (req, reply) => respond(req, reply, req.body.surface, p => listPasskeys(p, principal(req, p.surface))));
  app.post<{ Body: Context & { id: string; password: string } }>('/passkeys/remove',
    config('Revoke a passkey', object({ surface, id, password }), completed, true),
    (req, reply) => respond(req, reply, req.body.surface, p => removePasskey(p, principal(req, p.surface), req.body.id, req.body.password)));
}
