import { Controller, Get } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { ApiTags } from '@nestjs/swagger';
import {
  HealthCheck,
  HealthCheckService,
  PrismaHealthIndicator,
} from '@nestjs/terminus';
import { PrismaService } from '../database/prisma.service.js';
import { Public } from '../auth/decorators/public.decorator.js';

@ApiTags('health')
@Controller('health')
export class HealthController {
  constructor(
    private readonly health: HealthCheckService,
    private readonly prismaHealth: PrismaHealthIndicator,
    private readonly prisma: PrismaService,
  ) {}

  /** Liveness — always returns 200 if the process is up. */
  @Get()
  @Public()
  status() {
    return { status: 'ok' };
  }

  /** Pure liveness: no database and no rate-limit storage call. */
  @Get('live')
  @Public()
  @SkipThrottle()
  live() {
    return { status: 'ok' };
  }

  /** Readiness — checks database connectivity. */
  @Get('ready')
  @Public()
  @HealthCheck()
  ready() {
    return this.health.check([
      () =>
        this.prismaHealth.pingCheck('database', this.prisma.client as never, {
          timeout: 5000,
        }),
    ]);
  }
}
