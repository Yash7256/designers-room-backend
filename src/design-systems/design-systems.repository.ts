import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import type { DesignSystemRecord } from './dto/design-system.dto.js';
import type { DesignSystemConfigV1, DesignSystemVisibility } from '../color-engine/types.js';

export interface CreateDesignSystemData {
  userId: string;
  name: string;
  config: DesignSystemConfigV1;
  visibility: DesignSystemVisibility;
  slug: string;
  forkedFromId?: string | null;
}

export interface UpdateDesignSystemData {
  name?: string;
  config?: DesignSystemConfigV1;
  visibility?: DesignSystemVisibility;
}

interface DesignSystemRow extends DesignSystemRecord {
  versions?: Array<{ versionNo: number }>;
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
    ...(row.versions?.[0] ? { latestVersionNo: row.versions[0].versionNo } : {}),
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
        },
      });
      await tx.designSystemVersion.create({
        data: { systemId: row.id, versionNo: 1, config: data.config as never },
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
    });
    return row ? toRecord(row as DesignSystemRow) : null;
  }

  async slugExists(slug: string): Promise<boolean> {
    const count = await this.prisma.client.designSystem.count({ where: { slug } });
    return count > 0;
  }

  async update(
    id: string,
    data: UpdateDesignSystemData,
    snapshot: boolean,
  ): Promise<{ record: DesignSystemRecord; latestVersionNo: number }> {
    return this.prisma.client.$transaction(async (tx) => {
      const existingVersion = await tx.designSystemVersion.findFirst({
        where: { systemId: id },
        orderBy: { versionNo: 'desc' },
        select: { versionNo: true },
      });
      const versionNo = (existingVersion?.versionNo ?? 0) + (snapshot ? 1 : 0);

      const row = await tx.designSystem.update({
        where: { id },
        data: {
          ...(data.name !== undefined ? { name: data.name } : {}),
          ...(data.config !== undefined ? { config: data.config as never } : {}),
          ...(data.visibility !== undefined ? { visibility: data.visibility } : {}),
          ...(snapshot && data.config
            ? {
                versions: {
                  create: { versionNo, config: data.config as never },
                },
              }
            : {}),
        },
      });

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
