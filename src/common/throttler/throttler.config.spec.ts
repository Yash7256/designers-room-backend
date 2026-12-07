import { createHash, createHmac } from 'node:crypto';
import type { ExecutionContext } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { describe, expect, it } from 'vitest';
import {
  createThrottlerOptions,
  isAuthPath,
  isDesignSystemExportPath,
  isDesignSystemForkPath,
  isDesignSystemMetaPath,
  isDesignSystemWritePath,
  isHealthLivePath,
  isHealthReadyPath,
  isMcpEndpointPath,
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

function contextFor(
  path: string,
  originalUrl?: string,
  method = 'GET',
  user?: { userId: string },
): ExecutionContext {
  const req = { path, originalUrl, method, user };
  return {
    switchToHttp: () => ({ getRequest: () => req }),
  } as unknown as ExecutionContext;
}

function signTestToken(secret: string, userId: string, override?: string): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const payload = Buffer.from(
    JSON.stringify({
      sub: userId,
      typ: 'access',
      iat: now,
      exp: now + 900,
      iss: 'designers-room',
      aud: 'designers-room-web',
    }),
  ).toString('base64url');
  const signature = createHmac('sha256', secret)
    .update(`${header}.${payload}`)
    .digest('base64url');
  return `${header}.${payload}.${override ?? signature}`;
}

function contextWithBearer(path: string, token: string): ExecutionContext {
  const req = {
    path,
    method: 'POST',
    get: (name: string) => (name === 'authorization' ? `Bearer ${token}` : undefined),
  };
  return {
    switchToHttp: () => ({ getRequest: () => req }),
  } as unknown as ExecutionContext;
}

function skippedPolicies(
  options: TestOptions,
  path: string,
  originalUrl?: string,
  method = 'GET',
) {
  const context = contextFor(path, originalUrl, method);
  return Object.fromEntries(
    options.throttlers.map((throttler) => [
      throttler.name,
      throttler.skipIf?.(context) ?? false,
    ]),
  );
}

const POLICY_NAMES = [
  'auth',
  'refresh',
  'health-ready',
  'design-system-write',
  'design-system-fork',
  'design-system-export',
  'design-system-live',
  'mcp',
  'global',
] as const;

function allSkippedExcept(active: string): Record<string, boolean> {
  return Object.fromEntries(POLICY_NAMES.map((name) => [name, name !== active]));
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
    expect(isHealthLivePath('/health/live')).toBe(true);
    expect(isHealthLivePath('/health/live/')).toBe(false);
  });

  it('matches design-system write, fork, and export paths', () => {
    expect(isDesignSystemWritePath('/design-systems', 'POST')).toBe(true);
    expect(isDesignSystemWritePath('/design-systems/id-1', 'PATCH')).toBe(true);
    expect(isDesignSystemWritePath('/design-systems/id-1', 'DELETE')).toBe(true);
    expect(isDesignSystemWritePath('/design-systems/id-1', 'GET')).toBe(false);

    expect(isDesignSystemForkPath('/design-systems/id-1/fork', 'POST')).toBe(true);
    expect(isDesignSystemForkPath('/design-systems/id-1/fork', 'GET')).toBe(false);

    expect(isDesignSystemExportPath('/design-systems/id-1/export', 'GET')).toBe(true);
    expect(isDesignSystemExportPath('/design-systems/id-1/export', 'POST')).toBe(false);

    expect(isDesignSystemMetaPath('/design-systems/id-1/meta', 'GET')).toBe(true);
    expect(isDesignSystemMetaPath('/design-systems/id-1/meta', 'PATCH')).toBe(false);
    expect(isDesignSystemMetaPath('/design-systems/id-1', 'GET')).toBe(false);

    expect(isMcpEndpointPath('/mcp')).toBe(true);
    expect(isMcpEndpointPath('/mcp/')).toBe(false);
    expect(isMcpEndpointPath('/mcp/tokens')).toBe(false);
  });
});

