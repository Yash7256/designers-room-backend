import type { ConfigService } from '@nestjs/config';
import type { JwtModuleOptions } from '@nestjs/jwt';
import type { StringValue } from 'ms';

/** Access tokens are intentionally short-lived. Clients must hold them in
 * memory and request a new one via /auth/refresh after expiry. */
export const ACCESS_TOKEN_TTL: StringValue = '15m';

export function createJwtModuleOptions(config: ConfigService): JwtModuleOptions {
  return {
    secret: config.getOrThrow<string>('JWT_SECRET'),
    signOptions: {
      expiresIn: ACCESS_TOKEN_TTL,
      issuer: 'designers-room',
      audience: 'designers-room-web',
      algorithm: 'HS256' as const,
    },
  };
}
