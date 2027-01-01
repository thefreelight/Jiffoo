import { PluginPageService } from "@/core/plugin-pages/service";
/**
 * Auth Routes
 *
 * Authentication routes for the self-hosted Core.
 */

import { FastifyInstance } from 'fastify';
import { registerPasskeyRoutes } from './passkey-routes';
import { registerAdminOidcRoutes } from './admin-oidc-routes';
import { AuthService } from './service';
import { authMiddleware, requireAdmin } from './middleware';
import { prisma } from '@/config/database';
import { PasswordUtils } from '@/utils/password';
import { sendSuccess, sendError } from '@/utils/response';
import { ApiError, sendMappedError } from '@/utils/api-errors';
import { authSchemas } from './schemas';
import { EmailVerificationService } from '@/core/auth/email-verification.service';
import { acceptStaffInvite, requestPasswordReset, resetPassword, lookupRecoveryToken } from './account-recovery';
import { JwtUtils } from '@/utils/jwt';
import { createSuccessResponseSchema, createTypedUpdateResponses, errorResponseSchema } from '@/types/common-dto';

export async function authRoutes(fastify: FastifyInstance) {
  registerAdminOidcRoutes(fastify);
  registerPasskeyRoutes(fastify);
  for (const [path, purpose, resultSchema] of [
    ['/invite', 'STAFF_INVITE', { type: 'object', properties: { email: { type: 'string', format: 'email' }, storeName: { type: 'string' } }, required: ['email', 'storeName'], additionalProperties: false }],
    ['/reset-password', 'PASSWORD_RESET', { type: 'object', properties: { valid: { type: 'boolean' } }, required: ['valid'], additionalProperties: false }],
  ] as const) {
    fastify.get(path, {
      schema: {
        tags: ['auth'], summary: 'Inspect a recovery link without consuming it',
        querystring: { type: 'object', required: ['token'], additionalProperties: false, properties: { token: { type: 'string', minLength: 1 } } },
        response: { 200: createSuccessResponseSchema(resultSchema), 400: errorResponseSchema, 429: errorResponseSchema, 500: errorResponseSchema, 503: errorResponseSchema },
      },
    }, async (request, reply) => {
      reply.header('Cache-Control', 'no-store');
      return sendSuccess(reply, await lookupRecoveryToken((request.query as { token: string }).token, purpose));
    });
  }
  const acknowledgementSchema = {
    type: 'object', properties: { requested: { type: 'boolean' } }, required: ['requested'],
  } as const;
  const completionSchema = {
    type: 'object', properties: { completed: { type: 'boolean' } }, required: ['completed'],
  } as const;

  fastify.post('/forgot-password', {
    schema: {
      tags: ['auth'], summary: 'Request a password reset',
      body: {
        type: 'object', required: ['email'], additionalProperties: false,
        properties: {
          email: { type: 'string', format: 'email' },
          app: { type: 'string', enum: ['storefront', 'admin'] },
        },
      },
      response: {
        200: createSuccessResponseSchema(acknowledgementSchema),
        400: errorResponseSchema,
        429: errorResponseSchema,
        503: errorResponseSchema,
        500: errorResponseSchema,
      },
    },
  }, async (request, reply) => {
    const { email, app = 'storefront' } = request.body as { email: string; app?: 'storefront' | 'admin' };
    await requestPasswordReset(email, app);
    return sendSuccess(reply, { requested: true }, 'If the account exists, a reset link has been requested');
  });

  fastify.post('/reset-password', {
    schema: {
      tags: ['auth'], summary: 'Reset password with a one-time token',
      body: {
        type: 'object', required: ['token', 'newPassword'], additionalProperties: false,
        properties: {
          token: { type: 'string', minLength: 1 },
          newPassword: { type: 'string', minLength: 6 },
        },
      },
      response: { ...createTypedUpdateResponses(completionSchema), 429: errorResponseSchema, 503: errorResponseSchema },
    },
  }, async (request, reply) => {
    const { token, newPassword } = request.body as { token: string; newPassword: string };
    try {
      await resetPassword(token, newPassword);
      return sendSuccess(reply, { completed: true });
    } catch (error) {
      return sendMappedError(reply, error);
    }
  });

  fastify.post('/accept-invite', {
    schema: {
      tags: ['auth'], summary: 'Accept a staff invitation',
      body: {
        type: 'object', required: ['token', 'password'], additionalProperties: false,
        properties: {
          token: { type: 'string', minLength: 1 },
          password: { type: 'string', minLength: 8 },
        },
      },
      response: { ...createTypedUpdateResponses(completionSchema), 429: errorResponseSchema, 503: errorResponseSchema },
    },
  }, async (request, reply) => {
    const { token, password } = request.body as { token: string; password: string };
    try {
      await acceptStaffInvite(token, password);
      return sendSuccess(reply, { completed: true });
    } catch (error) {
      return sendMappedError(reply, error);
    }
  });

  // Register
  fastify.post('/register', {
    schema: {
      tags: ['auth'],
      summary: 'Register new user',
      description: 'Create a new user account and receive authentication tokens',
      ...authSchemas.register,
    }
  }, async (request, reply) => {
    try {
      const { email, username, password, locale } = request.body as { email: string; username: string; password: string; locale?: 'en' | 'zh-Hans' | 'zh-Hant' };
      const result = await AuthService.register({ email, username, password, locale }, request.headers['accept-language']);
      return sendSuccess(reply, result, 'Registration successful', 201);
    } catch (error) {
      return sendMappedError(reply, error);
    }
  });

  // Login
  fastify.post('/login', {
    schema: {
      tags: ['auth'],
      summary: 'User login',
      description: 'Authenticate user and receive access and refresh tokens',
      ...authSchemas.login,
    }
  }, async (request, reply) => {
    try {
      const { identifier, email, password, surface } = request.body as any;
      const result = await AuthService.login(identifier ? { identifier, password, surface } : { email, password, surface });
      return sendSuccess(reply, result);
    } catch (error) {
      return sendMappedError(reply, error);
    }
  });

  // Get current user
  fastify.get('/me', {
    onRequest: [authMiddleware],
    schema: {
      tags: ['auth'],
      summary: 'Get current user info',
      description: 'Get authenticated user profile information',
      security: [{ bearerAuth: [] }],
      ...authSchemas.me,
    }
  }, async (request, reply) => {
    try {
      const user = await AuthService.getCurrentUser(request.user!.id);
      return sendSuccess(reply, user); // Directly return UserProfile, no nesting
    } catch (error) {
      return sendMappedError(reply, error);
    }
  });

  // Refresh token
  fastify.post('/refresh', {
    // No authMiddleware needed, relying on refresh_token verification
    schema: {
      tags: ['auth'],
      summary: 'Refresh access token',
      description: 'Use a refresh token to obtain a new access token',
      ...authSchemas.refresh,
    }
  }, async (request, reply) => {
    try {
      const { refresh_token } = request.body as any;
      if (!refresh_token) {
        throw new ApiError('REFRESH_FAILED');
      }
      const result = await AuthService.refreshSession(refresh_token);
      return sendSuccess(reply, result);
    } catch (error) {
      return sendMappedError(reply, error);
    }
  });

  // Revoke shared page sessions before the client removes its credentials.
  fastify.post('/logout', {
    schema: {
      tags: ['auth'],
      summary: 'User logout',
      description: 'Logout user and revoke plugin page sessions',
      ...authSchemas.logout,
    }
  }, async (request, reply) => {
    if (request.headers.authorization !== undefined) {
      const token = request.headers.authorization.match(/^Bearer ([^\s]+)$/)?.[1];
      let claims;
      try {
        if (!token || token.startsWith('jiffoo_')) throw new ApiError('INVALID_TOKEN');
        claims = JwtUtils.verify(token);
        if (claims.type === 'refresh' || !claims.userId || !Number.isSafeInteger(claims.sv)) throw new ApiError('INVALID_TOKEN');
      } catch { return sendMappedError(reply, new ApiError('INVALID_TOKEN')); }
      await prisma.$transaction(async tx => {
        await tx.$queryRaw`SELECT id FROM public.users WHERE id = ${claims.userId} FOR UPDATE`;
        const user = await tx.user.findUnique({ where: { id: claims.userId } });
        if (!user || user.sessionVersion !== claims.sv) throw new ApiError('SESSION_REVOKED');
        await tx.user.update({ where: { id: user.id }, data: { sessionVersion: { increment: 1 } } });
        await PluginPageService.revokePrincipalSessions(tx, user.id);
      });
    }
    return sendSuccess(reply, {
      loggedOut: true,
      timestamp: new Date().toISOString(),
    }, 'Logged out successfully');
  });

  // Verify email
  fastify.get('/verify-email', {
    schema: {
      tags: ['auth'],
      summary: 'Verify email address',
      querystring: {
        type: 'object',
        properties: {
          token: { type: 'string' }
        }
      },
      response: {
        200: createSuccessResponseSchema({ type: 'null' }),
        400: errorResponseSchema,
        500: errorResponseSchema,
      },
    }
  }, async (request, reply) => {
    try {
      const { token } = request.query as any;
      if (!token) {
        return reply.code(400).send({
          success: false,
          error: {
            code: 'TOKEN_REQUIRED',
            message: 'Verification token is required'
          }
        });
      }

      const result = await EmailVerificationService.verifyToken(token);

      if (!result.success) {
        return reply.code(400).send({
          success: false,
          error: {
            code: 'VERIFICATION_FAILED',
            message: result.error || 'Failed to verify email'
          }
        });
      }

      return reply.send({
        success: true,
        data: null,
        message: 'Email verified successfully'
      });
    } catch (error) {
      return sendMappedError(reply, error);
    }
  });

  fastify.post('/verify-email/code', {
    schema: {
      tags: ['auth'],
      summary: 'Verify email address with a six-digit code',
      body: {
        type: 'object',
        required: ['email', 'code'],
        properties: {
          email: { type: 'string', format: 'email' },
          code: { type: 'string', pattern: '^\\d{6}$' },
        },
      },
      response: {
        200: createSuccessResponseSchema({ type: 'null' }),
        400: errorResponseSchema,
        500: errorResponseSchema,
      },
    },
  }, async (request, reply) => {
    try {
      const { email, code } = request.body as { email: string; code: string };
      const result = await EmailVerificationService.verifyCode(email, code);
      if (!result.success) return sendError(reply, 400, 'VERIFICATION_FAILED', result.error || 'Failed to verify email');
      return sendSuccess(reply, null, 'Email verified successfully');
    } catch (error) {
      return sendMappedError(reply, error);
    }
  });

  // Resend verification email
  fastify.post('/resend-verification', {
    schema: {
      tags: ['auth'],
      summary: 'Resend verification email',
      body: {
        type: 'object',
        required: ['email'],
        additionalProperties: false,
        properties: {
          email: { type: 'string', format: 'email' }
        }
      },
      response: {
        200: createSuccessResponseSchema({ type: 'null' }),
        400: errorResponseSchema,
        500: errorResponseSchema,
      },
    }
  }, async (request, reply) => {
    try {
      const { email } = request.body as any;
      if (!email) {
        return reply.code(400).send({
          success: false,
          error: {
            code: 'EMAIL_REQUIRED',
            message: 'Email address is required'
          }
        });
      }

      const result = await EmailVerificationService.resendVerificationEmail(email);

      if (!result.success) {
        return reply.code(400).send({
          success: false,
          error: {
            code: 'VERIFICATION_NOT_AVAILABLE',
            message: result.error || 'Verification could not be requested'
          }
        });
      }

      return reply.send({
        success: true,
        data: null,
        message: 'Verification requested'
      });
    } catch (error) {
      return sendMappedError(reply, error);
    }
  });

  // Change password
  fastify.post('/change-password', {
    onRequest: [authMiddleware],
    schema: {
      tags: ['auth'],
      summary: 'Change password',
      description: 'Change current user password (requires authentication)',
      security: [{ bearerAuth: [] }],
      ...authSchemas.changePassword,
    }
  }, async (request, reply) => {
    try {
      const { currentPassword, newPassword } = request.body as any;
      const user = await prisma.user.findUnique({
        where: { id: request.user!.id }
      });

      if (!user) {
        return sendError(reply, 404, 'USER_NOT_FOUND', 'User not found');
      }

      const isValid = typeof user.password === 'string' && await PasswordUtils.verify(currentPassword, user.password);
      if (!isValid) {
        return sendError(reply, 400, 'INVALID_PASSWORD', 'Current password is incorrect');
      }

      if (user.role === 'ADMIN' && newPassword.length < 8) throw new ApiError('VALIDATION_ERROR');
      const hashedPassword = await PasswordUtils.hash(newPassword);
      const updated = await prisma.$transaction(async tx => {
        const updated = await tx.user.update({ where: { id: user.id }, data: { password: hashedPassword, sessionVersion: { increment: 1 } } });
        await PluginPageService.revokePrincipalSessions(tx, user.id);
        return updated;
      });


      return sendSuccess(reply, {
        passwordChanged: true,
        changedAt: new Date().toISOString(),
        access_token: JwtUtils.sign({
          userId: updated.id, email: updated.email, role: updated.role, sv: updated.sessionVersion,
        }),
        refresh_token: JwtUtils.signRefresh({ userId: updated.id, sv: updated.sessionVersion }),
      }, 'Password changed successfully');
    } catch (error) {
      return sendMappedError(reply, error);
    }
  });
}
