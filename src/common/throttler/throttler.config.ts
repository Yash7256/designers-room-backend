import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { Logger, type ExecutionContext } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { ThrottlerModuleOptions } from '@nestjs/throttler';
import { UpstashThrottlerStorage } from './upstash-throttler.storage.js';

const MINUTE = 60_000;

function requestPath(context: ExecutionContext): string {
  const req = context.switchToHttp().getRequest<{ path?: string; originalUrl?: string }>();
  const raw = req.path || req.originalUrl || '';
  return raw.split('?')[0].replace(/\/$/, '') || '/';
}

function requestMethod(context: ExecutionContext): string {
  const req = context.switchToHttp().getRequest<{ method?: string }>();
  return (req.method ?? 'GET').toUpperCase();
}

interface JwtLikePayload {
  sub?: unknown;
  typ?: unknown;
  purpose?: unknown;
  iss?: unknown;
  aud?: unknown;
  exp?: unknown;
}

/**
 * The throttler guard runs before the global JWT guard so anonymous floods are
 * still counted. Verify the bearer signature here before using a user ID as a
 * bucket key; otherwise a forged `sub` could rotate buckets while keeping the
 * same IP. A verified token may be revoked, but it still identifies the caller
 * for throttling purposes.
 */
function requestUserId(context: ExecutionContext, secret: string | undefined): string | undefined {  const req = context.switchToHttp().getRequest<{
    user?: { userId?: string };
    get?: (name: string) => string | undefined;
    headers?: { authorization?: string };
  }>();

  if (typeof req.user?.userId === 'string' && req.user.userId.length > 0) {
    return req.user.userId;
  }
  if (!secret) return undefined;

  const header = req.get?.('authorization') ?? req.headers?.authorization;
  if (!header?.startsWith('Bearer ')) return undefined;

  const parts = header.slice(7).trim().split('.');
  if (parts.length !== 3) return undefined;
  const [encodedHeader, encodedPayload, encodedSignature] = parts as [string, string, string];

  let jwtHeader: { alg?: unknown };
  let payload: JwtLikePayload;
  try {
    jwtHeader = JSON.parse(Buffer.from(encodedHeader, 'base64url').toString('utf8')) as { alg?: unknown };
    payload = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8')) as JwtLikePayload;
  } catch {
    return undefined;
  }

  if (jwtHeader.alg !== 'HS256') return undefined;
  const expected = createHmac('sha256', secret)
    .update(`${encodedHeader}.${encodedPayload}`)
    .digest();
  const actual = Buffer.from(encodedSignature, 'base64url');
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return undefined;

  if (
    payload.typ !== 'access' ||
    payload.purpose !== undefined ||
    payload.iss !== 'designers-room' ||
    payload.aud !== 'designers-room-web'
  ) {
    return undefined;
  }
  if (typeof payload.exp === 'number' && payload.exp <= Math.floor(Date.now() / 1000)) {
    return undefined;
  }

  return typeof payload.sub === 'string' && payload.sub.length > 0 ? payload.sub : undefined;
}

/**
 * MCP access credentials are opaque strings, not JWTs. Bucket
 * them by a hash so one client cannot spend another client's quota and the raw
 * token never appears in throttler keys or logs.
 */
function requestMcpCredential(context: ExecutionContext): string | undefined {
  const req = context.switchToHttp().getRequest<{
    get?: (name: string) => string | undefined;
    headers?: { authorization?: string };
  }>();
  const header = req.get?.('authorization') ?? req.headers?.authorization;
  if (!header?.startsWith('Bearer ')) return undefined;
  const token = header.slice(7).trim();
  if (!token.startsWith('drm_') && !token.startsWith('drmoa_')) return undefined;
  return createHash('sha256').update(token).digest('hex').slice(0, 32);
}

function matches(path: string, prefix: string): boolean {
  return path === prefix || path.startsWith(`${prefix}/`);
}

export function isAuthPath(path: string): boolean {
  return matches(path, '/auth');
}

export function isMcpEndpointPath(path: string): boolean {
  return path === '/mcp';
}

export function isRefreshPath(path: string): boolean {
  return path === '/auth/refresh';
}

export function isHealthReadyPath(path: string): boolean {
  return path === '/health/ready';
}

export function isHealthLivePath(path: string): boolean {
  return path === '/health/live';
}

export function isDesignSystemWritePath(path: string, method: string): boolean {
  const verb = method.toUpperCase();
  return (
    (verb === 'POST' && path === '/design-systems') ||
    ((verb === 'PATCH' || verb === 'DELETE') && /^\/design-systems\/[^/]+$/.test(path))
  );
}

export function isDesignSystemForkPath(path: string, method: string): boolean {
  return method.toUpperCase() === 'POST' && /^\/design-systems\/[^/]+\/fork$/.test(path);
}

