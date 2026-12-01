import { Injectable, NotFoundException } from '@nestjs/common';
import { SharedCacheService } from '../common/cache/shared-cache.service.js';
import { SHARE_CACHE_TTL_SECONDS, shareCacheKey } from '../design-systems/constants.js';
import { DesignSystemsRepository } from '../design-systems/design-systems.repository.js';
import { PublicDesignSystemDto } from '../design-systems/dto/public-design-system.dto.js';

@Injectable()
export class ShareService {
  constructor(
    private readonly repository: DesignSystemsRepository,
    private readonly cache: SharedCacheService,
  ) {}

  async getBySlug(slug: string): Promise<PublicDesignSystemDto> {
    const cached = await this.cache.get<PublicDesignSystemDto>(shareCacheKey(slug));
    if (cached) return cached;

    const record = await this.repository.findPublicBySlug(slug);
    if (!record) throw new NotFoundException('Public design system not found');

    const dto = PublicDesignSystemDto.from(record);
    await this.cache.set(shareCacheKey(slug), dto, SHARE_CACHE_TTL_SECONDS);
    return dto;
  }
}
