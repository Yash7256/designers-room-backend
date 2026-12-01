import { ApiProperty } from '@nestjs/swagger';
import { Expose } from 'class-transformer';
import type { DesignSystemConfigV1 } from '../../color-engine/types.js';

export interface PresetRecord {
  id: string;
  name: string;
  config: unknown;
  tags: string[];
  createdAt: Date;
}

export class PresetDto {
  @ApiProperty()
  @Expose()
  id!: string;

  @ApiProperty()
  @Expose()
  name!: string;

  @ApiProperty({ type: Object })
  @Expose()
  config!: DesignSystemConfigV1;

  @ApiProperty({ type: [String] })
  @Expose()
  tags!: string[];

  @ApiProperty()
  @Expose()
  createdAt!: Date;

  static from(record: PresetRecord): PresetDto {
    const dto = new PresetDto();
    dto.id = record.id;
    dto.name = record.name;
    dto.config = record.config as DesignSystemConfigV1;
    dto.tags = record.tags;
    dto.createdAt = record.createdAt;
    return dto;
  }
}
