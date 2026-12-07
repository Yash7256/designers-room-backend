import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import type { DesignSystemMeta, DesignSystemRecord } from './dto/design-system.dto.js';
import type { DesignSystemConfigV1, DesignSystemVisibility } from '../color-engine/types.js';

export interface CreateDesignSystemData {
  userId: string;
  name: string;
  config: DesignSystemConfigV1;
  visibility: DesignSystemVisibility;
  slug: string;
  forkedFromId?: string | null;
  lastEditedBy?: string | null;
}

export interface UpdateDesignSystemData {
  name?: string;
  config?: DesignSystemConfigV1;
  visibility?: DesignSystemVisibility;
  lastEditedBy?: string | null;
}

/** Thrown when a guarded write loses an optimistic-concurrency race. */
export class RevisionConflictError extends Error {
  constructor(readonly currentRevision: number | null) {
    super('Design system revision conflict');
    this.name = 'RevisionConflictError';
  }
}

export type ReviewStatus = 'DRAFT' | 'IN_REVIEW' | 'APPROVED' | 'CHANGES_REQUESTED';

export interface DesignSystemVersionRow {
  id: string;
  systemId: string;
  versionNo: number;
  name: string;
  reviewStatus: ReviewStatus;
  config: unknown;
  createdAt: Date;
}

export interface DesignSystemReviewCommentRow {
  id: string;
  body: string;
  createdAt: Date;
  author: { id: string; name: string };
}

interface DesignSystemRow extends DesignSystemRecord {
  versions?: Array<{ versionNo: number }>;
  user?: { id: string; name: string };
}

function toRecord(row: DesignSystemRow): DesignSystemRecord {
  return {
    id: row.id,
    userId: row.userId,
    name: row.name,
    config: row.config,
    visibility: row.visibility,
    slug: row.slug,
    forkedFromId: row.forkedFromId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    revision: row.revision ?? 1,
    lastEditedBy: row.lastEditedBy ?? null,
    viewCount: row.viewCount ?? 0,
    ...(row.versions?.[0] ? { latestVersionNo: row.versions[0].versionNo } : {}),
    ...(row.user ? { author: { id: row.user.id, name: row.user.name } } : {}),
  };
}

@Injectable()
export class DesignSystemsRepository {
  constructor(private readonly prisma: PrismaService) {}

  async create(data: CreateDesignSystemData): Promise<DesignSystemRecord> {
    return this.prisma.client.$transaction(async (tx) => {
      const row = await tx.designSystem.create({
        data: {
          userId: data.userId,
          name: data.name,
          config: data.config as never,
          visibility: data.visibility,
          slug: data.slug,
          forkedFromId: data.forkedFromId ?? null,
          lastEditedBy: data.lastEditedBy ?? 'web',
        },
      });
      await tx.designSystemVersion.create({
        data: { systemId: row.id, versionNo: 1, name: 'Version 1', config: data.config as never },
      });
      return toRecord(row as DesignSystemRow);
    });
  }

  async listByUser(
    userId: string,
    limit: number,
    cursor?: string,
  ): Promise<Array<{ record: DesignSystemRecord; latestVersionNo: number }>> {
    const rows = (await this.prisma.client.designSystem.findMany({
      where: { userId },
      orderBy: { updatedAt: 'desc' },
      take: limit,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      include: { versions: { take: 1, orderBy: { versionNo: 'desc' }, select: { versionNo: true } } },
    })) as DesignSystemRow[];

    return rows.map((row) => ({
      record: toRecord(row),
      latestVersionNo: row.versions?.[0]?.versionNo ?? 0,
    }));
  }

  async findOwned(id: string, userId: string): Promise<DesignSystemRecord | null> {
    const row = await this.prisma.client.designSystem.findFirst({
      where: { id, userId },
      include: { versions: { take: 1, orderBy: { versionNo: 'desc' }, select: { versionNo: true } } },
    });
    return row ? toRecord(row as DesignSystemRow) : null;
  }

  async findById(id: string): Promise<DesignSystemRecord | null> {
    const row = await this.prisma.client.designSystem.findUnique({ where: { id } });
    return row ? toRecord(row as DesignSystemRow) : null;
  }

  async findPublicBySlug(slug: string): Promise<DesignSystemRecord | null> {
    const row = await this.prisma.client.designSystem.findFirst({
      where: { slug, visibility: { in: ['PUBLIC', 'UNLISTED'] } },
      include: { user: { select: { id: true, name: true } } },
    });
    return row ? toRecord(row as DesignSystemRow) : null;
  }

  async incrementView(id: string): Promise<number> {
    const row = await this.prisma.client.designSystem.update({
      where: { id },
      data: { viewCount: { increment: 1 } },
      select: { viewCount: true },
    });
    return row.viewCount;
  }

  async slugExists(slug: string): Promise<boolean> {
    const count = await this.prisma.client.designSystem.count({ where: { slug } });
    return count > 0;
  }

  listVersions(systemId: string): Promise<DesignSystemVersionRow[]> {
    return this.prisma.client.designSystemVersion.findMany({
      where: { systemId },
      orderBy: { versionNo: 'desc' },
      select: { id: true, systemId: true, versionNo: true, name: true, reviewStatus: true, config: true, createdAt: true },
    }) as Promise<DesignSystemVersionRow[]>;
  }

