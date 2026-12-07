import { ApiProperty } from '@nestjs/swagger';
import { IsString, MaxLength, MinLength } from 'class-validator';

export class CreateVersionDto {
  @ApiProperty({ example: 'Homepage approved' })
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  name!: string;
}
