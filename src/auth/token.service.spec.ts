import type { ConfigService } from '@nestjs/config';
import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../database/prisma.service.js';
import type { AuthzCacheService } from './authz-cache.service.js';
import {
  DEVELOPMENT_REFRESH_COOKIE,
  REFRESH_COOKIE,
  TokenService,
  refreshCookieName,
  refreshCookieOptions,
  sha256,
} from './token.service.js';

describe('refresh cookie', () => {
  it('uses the __Host- prefixed name in production only', () => {
    expect(refreshCookieName(true)).toBe(REFRESH_COOKIE);
    expect(refreshCookieName(false)).toBe(DEVELOPMENT_REFRESH_COOKIE);
  });

  it('uses a secure, HttpOnly, SameSite=Lax, host-only production cookie', () => {
    const options = refreshCookieOptions(true);

    expect(options.secure).toBe(true);
    expect(options.httpOnly).toBe(true);
    expect(options.sameSite).toBe('lax');
    expect(options.path).toBe('/');
    expect(options).not.toHaveProperty('domain');
  });

  it('uses SameSite=Lax in development without Secure over plain HTTP', () => {
    const options = refreshCookieOptions(false);

    expect(options.sameSite).toBe('lax');
    expect(options.secure).toBe(false);
  });
});

describe('TokenService refresh-token hashing', () => {
  const userId = 'cuser000000000000000001';

  it('persists only the SHA-256 digest when issuing a token', async () => {
    const create = vi.fn().mockImplementation(async ({ data }) => data);
    const service = new TokenService(
      { client: { refreshToken: { create } } } as unknown as PrismaService,
      { get: vi.fn(), getOrThrow: vi.fn().mockReturnValue('test-refresh-secret') } as unknown as ConfigService,
      { invalidate: vi.fn() } as unknown as AuthzCacheService,
    );

    const { raw, record } = await service.issueRefreshToken(userId);

    expect(raw).not.toBe(record.tokenHash);
    expect(record.tokenHash).toBe(sha256(raw));
    expect(create.mock.calls[0][0].data).toMatchObject({ tokenHash: sha256(raw) });
    expect(JSON.stringify(create.mock.calls[0][0].data)).not.toContain(raw);
  });

  it('looks up rotations by digest and stores the replacement as a digest', async () => {
    const findUnique = vi.fn().mockResolvedValue({
      id: 'current-token',
      userId,
      familyId: 'family',
      familyCreatedAt: new Date(),
      expiresAt: new Date(Date.now() + 60_000),
      absoluteExpiry: new Date(Date.now() + 60_000),
      usedAt: null,
      revokedAt: null,
    });
    const consume = vi.fn().mockResolvedValue({ count: 1 });
    const create = vi.fn().mockImplementation(async ({ data }) => data);
    const tx = { refreshToken: { findUnique, updateMany: consume, update: vi.fn(), create } };
    const service = new TokenService(
      {
        client: {
          $transaction: vi.fn().mockImplementation(
            async (callback: (transaction: typeof tx) => Promise<unknown>) => callback(tx),
          ),
          user: { update: vi.fn() },
        },
      } as unknown as PrismaService,
      { get: vi.fn().mockImplementation((key: string) => key === 'REFRESH_GRACE_SECONDS' ? 10 : undefined), getOrThrow: vi.fn().mockReturnValue('test-refresh-secret') } as unknown as ConfigService,
      { invalidate: vi.fn() } as unknown as AuthzCacheService,
    );

    const result = await service.rotate('raw-token');

    expect(result.reuse).toBe(false);
    expect(findUnique).toHaveBeenCalledWith({ where: { tokenHash: sha256('raw-token') } });
    expect(create.mock.calls[0][0].data.tokenHash).toBe(sha256(result.raw!));
    expect(create.mock.calls[0][0].data.tokenHash).not.toBe(result.raw);
  });
});

