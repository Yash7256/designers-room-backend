import { afterEach, describe, expect, it, vi } from 'vitest';
import { UpstashThrottlerStorage } from './upstash-throttler.storage.js';

const URL = 'https://example.upstash.io/';
const TOKEN = 'upstash-token';
const NOW = 1_700_000_000_000;
const TTL = 60_000;

function createFetch(payload: unknown, ok = true, status = 200) {
  return vi.fn(async (_input: string, _init?: RequestInit) => ({
    ok,
    status,
    json: async () => payload,
  }));
}

function createStorage(fetchMock: ReturnType<typeof createFetch>) {
  return new UpstashThrottlerStorage(URL, TOKEN, fetchMock as unknown as typeof fetch);
}

afterEach(() => {
  vi.useRealTimers();
});

describe('UpstashThrottlerStorage', () => {
  it('requires a URL and token', () => {
    expect(() => new UpstashThrottlerStorage('', TOKEN)).toThrow('UPSTASH_REDIS_REST_URL');
    expect(() => new UpstashThrottlerStorage(URL, '')).toThrow('UPSTASH_REDIS_REST_TOKEN');
  });

  it('increments one fixed window shared across serverless instances', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const fetchMock = createFetch([{ result: 7 }, { result: 1 }]);
    const storage = createStorage(fetchMock);
    const bucket = Math.floor(NOW / TTL);
    const expectedKey = `rate-limit:auth:203.0.113.7:${bucket}`;

    const record = await storage.increment('auth:203.0.113.7', TTL, 10, TTL, 'auth');

    expect(fetchMock).toHaveBeenCalledOnce();
    const [endpoint, init] = fetchMock.mock.calls[0];
    expect(endpoint).toBe('https://example.upstash.io');
    expect(init?.method).toBe('POST');
    expect(init?.headers).toEqual({
      Authorization: `Bearer ${TOKEN}`,
      'Content-Type': 'application/json',
    });
    expect(JSON.parse(init?.body as string)).toEqual([
      ['INCR', expectedKey],
      ['EXPIRE', expectedKey, 60],
    ]);
    expect(record.totalHits).toBe(7);
    expect(record.isBlocked).toBe(false);
    expect(record.timeToBlockExpire).toBe(0);
    expect(record.timeToExpire).toBeGreaterThan(0);
  });

  it('blocks requests after the configured limit', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const storage = createStorage(createFetch([{ result: 11 }, { result: 1 }]));

    const record = await storage.increment('refresh:203.0.113.7', TTL, 10, TTL, 'refresh');

    expect(record.totalHits).toBe(11);
    expect(record.isBlocked).toBe(true);
    expect(record.timeToBlockExpire).toBe(record.timeToExpire);
  });

  it('rejects failed responses and malformed results', async () => {
    await expect(
      createStorage(createFetch({ error: 'unavailable' }, false, 500)).increment(
        'auth:ip',
        TTL,
        10,
        TTL,
        'auth',
      ),
    ).rejects.toThrow('status 500');

    await expect(
      createStorage(createFetch([{ error: 'ERR' }])).increment('auth:ip', TTL, 10, TTL, 'auth'),
    ).rejects.toThrow('Upstash rate-limit error: ERR');

    await expect(
      createStorage(createFetch([{ result: 'not-a-number' }, { result: 1 }])).increment(
        'auth:ip',
        TTL,
        10,
        TTL,
        'auth',
      ),
    ).rejects.toThrow('invalid value');
  });
});
