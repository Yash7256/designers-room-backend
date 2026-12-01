import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional } from 'class-validator';
import { EXPORT_REQUEST_FORMATS, type ExportRequestFormat } from '../../color-engine/types.js';

export class ExportQueryDto {
  @ApiProperty({ enum: EXPORT_REQUEST_FORMATS })
  @IsIn(EXPORT_REQUEST_FORMATS)
  format!: ExportRequestFormat;

  @ApiPropertyOptional({ description: 'Set to 1 to return a text attachment instead of JSON' })
  @IsOptional()
  @IsIn(['1', 'true'])
  download?: string;
}
