import type { NextFunction, Request, RequestHandler, Response } from 'express';

const COOKIE_ENDPOINTS = new Set(['/auth/refresh', '/auth/logout']);

export function normalizeOrigin(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    return new URL(value).origin;
  } catch {
    return undefined;
  }
}

function requestOrigin(req: Request): string | undefined {
  const origin = req.get('origin');
  // A present but malformed Origin must not fall through to a spoofable Referer.
  if (origin !== undefined) return normalizeOrigin(origin);
  return normalizeOrigin(req.get('referer') ?? req.get('referrer'));
}

export function isCsrfProtectedRequest(req: Request): boolean {
  const path = req.path.replace(/\/$/, '') || '/';
  return req.method === 'POST' && COOKIE_ENDPOINTS.has(path);
}

/**
 * CSRF protection for endpoints authenticated by cookies. Browser requests
 * from the frontend carry either an Origin or a Referer; both are checked
 * against the same allowlist used for CORS. Non-browser clients can still call
 * the API with a bearer token, which is not cookie-authenticated.
 */
export function createCsrfMiddleware(allowedOrigins: readonly string[]): RequestHandler {
  const allowed = new Set(
    allowedOrigins
      .map((value) => normalizeOrigin(value))
      .filter((value): value is string => value !== undefined),
  );

  return (req: Request, res: Response, next: NextFunction): void => {
    if (!isCsrfProtectedRequest(req)) {
      next();
      return;
    }

    const origin = requestOrigin(req);
    if (!origin || !allowed.has(origin)) {
      res.status(403).json({ statusCode: 403, message: 'Origin is not allowed' });
      return;
    }

    next();
  };
}
