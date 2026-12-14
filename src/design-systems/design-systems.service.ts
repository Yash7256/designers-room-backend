import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { nanoid } from 'nanoid';
import { AuditService } from '../auth/audit.service.js';
import { parseConfigShared } from '../color-engine/engine-bridge.js';
import type { DesignSystemConfigV1 } from '../color-engine/types.js';
import { SharedCacheService } from '../common/cache/shared-cache.service.js';
import { SocialRepository } from '../social/social.repository.js';
import { shareCacheKey } from './constants.js';
import { DesignSystemsRepository, RevisionConflictError } from './design-systems.repository.js';
import type { CreateDesignSystemDto } from './dto/create-design-system.dto.js';
import type { CreateReviewCommentDto } from './dto/create-review-comment.dto.js';
import type { CreateVersionDto } from './dto/create-version.dto.js';
import { DesignSystemDto } from './dto/design-system.dto.js';
import type { DesignSystemMeta, DesignSystemRecord } from './dto/design-system.dto.js';
import { DesignSystemListDto as ListDto } from './dto/design-system.dto.js';
import { DesignSystemMetaDto } from './dto/design-system.dto.js';
import type { ForkDesignSystemDto } from './dto/fork-design-system.dto.js';
import type { UpdateVersionReviewDto } from './dto/update-version-review.dto.js';
import type { UpdateDesignSystemDto } from './dto/update-design-system.dto.js';

export interface RequestContext {
  ip?: string;
  userAgent?: string;
}

/** Which client performed a content write; surfaced by live sync. */
export type DesignSystemEditSource = 'web' | 'mcp';

