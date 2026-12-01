import { ApiProperty } from '@nestjs/swagger';
import { Expose } from 'class-transformer';
import type { DesignSystemConfigV1 } from '../../color-engine/types.js';
import type { DesignSystemRecord } from './design-system.dto.js';

/** Public share payload: no owner email, user id, or private metadata. */
export class PublicDesignSystemDto {
  @ApiProperty()
  @Expose()
  id!: string;

  @ApiProperty()
  @Expose()
  name!: string;

  @ApiProperty({ type: Object })
  @Expose()
  config!: DesignSystemConfigV1;

  @ApiProperty()
  @Expose()
  slug!: string;

  @ApiProperty()
  @Expose()
  createdAt!: Date;

  @ApiProperty()
  @Expose()
  updatedAt!: Date;

  static from(record: DesignSystemRecord): PublicDesignSystemDto {
    const dto = new PublicDesignSystemDto();
    dto.id = record.id;
    dto.name = record.name;
    dto.config = record.config as DesignSystemConfigV1;
    dto.slug = record.slug;
    dto.createdAt = record.createdAt;
    dto.updatedAt = record.updatedAt;
    return dto;
  }
}
