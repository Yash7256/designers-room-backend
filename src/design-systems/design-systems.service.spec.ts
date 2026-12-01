import { BadRequestException, NotFoundException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuditService } from '../auth/audit.service.js';
import type { SharedCacheService } from '../common/cache/shared-cache.service.js';
import type { DesignSystemConfigV1 } from '../color-engine/types.js';
import { DesignSystemsService } from './design-systems.service.js';
import type { DesignSystemsRepository } from './design-systems.repository.js';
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
    update: vi.fn(async () => ({ record: record(), latestVersionNo: 2 })),
    remove: vi.fn(async () => undefined),
  };
  const audit = { log: vi.fn() };
  const cache = { del: vi.fn(async () => undefined) };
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

    expect(repository.update).toHaveBeenCalledWith('system-1', { config }, true);
    expect(cache.del).toHaveBeenCalledWith('design-system:share:short-slug');
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'DESIGN_SYSTEM_UPDATED', metadata: { id: 'system-1', versionNo: 2, snapshot: true } }),
    );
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
});
