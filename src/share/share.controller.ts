import { Controller, Get, Header, Param } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Public } from '../auth/decorators/public.decorator.js';
import { PUBLIC_SHORT_CACHE } from '../common/http/cache-control.js';
import { PublicDesignSystemDto } from '../design-systems/dto/public-design-system.dto.js';
import { ShareService } from './share.service.js';

@ApiTags('share')
@Controller('s')
export class ShareController {
  constructor(private readonly service: ShareService) {}

  @Get(':slug')
  @Public()
  @Header('Cache-Control', PUBLIC_SHORT_CACHE)
  get(@Param('slug') slug: string): Promise<PublicDesignSystemDto> {
    return this.service.getBySlug(slug);
  }
}
