import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ConfigService } from '@nestjs/config';
import type { PrismaService } from '../database/prisma.service.js';
import { CleanupService } from './cleanup.service.js';

function setup(retentionDays?: number) {
  const refreshToken = { deleteMany: vi.fn().mockResolvedValue({ count: 2 }) };
  const auditLog = { deleteMany: vi.fn().mockResolvedValue({ count: 3 }) };
  const prisma = { client: { refreshToken, auditLog } } as unknown as PrismaService;
  const config = {
    get: vi.fn().mockReturnValue(retentionDays),
  } as unknown as ConfigService;
  return { service: new CleanupService(prisma, config), refreshToken, auditLog };
}

describe('CleanupService', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('deletes audit logs older than the 365-day default retention', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-29T00:00:00.000Z'));
    const { service, refreshToken, auditLog } = setup();

    const result = await service.run();

    expect(result).toEqual({ refreshTokens: 2, auditLogs: 3 });
    expect(auditLog.deleteMany).toHaveBeenCalledWith({
      where: { createdAt: { lt: new Date('2025-11-29T00:00:00.000Z') } },
    });
    expect(refreshToken.deleteMany).toHaveBeenCalledWith({
      where: { expiresAt: { lt: new Date('2026-11-29T00:00:00.000Z') } },
    });
  });

  it('honors an explicit retention override', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-29T00:00:00.000Z'));
    const { service, auditLog } = setup(30);

    await service.run();

    expect(auditLog.deleteMany).toHaveBeenCalledWith({
      where: { createdAt: { lt: new Date('2026-10-30T00:00:00.000Z') } },
    });
  });
});