describe('createThrottlerOptions', () => {
  it('configures the nine named policies', () => {
    const options = createOptions();

    expect(options.throttlers.map(({ name, limit, ttl }) => ({ name, limit, ttl }))).toEqual([
      { name: 'auth', limit: 10, ttl: 60_000 },
      { name: 'refresh', limit: 30, ttl: 60_000 },
      { name: 'health-ready', limit: 10, ttl: 60_000 },
      { name: 'design-system-write', limit: 60, ttl: 60_000 },
      { name: 'design-system-fork', limit: 10, ttl: 60_000 },
      { name: 'design-system-export', limit: 20, ttl: 60_000 },
      { name: 'design-system-live', limit: 60, ttl: 60_000 },
      { name: 'mcp', limit: 120, ttl: 60_000 },
      { name: 'global', limit: 100, ttl: 60_000 },
    ]);
  });

  it('aggregates auth policies by IP', () => {
    const options = createOptions();
    const context = contextFor('/auth/google');

    expect(options.generateKey?.(context, '203.0.113.7', 'auth')).toBe('auth:203.0.113.7');
  });

  it('keys design-system policies by both user and IP', () => {
    const options = createOptions();
    const context = contextFor('/design-systems', '/design-systems', 'POST', { userId: 'user-1' });

    expect(options.generateKey?.(context, '203.0.113.7', 'design-system-write')).toBe(
      'design-system-write:user:user-1:ip:203.0.113.7',
    );
    expect(options.generateKey?.(context, '203.0.113.7', 'global')).toBe('global:203.0.113.7');
  });

  it('derives the user bucket from a verified bearer token before auth runs', () => {
    const secret = 't'.repeat(48);
    const options = createOptions({ JWT_SECRET: secret });
    const token = signTestToken(secret, 'user-42');
    const context = contextWithBearer('/design-systems', token);

    expect(options.generateKey?.(context, '203.0.113.7', 'design-system-write')).toBe(
      'design-system-write:user:user-42:ip:203.0.113.7',
    );
  });

  it('ignores a forged bearer signature when building user buckets', () => {
    const secret = 't'.repeat(48);
    const options = createOptions({ JWT_SECRET: secret });
    const token = signTestToken(secret, 'user-42', 'forged');
    const context = contextWithBearer('/design-systems', token);

    expect(options.generateKey?.(context, '203.0.113.7', 'design-system-write')).toBe(
      'design-system-write:ip:203.0.113.7',
    );
  });

  it('buckets MCP requests by hashed token instead of the raw credential', () => {
    const options = createOptions();
    const token = `drm_${'a'.repeat(43)}`;
    const context = contextWithBearer('/mcp', token);
    const credential = createHash('sha256').update(token).digest('hex').slice(0, 32);

    expect(options.generateKey?.(context, '203.0.113.7', 'mcp')).toBe(
      `mcp:token:${credential}`,
    );
    expect(options.generateKey?.(context, '203.0.113.7', 'global')).toBe('global:203.0.113.7');
  });

  it('uses the IP bucket for MCP requests without an MCP token', () => {
    const secret = 't'.repeat(48);
    const options = createOptions({ JWT_SECRET: secret });
    const context = contextWithBearer('/mcp', signTestToken(secret, 'user-42'));

    expect(options.generateKey?.(context, '203.0.113.7', 'mcp')).toBe('mcp:ip:203.0.113.7');
  });

  it('falls back to IP only when no user is attached', () => {
    const options = createOptions();
    const context = contextFor('/design-systems', undefined, 'POST');

    expect(options.generateKey?.(context, '203.0.113.7', 'design-system-write')).toBe(
      'design-system-write:ip:203.0.113.7',
    );
  });

  it('applies exactly one policy to each protected path group', () => {
    const options = createOptions();

    expect(skippedPolicies(options, '/auth/google')).toEqual(allSkippedExcept('auth'));
    expect(skippedPolicies(options, '/auth/refresh/')).toEqual(allSkippedExcept('refresh'));
    expect(skippedPolicies(options, '/health/ready')).toEqual(allSkippedExcept('health-ready'));
    expect(skippedPolicies(options, '/health/live')).toEqual(
      Object.fromEntries(POLICY_NAMES.map((name) => [name, true])),
    );
    expect(skippedPolicies(options, '/users/me?tab=profile')).toEqual(allSkippedExcept('global'));
    expect(skippedPolicies(options, '/design-systems', undefined, 'POST')).toEqual(
      allSkippedExcept('design-system-write'),
    );
    expect(skippedPolicies(options, '/design-systems/id-1', undefined, 'PATCH')).toEqual(
      allSkippedExcept('design-system-write'),
    );
    expect(skippedPolicies(options, '/design-systems/id-1/fork', undefined, 'POST')).toEqual(
      allSkippedExcept('design-system-fork'),
    );
    expect(skippedPolicies(options, '/design-systems/id-1/export', undefined, 'GET')).toEqual(
      allSkippedExcept('design-system-export'),
    );
    expect(skippedPolicies(options, '/design-systems/id-1/meta', undefined, 'GET')).toEqual(
      allSkippedExcept('design-system-live'),
    );
    expect(skippedPolicies(options, '/mcp', undefined, 'POST')).toEqual(allSkippedExcept('mcp'));
    expect(skippedPolicies(options, '/mcp/tokens')).toEqual(allSkippedExcept('global'));
    expect(skippedPolicies(options, '/presets')).toEqual(allSkippedExcept('global'));
  });

  it('uses originalUrl when path is unavailable', () => {
    const options = createOptions();

    expect(skippedPolicies(options, '', '/users/me?tab=profile')).toEqual(
      allSkippedExcept('global'),
    );
  });

  it('uses shared storage when both Upstash credentials are present', () => {
    expect(
      createOptions({
        UPSTASH_REDIS_REST_URL: 'https://example.upstash.io',
        UPSTASH_REDIS_REST_TOKEN: 'token',
      }).storage,
    ).toBeInstanceOf(UpstashThrottlerStorage);
    expect(createOptions().storage).toBeUndefined();
    expect(() => createOptions({ UPSTASH_REDIS_REST_URL: 'https://example.upstash.io' })).toThrow(
      'must both be set or both be omitted',
    );
    expect(() => createOptions({ UPSTASH_REDIS_REST_TOKEN: 'token' })).toThrow(
      'must both be set or both be omitted',
    );
  });
});
