import { Controller, Get, Header } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Public } from '../auth/decorators/public.decorator.js';
import { PUBLIC_SHORT_CACHE } from '../common/http/cache-control.js';
import { PresetDto } from './dto/preset.dto.js';
import { PresetsService } from './presets.service.js';

@ApiTags('presets')
@Controller('presets')
export class PresetsController {
  constructor(private readonly service: PresetsService) {}

  @Get()
  @Public()
  @Header('Cache-Control', PUBLIC_SHORT_CACHE)
  list(): Promise<PresetDto[]> {
    return this.service.list();
  }
}
