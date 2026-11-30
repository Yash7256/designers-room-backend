import { ForbiddenException, type ExecutionContext } from '@nestjs/common';
import type { Reflector } from '@nestjs/core';
import { describe, expect, it, vi } from 'vitest';
import type { AuditService } from '../audit.service.js';
import type { UserRole } from '../decorators/roles.decorator.js';
import { RolesGuard } from './roles.guard.js';

function context(roles: UserRole[] | undefined, user?: { userId: string; role: UserRole }): ExecutionContext {
  const request = {
    method: 'POST',
    originalUrl: '/users/me',
    url: '/users/me',
    ip: '203.0.113.10',
    user,
    get: vi.fn((header: string) => (header === 'user-agent' ? 'vitest' : undefined)),
  };
  return {
    getHandler: vi.fn(),
    getClass: vi.fn(),
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
}

function setup(roles: UserRole[] | undefined, user?: { userId: string; role: UserRole }) {
  const reflector = {
    getAllAndOverride: vi.fn().mockReturnValue(roles),
  } as unknown as Reflector;
  const audit = { logCritical: vi.fn().mockResolvedValue(undefined) };
  const guard = new RolesGuard(reflector, audit as unknown as AuditService);
  return { guard, audit, ctx: context(roles, user) };
}

describe('RolesGuard', () => {
  it('allows routes without a role requirement without auditing', async () => {
    const { guard, audit, ctx } = setup(undefined);

    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    expect(audit.logCritical).not.toHaveBeenCalled();
  });

  it('allows an admin and audits access to the admin route', async () => {
    const { guard, audit, ctx } = setup(['ADMIN'], { userId: 'admin-1', role: 'ADMIN' });

    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    expect(audit.logCritical).toHaveBeenCalledWith({
      action: 'ADMIN_ACCESS_GRANTED',
      userId: 'admin-1',
      ip: '203.0.113.10',
      userAgent: 'vitest',
      metadata: { method: 'POST', path: '/users/me', roles: ['ADMIN'] },
    });
  });

  it('rejects and audits a non-admin attempting an admin route', async () => {
    const { guard, audit, ctx } = setup(['ADMIN'], { userId: 'user-1', role: 'USER' });

    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(ForbiddenException);
    expect(audit.logCritical).toHaveBeenCalledWith(expect.objectContaining({
      action: 'ADMIN_ACCESS_DENIED',
      userId: 'user-1',
    }));
  });

  it('rejects and audits a missing user on an admin route', async () => {
    const { guard, audit, ctx } = setup(['ADMIN']);

    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(ForbiddenException);
    expect(audit.logCritical).toHaveBeenCalledWith(expect.objectContaining({
      action: 'ADMIN_ACCESS_DENIED',
      userId: undefined,
    }));
  });
});
