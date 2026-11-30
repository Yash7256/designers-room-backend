import type { ConfigService } from '@nestjs/config';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SharedCacheService } from './shared-cache.service.js';

function config(url = 'https://example.upstash.io/', token = 'token'): ConfigService {
  return {
    get: vi.fn((key: string) => (key === 'UPSTASH_REDIS_REST_URL' ? url : token)),
  } as unknown as ConfigService;
}

function mockFetch(payload: unknown) {
  const fetchMock = vi.fn().mockResolvedValue({
    ok: true,
    json: vi.fn().mockResolvedValue(payload),
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('SharedCacheService', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('is disabled without Upstash credentials', async () => {
    const service = new SharedCacheService({
      get: vi.fn().mockReturnValue(undefined),
    } as unknown as ConfigService);

    expect(service.enabled).toBe(false);
    await expect(service.get('key')).resolves.toBeUndefined();
    await expect(service.set('key', 1, 60)).resolves.toBeUndefined();
    await expect(service.del('key')).resolves.toBeUndefined();
  });

  it('reads JSON from Redis with a bearer token', async () => {
    const fetchMock = mockFetch({ result: '{"items":["one"]}' });
    const service = new SharedCacheService(config());

    await expect(service.get<{ items: string[] }>('authz:user-1')).resolves.toEqual({
      items: ['one'],
    });
    expect(fetchMock).toHaveBeenCalledWith(
      'https://example.upstash.io',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({ Authorization: 'Bearer token' }),
        body: JSON.stringify([['GET', 'authz:user-1']]),
      }),
    );
  });

  it('writes values with an expiry', async () => {
    const fetchMock = mockFetch({ result: 'OK' });
    const service = new SharedCacheService(config());

    await service.set('authz:user-1', { id: 'user-1' }, 30.4);

    expect(fetchMock.mock.calls[0]![1]!.body).toBe(
      JSON.stringify([['SET', 'authz:user-1', '{"id":"user-1"}', 'EX', 31]]),
    );
  });

  it('treats a Redis error as a miss instead of throwing', async () => {
    mockFetch({ error: 'READONLY' });
    const service = new SharedCacheService(config());

    await expect(service.get('key')).resolves.toBeUndefined();
  });
});
