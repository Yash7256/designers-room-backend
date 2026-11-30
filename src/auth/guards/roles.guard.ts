import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { AuditService } from '../audit.service.js';
import { ROLES_KEY, UserRole } from '../decorators/roles.decorator.js';

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly audit: AuditService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const roles = this.reflector.getAllAndOverride<UserRole[]>(ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!roles?.length) return true;

    const req = context.switchToHttp().getRequest<Request & { user?: { userId?: string; role?: UserRole } }>();
    const user = req.user;
    const granted = Boolean(user && roles.includes(user.role as UserRole));

    // Every admin route decision is written to the audit log, including
    // role denials reached after JWT authentication succeeded.
    if (roles.includes('ADMIN')) {
      await this.audit.logCritical({
        action: granted ? 'ADMIN_ACCESS_GRANTED' : 'ADMIN_ACCESS_DENIED',
        userId: user?.userId,
        ip: req.ip,
        userAgent: req.get('user-agent'),
        metadata: {
          method: req.method,
          path: req.originalUrl ?? req.url,
          roles,
        },
      });
    }

    if (!granted) throw new ForbiddenException();
    return true;
  }
}