  async createVersion(systemId: string, name: string): Promise<DesignSystemVersionRow> {
    return this.prisma.client.$transaction(async (tx) => {
      const system = await tx.designSystem.findUnique({ where: { id: systemId }, select: { config: true } });
      if (!system) throw new Error('Design system disappeared while creating a version');
      const latest = await tx.designSystemVersion.findFirst({
        where: { systemId }, orderBy: { versionNo: 'desc' }, select: { versionNo: true },
      });
      const row = await tx.designSystemVersion.create({
        data: { systemId, versionNo: (latest?.versionNo ?? 0) + 1, name, config: system.config as never },
        select: { id: true, systemId: true, versionNo: true, name: true, reviewStatus: true, config: true, createdAt: true },
      });
      return row as DesignSystemVersionRow;
    });
  }

  findVersion(systemId: string, versionNo: number): Promise<DesignSystemVersionRow | null> {
    return this.prisma.client.designSystemVersion.findUnique({
      where: { systemId_versionNo: { systemId, versionNo } },
      select: { id: true, systemId: true, versionNo: true, name: true, reviewStatus: true, config: true, createdAt: true },
    }) as Promise<DesignSystemVersionRow | null>;
  }

  updateVersionReviewStatus(systemId: string, versionNo: number, reviewStatus: ReviewStatus): Promise<DesignSystemVersionRow> {
    return this.prisma.client.designSystemVersion.update({
      where: { systemId_versionNo: { systemId, versionNo } },
      data: { reviewStatus },
      select: { id: true, systemId: true, versionNo: true, name: true, reviewStatus: true, config: true, createdAt: true },
    }) as Promise<DesignSystemVersionRow>;
  }

  listReviewComments(versionId: string): Promise<DesignSystemReviewCommentRow[]> {
    return this.prisma.client.designSystemComment.findMany({
      where: { versionId },
      orderBy: { createdAt: 'asc' },
      select: { id: true, body: true, createdAt: true, author: { select: { id: true, name: true } } },
    }) as Promise<DesignSystemReviewCommentRow[]>;
  }

  createReviewComment(versionId: string, authorId: string, body: string): Promise<DesignSystemReviewCommentRow> {
    return this.prisma.client.designSystemComment.create({
      data: { versionId, authorId, body },
      select: { id: true, body: true, createdAt: true, author: { select: { id: true, name: true } } },
    }) as Promise<DesignSystemReviewCommentRow>;
  }

  async findMetaOwned(id: string, userId: string): Promise<DesignSystemMeta | null> {
    return this.prisma.client.designSystem.findFirst({
      where: { id, userId },
      select: {
        id: true,
        name: true,
        slug: true,
        visibility: true,
        revision: true,
        lastEditedBy: true,
        updatedAt: true,
      },
    }) as Promise<DesignSystemMeta | null>;
  }

  async update(
    id: string,
    data: UpdateDesignSystemData,
    snapshot: boolean,
    expectedRevision?: number,
  ): Promise<{ record: DesignSystemRecord; latestVersionNo: number }> {
    return this.prisma.client.$transaction(async (tx) => {
      const existingVersion = await tx.designSystemVersion.findFirst({
        where: { systemId: id },
        orderBy: { versionNo: 'desc' },
        select: { versionNo: true },
      });
      const versionNo = (existingVersion?.versionNo ?? 0) + (snapshot ? 1 : 0);

      // The revision predicate makes the read-check-write atomic: a concurrent
      // writer that already bumped the row wins, and this call reports 409
      // instead of silently replacing the other client's work.
      const updated = await tx.designSystem.updateMany({
        where: { id, ...(expectedRevision !== undefined ? { revision: expectedRevision } : {}) },
        data: {
          ...(data.name !== undefined ? { name: data.name } : {}),
          ...(data.config !== undefined ? { config: data.config as never } : {}),
          ...(data.visibility !== undefined ? { visibility: data.visibility } : {}),
          revision: { increment: 1 },
          lastEditedBy: data.lastEditedBy ?? 'web',
        },
      });

      if (updated.count === 0) {
        const current = await tx.designSystem.findUnique({
          where: { id },
          select: { revision: true },
        });
        throw new RevisionConflictError(current?.revision ?? null);
      }

      const row = await tx.designSystem.findUniqueOrThrow({ where: { id } });

      if (snapshot && data.config) {
        await tx.designSystemVersion.create({
          data: { systemId: id, versionNo, config: data.config as never },
        });
      }

      return {
        record: toRecord(row as DesignSystemRow),
        latestVersionNo: snapshot && data.config ? versionNo : existingVersion?.versionNo ?? 0,
      };
    });
  }

  async remove(id: string): Promise<void> {
    await this.prisma.client.designSystem.delete({ where: { id } });
  }

  async countExportsSince(userId: string, since: Date): Promise<number> {
    return this.prisma.client.exportLog.count({
      where: { userId, createdAt: { gte: since } },
    });
  }

  async recordExport(userId: string, systemId: string, format: string): Promise<void> {
    await this.prisma.client.exportLog.create({
      data: { userId, systemId, format },
    });
  }
}
