import { BadRequestException, Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, randomBytes } from 'node:crypto';
import { PrismaService } from '../database/prisma.service.js';
import type { McpScope } from './dto/create-mcp-token.dto.js';

const DAY = 86_400_000;
const DEFAULT_TTL_DAYS = 90;
const MAX_ACTIVE_TOKENS = 20;
const LAST_USED_WRITE_INTERVAL_MS = 60_000;

export interface McpTokenIdentity {
  userId: string;
  scopes: McpScope[];
  name: string;
}

export interface McpTokenSummary {
  id: string;
  name: string;
  scopes: string[];
  tokenPrefix: string;
  lastUsedAt: Date | null;
  expiresAt: Date | null;
  revokedAt: Date | null;
  createdAt: Date;
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function isMcpScope(value: string): value is McpScope {
  return value === 'read' || value === 'write';
}

@Injectable()
export class McpTokenService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  /**
   * Create a personal access token for MCP clients. The raw value is returned
   * exactly once; only its SHA-256 hash is persisted. Tokens are scoped and
   * revocable so an external client never needs the user's app session token.
   */
  async create(
    userId: string,
    name: string,
    scopes: McpScope[],
    expiresInDays?: number,
  ): Promise<McpTokenSummary & { token: string }> {
    if (scopes.length === 0) {
      throw new BadRequestException('MCP tokens must have at least one scope');
    }
    const tokenName = name.trim();
    if (tokenName.length === 0 || tokenName.length > 60) {
      throw new BadRequestException('MCP token name must be between 1 and 60 characters');
    }

    const now = new Date();
    const active = await this.prisma.client.mcpToken.count({
      where: {
        userId,
        revokedAt: null,
        OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
      },
    });
    if (active >= MAX_ACTIVE_TOKENS) {
      throw new BadRequestException(
        `You can have at most ${MAX_ACTIVE_TOKENS} active MCP tokens. Revoke an unused token first.`,
      );
    }

    const maxDays = this.maxLifetimeDays();
    const requestedDays = expiresInDays ?? maxDays;
    const lifetimeDays = Math.min(Math.max(Math.trunc(requestedDays), 1), maxDays);
    const raw = `drm_${randomBytes(32).toString('base64url')}`;
    const tokenHash = sha256(raw);
    const record = await this.prisma.client.mcpToken.create({
      data: {
        userId,
        name: tokenName,
        tokenHash,
        tokenPrefix: raw.slice(0, 12),
        scopes: [...scopes],
        expiresAt: new Date(now.getTime() + lifetimeDays * DAY),
      },
      select: {
        id: true,
        name: true,
        scopes: true,
        tokenPrefix: true,
        lastUsedAt: true,
        expiresAt: true,
        revokedAt: true,
        createdAt: true,
      },
    });
    return { ...record, token: raw };
  }

  async list(userId: string): Promise<McpTokenSummary[]> {
    return this.prisma.client.mcpToken.findMany({
      where: { userId },
      select: {
        id: true,
        name: true,
        scopes: true,
        tokenPrefix: true,
        lastUsedAt: true,
        expiresAt: true,
        revokedAt: true,
        createdAt: true,
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  /** Revoke a token. Already-revoked and unknown ids are treated idempotently. */
  async revoke(userId: string, id: string): Promise<boolean> {
    const result = await this.prisma.client.mcpToken.updateMany({
      where: { id, userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    return result.count > 0;
  }

  async verify(raw: string): Promise<McpTokenIdentity> {
    if (raw.length < 20 || raw.length > 128 || (!raw.startsWith('drm_') && !raw.startsWith('drmoa_'))) {
      throw new UnauthorizedException('Invalid MCP token');
    }

    const tokenHash = sha256(raw);
    if (raw.startsWith('drmoa_')) {
      const grant = await this.prisma.client.mcpOAuthGrant.findUnique({
        where: { accessTokenHash: tokenHash },
        select: { userId: true, scopes: true, client: { select: { name: true } }, revokedAt: true, accessExpiresAt: true, lastUsedAt: true },
      });
      if (!grant || grant.revokedAt || grant.accessExpiresAt.getTime() <= Date.now()) {
        throw new UnauthorizedException('Invalid MCP access token');
      }
      if (!grant.lastUsedAt || Date.now() - grant.lastUsedAt.getTime() > LAST_USED_WRITE_INTERVAL_MS) {
        await this.prisma.client.mcpOAuthGrant.update({ where: { accessTokenHash: tokenHash }, data: { lastUsedAt: new Date() } });
      }
      const scopes = grant.scopes.filter(isMcpScope);
      if (scopes.length === 0) throw new UnauthorizedException('This MCP grant has no scopes');
      return { userId: grant.userId, scopes, name: grant.client.name };
    }
    const record = await this.prisma.client.mcpToken.findUnique({
      where: { tokenHash },
      select: {
        userId: true,
        scopes: true,
        name: true,
        lastUsedAt: true,
        revokedAt: true,
        expiresAt: true,
      },
    });
    if (
      !record ||
      record.revokedAt !== null ||
      (record.expiresAt !== null && record.expiresAt.getTime() <= Date.now())
    ) {
      throw new UnauthorizedException('Invalid MCP token');
    }

    const scopes = record.scopes.filter(isMcpScope);
    if (scopes.length === 0) {
      throw new UnauthorizedException('This MCP token has no scopes');
    }

    // Avoid a write on every tool call. Minute-level activity is accurate
    // enough for the token management screen and keeps MCP reads cheap.
    if (
      record.lastUsedAt === null ||
      Date.now() - record.lastUsedAt.getTime() > LAST_USED_WRITE_INTERVAL_MS
    ) {
      await this.prisma.client.mcpToken.update({
        where: { tokenHash },
        data: { lastUsedAt: new Date() },
      });
    }

    return { userId: record.userId, scopes, name: record.name };
  }

  maxLifetimeDays(): number {
    const configured = this.config.get<number>('MCP_TOKEN_TTL_DAYS', DEFAULT_TTL_DAYS);
    if (typeof configured !== 'number' || !Number.isFinite(configured)) return DEFAULT_TTL_DAYS;
    return Math.min(Math.max(Math.trunc(configured), 1), 365);
  }
}
