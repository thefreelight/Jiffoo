/**
 * Auth Service
 *
 * Handles user authentication, registration, and token management.
 * Supports OAuth2-compliant token responses with JWT-based authentication.
 */

import { verifyPasskey } from './passkeys';
import { prisma } from '@/config/database';
import { PasswordUtils } from '@/utils/password';
import { JwtUtils } from '@/utils/jwt';
import { LoginRequest, RegisterRequest } from './types';
import { EmailVerificationService } from '@/core/auth/email-verification.service';
import { findAuthIdentityById, findAuthUserByEmail, findAuthUserById, findAuthUserByIdentifier, findLockedRequestAdmin } from './identity';
import { negotiateNotificationLocale, normalizeNotificationLocale } from '@/core/notifications/service';
import { emitEvent } from '@/infra/events/emit';
import { customerSnapshot } from '@/infra/events/snapshots';
import { ApiError } from '@/utils/api-errors';
import jwt from 'jsonwebtoken';
import type { FastifyRequest } from 'fastify';
import { verifiedRequestSession } from './middleware';
import { AuthIdentityService } from './identity-service';

export interface AuthResponse {
  user: {
    id: string;
    email: string;
    username: string;
    role: string;
    emailVerified?: boolean;
    avatar?: string | null;
    locale?: string | null;
  };
  // OAuth2 standard fields
  access_token: string;
  token_type: string;
  expires_in: number;
  refresh_token?: string;
  // Compatible with old fields
  token: string;
}

const authUserSelect = {
  id: true,
  email: true,
  username: true,
  password: true,
  role: true,
  isActive: true,
  removedAt: true,
  emailVerified: true,
  avatar: true,
  sessionVersion: true,
} as const;

const missingUserPasswordHash = '$2a$12$tvMZ0tok6MvqBM6cMgH9jO73IL.rIqFJ3zrhh/6EYlVNMideO/1yK';

