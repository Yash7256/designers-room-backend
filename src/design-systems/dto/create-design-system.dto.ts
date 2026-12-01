import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import type { DesignSystemConfigV1 } from '../../color-engine/types.js';
import { DESIGN_SYSTEM_VISIBILITIES, type DesignSystemVisibility } from '../../color-engine/types.js';
import { IsDesignSystemConfig } from './design-system-config.validator.js';

export class CreateDesignSystemDto {
  @ApiProperty({ example: 'Sunset brand system' })
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name!: string;

  @ApiProperty({ type: Object, description: 'Design system config schema v1 (max 20 KB)' })
  @IsDesignSystemConfig()
  config!: DesignSystemConfigV1;

  @ApiPropertyOptional({ enum: DESIGN_SYSTEM_VISIBILITIES, default: 'PRIVATE' })
  @IsOptional()
  @IsIn(DESIGN_SYSTEM_VISIBILITIES)
  visibility?: DesignSystemVisibility;
}
