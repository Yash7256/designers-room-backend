import { Controller, Get, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { DashboardService } from './dashboard.service.js';

type AuthedRequest = Request & { user: { userId: string } };

@ApiTags('dashboard')
@ApiBearerAuth()
@Controller('users/me')
export class DashboardController {
  constructor(private readonly service: DashboardService) {}

  @Get('stats')
  getStats(@Req() request: AuthedRequest) {
    return this.service.getStats(request.user.userId);
  }
}
