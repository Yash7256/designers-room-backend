import { afterEach, describe, expect, it, vi } from 'vitest';
import type { NextFunction, Request, Response } from 'express';
import { OAuthCallbackRedirectMiddleware } from './oauth-callback-redirect.middleware.js';

function request(cookie?: string, originalUrl = '/auth/google/callback?code=abc&state=xyz'): Request {
  return {
    headers: cookie ? { cookie } : {},
    originalUrl,
  } as Request;
}

function response() {
  return { redirect: vi.fn() } as unknown as Response & { redirect: ReturnType<typeof vi.fn> };
}

describe('OAuthCallbackRedirectMiddleware', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('continues when the OAuth state cookie is present', () => {
    vi.stubEnv('WEB_APP_URL', 'https://designersroom.vercel.app');
    const next = vi.fn() as NextFunction;
    const res = response();

    new OAuthCallbackRedirectMiddleware().use(
      request('oauth-state=value; oauth-state.sig=signature'),
      res,
      next,
    );

    expect(next).toHaveBeenCalledOnce();
    expect(res.redirect).not.toHaveBeenCalled();
  });

  it.each(['google', 'figma'])(
    'bounces a %s callback to the web app proxy when the OAuth state cookie is absent',
    (provider) => {
      vi.stubEnv('WEB_APP_URL', 'https://designersroom.vercel.app/');
      const next = vi.fn() as NextFunction;
      const res = response();

      new OAuthCallbackRedirectMiddleware().use(
        request(undefined, `/auth/${provider}/callback?code=abc&state=xyz`),
        res,
        next,
      );

      expect(next).not.toHaveBeenCalled();
      expect(res.redirect).toHaveBeenCalledWith(
        `https://designersroom.vercel.app/api/auth/${provider}/callback?code=abc&state=xyz&oauth_proxy=1`,
      );
    },
  );

  it('ends a missing-cookie proxy fallback with a safe login error instead of looping', () => {
    const redirect = vi.fn();
    const next = vi.fn();

    new OAuthCallbackRedirectMiddleware().use(
      request(undefined, '/auth/figma/callback?code=abc&state=xyz&oauth_proxy=1'),
      { redirect } as never,
      next,
    );

    expect(redirect).toHaveBeenCalledWith('http://localhost:3000/login?error=oauth-failed');
    expect(next).not.toHaveBeenCalled();
  });

  it('maps provider cancellation to a fixed frontend error without forwarding its query', () => {
    const redirect = vi.fn();
    const next = vi.fn();

    new OAuthCallbackRedirectMiddleware().use(
      request(undefined, '/auth/figma/callback?error=access_denied&state=xyz'),
      { redirect } as never,
      next,
    );

    expect(redirect).toHaveBeenCalledWith('http://localhost:3000/login?error=oauth-cancelled');
    expect(next).not.toHaveBeenCalled();
  });

  it('fails closed when the callback path has no recognizable provider', () => {
    const redirect = vi.fn();
    const next = vi.fn();

    new OAuthCallbackRedirectMiddleware().use(
      request(undefined, '/auth/unknown/callback?code=abc'),
      { redirect } as never,
      next,
    );

    expect(redirect).toHaveBeenCalledWith('http://localhost:3000/login?error=oauth-failed');
    expect(next).not.toHaveBeenCalled();
  });
});
