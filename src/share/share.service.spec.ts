import { NotFoundException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SharedCacheService } from '../common/cache/shared-cache.service.js';
import type { DesignSystemsRepository } from '../design-systems/design-systems.repository.js';
import type { DesignSystemRecord } from '../design-systems/dto/design-system.dto.js';
import { ShareService } from './share.service.js';

function record(): DesignSystemRecord {
  return {
    id: 'system-1',
    userId: 'user-1',
    name: 'Public system',
    config: {},
    visibility: 'PUBLIC',
    slug: 'public-slug',
    forkedFromId: null,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    revision: 1,
    lastEditedBy: 'web',
  };
}

describe('ShareService', () => {
  const repository = { findPublicBySlug: vi.fn(async () => record()) };
  const cache = {
    get: vi.fn(async () => undefined),
    set: vi.fn(async () => undefined),
  };
  let service: ShareService;

  beforeEach(() => {
    vi.clearAllMocks();
    repository.findPublicBySlug.mockResolvedValue(record());
    cache.get.mockResolvedValue(undefined);
    service = new ShareService(
      repository as unknown as DesignSystemsRepository,
      cache as unknown as SharedCacheService,
    );
  });

  it('returns a cached public view without a database lookup', async () => {
    const cached = { id: 'system-1', name: 'Cached', config: {}, slug: 'public-slug' };
    cache.get.mockResolvedValueOnce(cached);

    const result = await service.getBySlug('public-slug');
    expect(result).toEqual(cached);
    expect(repository.findPublicBySlug).not.toHaveBeenCalled();
  });

  it('caches a database-backed public view', async () => {
    const result = await service.getBySlug('public-slug');

    expect(result.name).toBe('Public system');
    expect(cache.set).toHaveBeenCalledWith('design-system:share:public-slug', expect.any(Object), 60);
  });

  it('throws 404 for unknown or private slugs', async () => {
    repository.findPublicBySlug.mockResolvedValueOnce(null);
    await expect(service.getBySlug('missing')).rejects.toBeInstanceOf(NotFoundException);
  });
});
