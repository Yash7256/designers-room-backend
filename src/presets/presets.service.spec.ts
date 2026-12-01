import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SharedCacheService } from '../common/cache/shared-cache.service.js';
import type { PresetRecord } from './dto/preset.dto.js';
import { PresetsService } from './presets.service.js';
import type { PresetsRepository } from './presets.repository.js';

const rows: PresetRecord[] = [
  {
    id: 'preset-1',
    name: 'Sunset',
    config: {},
    tags: ['warm'],
    createdAt: new Date('2026-01-01T00:00:00Z'),
  },
];

describe('PresetsService', () => {
  const repository = { findAll: vi.fn(async () => rows) };
  const cache = {
    get: vi.fn(async () => undefined),
    set: vi.fn(async () => undefined),
  };
  let service: PresetsService;

  beforeEach(() => {
    vi.clearAllMocks();
    cache.get.mockResolvedValue(undefined);
    repository.findAll.mockResolvedValue(rows);
    service = new PresetsService(
      repository as unknown as PresetsRepository,
      cache as unknown as SharedCacheService,
    );
  });

  it('caches the curated preset list', async () => {
    const result = await service.list();
    expect(result).toHaveLength(1);
    expect(result[0]?.name).toBe('Sunset');
    expect(cache.set).toHaveBeenCalledWith('design-system:presets', expect.any(Array), 300);
  });

  it('uses the cached list when available', async () => {
    const cached = [{ id: 'cached', name: 'Cached', config: {}, tags: [], createdAt: new Date() }];
    cache.get.mockResolvedValueOnce(cached);

    expect(await service.list()).toEqual(cached);
    expect(repository.findAll).not.toHaveBeenCalled();
  });
});
