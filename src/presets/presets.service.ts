import { Injectable } from '@nestjs/common';
import { SharedCacheService } from '../common/cache/shared-cache.service.js';
import { PRESETS_CACHE_KEY, PRESETS_CACHE_TTL_SECONDS } from '../design-systems/constants.js';
import { PresetDto } from './dto/preset.dto.js';
import { PresetsRepository } from './presets.repository.js';

@Injectable()
export class PresetsService {
  constructor(
    private readonly repository: PresetsRepository,
    private readonly cache: SharedCacheService,
  ) {}

  async list(): Promise<PresetDto[]> {
    const cached = await this.cache.get<PresetDto[]>(PRESETS_CACHE_KEY);
    if (cached) return cached;

    const presets = (await this.repository.findAll()).map((row) => PresetDto.from(row));
    await this.cache.set(PRESETS_CACHE_KEY, presets, PRESETS_CACHE_TTL_SECONDS);
    return presets;
  }
}
