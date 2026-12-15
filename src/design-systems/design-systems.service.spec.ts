import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuditService } from '../auth/audit.service.js';
import type { SharedCacheService } from '../common/cache/shared-cache.service.js';
import type { SocialRepository } from '../social/social.repository.js';
import type { DesignSystemConfigV1 } from '../color-engine/types.js';
import { DesignSystemsService } from './design-systems.service.js';
import { RevisionConflictError, type DesignSystemsRepository } from './design-systems.repository.js';
import type { DesignSystemRecord } from './dto/design-system.dto.js';

const config: DesignSystemConfigV1 = {
  schemaVersion: 1,
  baseColors: { primary: '#f97316', secondary: null, accent: null },
  harmonyMode: 'analogous',
  overrides: {},
  locks: [],
  themeModes: { light: true, dark: true },
  neutralTint: 'warm',
};

function record(overrides: Partial<DesignSystemRecord> = {}): DesignSystemRecord {
  return {
    id: 'system-1',
    userId: 'user-1',
    name: 'Test system',
    config,
    visibility: 'PRIVATE',
    slug: 'short-slug',
    forkedFromId: null,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    revision: 1,
    lastEditedBy: 'web',
    ...overrides,
  };
}

describe('DesignSystemsService', () => {
  const repository = {
    slugExists: vi.fn(async () => false),
    create: vi.fn(async (data: { name: string }) => record({ name: data.name })),
    listByUser: vi.fn(async () => []),
    findOwned: vi.fn(async () => record()),
    findById: vi.fn(async () => record()),
    findMetaOwned: vi.fn(async () => ({
      id: 'system-1',
      name: 'Test system',
      slug: 'short-slug',
      visibility: 'PRIVATE',
      revision: 4,
      lastEditedBy: 'mcp',
      updatedAt: new Date('2026-01-01T00:00:00Z'),
    })),
    update: vi.fn(async () => ({ record: record(), latestVersionNo: 2 })),
    remove: vi.fn(async () => undefined),
    incrementView: vi.fn(async () => 1),
  };
  const audit = { log: vi.fn() };
  const cache = { del: vi.fn(async () => undefined) };
  const social = {
    findLike: vi.fn(async () => null),
    createLike: vi.fn(async () => undefined),
    deleteLike: vi.fn(async () => undefined),
    countLikes: vi.fn(async () => 0),
    findFollow: vi.fn(async () => null),
    countFollowers: vi.fn(async () => 0),
  };
  const context = { ip: '203.0.113.7', userAgent: 'vitest' };
  let service: DesignSystemsService;

  beforeEach(() => {
    vi.clearAllMocks();
    repository.findOwned.mockResolvedValue(record());
    repository.findById.mockResolvedValue(record());
    service = new DesignSystemsService(
      repository as unknown as DesignSystemsRepository,
      audit as unknown as AuditService,
      cache as unknown as SharedCacheService,
      social as unknown as SocialRepository,
    );
  });

  it('creates a system with a generated slug and an audit event', async () => {
    const created = await service.create(
      'user-1',
      { name: 'Brand colors', config },
      context,
    );

    expect(repository.create).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'user-1', name: 'Brand colors', visibility: 'PRIVATE' }),
    );
    expect(created.name).toBe('Brand colors');
    expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({ action: 'DESIGN_SYSTEM_CREATED' }));
  });

  it('accepts and preserves all six harmony modes through create and update writes', async () => {
    const modes = ['analogous', 'complementary', 'triadic', 'split-complementary', 'tetradic', 'monochrome'] as const;

    for (const harmonyMode of modes) {
      const modeConfig = { ...config, engineVersion: 2 as const, harmonyMode };
      await service.create('user-1', { name: `System ${harmonyMode}`, config: modeConfig }, context);
      expect(repository.create.mock.calls.at(-1)?.[0].config.harmonyMode).toBe(harmonyMode);

      await service.update('system-1', 'user-1', { config: modeConfig }, context);
      expect(repository.update.mock.calls.at(-1)?.[1].config?.harmonyMode).toBe(harmonyMode);
    }
  });

  it('rejects an update with no fields', async () => {
    await expect(service.update('system-1', 'user-1', {}, context)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('requires a config payload when a snapshot is requested', async () => {
    await expect(
      service.update('system-1', 'user-1', { name: 'Renamed', snapshot: true }, context),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(repository.update).not.toHaveBeenCalled();
  });

  it('invalidates the public cache and writes a version snapshot when requested', async () => {
    await service.update('system-1', 'user-1', { config, snapshot: true }, context);

    expect(repository.update).toHaveBeenCalledWith('system-1', { config, lastEditedBy: 'web' }, true, undefined);
    expect(cache.del).toHaveBeenCalledWith('design-system:share:short-slug');
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'DESIGN_SYSTEM_UPDATED',
        metadata: { id: 'system-1', versionNo: 2, snapshot: true, revision: 1, source: 'web' },
      }),
    );
  });

  it('passes the expected revision and edit source through to the repository', async () => {
    await service.update('system-1', 'user-1', { config, expectedRevision: 7 }, context, 'mcp');

    expect(repository.update).toHaveBeenCalledWith('system-1', { config, lastEditedBy: 'mcp' }, false, 7);
  });

  it('returns 409 with the current palette when a guarded write loses the race', async () => {
    repository.update.mockRejectedValueOnce(new RevisionConflictError(9));
    repository.findOwned
      .mockResolvedValueOnce(record({ revision: 9 }))
      .mockResolvedValueOnce(record({ revision: 9 }));

    const failure = service.update('system-1', 'user-1', { config, expectedRevision: 8 }, context);

    await expect(failure).rejects.toBeInstanceOf(ConflictException);
    await expect(failure).rejects.toMatchObject({
      response: {
        statusCode: 409,
        currentRevision: 9,
        current: expect.objectContaining({ id: 'system-1', revision: 9 }),
      },
    });
  });

  it('returns live-sync metadata for an owned palette', async () => {
    const meta = await service.getMeta('system-1', 'user-1');

    expect(repository.findMetaOwned).toHaveBeenCalledWith('system-1', 'user-1');
    expect(meta).toMatchObject({
      id: 'system-1',
      revision: 4,
      lastEditedBy: 'mcp',
      visibility: 'private',
    });
  });

  it('hides metadata for palettes the user does not own', async () => {
    repository.findMetaOwned.mockResolvedValueOnce(null);
    await expect(service.getMeta('system-1', 'user-1')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('does not fork a private system owned by someone else', async () => {
    repository.findById.mockResolvedValueOnce(record({ visibility: 'PRIVATE', userId: 'other-user' }));
    await expect(service.fork('system-1', 'user-1', {}, context)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('forks a public system into a private system with a new slug', async () => {
    repository.findById.mockResolvedValueOnce(record({ visibility: 'PUBLIC', userId: 'other-user' }));
    const forked = await service.fork('system-1', 'user-1', { name: 'My copy' }, context);

    expect(repository.create).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user-1',
        name: 'My copy',
        visibility: 'PRIVATE',
        forkedFromId: 'system-1',
      }),
    );
    expect(forked.name).toBe('My copy');
  });

  it('allows a recipient to fork an unlisted system', async () => {
    repository.findById.mockResolvedValueOnce(record({ visibility: 'UNLISTED', userId: 'other-user' }));
    const forked = await service.fork('system-1', 'user-1', {}, context);

    expect(repository.create).toHaveBeenCalledWith(
      expect.objectContaining({ visibility: 'PRIVATE', forkedFromId: 'system-1' }),
    );
    expect(forked.name).toBe('Test system (fork)');
  });

  it('returns 404 when the user does not own the requested system', async () => {
    repository.findOwned.mockResolvedValueOnce(null);
    await expect(service.getOwned('system-1', 'user-1')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('counts a view only for shared systems', async () => {
    repository.findById.mockResolvedValueOnce(record({ visibility: 'PRIVATE' }));
    await expect(service.recordView('system-1')).rejects.toBeInstanceOf(NotFoundException);

    repository.findById.mockResolvedValueOnce(record({ visibility: 'PUBLIC' }));
    await expect(service.recordView('system-1')).resolves.toEqual({ viewCount: 1 });
  });

  it('does not let owners like their own palette', async () => {
    repository.findById.mockResolvedValueOnce(record({ visibility: 'PUBLIC', userId: 'user-1' }));
    await expect(service.toggleLike('system-1', 'user-1')).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('toggles a like on someone else’s public palette', async () => {
    repository.findById.mockResolvedValueOnce(record({ visibility: 'PUBLIC', userId: 'other-user' }));
    social.countLikes.mockResolvedValueOnce(1);

    const result = await service.toggleLike('system-1', 'user-1');

    expect(social.createLike).toHaveBeenCalledWith('system-1', 'user-1');
    expect(result).toEqual({ liked: true, likeCount: 1 });
  });

  it('reports engagement without a self-follow', async () => {
    repository.findById.mockResolvedValueOnce(
      record({ visibility: 'PUBLIC', userId: 'other-user', viewCount: 12 }),
    );

    const result = await service.getEngagement('system-1', 'user-1');

    expect(result).toEqual({
      liked: false,
      likeCount: 0,
      following: false,
      followerCount: 0,
      viewCount: 12,
    });
  });
});