describe('TokenService authz cache invalidation', () => {
  const userId = 'cuser000000000000000001';

  function createService() {
    const client = {
      refreshToken: {
        findUnique: vi.fn().mockResolvedValue({ familyId: 'family', userId }),
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      },
      user: {
        update: vi.fn().mockResolvedValue({}),
      },
      $transaction: vi.fn(),
    };
    const cache = { invalidate: vi.fn() };
    const config = {
      get: vi.fn().mockReturnValue(0),
    } as unknown as ConfigService;
    const service = new TokenService(
      { client } as unknown as PrismaService,
      config,
      cache as unknown as AuthzCacheService,
    );

    return { cache, client, service };
  }

  it('invalidates after revoke writes sessionsRevokedAt', async () => {
    const { cache, client, service } = createService();

    await service.revoke('raw-token');

    expect(client.user.update).toHaveBeenCalled();
    expect(cache.invalidate).toHaveBeenCalledWith(userId);
  });

  it('invalidates after revokeAll writes sessionsRevokedAt', async () => {
    const { cache, client, service } = createService();

    await service.revokeAll(userId);

    expect(client.user.update).toHaveBeenCalled();
    expect(cache.invalidate).toHaveBeenCalledWith(userId);
  });

  it('invalidates after refresh-token reuse detection', async () => {
    const { cache, client, service } = createService();
    const tx = {
      refreshToken: {
        findUnique: vi.fn().mockResolvedValue({
          usedAt: new Date(Date.now() - 1000),
          revokedAt: null,
          familyId: 'family',
          userId,
        }),
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      },
    };
    client.$transaction.mockImplementation(
      async (callback: (transaction: unknown) => Promise<unknown>) =>
        callback(tx),
    );

    await expect(service.rotate('raw-token')).rejects.toThrow(
      'Refresh token reuse detected',
    );

    expect(client.user.update).toHaveBeenCalled();
    expect(cache.invalidate).toHaveBeenCalledWith(userId);
  });
});

