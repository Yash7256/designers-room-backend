import { ApiProperty } from '@nestjs/swagger';
import { Expose } from 'class-transformer';
import type { DesignSystemConfigV1 } from '../../color-engine/types.js';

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
  latestVersionNo?: number;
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

  @ApiProperty({ enum: ['PRIVATE', 'PUBLIC'] })
  @Expose()
  visibility!: string;

  @ApiProperty()
  @Expose()
  slug!: string;

  @ApiProperty({ nullable: true })
  @Expose()
  forkedFromId!: string | null;

  @ApiProperty()
  @Expose()
  latestVersionNo!: number;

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
    dto.visibility = record.visibility;
    dto.slug = record.slug;
    dto.forkedFromId = record.forkedFromId;
    dto.latestVersionNo = latestVersionNo;
    dto.createdAt = record.createdAt;
    dto.updatedAt = record.updatedAt;
    return dto;
  }
}

export class DesignSystemListDto {
  @ApiProperty({ type: [DesignSystemDto] })
  @Expose()
  items!: DesignSystemDto[];

  static from(records: Array<{ record: DesignSystemRecord; latestVersionNo: number }>): DesignSystemListDto {
    const dto = new DesignSystemListDto();
    dto.items = records.map(({ record, latestVersionNo }) => DesignSystemDto.from(record, latestVersionNo));
    return dto;
  }
}
