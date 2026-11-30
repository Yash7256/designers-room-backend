import type { ExecutionContext } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { describe, expect, it } from 'vitest';
import {
  createThrottlerOptions,
  isAuthPath,
  isHealthLivePath,
  isHealthReadyPath,
  isRefreshPath,
} from './throttler.config.js';
import { UpstashThrottlerStorage } from './upstash-throttler.storage.js';

interface TestThrottler {
  name: string;
  limit: number;
  ttl: number;
  skipIf?: (context: ExecutionContext) => boolean;
}

interface TestOptions {
  storage?: unknown;
  generateKey?: (context: ExecutionContext, tracker: string, name: string) => string;
  throttlers: TestThrottler[];
}

function createConfig(values: Record<string, string | undefined> = {}): ConfigService {
  return { get: (key: string) => values[key] } as unknown as ConfigService;
}

function createOptions(values?: Record<string, string | undefined>): TestOptions {
  return createThrottlerOptions(createConfig(values)) as TestOptions;
}

function contextFor(path: string, originalUrl?: string): ExecutionContext {
  const req = { path, originalUrl };
  return {
    switchToHttp: () => ({ getRequest: () => req }),
  } as unknown as ExecutionContext;
}

function skippedPolicies(options: TestOptions, path: string, originalUrl?: string) {
  const context = contextFor(path, originalUrl);
  return Object.fromEntries(
    options.throttlers.map((throttler) => [
      throttler.name,
      throttler.skipIf?.(context) ?? false,
    ]),
  );
}

describe('throttler path helpers', () => {
  it('matches only complete path segments', () => {
    expect(isAuthPath('/auth')).toBe(true);
    expect(isAuthPath('/auth/google')).toBe(true);
    expect(isAuthPath('/authentication')).toBe(false);

    expect(isRefreshPath('/auth/refresh')).toBe(true);
    expect(isRefreshPath('/auth/refresh/')).toBe(false);

    expect(isHealthReadyPath('/health/ready')).toBe(true);
    expect(isHealthReadyPath('/health/ready/')).toBe(false);
    expect(isHealthReadyPath('/health/live')).toBe(false);

    expect(isHealthLivePath('/health/live')).toBe(true);
    expect(isHealthLivePath('/health/live/')).toBe(false);
  });
});

describe('createThrottlerOptions', () => {
  it('configures the four per-IP policies', () => {
    const options = createOptions();

    expect(options.throttlers.map(({ name, limit, ttl }) => ({ name, limit, ttl }))).toEqual([
      { name: 'auth', limit: 10, ttl: 60_000 },
      { name: 'refresh', limit: 30, ttl: 60_000 },
      { name: 'health-ready', limit: 10, ttl: 60_000 },
      { name: 'global', limit: 100, ttl: 60_000 },
    ]);
  });

  it('aggregates each policy by IP instead of by handler', () => {
    const options = createOptions();
    const context = contextFor('/auth/google');

    expect(options.generateKey?.(context, '203.0.113.7', 'auth')).toBe('auth:203.0.113.7');
  });

  it('applies exactly one policy to each protected path group', () => {
    const options = createOptions();

    expect(skippedPolicies(options, '/auth/google')).toEqual({
      auth: false,
      refresh: true,
      'health-ready': true,
      global: true,
    });
    expect(skippedPolicies(options, '/auth/refresh/')).toEqual({
      auth: true,
      refresh: false,
      'health-ready': true,
      global: true,
    });
    expect(skippedPolicies(options, '/health/ready')).toEqual({
      auth: true,
      refresh: true,
      'health-ready': false,
      global: true,
    });
    expect(skippedPolicies(options, '/health/live')).toEqual({
      auth: true,
      refresh: true,
      'health-ready': true,
      global: true,
    });
    expect(skippedPolicies(options, '/users/me?tab=profile')).toEqual({
      auth: true,
      refresh: true,
      'health-ready': true,
      global: false,
    });
  });

  it('uses originalUrl when path is unavailable', () => {
    const options = createOptions();

    expect(skippedPolicies(options, '', '/users/me?tab=profile')).toEqual({
      auth: true,
      refresh: true,
      'health-ready': true,
      global: false,
    });
  });

  it('creates shared storage only with both Upstash credentials', () => {
    expect(
      createOptions({
        UPSTASH_REDIS_REST_URL: 'https://example.upstash.io',
        UPSTASH_REDIS_REST_TOKEN: 'token',
      }).storage,
    ).toBeInstanceOf(UpstashThrottlerStorage);
    expect(createOptions({ UPSTASH_REDIS_REST_URL: 'https://example.upstash.io' }).storage).toBeUndefined();
    expect(createOptions({ UPSTASH_REDIS_REST_TOKEN: 'token' }).storage).toBeUndefined();
  });
});
