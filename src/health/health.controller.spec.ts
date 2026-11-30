import { describe, expect, it, vi } from 'vitest';
import type { HealthCheckService, PrismaHealthIndicator } from '@nestjs/terminus';
import type { PrismaService } from '../database/prisma.service.js';
import { HealthController } from './health.controller.js';

describe('HealthController', () => {
  function createController() {
    const health = {
      check: vi.fn(async (checks: (() => Promise<unknown>)[]) => {
        for (const check of checks) await check();
        return { status: 'ok' };
      }),
    };
    const prismaHealth = {
      pingCheck: vi.fn().mockResolvedValue({ database: { status: 'up' } }),
    };
    const prisma = { client: { marker: 'prisma-client' } };
    const controller = new HealthController(
      health as unknown as HealthCheckService,
      prismaHealth as unknown as PrismaHealthIndicator,
      prisma as unknown as PrismaService,
    );
    return { controller, health, prismaHealth };
  }

  it('returns liveness without touching the database or health checks', () => {
    const { controller, health, prismaHealth } = createController();

    expect(controller.live()).toEqual({ status: 'ok' });
    expect(health.check).not.toHaveBeenCalled();
    expect(prismaHealth.pingCheck).not.toHaveBeenCalled();
  });

  it('checks the database for readiness', async () => {
    const { controller, health, prismaHealth } = createController();

    await expect(controller.ready()).resolves.toEqual({ status: 'ok' });
    expect(health.check).toHaveBeenCalledOnce();
    expect(prismaHealth.pingCheck).toHaveBeenCalledOnce();
    expect(prismaHealth.pingCheck).toHaveBeenCalledWith('database', { marker: 'prisma-client' }, { timeout: 5000 });
  });
});
