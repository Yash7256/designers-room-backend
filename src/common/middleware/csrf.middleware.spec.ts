import type { NextFunction, Request, Response } from 'express';
import { describe, expect, it, vi } from 'vitest';
import { createCsrfMiddleware } from './csrf.middleware.js';

const ALLOWED_ORIGIN = 'https://designersroom.anviklabs.site';

function createRequest(path: string, method = 'POST', headers: Record<string, string> = {}) {
  return {
    path,
    method,
    get: vi.fn((name: string) => headers[name.toLowerCase()]),
  } as unknown as Request;
}

function createResponse() {
  const json = vi.fn();
  const status = vi.fn(() => ({ json }));
  return { response: { status } as unknown as Response, json, status };
}

describe('createCsrfMiddleware', () => {
  const middleware = createCsrfMiddleware([ALLOWED_ORIGIN]);

  it('allows a cookie endpoint with an allowed Origin', () => {
    const req = createRequest('/auth/refresh', 'POST', { origin: ALLOWED_ORIGIN });
    const { response } = createResponse();
    const next = vi.fn() as NextFunction;

    middleware(req, response, next);

    expect(next).toHaveBeenCalledOnce();
  });

  it('allows a cookie endpoint with an allowed Referer when Origin is absent', () => {
    const req = createRequest('/auth/logout', 'POST', {
      referer: `${ALLOWED_ORIGIN}/account`,
    });
    const { response } = createResponse();
    const next = vi.fn() as NextFunction;

    middleware(req, response, next);

    expect(next).toHaveBeenCalledOnce();
  });

  it('rejects a cookie endpoint with no Origin or Referer', () => {
    const req = createRequest('/auth/refresh');
    const { response, json, status } = createResponse();
    const next = vi.fn() as NextFunction;

    middleware(req, response, next);

    expect(status).toHaveBeenCalledWith(403);
    expect(json).toHaveBeenCalledWith({ statusCode: 403, message: 'Origin is not allowed' });
    expect(next).not.toHaveBeenCalled();
  });

  it('rejects a disallowed Origin', () => {
    const req = createRequest('/auth/logout', 'POST', { origin: 'https://evil.example' });
    const { response, status } = createResponse();
    const next = vi.fn() as NextFunction;

    middleware(req, response, next);

    expect(status).toHaveBeenCalledWith(403);
    expect(next).not.toHaveBeenCalled();
  });

  it('does not fall back to Referer when Origin is malformed', () => {
    const req = createRequest('/auth/refresh', 'POST', {
      origin: 'null',
      referer: `${ALLOWED_ORIGIN}/account`,
    });
    const { response, status } = createResponse();
    const next = vi.fn() as NextFunction;

    middleware(req, response, next);

    expect(status).toHaveBeenCalledWith(403);
    expect(next).not.toHaveBeenCalled();
  });

  it('does not check requests outside the cookie endpoints', () => {
    const req = createRequest('/health/live', 'POST');
    const { response } = createResponse();
    const next = vi.fn() as NextFunction;

    middleware(req, response, next);

    expect(next).toHaveBeenCalledOnce();
  });
});