export class AuthService {
  static requestSessionSubject(request: FastifyRequest) {
    const session = verifiedRequestSession(request);
    return session ? { userId: session.userId } : null;
  }
  static async admitRequestAdmin(tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0], request: FastifyRequest): Promise<string> {
    const session = verifiedRequestSession(request);
    if (!session) throw new ApiError('UNAUTHORIZED');
    const adminId = await findLockedRequestAdmin(tx, session);
    if (!adminId) throw new ApiError('FORBIDDEN');
    return adminId;
  }
  /**
   * Register a new user account
   *
   * Creates a new user with hashed password and generates access and refresh tokens.
   * Validates that email and username are unique before creating the account.
   *
   * @param data User registration data containing email, username, and password
   * @returns Authentication response with user details and OAuth2-compliant tokens
   * @throws Error if a user with the same email or username already exists
   */
  static async register(data: RegisterRequest, acceptLanguage?: string): Promise<AuthResponse> {
    data = { ...data, email: data.email.trim().toLowerCase() };
    const existingEmailUser = await findAuthUserByEmail(data.email);
    if (existingEmailUser) {
      if (!existingEmailUser.emailVerified) {
        throw new ApiError('EMAIL_NOT_VERIFIED');
      }
      throw new ApiError('REGISTRATION_FAILED');
    }

    const hashedPassword = await PasswordUtils.hash(data.password);
    const user = await prisma.$transaction(async (tx) => {
      const claimedEmail = await AuthIdentityService.claimEmail(tx, data.email);
      if (claimedEmail.existing) throw new ApiError(claimedEmail.existing.emailVerified ? 'REGISTRATION_FAILED' : 'EMAIL_NOT_VERIFIED');
      // `users.username` carries no unique constraint, so two registrations of
      // the same username could otherwise both insert and leave the account
      // unloginable. The transaction-scoped advisory lock serializes the
      // registrations of one username; the re-check inside the lock sees the
      // row of the registration that won the race and answers
      // REGISTRATION_FAILED instead of inserting a duplicate.
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`jiffoo:auth:username:${data.username}`}, 0))::text`;
      const existingUsername = await tx.user.findFirst({
        where: { username: data.username },
        select: { id: true },
      });
      if (existingUsername) throw new ApiError('REGISTRATION_FAILED');
      const system = await tx.systemSettings.findUnique({ where: { id: 'system' }, select: { settings: true } });
      const settings = system?.settings && typeof system.settings === 'object' && !Array.isArray(system.settings)
        ? system.settings as Record<string, unknown> : {};
      const locale = data.locale || negotiateNotificationLocale(acceptLanguage)
        || normalizeNotificationLocale(settings['localization.locale']) || 'en';
      const created = await tx.user.create({
        data: {
          email: data.email, username: data.username, password: hashedPassword,
          role: 'USER', locale, emailVerified: false,
        },
      });
      await EmailVerificationService.createVerification(tx, created.id, created.email, created.username);
      await emitEvent(tx, 'customer.created', 1, created.id, customerSnapshot(created));
      return created;
    });

    const token = JwtUtils.sign({
      userId: user.id,
      email: user.email,
      role: user.role,
      sv: user.sessionVersion,
    });

    const refreshToken = JwtUtils.signRefresh({
      userId: user.id,
      sv: user.sessionVersion,
    });

    return {
      user: {
        id: user.id,
        email: user.email,
        username: user.username,
        role: user.role,
        emailVerified: user.emailVerified,
        avatar: user.avatar,
        locale: user.locale,
      },
      // OAuth2 standard fields
      access_token: token,
      token_type: 'Bearer',
      expires_in: 604800, // 7 days
      refresh_token: refreshToken,
      // Compatible with old fields
      token
    };
  }


  /**
   * Authenticate a user and generate session tokens
   *
   * Validates user credentials and generates new access and refresh tokens upon successful authentication.
   *
   * @param data Login credentials containing an email or username and password
   * @returns Authentication response with user details and OAuth2-compliant tokens
   * @throws Error if the identifier does not exist, is ambiguous, or the password is incorrect
   */
  static async login(data: LoginRequest): Promise<AuthResponse> {
    const identifier = data.identifier ?? data.email;
    const surface = data.surface ?? 'storefront';
    const user = await findAuthUserByIdentifier(identifier, surface === 'admin' ? 'ADMIN' : 'USER');

    const isValid = await PasswordUtils.verify(data.password, user?.password ?? missingUserPasswordHash);
    if (!user || typeof user.password !== 'string' || !isValid) {
      throw new ApiError('LOGIN_FAILED');
    }
    if (surface === 'admin') {
      if (user.role !== 'ADMIN') throw new ApiError('CUSTOMER_ACCOUNT_NOT_ADMIN');
      if (user.removedAt) throw new ApiError('ADMIN_ACCOUNT_REMOVED');
      if (!user.isActive) throw new ApiError('LOGIN_FAILED');
    } else {
      if (user.role === 'ADMIN') throw new ApiError('ADMIN_ACCOUNT_NOT_FOR_SHOP');
      if (!user.isActive) throw new ApiError('ACCOUNT_INACTIVE');
    }

    return this.issueSession(user);
  }

  static async loginPasskey(...input: Parameters<typeof verifyPasskey>): Promise<AuthResponse> {
    const { id, version } = await verifyPasskey(...input);
    const user = await findAuthIdentityById(id);
    if (!user || user.sessionVersion !== version || user.role !== (input[0].surface === 'admin' ? 'ADMIN' : 'USER') || !user.isActive || user.removedAt) {
      throw new ApiError('FORBIDDEN');
    }
    return this.issueSession(user);
  }

  static async loginMappedAdmin(id: string): Promise<AuthResponse> {
    const user = await findAuthIdentityById(id);
    if (!user || user.role !== 'ADMIN' || !user.isActive || user.removedAt) {
      throw new ApiError('FORBIDDEN');
    }
    return this.issueSession(user);
  }

  private static issueSession(user: NonNullable<Awaited<ReturnType<typeof findAuthIdentityById>>>): AuthResponse {
    const token = JwtUtils.sign({
      userId: user.id,
      email: user.email,
      role: user.role,
      sv: user.sessionVersion,
    });

    const refreshToken = JwtUtils.signRefresh({
      userId: user.id,
      sv: user.sessionVersion,
    });

    return {
      user: {
        id: user.id,
        email: user.email,
        username: user.username,
        role: user.role,
        emailVerified: user.emailVerified,
        avatar: user.avatar,
      },
      // OAuth2 standard fields
      access_token: token,
      token_type: 'Bearer',
      expires_in: 604800, // 7 days
      refresh_token: refreshToken,
      // Compatible with old fields
      token
    };
  }

  /**
   * Get current user details by user ID
   *
   * Retrieves the authenticated user's profile information including id, email,
   * username, role, avatar, and account creation date.
   *
   * @param userId The unique identifier of the user
   * @returns User profile object with selected fields
   * @throws Error if the user is not found
   */
  static async getCurrentUser(userId: string) {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        username: true,
        role: true,
        isActive: true,
        removedAt: true,
        avatar: true,
        password: true,
        createdAt: true
      }
    });

    if (!user) {
      throw new ApiError('USER_NOT_FOUND');
    }
    if (!user.isActive || (user.role === 'ADMIN' && user.removedAt)) {
      throw new ApiError('ACCOUNT_INACTIVE');
    }

    const { password, ...profile } = user;
    return { ...profile, hasPassword: typeof password === 'string' };
  }

  /**
   * Generate a new access token for an authenticated user
   *
   * Creates a new JWT access token for the user based on their current profile.
   * This method is used when a valid refresh token provides the userId.
   *
   * @param userId The unique identifier of the user
   * @returns Object containing the new access token
   * @throws Error if the user is not found
   */
  static async refreshToken(userId: string): Promise<{ token: string }> {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: authUserSelect,
    });

    if (!user) {
      throw new ApiError('USER_NOT_FOUND');
    }
    if (!user.isActive || (user.role === 'ADMIN' && user.removedAt)) {
      throw new ApiError('ACCOUNT_INACTIVE');
    }

    const token = JwtUtils.sign({
      userId: user.id,
      email: user.email,
      role: user.role,
      sv: user.sessionVersion,
    });

    return { token };
  }

  /**
   * Refresh an authenticated session using a refresh token
   *
   * Validates the refresh token and generates new access and refresh tokens.
   * Implements token rotation by issuing a new refresh token with each refresh.
   *
   * @param refreshToken The JWT refresh token to validate and exchange
   * @returns Authentication response with user details and new OAuth2-compliant tokens
   * @throws Error if the refresh token is invalid, expired, or the user is not found
   */
  static async refreshSession(refreshToken: string): Promise<AuthResponse> {
    let payload;
    try {
      payload = JwtUtils.verify(refreshToken);
    } catch (error) {
      if (!(error instanceof jwt.JsonWebTokenError || error instanceof jwt.TokenExpiredError || error instanceof jwt.NotBeforeError)) throw error;
      throw new ApiError('REFRESH_FAILED');
    }
    if (!payload.userId || payload.type !== 'refresh') {
      throw new ApiError('REFRESH_FAILED');
    }

    const user = await findAuthUserById(payload.userId);
    if (!user) throw new ApiError('REFRESH_FAILED');
    if (payload.sv !== user.sessionVersion) {
      throw new ApiError('SESSION_REVOKED');
    }
    if (!user.isActive || (user.role === 'ADMIN' && user.removedAt)) throw new ApiError('ACCOUNT_INACTIVE');

    const accessToken = JwtUtils.sign({
      userId: user.id, email: user.email, role: user.role, sv: user.sessionVersion,
    });
    const newRefreshToken = JwtUtils.signRefresh({ userId: user.id, sv: user.sessionVersion });

    return {
      user: {
        id: user.id, email: user.email, username: user.username, role: user.role,
        emailVerified: user.emailVerified, avatar: user.avatar,
      },
      access_token: accessToken,
      token_type: 'Bearer',
      expires_in: 604800,
      refresh_token: newRefreshToken,
      token: accessToken,
    };
  }

  /**
   * Verify and decode a JWT token
   *
   * Validates the token signature and expiration, then returns the decoded payload.
   *
   * @param token The JWT token to verify
   * @returns Decoded token payload containing user information
   */
  static verifyToken(token: string) {
    return JwtUtils.verify(token);
  }
}
