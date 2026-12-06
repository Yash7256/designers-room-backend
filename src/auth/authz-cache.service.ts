import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SharedCacheService } from '../common/cache/shared-cache.service.js';
import { UsersRepository, type UserProfile } from '../users/users.repository.js';

const DEFAULT_TTL_SECONDS = 5;
const MAX_ENTRIES = 5000;

interface CacheEntry {
  profile: UserProfile;
  expiresAt: number;
}

@Injectable()
export class AuthzCacheService {
  private readonly cache = new Map<string, CacheEntry>();
  private readonly ttlMs: number;

  constructor(
    private readonly usersRepository: UsersRepository,
    config: ConfigService,
    private readonly shared?: SharedCacheService,
  ) {
    const configuredTtlSeconds = config.get<number>(
      'AUTHZ_CACHE_TTL_SECONDS',
      DEFAULT_TTL_SECONDS,
    );
    // Bound cross-instance stale authorization even when a deployment still
    // carries an older, larger environment value.
    this.ttlMs = Math.min(configuredTtlSeconds, DEFAULT_TTL_SECONDS) * 1000;
  }

  async get(userId: string): Promise<UserProfile | null> {
    if (this.ttlMs <= 0) {
      return this.usersRepository.findById(userId);
    }

    const now = Date.now();
    const cached = this.cache.get(userId);
    if (cached) {
      if (cached.expiresAt > now) {
        return cached.profile;
      }
      this.cache.delete(userId);
    }

    // L1 is per warm instance; L2 is shared by every serverless instance.
    const shared = await this.shared?.get<UserProfile | null>(this.key(userId));
    if (shared) {
      this.store(userId, shared);
      return shared;
    }

    const profile = await this.usersRepository.findById(userId);
    if (profile) {
      this.store(userId, profile);
      void this.shared?.set(this.key(userId), profile, this.ttlMs / 1000);
    }
    return profile;
  }

  async invalidate(userId: string): Promise<void> {
    this.cache.delete(userId);
    await this.shared?.del(this.key(userId));
  }

  /** Clears this instance only; shared entries expire within one TTL. */
  clear(): void {
    this.cache.clear();
  }

  private key(userId: string): string {
    // Bypass profiles written by older deployments that used a longer L2 TTL.
    return `authz:v2:${userId}`;
  }

  private store(userId: string, profile: UserProfile): void {
    if (!this.cache.has(userId) && this.cache.size >= MAX_ENTRIES) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey !== undefined) {
        this.cache.delete(oldestKey);
      }
    }

    this.cache.set(userId, {
      profile,
      expiresAt: Date.now() + this.ttlMs,
    });
  }
}
