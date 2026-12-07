import { UnauthorizedException } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { JwtService } from '@nestjs/jwt';
import type { PrismaService } from '../database/prisma.service.js';
import { AuthService } from './auth.service.js';
import type { AuditService } from './audit.service.js';
import type { TokenService } from './token.service.js';

const adminIdentity = (overrides: Record<string, unknown> = {}) => ({
  email: 'admin@example.com',
  googleId: 'sub-admin',
  name: 'Admin',
  emailVerified: true,
  ...overrides,
});

const adminUser = (overrides: Record<string, unknown> = {}) => ({
  id: 'admin-1',
  email: 'admin@example.com',
  name: 'Admin',
  role: 'ADMIN',
  googleId: null,
  adminGoogleId: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  sessionsRevokedAt: null,
  ...overrides,
});

function setup(byGoogleId: unknown = null, byEmail: unknown = null) {
  const client = {
    user: {
      findUnique: vi.fn(({ where }: { where: Record<string, unknown> }) =>
        Promise.resolve('googleId' in where ? byGoogleId : byEmail)),
      create: vi.fn(({ data }: { data: Record<string, unknown> }) =>
        Promise.resolve({ id: 'new-user', ...data })),
      update: vi.fn(({ data }: { data: Record<string, unknown> }) =>
        Promise.resolve({ ...(byGoogleId ?? byEmail), ...data })),
    },
  };
  const audit = {
    logCritical: vi.fn().mockResolvedValue(undefined),
    logDeferred: vi.fn().mockResolvedValue(undefined),
    log: vi.fn(),
  };
  const tokens = {
    issueRefreshToken: vi.fn().mockResolvedValue({ raw: 'refresh-token' }),
  };
  const jwt = { sign: vi.fn().mockReturnValue('access-token') };
  const service = new AuthService(
    jwt as unknown as JwtService,
    tokens as unknown as TokenService,
    { client } as unknown as PrismaService,
    audit as unknown as AuditService,
  );
  return { service, client, audit, tokens, jwt };
}

