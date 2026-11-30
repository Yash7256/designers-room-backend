import type { ExecutionContext } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { ThrottlerModuleOptions } from '@nestjs/throttler';
import { UpstashThrottlerStorage } from './upstash-throttler.storage.js';

const MINUTE = 60_000;

function requestPath(context: ExecutionContext): string {
  const req = context.switchToHttp().getRequest<{ path?: string; originalUrl?: string }>();
  const raw = req.path || req.originalUrl || '';
  return raw.split('?')[0].replace(/\/$/, '') || '/';
}

function matches(path: string, prefix: string): boolean {
  return path === prefix || path.startsWith(`${prefix}/`);
}

export function isAuthPath(path: string): boolean {
  return matches(path, '/auth');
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

export function createThrottlerOptions(config: ConfigService): ThrottlerModuleOptions {
  const url = config.get<string>('UPSTASH_REDIS_REST_URL');
  const token = config.get<string>('UPSTASH_REDIS_REST_TOKEN');
  const storage = url && token ? new UpstashThrottlerStorage(url, token) : undefined;

  return {
    ...(storage ? { storage } : {}),
    // One bucket per named policy and IP, aggregated across all routes in the
    // policy rather than one bucket per controller/handler.
    generateKey: (_context, tracker, throttlerName) => `${throttlerName}:${tracker}`,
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
        name: 'global',
        limit: 100,
        ttl: MINUTE,
        skipIf: (context) => {
          const path = requestPath(context);
          return (
            isAuthPath(path) ||
            isHealthReadyPath(path) ||
            isHealthLivePath(path)
          );
        },
      },
    ],
  };
}
