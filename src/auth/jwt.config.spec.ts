import type { ConfigService } from '@nestjs/config';
import { describe, expect, it, vi } from 'vitest';
import { ACCESS_TOKEN_TTL, createJwtModuleOptions } from './jwt.config.js';

describe('createJwtModuleOptions', () => {
  it('signs access tokens with a 15-minute expiry', () => {
    const getOrThrow = vi.fn().mockReturnValue('jwt-secret');
    const options = createJwtModuleOptions({ getOrThrow } as unknown as ConfigService);

    expect(getOrThrow).toHaveBeenCalledWith('JWT_SECRET');
    expect(options.signOptions).toEqual({
      expiresIn: '15m',
      issuer: 'designers-room',
      audience: 'designers-room-web',
      algorithm: 'HS256',
    });
    expect(ACCESS_TOKEN_TTL).toBe('15m');
  });
});