describe('AuthService', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('awaits critical login rejection audit events', async () => {
    let releaseCritical!: () => void;
    const critical = new Promise<void>((resolve) => {
      releaseCritical = resolve;
    });
    const audit = {
      logCritical: vi.fn().mockReturnValue(critical),
      logDeferred: vi.fn(),
    };
    const service = new AuthService(
      {} as JwtService,
      {} as TokenService,
      {} as PrismaService,
      audit as unknown as AuditService,
    );

    const result = service.loginWithGoogle(adminIdentity({ emailVerified: false }));

    await vi.waitFor(() => expect(audit.logCritical).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'LOGIN_REJECTED' }),
    ));
    let settled = false;
    void result.then(
      () => { settled = true; },
      () => { settled = true; },
    );
    await Promise.resolve();
    expect(settled).toBe(false);

    releaseCritical();
    await expect(result).rejects.toBeInstanceOf(UnauthorizedException);
    expect(audit.logDeferred).not.toHaveBeenCalled();
  });

  it('recovers when another callback creates the same Google user first', async () => {
    const winner = { id: 'winner-user', email: 'ada@example.com', googleId: 'google-sub', name: 'Ada', role: 'USER' };
    const { service, client, tokens } = setup();
    client.user.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(winner);
    client.user.create.mockRejectedValueOnce({ code: 'P2002' });

    await expect(service.loginWithGoogle({
      googleId: 'google-sub',
      email: 'ada@example.com',
      name: 'Ada',
      emailVerified: true,
    })).resolves.toMatchObject({ access_token: 'access-token' });

    expect(tokens.issueRefreshToken).toHaveBeenCalledWith('winner-user', undefined, undefined, undefined);
  });

  describe('admin Google sub pinning', () => {
    beforeEach(() => {
      vi.stubEnv('ADMIN_EMAIL', 'admin@example.com');
    });

    it('pins a seeded admin to the Google sub on first login', async () => {
      const { service, client, audit } = setup(null, adminUser());

      await service.loginWithGoogle(adminIdentity());

      expect(client.user.update).toHaveBeenCalledWith({
        where: { id: 'admin-1' },
        data: { googleId: 'sub-admin', adminGoogleId: 'sub-admin' },
      });
      expect(audit.logCritical).toHaveBeenCalledWith(expect.objectContaining({
        action: 'ADMIN_PINNED',
        userId: 'admin-1',
        metadata: expect.objectContaining({ googleSub: 'sub-admin' }),
      }));
    });

    it('accepts the pinned sub on later logins without re-pinning', async () => {
      const user = adminUser({ googleId: 'sub-admin', adminGoogleId: 'sub-admin' });
      const { service, client, audit } = setup(user, null);

      await expect(service.loginWithGoogle(adminIdentity())).resolves.toMatchObject({
        access_token: 'access-token',
      });

      expect(client.user.update).not.toHaveBeenCalled();
      expect(audit.logCritical).not.toHaveBeenCalled();
      expect(audit.logDeferred).toHaveBeenCalledWith(expect.objectContaining({
        action: 'LOGIN_SUCCESS',
        userId: 'admin-1',
      }));
    });

    it('rejects another Google sub claiming the admin email', async () => {
      const user = adminUser({ googleId: 'sub-admin', adminGoogleId: 'sub-admin' });
      const { service, client, audit } = setup(null, user);

      await expect(service.loginWithGoogle(adminIdentity({ googleId: 'attacker-sub' })))
        .rejects.toBeInstanceOf(UnauthorizedException);

      expect(audit.logCritical).toHaveBeenCalledWith(expect.objectContaining({
        action: 'ADMIN_LOGIN_REJECTED',
        userId: 'admin-1',
        metadata: expect.objectContaining({ reason: 'google_sub_mismatch' }),
      }));
      expect(client.user.update).not.toHaveBeenCalled();
    });

    it('rejects a mismatched pin even when the Google sub lookup succeeds', async () => {
      const user = adminUser({ googleId: 'sub-admin', adminGoogleId: 'other-sub' });
      const { service, audit } = setup(user, null);

      await expect(service.loginWithGoogle(adminIdentity()))
        .rejects.toThrow('Admin access denied');

      expect(audit.logCritical).toHaveBeenCalledWith(expect.objectContaining({
        action: 'ADMIN_LOGIN_REJECTED',
        metadata: expect.objectContaining({ reason: 'admin_google_sub_mismatch' }),
      }));
    });

    it('rejects an admin-email mismatch without linking the account', async () => {
      const { service, client, audit } = setup(null, adminUser({ email: 'other@example.com' }));

      await expect(service.loginWithGoogle(adminIdentity()))
        .rejects.toThrow('Admin access denied');

      expect(audit.logCritical).toHaveBeenCalledWith(expect.objectContaining({
        action: 'ADMIN_LOGIN_REJECTED',
        metadata: expect.objectContaining({ reason: 'admin_email_mismatch' }),
      }));
      expect(client.user.update).not.toHaveBeenCalled();
    });

    it('does not pin a non-admin account on first login', async () => {
      const user = adminUser({ id: 'user-1', role: 'USER' });
      const { service, client, audit } = setup(null, user);

      await service.loginWithGoogle(adminIdentity());

      expect(client.user.update).toHaveBeenCalledWith({
        where: { id: 'user-1' },
        data: { googleId: 'sub-admin' },
      });
      expect(audit.logCritical).not.toHaveBeenCalledWith(expect.objectContaining({
        action: 'ADMIN_PINNED',
      }));
    });
  });

  describe('Figma login', () => {
    const figmaIdentity = (overrides: Record<string, unknown> = {}) => ({
      figmaId: 'figma-user-1',
      email: 'ada@example.com',
      name: 'Ada',
      ...overrides,
    });

    function figmaSetup(byFigmaId: unknown = null, byEmail: unknown = null) {
      const client = {
        user: {
          findUnique: vi.fn(({ where }: { where: Record<string, unknown> }) => {
            if ('figmaId' in where) return Promise.resolve(byFigmaId);
            if ('googleId' in where) return Promise.resolve(null);
            return Promise.resolve(byEmail);
          }),
          create: vi.fn(({ data }: { data: Record<string, unknown> }) =>
            Promise.resolve({ id: 'new-user', role: 'USER', ...data })),
          update: vi.fn(({ data }: { data: Record<string, unknown> }) =>
            Promise.resolve({ ...(byFigmaId ?? byEmail), ...data })),
        },
      };
      const audit = {
        logCritical: vi.fn().mockResolvedValue(undefined),
        logDeferred: vi.fn().mockResolvedValue(undefined),
        log: vi.fn(),
      };
      const tokens = {
        issueRefreshToken: vi.fn().mockResolvedValue({ raw: 'refresh-token' }),
      };
      const jwt = { sign: vi.fn().mockReturnValue('access-token') };
      const service = new AuthService(
        jwt as unknown as JwtService,
        tokens as unknown as TokenService,
        { client } as unknown as PrismaService,
        audit as unknown as AuditService,
      );
      return { service, client, audit, tokens };
    }

    it('creates a new account for a first-time Figma login', async () => {
      const { service, client, audit, tokens } = figmaSetup();

      await expect(service.loginWithFigma(figmaIdentity())).resolves.toMatchObject({
        access_token: 'access-token',
      });

      expect(client.user.create).toHaveBeenCalledWith({
        data: { email: 'ada@example.com', figmaId: 'figma-user-1', name: 'Ada' },
      });
      expect(tokens.issueRefreshToken).toHaveBeenCalledWith('new-user', undefined, undefined, undefined);
      expect(audit.logDeferred).toHaveBeenCalledWith(expect.objectContaining({
        action: 'LOGIN_SUCCESS',
        userId: 'new-user',
        metadata: { provider: 'figma' },
      }));
    });

    it('links Figma to an existing email account', async () => {
      const user = adminUser({ id: 'user-1', role: 'USER', email: 'ada@example.com' });
      const { service, client } = figmaSetup(null, user);

      await service.loginWithFigma(figmaIdentity());

      expect(client.user.update).toHaveBeenCalledWith({
        where: { id: 'user-1' },
        data: { figmaId: 'figma-user-1' },
      });
    });

    it('logs in an already-linked Figma account', async () => {
      const user = adminUser({
        id: 'user-1',
        role: 'USER',
        email: 'ada@example.com',
        figmaId: 'figma-user-1',
      });
      const { service, client } = figmaSetup(user, null);

      await expect(service.loginWithFigma(figmaIdentity())).resolves.toMatchObject({
        access_token: 'access-token',
      });
      expect(client.user.update).not.toHaveBeenCalled();
    });

    it('never authenticates an ADMIN through Figma by email', async () => {
      const { service, client, audit } = figmaSetup(
        null,
        adminUser({ id: 'admin-1', role: 'ADMIN', email: 'ada@example.com' }),
      );

      await expect(service.loginWithFigma(figmaIdentity())).rejects.toThrow('Admin access denied');

      expect(client.user.update).not.toHaveBeenCalled();
      expect(audit.logCritical).toHaveBeenCalledWith(expect.objectContaining({
        action: 'ADMIN_LOGIN_REJECTED',
        userId: 'admin-1',
        metadata: expect.objectContaining({ provider: 'figma', reason: 'figma_not_permitted_for_admin' }),
      }));
    });

    it('never authenticates an ADMIN already linked to Figma', async () => {
      const { service, audit } = figmaSetup(
        adminUser({ id: 'admin-1', role: 'ADMIN', email: 'ada@example.com', figmaId: 'figma-user-1' }),
        null,
      );

      await expect(service.loginWithFigma(figmaIdentity())).rejects.toThrow('Admin access denied');
      expect(audit.logCritical).toHaveBeenCalledWith(expect.objectContaining({
        action: 'ADMIN_LOGIN_REJECTED',
      }));
    });

    it('rejects a different Figma identity claiming the same email', async () => {
      const user = adminUser({
        id: 'user-1',
        role: 'USER',
        email: 'ada@example.com',
        figmaId: 'someone-else',
      });
      const { service, client, audit } = figmaSetup(null, user);

      await expect(service.loginWithFigma(figmaIdentity())).rejects.toBeInstanceOf(
        UnauthorizedException,
      );

      expect(client.user.update).not.toHaveBeenCalled();
      expect(audit.logCritical).toHaveBeenCalledWith(expect.objectContaining({
        action: 'LOGIN_REJECTED',
        metadata: expect.objectContaining({ provider: 'figma', reason: 'figma_id_mismatch' }),
      }));
    });

    it('recovers when another callback creates the same Figma user first', async () => {
      const winner = {
        id: 'winner-user',
        email: 'ada@example.com',
        name: 'Ada',
        role: 'USER',
        figmaId: 'figma-user-1',
      };
      const { service, client, tokens } = figmaSetup();
      client.user.findUnique
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(winner);
      client.user.create.mockRejectedValueOnce({ code: 'P2002' });

      await expect(service.loginWithFigma(figmaIdentity())).resolves.toMatchObject({
        access_token: 'access-token',
      });

      expect(tokens.issueRefreshToken).toHaveBeenCalledWith('winner-user', undefined, undefined, undefined);
    });
  });
});
