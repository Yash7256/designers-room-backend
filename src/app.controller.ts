import { Controller, Get, Header } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Public } from './auth/decorators/public.decorator.js';
import { LANDING_PAGE_HTML, LANDING_PAGE_ROBOTS_HEADER } from './common/http/landing-page.js';

@ApiTags('meta')
@Controller()
export class AppController {
  /** Static service descriptor — lets the deployment URL be opened directly. */
  @Get()
  @Public()
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('X-Robots-Tag', LANDING_PAGE_ROBOTS_HEADER)
  root(): string {
    return LANDING_PAGE_HTML;
  }
}
