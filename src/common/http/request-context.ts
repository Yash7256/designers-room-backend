import type { Request } from 'express';

export function requestContext(request: Request): { ip?: string; userAgent?: string } {
  const userAgent = request.get('user-agent') ?? undefined;
  return { ip: request.ip, userAgent };
}
