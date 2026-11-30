import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Request } from 'express';
import { PrismaService } from '../database/prisma.service.js';
import { AuthzCacheService } from './authz-cache.service.js';

const DAY = 86_400_000;
export const REFRESH_COOKIE = '__Host-refresh';
export const DEVELOPMENT_REFRESH_COOKIE = 'refresh';

export function refreshCookieName(isProd: boolean): string {
  return isProd ? REFRESH_COOKIE : DEVELOPMENT_REFRESH_COOKIE;
}

// A deliberately non-sensitive, JavaScript-readable hint. The SPA checks this
// before calling POST /auth/refresh, so anonymous visitors do not trigger a
// cold start and a guaranteed 401. It contains no token and grants no access.
// Unlike the refresh cookie it is shared across the anviklabs.site subdomains,
// because document.cookie on the web origin cannot read a host-only API cookie.
export const LOGGED_IN_COOKIE = 'logged_in';

export function loggedInCookieOptions(isProd: boolean) {
  return {
    httpOnly: false as const,
    secure: isProd,
    sameSite: 'lax' as const,
    path: '/',
    domain: isProd ? process.env['COOKIE_DOMAIN'] ?? '.anviklabs.site' : undefined,
    maxAge: 30 * DAY,
  };
}

// The SPA and API are same-site subdomains under anviklabs.site, so SameSite=Lax
// is sufficient. The production cookie uses the __Host- prefix, which browsers
// require to be Secure, Path=/ and host-only (no Domain). Never use
// SameSite=None for application sessions.
export function refreshCookieOptions(isProd: boolean) {
  return {
    httpOnly: true as const,
    secure: isProd,
    sameSite: 'lax' as const,
    path: '/',
    maxAge: 30 * DAY,
  };
}

// Refresh tokens carry 384 bits of entropy, so SHA-256 is sufficient for
// at-rest storage. The plaintext is returned once to the caller; the database
// stores only the digest and uses it as the lookup key.
export function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

@Injectable()
export class TokenService {
  constructor(private readonly prisma: PrismaService, private readonly config: ConfigService, private readonly authzCache: AuthzCacheService) {}

  private getGraceSeconds(): number {
    const value = this.config.get<number>('REFRESH_GRACE_SECONDS');
    return typeof value === 'number' && value >= 0 ? value : 10;
  }

  async issueRefreshToken(userId: string, familyId = randomUUID(), absoluteExpiry = new Date(Date.now() + 90 * DAY), meta?: { userAgent?: string; ipAddress?: string }) {
    const raw = randomBytes(48).toString('base64url');
    const createdAt = new Date();
    const record = await this.prisma.client.refreshToken.create({ data: {
      userId, familyId, familyCreatedAt: createdAt, absoluteExpiry,
      tokenHash: sha256(raw), createdAt, expiresAt: new Date(createdAt.getTime() + 30 * DAY),
      userAgent: meta?.userAgent, ipAddress: meta?.ipAddress,
    } });
    return { raw, record };
  }

  async rotate(raw: string, meta?: { userAgent?: string; ipAddress?: string }) {
    const nextId = randomUUID();
    const hash = sha256(raw);
    const outcome = await this.prisma.client.$transaction(async (tx) => {
      const token = await tx.refreshToken.findUnique({ where: { tokenHash: hash } });
      if (!token) throw new UnauthorizedException('Invalid refresh token');
      const now = new Date();
      if (token.usedAt || token.revokedAt) {
        const graceSeconds = this.getGraceSeconds();
        if (token.usedAt && graceSeconds > 0 && now.getTime() - token.usedAt.getTime() <= graceSeconds * 1000) {
          return { reuse: 'grace' as const };
        }
        await tx.refreshToken.updateMany({ where: { familyId: token.familyId, usedAt: null }, data: { usedAt: now, revokedAt: now } });
        await tx.refreshToken.updateMany({ where: { familyId: token.familyId, revokedAt: null }, data: { revokedAt: now } });
        return { reuse: true as const, familyId: token.familyId, userId: token.userId };
      }
      if (token.expiresAt <= now) throw new UnauthorizedException('Refresh token expired');
      if (token.absoluteExpiry <= now) throw new UnauthorizedException('Session expired, please log in again');
      const consumed = await tx.refreshToken.updateMany({ where: { id: token.id, usedAt: null, revokedAt: null }, data: { usedAt: now, lastUsedAt: now, replacedBy: nextId } });
      if (consumed.count !== 1) {
        const graceSeconds = this.getGraceSeconds();
        if (graceSeconds > 0) {
          return { reuse: 'grace' as const };
        }
        await tx.refreshToken.updateMany({ where: { familyId: token.familyId, usedAt: null }, data: { usedAt: now, revokedAt: now } });
        await tx.refreshToken.updateMany({ where: { familyId: token.familyId, revokedAt: null }, data: { revokedAt: now } });
        return { reuse: true as const, familyId: token.familyId, userId: token.userId };
      }
      const nextRaw = randomBytes(48).toString('base64url');
      const createdAt = now;
      const next = await tx.refreshToken.create({ data: {
        id: nextId, userId: token.userId, familyId: token.familyId, familyCreatedAt: token.familyCreatedAt,
        absoluteExpiry: token.absoluteExpiry, tokenHash: sha256(nextRaw), createdAt,
        expiresAt: new Date(createdAt.getTime() + 30 * DAY), userAgent: meta?.userAgent,
        ipAddress: meta?.ipAddress,
      } });
      return { reuse: false as const, userId: token.userId, raw: nextRaw, token: next };
    });
    if (outcome.reuse === 'grace') throw new UnauthorizedException('Invalid refresh token');
    if (outcome.reuse === true) {
      await this.prisma.client.user.update({ where: { id: outcome.userId }, data: { sessionsRevokedAt: new Date() } });
      this.authzCache.invalidate(outcome.userId);
      throw new UnauthorizedException('Refresh token reuse detected');
    }
    return outcome;
  }

  async revoke(raw?: string): Promise<void> {
    const now = new Date();
    if (raw) {
      const token = await this.prisma.client.refreshToken.findUnique({ where: { tokenHash: sha256(raw) } });
      if (token) {
        await this.prisma.client.refreshToken.updateMany({ where: { familyId: token.familyId, usedAt: null }, data: { usedAt: now, revokedAt: now } });
        await this.prisma.client.refreshToken.updateMany({ where: { familyId: token.familyId, revokedAt: null }, data: { revokedAt: now } });
        await this.prisma.client.user.update({ where: { id: token.userId }, data: { sessionsRevokedAt: now } });
        this.authzCache.invalidate(token.userId);
      }
    }
  }

  async revokeAll(userId: string, exceptRaw?: string): Promise<void> {
    const now = new Date();
    const where = { userId, ...(exceptRaw ? { tokenHash: { not: sha256(exceptRaw) } } : {}) };
    await this.prisma.client.refreshToken.updateMany({ where: { ...where, usedAt: null }, data: { usedAt: now, revokedAt: now } });
    await this.prisma.client.refreshToken.updateMany({ where: { ...where, revokedAt: null }, data: { revokedAt: now } });
    await this.prisma.client.user.update({ where: { id: userId }, data: { sessionsRevokedAt: now } });
    this.authzCache.invalidate(userId);
  }

  metadata(req: Request) {
    return { userAgent: req.get('user-agent') ?? undefined, ipAddress: req.ip };
  }
}