/**
 * Open editors poll this lightweight route every few seconds, so it gets its
 * own quota instead of spending the general API budget.
 */
export function isDesignSystemMetaPath(path: string, method: string): boolean {
  return method.toUpperCase() === 'GET' && /^\/design-systems\/[^/]+\/meta$/.test(path);
}

export function isDesignSystemExportPath(path: string, method: string): boolean {
  return method.toUpperCase() === 'GET' && /^\/design-systems\/[^/]+\/export$/.test(path);
}

function isDedicatedDesignSystemPath(path: string, method: string): boolean {
  return (
    isDesignSystemWritePath(path, method) ||
    isDesignSystemForkPath(path, method) ||
    isDesignSystemExportPath(path, method) ||
    isDesignSystemMetaPath(path, method)
  );
}

const USER_SCOPED_POLICIES = new Set([
  'design-system-write',
  'design-system-fork',
  'design-system-export',
  'design-system-live',
]);

export function createThrottlerOptions(config: ConfigService): ThrottlerModuleOptions {
  const url = config.get<string>('UPSTASH_REDIS_REST_URL');
  const token = config.get<string>('UPSTASH_REDIS_REST_TOKEN');
  if (Boolean(url) !== Boolean(token)) {
    throw new Error('UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN must both be set or both be omitted');
  }
  const storage = url && token ? new UpstashThrottlerStorage(url, token) : undefined;
  if (!storage && config.get<string>('NODE_ENV') === 'production') {
    Logger.warn(
      'Upstash Redis is not configured; throttling will use per-instance memory and will not be shared across serverless instances.',
      'ThrottlerConfig',
    );
  }
  const jwtSecret = config.get<string>('JWT_SECRET');

  return {
    ...(storage ? { storage } : {}),
    // Auth and public routes bucket by IP. Design-system write/fork/export
    // routes bucket by both user and IP so one account cannot evade its quota
    // by rotating addresses, and an attacker cannot spend another user's quota.
    generateKey: (context, tracker, throttlerName) => {
      if (throttlerName === 'mcp') {
        const credential = requestMcpCredential(context);
        return credential ? `mcp:token:${credential}` : `mcp:ip:${tracker}`;
      }
      if (!USER_SCOPED_POLICIES.has(throttlerName)) return `${throttlerName}:${tracker}`;
      const userId = requestUserId(context, jwtSecret);
      return userId
        ? `${throttlerName}:user:${userId}:ip:${tracker}`
        : `${throttlerName}:ip:${tracker}`;
    },
    throttlers: [
      {
        name: 'auth',
        limit: 10,
        ttl: MINUTE,
        skipIf: (context) => {
          const path = requestPath(context);
          return !isAuthPath(path) || isRefreshPath(path);
        },
      },
      {
        name: 'refresh',
        limit: 30,
        ttl: MINUTE,
        skipIf: (context) => !isRefreshPath(requestPath(context)),
      },
      {
        name: 'health-ready',
        limit: 10,
        ttl: MINUTE,
        skipIf: (context) => !isHealthReadyPath(requestPath(context)),
      },
      {
        name: 'design-system-write',
        limit: 60,
        ttl: MINUTE,
        skipIf: (context) => {
          const path = requestPath(context);
          return !isDesignSystemWritePath(path, requestMethod(context));
        },
      },
      {
        name: 'design-system-fork',
        limit: 10,
        ttl: MINUTE,
        skipIf: (context) => {
          const path = requestPath(context);
          return !isDesignSystemForkPath(path, requestMethod(context));
        },
      },
      {
        name: 'design-system-export',
        limit: 20,
        ttl: MINUTE,
        skipIf: (context) => {
          const path = requestPath(context);
          return !isDesignSystemExportPath(path, requestMethod(context));
        },
      },
      {
        // 3s polling is 20/min; leave headroom for several tabs and manual checks.
        name: 'design-system-live',
        limit: 60,
        ttl: MINUTE,
        skipIf: (context) => {
          const path = requestPath(context);
          return !isDesignSystemMetaPath(path, requestMethod(context));
        },
      },
      {
        name: 'mcp',
        limit: 120,
        ttl: MINUTE,
        skipIf: (context) => !isMcpEndpointPath(requestPath(context)),
      },
      {
        name: 'global',
        limit: 100,
        ttl: MINUTE,
        skipIf: (context) => {
          const path = requestPath(context);
          return (
            isAuthPath(path) ||
            isHealthReadyPath(path) ||
            isHealthLivePath(path) ||
            isMcpEndpointPath(path) ||
            isDedicatedDesignSystemPath(path, requestMethod(context))
          );
        },
      },
    ],
  };
}
