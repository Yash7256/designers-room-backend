import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { nanoid } from 'nanoid';
import { AuditService } from '../auth/audit.service.js';
import { parseConfig } from '../color-engine/config.js';
import type { DesignSystemConfigV1 } from '../color-engine/types.js';
import { SharedCacheService } from '../common/cache/shared-cache.service.js';
import { shareCacheKey } from './constants.js';
import { DesignSystemsRepository } from './design-systems.repository.js';
import type { CreateDesignSystemDto } from './dto/create-design-system.dto.js';
import type { DesignSystemRecord } from './dto/design-system.dto.js';
import { DesignSystemListDto as ListDto } from './dto/design-system.dto.js';
import type { ForkDesignSystemDto } from './dto/fork-design-system.dto.js';
import type { UpdateDesignSystemDto } from './dto/update-design-system.dto.js';

export interface RequestContext {
  ip?: string;
  userAgent?: string;
}

@Injectable()
export class DesignSystemsService {
  constructor(
    private readonly repository: DesignSystemsRepository,
    private readonly audit: AuditService,
    private readonly cache: SharedCacheService,
  ) {}

  private async uniqueSlug(): Promise<string> {
    for (let attempt = 0; attempt < 5; attempt++) {
      const slug = nanoid(12);
      if (!(await this.repository.slugExists(slug))) return slug;
    }
    throw new Error('Could not generate a unique design system slug');
  }

  private auditAction(
    action: string,
    userId: string,
    context: RequestContext,
    metadata: Record<string, unknown>,
  ): void {
    this.audit.log({
      action,
      userId,
      ip: context.ip,
      userAgent: context.userAgent,
      metadata,
    });
  }

  async create(
    userId: string,
    dto: CreateDesignSystemDto,
    context: RequestContext,
  ): Promise<DesignSystemRecord> {
    const record = await this.repository.create({
      userId,
      name: dto.name,
      config: parseConfig(dto.config),
      visibility: dto.visibility ?? 'PRIVATE',
      slug: await this.uniqueSlug(),
    });
    this.auditAction('DESIGN_SYSTEM_CREATED', userId, context, { id: record.id });
    return record;
  }

  async list(userId: string, limit: number, cursor?: string): Promise<ListDto> {
    const records = await this.repository.listByUser(userId, limit + 1, cursor);
    const page = records.slice(0, limit);
    const nextCursor = records.length > limit ? page.at(-1)?.record.id ?? null : null;
    return ListDto.from(page, nextCursor);
  }

  async getOwned(id: string, userId: string): Promise<DesignSystemRecord> {
    const record = await this.repository.findOwned(id, userId);
    if (!record) throw new NotFoundException('Design system not found');
    return record;
  }

  async getAny(id: string): Promise<DesignSystemRecord> {
    const record = await this.repository.findById(id);
    if (!record) throw new NotFoundException('Design system not found');
    return record;
  }

  async update(
    id: string,
    userId: string,
    dto: UpdateDesignSystemDto,
    context: RequestContext,
  ): Promise<{ record: DesignSystemRecord; latestVersionNo: number }> {
    const existing = await this.getOwned(id, userId);
    if (dto.name === undefined && dto.config === undefined && dto.visibility === undefined) {
      throw new BadRequestException('At least one field must be provided');
    }
    if (dto.snapshot === true && dto.config === undefined) {
      throw new BadRequestException('snapshot requires a config');
    }

    const result = await this.repository.update(
      id,
      {
        ...(dto.name !== undefined ? { name: dto.name } : {}),
        ...(dto.config !== undefined ? { config: parseConfig(dto.config) } : {}),
        ...(dto.visibility !== undefined ? { visibility: dto.visibility } : {}),
      },
      dto.snapshot === true,
    );

    await this.cache.del(shareCacheKey(existing.slug));
    this.auditAction('DESIGN_SYSTEM_UPDATED', userId, context, {
      id,
      versionNo: result.latestVersionNo,
      snapshot: dto.snapshot === true,
    });
    return result;
  }

  async remove(id: string, userId: string, context: RequestContext): Promise<void> {
    const existing = await this.getOwned(id, userId);
    await this.repository.remove(id);
    await this.cache.del(shareCacheKey(existing.slug));
    this.auditAction('DESIGN_SYSTEM_DELETED', userId, context, { id });
  }

  async fork(
    id: string,
    userId: string,
    dto: ForkDesignSystemDto,
    context: RequestContext,
  ): Promise<DesignSystemRecord> {
    const source = await this.repository.findById(id);
    const canFork =
      source !== null &&
      (source.visibility === 'PUBLIC' || source.visibility === 'UNLISTED' || source.userId === userId);
    if (!source || !canFork) throw new NotFoundException('Design system not found');

    const config = parseConfig(source.config) as DesignSystemConfigV1;
    const fallbackName = `${source.name} (fork)`.slice(0, 120);
    const record = await this.repository.create({
      userId,
      name: dto.name ?? fallbackName,
      config,
      visibility: 'PRIVATE',
      slug: await this.uniqueSlug(),
      forkedFromId: source.id,
    });

    this.auditAction('DESIGN_SYSTEM_FORKED', userId, context, {
      id: record.id,
      from: source.id,
    });
    return record;
  }

  async resolveForExport(id: string, userId: string): Promise<{ record: DesignSystemRecord; config: DesignSystemConfigV1 }> {
    const record = await this.getOwned(id, userId);
    return { record, config: parseConfig(record.config) };
  }
}
