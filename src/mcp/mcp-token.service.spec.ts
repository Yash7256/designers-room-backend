import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../database/prisma.service.js';
import { McpTokenService } from './mcp-token.service.js';

const DAY = 86_400_000;

interface TokenRecord {
  id: string;
  userId: string;
  name: string;
  scopes: string[];
  tokenPrefix: string;
  lastUsedAt: Date | null;
  expiresAt: Date | null;
  revokedAt: Date | null;
  createdAt: Date;
}

function makeService(maxTtlDays = 90) {
  const mcpToken = {
    count: vi.fn(),
    create: vi.fn(),
    findMany: vi.fn(),
    findUnique: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
  };
  const prisma = { client: { mcpToken } } as unknown as PrismaService;
  const config = { get: vi.fn().mockReturnValue(maxTtlDays) } as unknown as ConfigService;
  return { service: new McpTokenService(prisma, config), mcpToken };
}

function record(overrides: Partial<TokenRecord> = {}): TokenRecord {
  return {
    id: 'token-1',
    userId: 'user-1',
    name: 'Claude Desktop',
    scopes: ['read', 'write'],
    tokenPrefix: 'drm_abcdefgh',
    lastUsedAt: null,
    expiresAt: new Date(Date.now() + 30 * DAY),
    revokedAt: null,
    createdAt: new Date(),
    ...overrides,
  };
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

describe('McpTokenService', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  describe('create', () => {
    it('issues a drm_ token once and stores only its hash', async () => {
      const { service, mcpToken } = makeService();
      mcpToken.count.mockResolvedValue(0);
      mcpToken.create.mockImplementation(({ data }: { data: Record<string, unknown> }) =>
        Promise.resolve({
          ...record(),
          name: data['name'],
          scopes: data['scopes'],
          tokenPrefix: data['tokenPrefix'],
          expiresAt: data['expiresAt'],
        }),
      );

      const created = await service.create('user-1', '  Claude Desktop  ', ['read', 'write'], 30);

      expect(created.token).toMatch(/^drm_[A-Za-z0-9_-]{43}$/);
      expect(created.name).toBe('Claude Desktop');
      const data = mcpToken.create.mock.calls[0]![0].data as Record<string, unknown>;
      expect(data['tokenHash']).toBe(sha256(created.token));
      expect(data['tokenHash']).not.toBe(created.token);
      expect(data['tokenPrefix']).toBe(created.token.slice(0, 12));
      expect(data['scopes']).toEqual(['read', 'write']);
      expect((data['expiresAt'] as Date).getTime()).toBeGreaterThan(Date.now() + 29 * DAY);
    });

    it('clamps requested lifetimes to the configured maximum', async () => {
      const { service, mcpToken } = makeService(7);
      mcpToken.count.mockResolvedValue(0);
      mcpToken.create.mockResolvedValue(record());

      await service.create('user-1', 'Short lived', ['read'], 365);

      const data = mcpToken.create.mock.calls[0]![0].data as Record<string, unknown>;
      expect((data['expiresAt'] as Date).getTime()).toBeLessThanOrEqual(Date.now() + 7 * DAY + 1000);
    });

    it('rejects a blank name and empty scopes', async () => {
      const { service, mcpToken } = makeService();

      await expect(service.create('user-1', '   ', ['read'])).rejects.toBeInstanceOf(
        BadRequestException,
      );
      await expect(service.create('user-1', 'Client', [])).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(mcpToken.create).not.toHaveBeenCalled();
    });

    it('caps the number of active tokens per user', async () => {
      const { service, mcpToken } = makeService();
      mcpToken.count.mockResolvedValue(20);

      await expect(service.create('user-1', 'One too many', ['read'])).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(mcpToken.create).not.toHaveBeenCalled();
    });
  });

  describe('verify', () => {
    it('returns the identity and records recent use', async () => {
      const { service, mcpToken } = makeService();
      const raw = `drm_${'a'.repeat(43)}`;
      mcpToken.findUnique.mockResolvedValue(record({ lastUsedAt: null }));
      mcpToken.update.mockResolvedValue({});

      await expect(service.verify(raw)).resolves.toEqual({
        userId: 'user-1',
        scopes: ['read', 'write'],
        name: 'Claude Desktop',
      });
      expect(mcpToken.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({ where: { tokenHash: sha256(raw) } }),
      );
      expect(mcpToken.update).toHaveBeenCalled();
    });

    it('does not rewrite lastUsedAt on every call', async () => {
      const { service, mcpToken } = makeService();
      const raw = `drm_${'b'.repeat(43)}`;
      mcpToken.findUnique.mockResolvedValue(record({ lastUsedAt: new Date() }));

      await service.verify(raw);

      expect(mcpToken.update).not.toHaveBeenCalled();
    });

    it.each([
      ['unknown token', null],
      ['revoked token', record({ revokedAt: new Date() })],
      ['expired token', record({ expiresAt: new Date(Date.now() - 1000) })],
      ['token without valid scopes', record({ scopes: ['admin'] })],
    ])('rejects an %s', async (_label, found) => {
      const { service, mcpToken } = makeService();
      mcpToken.findUnique.mockResolvedValue(found);

      await expect(service.verify(`drm_${'c'.repeat(43)}`)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      expect(mcpToken.update).not.toHaveBeenCalled();
    });

    it('rejects app tokens and malformed values without hitting the database', async () => {
      const { service, mcpToken } = makeService();

      await expect(service.verify('not-a-token')).rejects.toBeInstanceOf(UnauthorizedException);
      await expect(service.verify(`drm_${'d'.repeat(200)}`)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      expect(mcpToken.findUnique).not.toHaveBeenCalled();
    });
  });

  describe('revoke', () => {
    it('revokes only the user’s token and is idempotent', async () => {
      const { service, mcpToken } = makeService();
      mcpToken.updateMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });

      await expect(service.revoke('user-1', 'token-1')).resolves.toBe(true);
      await expect(service.revoke('user-1', 'token-1')).resolves.toBe(false);
      expect(mcpToken.updateMany).toHaveBeenCalledWith({
        where: { id: 'token-1', userId: 'user-1', revokedAt: null },
        data: { revokedAt: expect.any(Date) },
      });
    });
  });
});
