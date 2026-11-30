import type { ThrottlerStorage } from '@nestjs/throttler';

type RedisCommand = Array<string | number>;

interface UpstashResponse {
  result?: unknown;
  error?: string;
}

interface ThrottlerStorageRecord {
  totalHits: number;
  timeToExpire: number;
  isBlocked: boolean;
  timeToBlockExpire: number;
}

/**
 * Shared ThrottlerStorage backed by Upstash Redis over its HTTP REST API.
 * Each throttler gets a fixed window keyed by the caller's IP and time bucket,
 * so counters are shared by every serverless instance.
 */
export class UpstashThrottlerStorage implements ThrottlerStorage {
  private readonly endpoint: string;

  constructor(
    url: string,
    private readonly token: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    if (!url) throw new Error('UPSTASH_REDIS_REST_URL is required');
    if (!token) throw new Error('UPSTASH_REDIS_REST_TOKEN is required');
    this.endpoint = url.replace(/\/$/, '');
  }

  async increment(
    key: string,
    ttl: number,
    limit: number,
    _blockDuration: number,
    _throttlerName: string,
  ): Promise<ThrottlerStorageRecord> {
    const windowMs = Math.max(1, Math.trunc(ttl));
    const bucket = Math.floor(Date.now() / windowMs);
    const bucketKey = `rate-limit:${key}:${bucket}`;
    const ttlSeconds = Math.max(1, Math.ceil(windowMs / 1000));

    const results = await this.send([
      ['INCR', bucketKey],
      ['EXPIRE', bucketKey, ttlSeconds],
    ]);

    const totalHits = Number(results[0]);
    if (!Number.isFinite(totalHits)) {
      throw new Error('Upstash rate-limit INCR returned an invalid value');
    }

    const timeToExpire = Math.max(1, Math.ceil(((bucket + 1) * windowMs - Date.now()) / 1000));
    const isBlocked = totalHits > limit;

    return {
      totalHits,
      timeToExpire,
      isBlocked,
      timeToBlockExpire: isBlocked ? timeToExpire : 0,
    };
  }

  private async send(commands: RedisCommand[]): Promise<unknown[]> {
    const response = await this.fetchImpl(this.endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(commands),
      cache: 'no-store',
      signal: AbortSignal.timeout(3_000),
    });

    if (!response.ok) {
      throw new Error(`Upstash rate-limit request failed with status ${response.status}`);
    }

    const payload = (await response.json()) as UpstashResponse | UpstashResponse[];
    const entries = Array.isArray(payload) ? payload : [payload];

    return entries.map((entry) => {
      if (entry.error) {
        throw new Error(`Upstash rate-limit error: ${entry.error}`);
      }
      if (entry.result === undefined) {
        throw new Error('Upstash rate-limit response missing result');
      }
      return entry.result;
    });
  }
}
