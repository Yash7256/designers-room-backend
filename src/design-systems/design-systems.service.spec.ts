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

  function persistenceService() {
    const stored = new Map<string, DesignSystemRecord>();
    const persistJson = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
    const roundTripRepository = {
      slugExists: vi.fn(async () => false),
      create: vi.fn(async (data: { userId: string; name: string; config: DesignSystemConfigV1; visibility: 'PRIVATE'; slug: string }) => {
        const saved = persistJson(record({ id: 'round-trip', userId: data.userId, name: data.name, config: data.config, visibility: data.visibility, slug: data.slug }));
        stored.set(saved.id, saved);
        return persistJson(saved);
      }),
      findOwned: vi.fn(async (id: string, userId: string) => {
        const saved = stored.get(id);
        return saved?.userId === userId ? persistJson(saved) : null;
      }),
      update: vi.fn(async (id: string, data: { config?: DesignSystemConfigV1; name?: string; visibility?: 'PRIVATE' | 'PUBLIC' | 'UNLISTED'; lastEditedBy?: string | null }) => {
        const existing = stored.get(id);
        if (!existing) throw new Error('Missing test system');
        const saved = persistJson({ ...existing, ...data, revision: existing.revision + 1 });
        stored.set(id, saved);
        return { record: persistJson(saved), latestVersionNo: 1 };
      }),
    };
    const roundTripService = new DesignSystemsService(
      roundTripRepository as unknown as DesignSystemsRepository,
      audit as unknown as AuditService,
      cache as unknown as SharedCacheService,
      social as unknown as SocialRepository,
    );
    return { repository: roundTripRepository, service: roundTripService };
  }

  function v2PersistenceConfig(harmonyMode: DesignSystemConfigV1['harmonyMode'], marker: string): DesignSystemConfigV1 {
    return {
      ...config,
      schemaVersion: 1,
      engineVersion: 2,
      harmonyMode,
      overrides: {
        'primary.base': '#123456',
        'primary.700': '#234567',
        'neutral.50': '#345678',
        'semantic.success.base': '#456789',
        'semantic.info.base': '#56789a',
      },
      extensions: {
        colorEngineVersion: 2,
        generationSeed: 17,
        unrelated: { marker, enabled: true, values: ['one', 2, false] },
        themeOverrides: {
          light: {
            'primary.base': '#123456',
            'primary.600': '#234567',
            'secondary.50': '#345678',
            'semantic.success.base': '#456789',
            'semantic.warning.base': '#56789a',
            'background.base': '#6789ab',
            'surface.base': '#789abc',
          },
          dark: {
            'primary.base': '#abcdef',
            'primary.950': '#bcdefa',
            'accent.400': '#cdefab',
            'semantic.error.base': '#defabc',
            'semantic.info.base': '#efabcd',
            'background.base': '#fabcde',
            'surface.base': '#abcdee',
          },
        },
      },
    };
  }

  it('round-trips complete V2 configs through create, retrieve, update, and JSON persistence for all harmony modes', async () => {
    const { repository: roundTripRepository, service: roundTripService } = persistenceService();
    const modes = ['analogous', 'complementary', 'triadic', 'split-complementary', 'tetradic', 'monochrome'] as const;

    for (const [index, harmonyMode] of modes.entries()) {
      const createdConfig = v2PersistenceConfig(harmonyMode, `created-${harmonyMode}`);
      const createdExpected = JSON.parse(JSON.stringify(createdConfig)) as DesignSystemConfigV1;
      await roundTripService.create('user-1', { name: `V2 ${harmonyMode}`, config: createdConfig }, context);
      const retrievedCreated = await roundTripService.getOwned('round-trip', 'user-1');
      expect(retrievedCreated.config, `created ${harmonyMode}`).toEqual(createdExpected);
      expect(retrievedCreated.config.engineVersion).toBe(2);
      expect(retrievedCreated.config.extensions?.['colorEngineVersion']).toBe(2);
      expect(retrievedCreated.config.extensions?.['generationSeed']).toBe(17);
      expect(retrievedCreated.config.harmonyMode).toBe(harmonyMode);

      const updatedConfig = v2PersistenceConfig(harmonyMode, `updated-${harmonyMode}`);
      updatedConfig.overrides['accent.500'] = index % 2 === 0 ? '#112233' : '#223344';
      const updatedExpected = JSON.parse(JSON.stringify(updatedConfig)) as DesignSystemConfigV1;
      await roundTripService.update('round-trip', 'user-1', { config: updatedConfig }, context);
      const retrievedUpdated = await roundTripService.getOwned('round-trip', 'user-1');
      expect(retrievedUpdated.config, `updated ${harmonyMode}`).toEqual(updatedExpected);
      expect(retrievedUpdated.config.engineVersion).toBe(2);
      expect(retrievedUpdated.config.extensions?.['colorEngineVersion']).toBe(2);
      expect(retrievedUpdated.config.extensions?.['generationSeed']).toBe(17);
      expect(retrievedUpdated.config.extensions?.['unrelated']).toEqual({ marker: `updated-${harmonyMode}`, enabled: true, values: ['one', 2, false] });
      expect(roundTripRepository.update).toHaveBeenCalledTimes(index + 1);
    }
  });

  it('keeps a V1 config without version metadata on V1 after JSON persistence', async () => {
    const { service: roundTripService } = persistenceService();
    const legacyConfig: DesignSystemConfigV1 = {
      ...config,
      extensions: { unrelated: { preserved: true } },
    };
    await roundTripService.create('user-1', { name: 'Legacy V1', config: legacyConfig }, context);
    const retrieved = await roundTripService.getOwned('round-trip', 'user-1');

    expect(retrieved.config).toEqual(JSON.parse(JSON.stringify(legacyConfig)));
    expect(retrieved.config).not.toHaveProperty('engineVersion');
    expect(retrieved.config.extensions).not.toHaveProperty('colorEngineVersion');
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