describe('TokenService refresh rotation', () => {
  const userId = 'cuser000000000000000001';

  function createRotationService(graceSeconds = 10) {
    const findUnique = vi.fn();
    const consume = vi.fn().mockResolvedValue({ count: 1 });
    const create = vi.fn().mockImplementation(async ({ data }: { data: { id: string } }) => data);
    const userUpdate = vi.fn().mockResolvedValue({});
    const tx = {
      refreshToken: { findUnique, updateMany: consume, update: vi.fn().mockResolvedValue({}), create },
    };
    const client = {
      refreshToken: { findUnique: vi.fn(), updateMany: vi.fn(), create: vi.fn() },
      user: { update: userUpdate },
      $transaction: vi.fn().mockImplementation(
        async (callback: (transaction: typeof tx) => Promise<unknown>) => callback(tx),
      ),
    };
    const cache = { invalidate: vi.fn() };
    const config = {
      get: vi.fn().mockImplementation((key: string) => key === 'REFRESH_GRACE_SECONDS' ? graceSeconds : undefined),
      getOrThrow: vi.fn().mockReturnValue('test-refresh-secret'),
    } as unknown as ConfigService;
    const service = new TokenService(
      { client } as unknown as PrismaService,
      config,
      cache as unknown as AuthzCacheService,
    );
    return { client, consume, create, findUnique, service, tx, userUpdate };
  }

  it('consumes and creates the next token while storing only an encrypted replay value', async () => {
    const { client, consume, create, findUnique, service, tx } = createRotationService();
    const expiresAt = new Date(Date.now() + 60_000);
    findUnique.mockResolvedValue({
      id: 'current-token',
      userId,
      familyId: 'family',
      familyCreatedAt: new Date(),
      expiresAt,
      absoluteExpiry: expiresAt,
      usedAt: null,
      revokedAt: null,
    });

    const result = await service.rotate('raw-token');

    expect(result.reuse).toBe(false);
    expect(findUnique).toHaveBeenCalledOnce();
    expect(consume).toHaveBeenCalledOnce();
    expect(tx.refreshToken.update).toHaveBeenCalledWith({
      where: { id: 'current-token' },
      data: { replacementTokenCiphertext: expect.any(String) },
    });
    expect(tx.refreshToken.update.mock.calls[0]![0].data.replacementTokenCiphertext).not.toContain(result.raw);
    expect(create).toHaveBeenCalledOnce();
    expect(client.refreshToken.updateMany).not.toHaveBeenCalled();
    expect(client.refreshToken.create).not.toHaveBeenCalled();
    expect(consume.mock.calls[0][0].data.replacedBy).toBe(create.mock.calls[0][0].data.id);
  });

  it('returns the same rotated token for a retry inside the grace window', async () => {
    const { consume, create, findUnique, service, tx } = createRotationService(10);
    const expiresAt = new Date(Date.now() + 60_000);
    findUnique.mockResolvedValue({
      id: 'current-token',
      familyCreatedAt: new Date(),
      expiresAt,
      absoluteExpiry: expiresAt,
      replacementTokenCiphertext: null,
      userId,
      familyId: 'family',
      usedAt: null,
      revokedAt: null,
    });

    const first = await service.rotate('raw-token');
    const encrypted = tx.refreshToken.update.mock.calls[0]![0].data.replacementTokenCiphertext as string;
    findUnique.mockResolvedValue({
      id: 'current-token',
      usedAt: new Date(Date.now() - 1_000),
      revokedAt: null,
      familyId: 'family',
      userId,
      replacementTokenCiphertext: encrypted,
    });

    await expect(service.rotate('raw-token')).resolves.toMatchObject({
      reuse: false,
      raw: first.raw,
    });
    expect(consume).toHaveBeenCalledOnce();
    expect(create).toHaveBeenCalledOnce();
  });

  it('recovers the same token when two rotations race to consume a parent', async () => {
    const { consume, create, findUnique, service, tx } = createRotationService(10);
    const expiresAt = new Date(Date.now() + 60_000);
    const parent = {
      id: 'current-token',
      familyCreatedAt: new Date(),
      expiresAt,
      absoluteExpiry: expiresAt,
      replacementTokenCiphertext: null,
      userId,
      familyId: 'family',
      usedAt: null,
      revokedAt: null,
    };
    findUnique.mockResolvedValue(parent);
    const winner = await service.rotate('raw-token');
    const encrypted = tx.refreshToken.update.mock.calls[0]![0].data.replacementTokenCiphertext as string;

    consume.mockResolvedValueOnce({ count: 0 });
    findUnique
      .mockResolvedValueOnce(parent)
      .mockResolvedValueOnce({ ...parent, usedAt: new Date(), replacementTokenCiphertext: encrypted });

    await expect(service.rotate('raw-token')).resolves.toMatchObject({ raw: winner.raw });
    expect(consume).toHaveBeenCalledTimes(2);
    expect(create).toHaveBeenCalledOnce();
  });

  it('never replays a replacement after the parent token has been revoked', async () => {
    const { findUnique, service, consume } = createRotationService(10);
    findUnique.mockResolvedValue({
      id: 'revoked-parent',
      usedAt: new Date(Date.now() - 1_000),
      revokedAt: new Date(),
      replacementTokenCiphertext: 'invalid.envelope.value',
      familyId: 'family',
      userId,
    });

    await expect(service.rotate('raw-token')).rejects.toThrow('Refresh token reuse detected');
    expect(consume).toHaveBeenCalledTimes(2);
  });

  it('revokes the whole family when a replay arrives after the grace window', async () => {
    const { consume, create, findUnique, service, userUpdate } = createRotationService(10);
    findUnique.mockResolvedValue({
      id: 'replayed-token',
      usedAt: new Date(Date.now() - 11_000),
      revokedAt: null,
      familyId: 'family',
      userId,
    });

    await expect(service.rotate('raw-token')).rejects.toThrow(
      'Refresh token reuse detected',
    );

    const familyUpdates = consume.mock.calls.filter(
      ([args]) => args.where.familyId === 'family',
    );
    expect(familyUpdates).toHaveLength(2);
    expect(familyUpdates[0]![0].where).toEqual({ familyId: 'family', usedAt: null });
    expect(familyUpdates[0]![0].data).toMatchObject({
      usedAt: expect.any(Date),
      revokedAt: expect.any(Date),
    });
    expect(familyUpdates[1]![0].where).toEqual({ familyId: 'family', revokedAt: null });
    expect(familyUpdates[1]![0].data).toMatchObject({ revokedAt: expect.any(Date) });
    expect(create).not.toHaveBeenCalled();
    expect(userUpdate).toHaveBeenCalledWith({
      where: { id: userId },
      data: { sessionsRevokedAt: expect.any(Date) },
    });
  });
});
