import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsIn, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import type { DesignSystemConfigV1 } from '../../color-engine/types.js';
import { DESIGN_SYSTEM_VISIBILITIES, type DesignSystemVisibility } from '../../color-engine/types.js';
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

  @ApiPropertyOptional({ enum: DESIGN_SYSTEM_VISIBILITIES })
  @IsOptional()
  @IsIn(DESIGN_SYSTEM_VISIBILITIES)
  visibility?: DesignSystemVisibility;

  @ApiPropertyOptional({
    default: false,
    description: 'Write an immutable version snapshot for this explicit save',
  })
  @IsOptional()
  @IsBoolean()
  snapshot?: boolean;
}
