import { UnauthorizedException } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Response } from 'express';
import { AuthController } from './auth.controller.js';
import type { AuthService } from './auth.service.js';
import type { AuthzCacheService } from './authz-cache.service.js';

describe('AuthController refresh', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('returns the access token and user profile', async () => {
    const authService = {
      refresh: vi.fn().mockResolvedValue({
        access_token: 'access-token',
        refresh_token: 'refresh-token',
        userId: 'user-1',
      }),
      metadata: vi.fn().mockReturnValue({}),
    };
    const authzCache = {
      get: vi.fn().mockResolvedValue({
        id: 'user-1',
        email: 'user@example.com',
        name: 'User',
        role: 'USER',
        createdAt: new Date(),
        sessionsRevokedAt: null,
      }),
    };
    const controller = new AuthController(
      authService as unknown as AuthService,
      authzCache as unknown as AuthzCacheService,
    );
    const setCookie = vi.fn();
    const response = { cookie: setCookie } as unknown as Response;

    await expect(controller.refresh({ headers: {} } as never, response)).resolves.toEqual({
      access_token: 'access-token',
      user: {
        id: 'user-1',
        email: 'user@example.com',
        name: 'User',
        role: 'USER',
      },
    });
    expect(authzCache.get).toHaveBeenCalledWith('user-1');
    expect(setCookie).toHaveBeenCalledTimes(2);
    const [cookieName, cookieValue, cookieOptions] = setCookie.mock.calls[0]!;
    expect(cookieName).toMatch(/^(refresh|__Host-refresh)$/);
    expect(cookieValue).toBe('refresh-token');
    expect(cookieOptions).toMatchObject({ httpOnly: true });
    expect(cookieValue).not.toBe('access-token');

    const [hintName, hintValue, hintOptions] = setCookie.mock.calls[1]!;
    expect(hintName).toBe('logged_in');
    expect(hintValue).toBe('1');
    expect(hintOptions).toMatchObject({ httpOnly: false, sameSite: 'lax', path: '/' });
  });

  it('clears stale session cookies when refresh is rejected', async () => {
    const authService = {
      refresh: vi.fn().mockRejectedValue(new UnauthorizedException()),
      metadata: vi.fn().mockReturnValue({}),
    };
    const controller = new AuthController(
      authService as unknown as AuthService,
      {} as AuthzCacheService,
    );
    const clearCookie = vi.fn();
    const response = { clearCookie } as unknown as Response;

    await expect(controller.refresh({ headers: {} } as never, response)).rejects.toThrow();
    expect(clearCookie).toHaveBeenCalledTimes(2);
  });

  it('shares the hint cookie across subdomains in production', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    const authService = {
      refresh: vi.fn().mockResolvedValue({
        access_token: 'access-token',
        refresh_token: 'refresh-token',
        userId: 'user-1',
      }),
      metadata: vi.fn().mockReturnValue({}),
    };
    const authzCache = {
      get: vi.fn().mockResolvedValue({
        id: 'user-1',
        email: 'user@example.com',
        name: 'User',
        role: 'USER',
        createdAt: new Date(),
      }),
    };
    const controller = new AuthController(
      authService as unknown as AuthService,
      authzCache as unknown as AuthzCacheService,
    );
    const setCookie = vi.fn();
    const response = { cookie: setCookie } as unknown as Response;

    await controller.refresh({ headers: {} } as never, response);

    expect(setCookie.mock.calls[0]![0]).toBe('__Host-refresh');
    expect(setCookie.mock.calls[1]![0]).toBe('logged_in');
    expect(setCookie.mock.calls[1]![2]).toMatchObject({
      httpOnly: false,
      secure: true,
      domain: '.anviklabs.site',
    });
  });

  it('clears both the refresh token and the anonymous-safe hint on logout', async () => {
    const authService = {
      logout: vi.fn().mockResolvedValue(undefined),
      metadata: vi.fn().mockReturnValue({}),
    };
    const controller = new AuthController(
      authService as unknown as AuthService,
      {} as AuthzCacheService,
    );
    const clearCookie = vi.fn();
    const response = { clearCookie } as unknown as Response;

    await expect(controller.logout({ headers: {} } as never, response)).resolves.toEqual({
      success: true,
    });

    expect(clearCookie).toHaveBeenCalledTimes(2);
    expect(clearCookie.mock.calls[0]![0]).toMatch(/^(refresh|__Host-refresh)$/);
    expect(clearCookie.mock.calls[1]![0]).toBe('logged_in');
    expect(clearCookie.mock.calls[1]![1]).toMatchObject({ maxAge: 0, httpOnly: false });
  });
});