@Injectable()
export class DesignSystemsService {
  constructor(
    private readonly repository: DesignSystemsRepository,
    private readonly audit: AuditService,
    private readonly cache: SharedCacheService,
    private readonly social: SocialRepository,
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
    source: DesignSystemEditSource = 'web',
  ): Promise<DesignSystemRecord> {
    const record = await this.repository.create({
      userId,
      name: dto.name,
      config: parseConfigShared(dto.config),
      visibility: dto.visibility ?? 'PRIVATE',
      slug: await this.uniqueSlug(),
      lastEditedBy: source,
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

  /** Cheap change signal for open editors. Contains no palette config. */
  async getMeta(id: string, userId: string): Promise<DesignSystemMetaDto> {
    const meta: DesignSystemMeta | null = await this.repository.findMetaOwned(id, userId);
    if (!meta) throw new NotFoundException('Design system not found');
    return DesignSystemMetaDto.from(meta);
  }

  private async ensureCanReview(id: string, userId: string): Promise<DesignSystemRecord> {
    const record = await this.repository.findById(id);
    const shared = record?.visibility === 'PUBLIC' || record?.visibility === 'UNLISTED';
    if (!record || (!shared && record.userId !== userId)) throw new NotFoundException('Design system not found');
    return record;
  }

  async listVersions(id: string, userId: string) {
    await this.ensureCanReview(id, userId);
    return this.repository.listVersions(id);
  }

  async createVersion(id: string, userId: string, dto: CreateVersionDto, context: RequestContext) {
    await this.getOwned(id, userId);
    const version = await this.repository.createVersion(id, dto.name.trim());
    this.auditAction('DESIGN_SYSTEM_VERSION_CREATED', userId, context, { id, versionNo: version.versionNo });
    return version;
  }

  async updateVersionReviewStatus(
    id: string,
    versionNo: number,
    userId: string,
    dto: UpdateVersionReviewDto,
    context: RequestContext,
  ) {
    await this.getOwned(id, userId);
    const version = await this.repository.findVersion(id, versionNo);
    if (!version) throw new NotFoundException('Palette version not found');
    const updated = await this.repository.updateVersionReviewStatus(id, versionNo, dto.status);
    this.auditAction('DESIGN_SYSTEM_VERSION_REVIEW_UPDATED', userId, context, { id, versionNo, status: dto.status });
    return updated;
  }

  async listReviewComments(id: string, versionNo: number, userId: string) {
    await this.ensureCanReview(id, userId);
    const version = await this.repository.findVersion(id, versionNo);
    if (!version) throw new NotFoundException('Palette version not found');
    return this.repository.listReviewComments(version.id);
  }

  async addReviewComment(
    id: string,
    versionNo: number,
    userId: string,
    dto: CreateReviewCommentDto,
    context: RequestContext,
  ) {
    await this.ensureCanReview(id, userId);
    const version = await this.repository.findVersion(id, versionNo);
    if (!version) throw new NotFoundException('Palette version not found');
    const comment = await this.repository.createReviewComment(version.id, userId, dto.body.trim());
    this.auditAction('DESIGN_SYSTEM_REVIEW_COMMENT_CREATED', userId, context, { id, versionNo });
    return comment;
  }

  async update(
    id: string,
    userId: string,
    dto: UpdateDesignSystemDto,
    context: RequestContext,
    source: DesignSystemEditSource = 'web',
  ): Promise<{ record: DesignSystemRecord; latestVersionNo: number }> {
    const existing = await this.getOwned(id, userId);
    if (dto.name === undefined && dto.config === undefined && dto.visibility === undefined) {
      throw new BadRequestException('At least one field must be provided');
    }
    if (dto.snapshot === true && dto.config === undefined) {
      throw new BadRequestException('snapshot requires a config');
    }

    let result: { record: DesignSystemRecord; latestVersionNo: number };
    try {
      result = await this.repository.update(
        id,
        {
          ...(dto.name !== undefined ? { name: dto.name } : {}),
          ...(dto.config !== undefined ? { config: parseConfigShared(dto.config) } : {}),
          ...(dto.visibility !== undefined ? { visibility: dto.visibility } : {}),
          lastEditedBy: source,
        },
        dto.snapshot === true,
        dto.expectedRevision,
      );
    } catch (error) {
      if (error instanceof RevisionConflictError) {
        // Return the current palette in the 409 body so a client can reconcile
        // without a second round trip.
        const current = await this.repository.findOwned(id, userId);
        throw new ConflictException({
          statusCode: 409,
          error: 'Conflict',
          message: 'This palette changed in another session. Reload the latest version before saving.',
          currentRevision: current?.revision ?? error.currentRevision,
          current: current ? DesignSystemDto.from(current) : null,
        });
      }
      throw error;
    }

    await this.cache.del(shareCacheKey(existing.slug));
    this.auditAction('DESIGN_SYSTEM_UPDATED', userId, context, {
      id,
      versionNo: result.latestVersionNo,
      snapshot: dto.snapshot === true,
      revision: result.record.revision,
      source,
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

    const config = parseConfigShared(source.config) as DesignSystemConfigV1;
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
    return { record, config: parseConfigShared(record.config) };
  }

  /** Count an open of a shared public page. Anonymous visitors are allowed. */
  async recordView(id: string): Promise<{ viewCount: number }> {
    const record = await this.repository.findById(id);
    const isShared = record?.visibility === 'PUBLIC' || record?.visibility === 'UNLISTED';
    if (!record || !isShared) throw new NotFoundException('Design system not found');
    return { viewCount: await this.repository.incrementView(id) };
  }

  async toggleLike(
    id: string,
    userId: string,
  ): Promise<{ liked: boolean; likeCount: number }> {
    const record = await this.repository.findById(id);
    const canAccess =
      record !== null &&
      (record.visibility === 'PUBLIC' || record.visibility === 'UNLISTED' || record.userId === userId);
    if (!record || !canAccess) throw new NotFoundException('Design system not found');
    if (record.userId === userId) {
      throw new BadRequestException('You cannot like your own palette');
    }

    const existing = await this.social.findLike(id, userId);
    if (existing) await this.social.deleteLike(id, userId);
    else await this.social.createLike(id, userId);

    return { liked: existing === null, likeCount: await this.social.countLikes(id) };
  }

  async getEngagement(
    id: string,
    userId: string,
  ): Promise<{
    liked: boolean;
    likeCount: number;
    following: boolean;
    followerCount: number;
    viewCount: number;
  }> {
    const record = await this.repository.findById(id);
    const canAccess =
      record !== null &&
      (record.visibility === 'PUBLIC' || record.visibility === 'UNLISTED' || record.userId === userId);
    if (!record || !canAccess) throw new NotFoundException('Design system not found');

    const ownDesign = record.userId === userId;
    const [like, likeCount, follow, followerCount] = await Promise.all([
      ownDesign ? Promise.resolve(null) : this.social.findLike(id, userId),
      this.social.countLikes(id),
      ownDesign ? Promise.resolve(null) : this.social.findFollow(userId, record.userId),
      this.social.countFollowers(record.userId),
    ]);

    return {
      liked: like !== null,
      likeCount,
      following: follow !== null,
      followerCount,
      viewCount: record.viewCount ?? 0,
    };
  }
}
