/**
 * AuthService Unit Tests
 *
 * Coverage:
 * - register: success path, duplicate user error
 * - login: success path, wrong password, inactive user, unverified email
 * - getCurrentUser: success path, user not found, inactive user
 * - refreshSession: success path, invalid refresh token
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { AsyncLocalStorage } from 'node:async_hooks';

// ---------------------------------------------------------------------------
// Mocks - declared before the service import so vi.mock hoisting works
// ---------------------------------------------------------------------------

vi.mock('@/config/database', () => ({
  prisma: {
    $transaction: vi.fn(async (callback: (tx: unknown) => Promise<unknown>) => callback(prisma)),
    systemSettings: { findUnique: vi.fn() },
    eventRecord: { create: vi.fn().mockResolvedValue({ id: 'event-id' }) },
    $queryRaw: vi.fn().mockResolvedValue([]),
    $executeRaw: vi.fn().mockResolvedValue(1),
    user: {
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
  },
}));

vi.mock('@/utils/password', () => ({
  PasswordUtils: {
    hash: vi.fn(),
    verify: vi.fn(),
  },
}));

vi.mock('@/utils/jwt', () => ({
  JwtUtils: {
    sign: vi.fn(),
    signRefresh: vi.fn(),
    verify: vi.fn(),
  },
}));

vi.mock('@/core/auth/email-verification.service', () => ({
  EmailVerificationService: {
    sendVerificationEmail: vi.fn(),
    createVerification: vi.fn(),
  },
}));

// ---------------------------------------------------------------------------
// Imports (after mocks)
// ---------------------------------------------------------------------------

import { AuthService } from '@/core/auth/service';
import { prisma } from '@/config/database';
import { PasswordUtils } from '@/utils/password';
import { JwtUtils } from '@/utils/jwt';
import { EmailVerificationService } from '@/core/auth/email-verification.service';
import jwt from 'jsonwebtoken';

// ---------------------------------------------------------------------------
// Typed mock helpers
// ---------------------------------------------------------------------------

const mockPrismaUser = prisma.user as {
  findFirst: ReturnType<typeof vi.fn>;
  findUnique: ReturnType<typeof vi.fn>;
  findMany: ReturnType<typeof vi.fn>;
  create: ReturnType<typeof vi.fn>;
  update: ReturnType<typeof vi.fn>;
};

const mockPrismaTransaction = prisma.$transaction as unknown as ReturnType<typeof vi.fn>;
const mockPrismaQueryRaw = prisma.$queryRaw as unknown as ReturnType<typeof vi.fn>;

/**
 * The transaction-scoped advisory lock of the registration is a database
 * lock: the second registration of one username waits for the first one to
 * commit. The double below reproduces that behaviour - a per-key FIFO lock
 * that the transaction releases when its callback settles.
 */
const transactionLocks = new AsyncLocalStorage<{ releases: Array<() => void> }>();
const lockTails = new Map<string, Promise<void>>();

const mockPasswordUtils = PasswordUtils as {
  hash: ReturnType<typeof vi.fn>;
  verify: ReturnType<typeof vi.fn>;
};

const mockJwtUtils = JwtUtils as {
  sign: ReturnType<typeof vi.fn>;
  signRefresh: ReturnType<typeof vi.fn>;
  verify: ReturnType<typeof vi.fn>;
};

const mockEmailVerification = EmailVerificationService as {
  sendVerificationEmail: ReturnType<typeof vi.fn>;
  createVerification: ReturnType<typeof vi.fn>;
};

// ---------------------------------------------------------------------------
// Shared fixtures
// ---------------------------------------------------------------------------

const TEST_USER = {
  id: 'user-id-1',
  email: 'test@example.com',
  username: 'testuser',
  password: 'hashed-password',
  role: 'USER',
  isActive: true,
  emailVerified: true,
  avatar: null,
  sessionVersion: 0,
  createdAt: new Date('2025-01-01T00:00:00Z'),
};

