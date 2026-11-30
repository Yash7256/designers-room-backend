import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

type RedisCommand = Array<string | number>;

interface UpstashResponse {
  result?: unknown;
  error?: string;
}

/**
 * Optional shared cache backed by Upstash Redis REST. It fails open: any
 * network or command error is logged and treated as a miss so a cache outage
 * can never take down an API request.
 */
@Injectable()
export class SharedCacheService {
  private readonly logger = new Logger(SharedCacheService.name);
  private readonly endpoint: string | undefined;
  private readonly token: string | undefined;

  constructor(config: ConfigService) {
    const url = config.get<string>('UPSTASH_REDIS_REST_URL');
    const token = config.get<string>('UPSTASH_REDIS_REST_TOKEN');
    if (url && token) {
      this.endpoint = url.replace(/\/$/, '');
      this.token = token;
    }
  }

  get enabled(): boolean {
    return Boolean(this.endpoint && this.token);
  }

  async get<T>(key: string): Promise<T | undefined> {
    if (!this.enabled) return undefined;
    try {
      const [raw] = await this.send([['GET', key]]);
      return typeof raw === 'string' ? (JSON.parse(raw) as T) : undefined;
    } catch (error) {
      this.warn(error);
      return undefined;
    }
  }

  async set(key: string, value: unknown, ttlSeconds: number): Promise<void> {
    if (!this.enabled) return;
    try {
      await this.send([
        ['SET', key, JSON.stringify(value), 'EX', Math.max(1, Math.ceil(ttlSeconds))],
      ]);
    } catch (error) {
      this.warn(error);
    }
  }

  async del(key: string): Promise<void> {
    if (!this.enabled) return;
    try {
      await this.send([['DEL', key]]);
    } catch (error) {
      this.warn(error);
    }
  }

  private async send(commands: RedisCommand[]): Promise<unknown[]> {
    const response = await fetch(this.endpoint!, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.token!}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(commands),
      cache: 'no-store',
      signal: AbortSignal.timeout(2_000),
    });
    if (!response.ok) {
      throw new Error(`Shared cache request failed with status ${response.status}`);
    }
    const payload = (await response.json()) as UpstashResponse | UpstashResponse[];
    const entries = Array.isArray(payload) ? payload : [payload];
    return entries.map((entry) => {
      if (entry.error) throw new Error(`Shared cache error: ${entry.error}`);
      return entry.result;
    });
  }

  private warn(error: unknown): void {
    this.logger.warn(
      `Shared cache unavailable: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
