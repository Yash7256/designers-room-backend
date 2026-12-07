import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, MaxLength, Min, MinLength } from 'class-validator';
import type { DesignSystemConfigV1 } from '../../color-engine/types.js';
import { API_VISIBILITIES, DESIGN_SYSTEM_VISIBILITIES, type DesignSystemVisibility } from '../../color-engine/types.js';
import { IsDesignSystemConfig } from './design-system-config.validator.js';

export class UpdateDesignSystemDto {
  @ApiPropertyOptional({ example: 'Renamed system' })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name?: string;

  @ApiPropertyOptional({ type: Object, description: 'Complete config schema v1 payload' })
  @IsOptional()
  @IsDesignSystemConfig()
  config?: DesignSystemConfigV1;

  @ApiPropertyOptional({ enum: API_VISIBILITIES })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.toUpperCase() : value))
  @IsIn(DESIGN_SYSTEM_VISIBILITIES)
  visibility?: DesignSystemVisibility;

  @ApiPropertyOptional({
    default: false,
    description: 'Write an immutable version snapshot for this explicit save',
  })
  @IsOptional()
  @IsBoolean()
  snapshot?: boolean;

  @ApiPropertyOptional({
    minimum: 1,
    description:
      'Revision the caller last read. When it no longer matches, the write is rejected with 409 and the current palette.',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  expectedRevision?: number;
}