const ACCESS_TOKEN = 'mock-access-token';
const REFRESH_TOKEN = 'mock-refresh-token';

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('AuthService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Every test starts from the default transaction and lock behaviour.
    mockPrismaUser.findFirst.mockReset();
    mockPrismaUser.create.mockReset();
    mockPrismaTransaction.mockImplementation(async (callback: (tx: unknown) => Promise<unknown>) => callback(prisma));
    mockPrismaQueryRaw.mockImplementation(async () => []);
  });

  // -----------------------------------------------------------------------
  // register
  // -----------------------------------------------------------------------

  describe('register', () => {
    const registerData = {
      email: 'new@example.com',
      username: 'newuser',
      password: 'password123',
    };

    it('should create user, send verification email, and return tokens', async () => {
      const createdUser = {
        id: 'new-user-id',
        email: registerData.email,
        username: registerData.username,
        password: 'hashed-pw',
        role: 'USER',
        avatar: null,
        emailVerified: false,
        locale: 'en',
        createdAt: new Date('2025-01-01T00:00:00Z'),
      };

      mockPrismaUser.findUnique.mockResolvedValue(null);
      mockPasswordUtils.hash.mockResolvedValue('hashed-pw');
      mockPrismaUser.create.mockResolvedValue(createdUser);
      mockEmailVerification.createVerification.mockResolvedValue(undefined);
      mockJwtUtils.sign.mockReturnValue(ACCESS_TOKEN);
      mockJwtUtils.signRefresh.mockReturnValue(REFRESH_TOKEN);

      const result = await AuthService.register(registerData);

      // Verify both unique identifiers were checked independently.
      expect(mockPrismaUser.findUnique).toHaveBeenCalledWith({
        where: { email: registerData.email },
        select: expect.objectContaining({ id: true, emailVerified: true }),
      });
      expect(mockPrismaUser.findFirst).toHaveBeenCalledWith({
        where: { username: registerData.username },
        select: { id: true },
      });

      // Verify password was hashed
      expect(mockPasswordUtils.hash).toHaveBeenCalledWith(registerData.password);

      // Verify user was created with correct data
      expect(mockPrismaUser.create).toHaveBeenCalledWith({
        data: {
          email: registerData.email,
          username: registerData.username,
          password: 'hashed-pw',
          role: 'USER',
          emailVerified: false,
          locale: 'en',
        },
      });

      expect(mockEmailVerification.createVerification).toHaveBeenCalledWith(
        expect.objectContaining({ user: expect.any(Object) }),
        createdUser.id,
        createdUser.email,
        createdUser.username
      );
      expect(mockEmailVerification.sendVerificationEmail).not.toHaveBeenCalled();

      // Verify JWT tokens were generated
      expect(mockJwtUtils.sign).toHaveBeenCalledWith({
        userId: createdUser.id,
        email: createdUser.email,
        role: createdUser.role,
      });
      expect(mockJwtUtils.signRefresh).toHaveBeenCalledWith({
        userId: createdUser.id,
      });

      // Verify response shape
      expect(result).toEqual({
        user: {
          id: createdUser.id,
          email: createdUser.email,
          username: createdUser.username,
          role: createdUser.role,
          emailVerified: false,
          avatar: null,
          locale: 'en',
        },
        access_token: ACCESS_TOKEN,
        token_type: 'Bearer',
        expires_in: 604800,
        refresh_token: REFRESH_TOKEN,
        token: ACCESS_TOKEN,
      });
    });

    it('issues an authenticated session without calling a delivery provider during registration', async () => {
      mockPrismaUser.findUnique.mockResolvedValue(null);
      mockPasswordUtils.hash.mockResolvedValue('hashed-pw');
      mockPrismaUser.create.mockResolvedValue({
        id: 'failed-email-user', email: registerData.email, username: registerData.username,
        password: 'hashed-pw', role: 'USER', avatar: null, emailVerified: false, locale: 'en',
        createdAt: new Date('2025-01-01T00:00:00Z'),
      });
      mockEmailVerification.sendVerificationEmail.mockResolvedValue({ success: false, error: 'SMTP unavailable' });
      mockJwtUtils.sign.mockReturnValue(ACCESS_TOKEN);
      mockJwtUtils.signRefresh.mockReturnValue(REFRESH_TOKEN);

      const result = await AuthService.register(registerData);
      expect(result.access_token).toBe(ACCESS_TOKEN);
      expect(mockEmailVerification.createVerification).toHaveBeenCalledOnce();
      expect(mockEmailVerification.sendVerificationEmail).not.toHaveBeenCalled();
    });

    it('should throw when a user with the same email or username already exists', async () => {
      mockPrismaUser.findUnique.mockResolvedValueOnce(TEST_USER);

      await expect(AuthService.register(registerData)).rejects.toThrow(
        'User with this email or username already exists'
      );

      // Should not attempt to create the user
      expect(mockPrismaUser.create).not.toHaveBeenCalled();
      expect(mockPasswordUtils.hash).not.toHaveBeenCalled();
    });

    it('marks an existing unverified email as resumable verification', async () => {
      mockPrismaUser.findUnique.mockResolvedValueOnce({
        ...TEST_USER,
        email: registerData.email,
        emailVerified: false,
      });

      await expect(AuthService.register(registerData)).rejects.toMatchObject({
        code: 'EMAIL_NOT_VERIFIED',
        message: expect.stringContaining('has not been verified'),
      });
      expect(mockPrismaUser.create).not.toHaveBeenCalled();
      expect(mockPasswordUtils.hash).not.toHaveBeenCalled();
    });

    it('should create an unverified user and queue verification', async () => {

      const createdUser = {
        id: 'new-user-id',
        email: registerData.email,
        username: registerData.username,
        password: 'hashed-pw',
        role: 'USER',
        avatar: null,
        emailVerified: false,
        locale: 'en',
        createdAt: new Date('2025-01-01T00:00:00Z'),
      };

      mockPrismaUser.findUnique.mockResolvedValue(null);
      mockPasswordUtils.hash.mockResolvedValue('hashed-pw');
      mockPrismaUser.create.mockResolvedValue(createdUser);
      mockJwtUtils.sign.mockReturnValue(ACCESS_TOKEN);
      mockJwtUtils.signRefresh.mockReturnValue(REFRESH_TOKEN);

      const result = await AuthService.register(registerData);

      expect(mockPrismaUser.create).toHaveBeenCalledWith({
        data: {
          email: registerData.email,
          username: registerData.username,
          password: 'hashed-pw',
          role: 'USER',
          emailVerified: false,
          locale: 'en',
        },
      });
      expect(mockEmailVerification.createVerification).toHaveBeenCalled();
      expect(result.user.emailVerified).toBe(false);
    });

    it('lets only one of two concurrent registrations of the same username create the account', async () => {
      // The advisory lock of the registration serializes the two registrations
      // of one username, and the username is re-checked inside the lock.
      const createdUsernames = new Set<string>();
      mockPrismaUser.findUnique.mockResolvedValue(null);
      mockPrismaUser.findFirst.mockImplementation(async ({ where }: { where: { username: string } }) =>
        createdUsernames.has(where.username) ? { id: 'existing-user-id' } : null);
      mockPrismaUser.create.mockImplementation(async ({ data }: { data: { username: string; email: string; password: string } }) => {
        createdUsernames.add(data.username);
        return {
          id: 'created-user-id', email: data.email, username: data.username, password: data.password,
          role: 'USER', avatar: null, emailVerified: false, locale: 'en', createdAt: new Date('2025-01-01T00:00:00Z'),
        };
      });
      mockPasswordUtils.hash.mockResolvedValue('hashed-pw');
      mockJwtUtils.sign.mockReturnValue(ACCESS_TOKEN);
      mockJwtUtils.signRefresh.mockReturnValue(REFRESH_TOKEN);

      mockPrismaQueryRaw.mockImplementation(async (_strings: TemplateStringsArray, ...values: unknown[]) => {
        const key = String(values[0]);
        const previous = lockTails.get(key) ?? Promise.resolve();
        let release!: () => void;
        const current = new Promise<void>((resolve) => { release = resolve; });
        lockTails.set(key, previous.then(() => current));
        transactionLocks.getStore()?.releases.push(release);
        await previous;
        return [];
      });
      mockPrismaTransaction.mockImplementation(async (callback: (tx: unknown) => Promise<unknown>) => {
        const context = { releases: [] as Array<() => void> };
        return transactionLocks.run(context, async () => {
          try {
            return await callback(prisma);
          } finally {
            context.releases.forEach((release) => release());
          }
        });
      });

      const results = await Promise.allSettled([
        AuthService.register(registerData),
        AuthService.register(registerData),
      ]);

      const fulfilled = results.filter((result) => result.status === 'fulfilled');
      const rejected = results.filter((result) => result.status === 'rejected');
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect((rejected[0] as PromiseRejectedResult).reason).toMatchObject({ code: 'REGISTRATION_FAILED' });
      // Exactly one account was created, so the login lookup stays unambiguous.
      expect(mockPrismaUser.create).toHaveBeenCalledTimes(1);
      // The username was re-checked inside the locked transaction.
      expect(mockPrismaUser.findFirst).toHaveBeenCalledWith({
        where: { username: registerData.username },
        select: { id: true },
      });
    });
  });

  // -----------------------------------------------------------------------
  // login
  // -----------------------------------------------------------------------

  describe('loginMappedAdmin', () => {
    it.each([null, TEST_USER, { ...TEST_USER, role: 'ADMIN', isActive: false },
      { ...TEST_USER, role: 'ADMIN', removedAt: new Date() }])('rejects unavailable staff %#', async user => {
      mockPrismaUser.findUnique.mockResolvedValueOnce(user);
      await expect(AuthService.loginMappedAdmin(TEST_USER.id)).rejects.toMatchObject({ code: 'FORBIDDEN' });
      expect(mockJwtUtils.sign).not.toHaveBeenCalled();
      expect(mockPrismaUser.create).not.toHaveBeenCalled();
    });

    it('uses the existing active administrator and local session version', async () => {
      mockPrismaUser.findUnique.mockResolvedValueOnce({ ...TEST_USER, role: 'ADMIN', sessionVersion: 4 });
      mockJwtUtils.sign.mockReturnValueOnce(ACCESS_TOKEN);
      mockJwtUtils.signRefresh.mockReturnValueOnce(REFRESH_TOKEN);
      const session = await AuthService.loginMappedAdmin(TEST_USER.id);
      expect(session.access_token).toBe(ACCESS_TOKEN);
      expect(mockPrismaUser.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { id: TEST_USER.id } }));
      expect(mockJwtUtils.signRefresh).toHaveBeenCalledWith({ userId: TEST_USER.id, sv: 4 });
    });
  });

  describe('login', () => {
    const loginData = { email: 'test@example.com', password: 'password123' };

    it('should authenticate successfully and return tokens for a verified active user', async () => {
      mockPrismaUser.findUnique.mockResolvedValue(TEST_USER);
      mockPasswordUtils.verify.mockResolvedValue(true);
      mockJwtUtils.sign.mockReturnValue(ACCESS_TOKEN);
      mockJwtUtils.signRefresh.mockReturnValue(REFRESH_TOKEN);

      const result = await AuthService.login(loginData);

      expect(mockPrismaUser.findUnique).toHaveBeenCalledWith({
        where: { email: loginData.email },
        select: {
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
        },
      });
      expect(mockPasswordUtils.verify).toHaveBeenCalledWith(
        loginData.password,
        TEST_USER.password
      );

      expect(result).toEqual({
        user: {
          id: TEST_USER.id,
          email: TEST_USER.email,
          username: TEST_USER.username,
          role: TEST_USER.role,
          emailVerified: TEST_USER.emailVerified,
          avatar: TEST_USER.avatar,
        },
        access_token: ACCESS_TOKEN,
        token_type: 'Bearer',
        expires_in: 604800,
        refresh_token: REFRESH_TOKEN,
        token: ACCESS_TOKEN,
      });
    });

    it('should authenticate with an unambiguous username', async () => {
      mockPrismaUser.findMany.mockResolvedValue([TEST_USER]);
      mockPasswordUtils.verify.mockResolvedValue(true);
      mockJwtUtils.sign.mockReturnValue(ACCESS_TOKEN);
      mockJwtUtils.signRefresh.mockReturnValue(REFRESH_TOKEN);

      const result = await AuthService.login({ identifier: TEST_USER.username, password: loginData.password });

      expect(mockPrismaUser.findMany).toHaveBeenCalledWith({
        where: { username: TEST_USER.username, role: 'USER' },
        take: 2,
        select: {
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
        },
      });
      expect(result.user.username).toBe(TEST_USER.username);
    });

    it('should reject an ambiguous username', async () => {
      mockPrismaUser.findMany.mockResolvedValue([TEST_USER, { ...TEST_USER, id: 'user-id-2' }]);

      await expect(AuthService.login({ identifier: TEST_USER.username, password: loginData.password })).rejects.toThrow(
        'Invalid email or password'
      );
      expect(mockPasswordUtils.verify).toHaveBeenCalledWith(loginData.password, expect.any(String));
    });

    it('should throw when the email does not exist', async () => {
      mockPrismaUser.findUnique.mockResolvedValue(null);

      await expect(AuthService.login(loginData)).rejects.toThrow(
        'Invalid email or password'
      );

      expect(mockPasswordUtils.verify).toHaveBeenCalledWith(loginData.password, expect.any(String));
    });

    it('should throw when the password is incorrect', async () => {
      mockPrismaUser.findUnique.mockResolvedValue(TEST_USER);
      mockPasswordUtils.verify.mockResolvedValue(false);

      await expect(AuthService.login(loginData)).rejects.toThrow(
        'Invalid email or password'
      );

      expect(mockJwtUtils.sign).not.toHaveBeenCalled();
    });

    it('should throw when the user account is inactive', async () => {
      const inactiveUser = { ...TEST_USER, isActive: false };
      mockPrismaUser.findUnique.mockResolvedValue(inactiveUser);
      mockPasswordUtils.verify.mockResolvedValue(true);

      await expect(AuthService.login(loginData)).rejects.toThrow(
        'Account is inactive'
      );
    });

    it('allows login when the email is not verified', async () => {
      const unverifiedUser = { ...TEST_USER, emailVerified: false };
      mockPrismaUser.findUnique.mockResolvedValue(unverifiedUser);
      mockPasswordUtils.verify.mockResolvedValue(true);
      mockJwtUtils.sign.mockReturnValue(ACCESS_TOKEN);
      mockJwtUtils.signRefresh.mockReturnValue(REFRESH_TOKEN);

      const result = await AuthService.login(loginData);
      expect(result.access_token).toBe(ACCESS_TOKEN);
      expect(result.user.emailVerified).toBe(false);
    });

    it('propagates login schema failures without legacy queries', async () => {

      const failure = new Error('Canonical user query failed');
      mockPrismaUser.findUnique.mockRejectedValueOnce(failure);
      await expect(AuthService.login(loginData)).rejects.toBe(failure);
      expect(mockPrismaUser.findUnique).toHaveBeenCalledTimes(1);
      expect(mockJwtUtils.sign).not.toHaveBeenCalled();
    });
  });

  // -----------------------------------------------------------------------
  // getCurrentUser
  // -----------------------------------------------------------------------

  describe('getCurrentUser', () => {
    it.each([null, 'local-credential-hash'])('reports only a boolean capability and never the stored credential (%s)', async password => {
      mockPrismaUser.findUnique.mockResolvedValue({ ...TEST_USER, password });
      const result = await AuthService.getCurrentUser(TEST_USER.id);
      expect(result.hasPassword).toBe(password !== null);
      expect(result).not.toHaveProperty('password');
    });
    it('should return the user profile for a valid active user', async () => {
      const userProfile = {
        id: TEST_USER.id,
        email: TEST_USER.email,
        username: TEST_USER.username,
        role: TEST_USER.role,
        isActive: true,
        avatar: TEST_USER.avatar,
        createdAt: TEST_USER.createdAt,
      };
      mockPrismaUser.findUnique.mockResolvedValue(userProfile);

      const result = await AuthService.getCurrentUser(TEST_USER.id);

      expect(mockPrismaUser.findUnique).toHaveBeenCalledWith({
        where: { id: TEST_USER.id },
        select: {
          id: true,
          email: true,
          username: true,
          role: true,
          isActive: true,
          removedAt: true,
          avatar: true,
          password: true,
          createdAt: true,
        },
      });
      expect(result).toEqual({ ...userProfile, hasPassword: false });
      expect(result).not.toHaveProperty('password');
    });

    it('should throw when the user is not found', async () => {
      mockPrismaUser.findUnique.mockResolvedValue(null);

      await expect(AuthService.getCurrentUser('nonexistent-id')).rejects.toThrow(
        'User not found'
      );
    });

    it('should throw when the user account is inactive', async () => {
      const inactiveProfile = {
        id: TEST_USER.id,
        email: TEST_USER.email,
        username: TEST_USER.username,
        role: TEST_USER.role,
        isActive: false,
        avatar: TEST_USER.avatar,
        createdAt: TEST_USER.createdAt,
      };
      mockPrismaUser.findUnique.mockResolvedValue(inactiveProfile);

      await expect(AuthService.getCurrentUser(TEST_USER.id)).rejects.toThrow(
        'Account is inactive'
      );
    });
  });

  // -----------------------------------------------------------------------
  // refreshSession
  // -----------------------------------------------------------------------

  describe('refreshSession', () => {
    it('should return new tokens when given a valid refresh token', async () => {
      const refreshPayload = { userId: TEST_USER.id, type: 'refresh' as const, sv: 0 };

      mockJwtUtils.verify.mockReturnValue(refreshPayload);
      mockPrismaUser.findUnique.mockResolvedValue(TEST_USER);
      mockJwtUtils.sign.mockReturnValue('new-access-token');
      mockJwtUtils.signRefresh.mockReturnValue('new-refresh-token');

      const result = await AuthService.refreshSession('valid-refresh-token');

      expect(mockJwtUtils.verify).toHaveBeenCalledWith('valid-refresh-token');
      expect(mockPrismaUser.findUnique).toHaveBeenCalledWith({
        where: { id: TEST_USER.id },
        select: {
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
        },
      });

      expect(result).toEqual({
        user: {
          id: TEST_USER.id,
          email: TEST_USER.email,
          username: TEST_USER.username,
          role: TEST_USER.role,
          emailVerified: TEST_USER.emailVerified,
          avatar: TEST_USER.avatar,
        },
        access_token: 'new-access-token',
        token_type: 'Bearer',
        expires_in: 604800,
        refresh_token: 'new-refresh-token',
        token: 'new-access-token',
      });
    });

    it('propagates refresh schema failures without legacy queries', async () => {
      mockJwtUtils.verify.mockReturnValue({ userId: TEST_USER.id, sv: 0, type: 'refresh' });
      const failure = new Error('Canonical user query failed');
      mockPrismaUser.findUnique.mockRejectedValueOnce(failure);
      await expect(AuthService.refreshSession('refresh-token')).rejects.toBe(failure);
      expect(mockPrismaUser.findUnique).toHaveBeenCalledTimes(1);
      expect(mockJwtUtils.sign).not.toHaveBeenCalled();
    });

    it('should throw when the refresh token is invalid (verify throws)', async () => {
      mockJwtUtils.verify.mockImplementation(() => {
        throw new jwt.TokenExpiredError('jwt expired', new Date());
      });

      await expect(AuthService.refreshSession('expired-token')).rejects.toThrow(
        'Invalid refresh token'
      );

      expect(mockPrismaUser.findUnique).not.toHaveBeenCalled();
    });

    it('should throw when the token payload is missing userId or type', async () => {
      // Payload without the required 'type: refresh' field
      mockJwtUtils.verify.mockReturnValue({ userId: TEST_USER.id, type: 'access' });

      await expect(AuthService.refreshSession('wrong-type-token')).rejects.toThrow(
        'Invalid refresh token'
      );
    });
  });
});
