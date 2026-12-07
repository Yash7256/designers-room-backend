import { ApiProperty } from '@nestjs/swagger';
import { Expose } from 'class-transformer';
import type { ApiVisibility, DesignSystemConfigV1 } from '../../color-engine/types.js';

export interface DesignSystemRecord {
  id: string;
  userId: string;
  name: string;
  config: unknown;
  visibility: string;
  slug: string;
  forkedFromId: string | null;
  createdAt: Date;
  updatedAt: Date;
  revision: number;
  lastEditedBy: string | null;
  latestVersionNo?: number;
  viewCount?: number;
  author?: { id: string; name: string };
}

export class DesignSystemDto {
  @ApiProperty()
  @Expose()
  id!: string;

  @ApiProperty()
  @Expose()
  name!: string;

  @ApiProperty({ type: Object })
  @Expose()
  config!: DesignSystemConfigV1;

  @ApiProperty({ enum: ['private', 'public', 'unlisted'] })
  @Expose()
  visibility!: ApiVisibility;

  @ApiProperty()
  @Expose()
  slug!: string;

  @ApiProperty({ nullable: true })
  @Expose()
  forkedFromId!: string | null;

  @ApiProperty()
  @Expose()
  latestVersionNo!: number;

  @ApiProperty({ description: 'Monotonic content revision used for optimistic concurrency.' })
  @Expose()
  revision!: number;

  @ApiProperty({ nullable: true, enum: ['web', 'mcp'] })
  @Expose()
  lastEditedBy!: string | null;

  @ApiProperty()
  @Expose()
  createdAt!: Date;

  @ApiProperty()
  @Expose()
  updatedAt!: Date;

  static from(record: DesignSystemRecord, latestVersionNo = record.latestVersionNo ?? 0): DesignSystemDto {
    const dto = new DesignSystemDto();
    dto.id = record.id;
    dto.name = record.name;
    dto.config = record.config as DesignSystemConfigV1;
    dto.visibility = record.visibility.toLowerCase() as ApiVisibility;
    dto.slug = record.slug;
    dto.forkedFromId = record.forkedFromId;
    dto.latestVersionNo = latestVersionNo;
    dto.revision = record.revision;
    dto.lastEditedBy = record.lastEditedBy;
    dto.createdAt = record.createdAt;
    dto.updatedAt = record.updatedAt;
    return dto;
  }
}

export interface DesignSystemMeta {
  id: string;
  name: string;
  slug: string;
  visibility: string;
  revision: number;
  lastEditedBy: string | null;
  updatedAt: Date;
}

export class DesignSystemMetaDto {
  @ApiProperty()
  @Expose()
  id!: string;

  @ApiProperty()
  @Expose()
  name!: string;

  @ApiProperty()
  @Expose()
  slug!: string;

  @ApiProperty({ enum: ['private', 'public', 'unlisted'] })
  @Expose()
  visibility!: ApiVisibility;

  @ApiProperty()
  @Expose()
  revision!: number;

  @ApiProperty({ nullable: true, enum: ['web', 'mcp'] })
  @Expose()
  lastEditedBy!: string | null;

  @ApiProperty()
  @Expose()
  updatedAt!: Date;

  static from(meta: DesignSystemMeta): DesignSystemMetaDto {
    const dto = new DesignSystemMetaDto();
    dto.id = meta.id;
    dto.name = meta.name;
    dto.slug = meta.slug;
    dto.visibility = meta.visibility.toLowerCase() as ApiVisibility;
    dto.revision = meta.revision;
    dto.lastEditedBy = meta.lastEditedBy;
    dto.updatedAt = meta.updatedAt;
    return dto;
  }
}

export class DesignSystemListDto {
  @ApiProperty({ type: [DesignSystemDto] })
  @Expose()
  items!: DesignSystemDto[];

  @ApiProperty({ nullable: true })
  @Expose()
  nextCursor!: string | null;

  static from(
    records: Array<{ record: DesignSystemRecord; latestVersionNo: number }>,
    nextCursor: string | null,
  ): DesignSystemListDto {
    const dto = new DesignSystemListDto();
    dto.items = records.map(({ record, latestVersionNo }) => DesignSystemDto.from(record, latestVersionNo));
    dto.nextCursor = nextCursor;
    return dto;
  }
}
