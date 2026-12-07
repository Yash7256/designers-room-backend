import { Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { PrismaService } from '../database/prisma.service.js';
import { AuditService } from './audit.service.js';
import type { FigmaIdentity } from './figma-oauth.service.js';
import type { GoogleIdentity } from './google.strategy.js';
import { TokenService } from './token.service.js';

type RequestMeta = { userAgent?: string; ipAddress?: string };

type AdminCandidate = {
  id: string;
  email: string;
  role: string;
  googleId?: string | null;
  adminGoogleId?: string | null;
};

function isUniqueConstraintError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2002';
}

@Injectable()
export class AuthService {
  constructor(
    private readonly jwtService: JwtService,
    private readonly tokens: TokenService,
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async loginWithGoogle(identity: GoogleIdentity, meta?: RequestMeta) {
    if (identity.emailVerified !== true) {
      await this.audit.logCritical({ action: 'LOGIN_REJECTED', ip: meta?.ipAddress, userAgent: meta?.userAgent, metadata: { provider: 'google', reason: 'email_not_verified' } });
      throw new UnauthorizedException('Google email is not verified');
    }

    const email = identity.email.toLowerCase().trim();

    const existingByGoogleId = await this.prisma.client.user.findUnique({
      where: { googleId: identity.googleId },
    });
    if (existingByGoogleId) {
      await this.verifyAdmin(existingByGoogleId, identity, meta);
      await this.pinAdmin(existingByGoogleId, identity, meta);
      await this.audit.logDeferred({ action: 'LOGIN_SUCCESS', userId: existingByGoogleId.id, ip: meta?.ipAddress, userAgent: meta?.userAgent, metadata: { provider: 'google' } });
      return this.issueTokens(existingByGoogleId.id, meta);
    }

    const existingByEmail = await this.prisma.client.user.findUnique({ where: { email } });
    if (!existingByEmail) {
      let user: { id: string };
      try {
        user = await this.prisma.client.user.create({
          data: { email, googleId: identity.googleId, name: identity.name },
        });
      } catch (error) {
        if (!isUniqueConstraintError(error)) throw error;

        // Another callback may have created or linked this identity after our
        // lookup. Resolve the winner instead of turning a legitimate first
        // login race into a generic server error.
        const concurrentByGoogleId = await this.prisma.client.user.findUnique({
          where: { googleId: identity.googleId },
        });
        if (concurrentByGoogleId) {
          await this.verifyAdmin(concurrentByGoogleId, identity, meta);
          await this.pinAdmin(concurrentByGoogleId, identity, meta);
          await this.audit.logDeferred({ action: 'LOGIN_SUCCESS', userId: concurrentByGoogleId.id, ip: meta?.ipAddress, userAgent: meta?.userAgent, metadata: { provider: 'google' } });
          return this.issueTokens(concurrentByGoogleId.id, meta);
        }

        const concurrentByEmail = await this.prisma.client.user.findUnique({ where: { email } });
        if (concurrentByEmail?.googleId) {
          await this.audit.logCritical({ action: 'LOGIN_REJECTED', userId: concurrentByEmail.id, ip: meta?.ipAddress, userAgent: meta?.userAgent, metadata: { provider: 'google', reason: 'google_id_mismatch' } });
          throw new UnauthorizedException('Account already linked to a different Google account');
        }
        throw error;
      }
      await this.audit.logDeferred({ action: 'LOGIN_SUCCESS', userId: user.id, ip: meta?.ipAddress, userAgent: meta?.userAgent, metadata: { provider: 'google' } });
      return this.issueTokens(user.id, meta);
    }

    if (existingByEmail.googleId == null) {
      // First login for a seeded admin: verify the configured email, then
      // bind the account to this Google `sub` so email alone can never claim it.
      await this.verifyAdmin(existingByEmail, identity, meta);
      const shouldPin = existingByEmail.role === 'ADMIN' && !existingByEmail.adminGoogleId;
      const user = await this.prisma.client.user.update({
        where: { id: existingByEmail.id },
        data: {
          googleId: identity.googleId,
          ...(shouldPin ? { adminGoogleId: identity.googleId } : {}),
        },
      });
      if (shouldPin) {
        await this.audit.logCritical({
          action: 'ADMIN_PINNED',
          userId: user.id,
          ip: meta?.ipAddress,
          userAgent: meta?.userAgent,
          metadata: { provider: 'google', googleSub: identity.googleId },
        });
      }
      await this.audit.logDeferred({ action: 'LOGIN_SUCCESS', userId: user.id, ip: meta?.ipAddress, userAgent: meta?.userAgent, metadata: { provider: 'google' } });
      return this.issueTokens(user.id, meta);
    }

    if (existingByEmail.googleId !== identity.googleId) {
      if (existingByEmail.role === 'ADMIN') {
        await this.audit.logCritical({
          action: 'ADMIN_LOGIN_REJECTED',
          userId: existingByEmail.id,
          ip: meta?.ipAddress,
          userAgent: meta?.userAgent,
          metadata: { provider: 'google', reason: 'google_sub_mismatch', googleSub: identity.googleId },
        });
      } else {
        await this.audit.logCritical({
          action: 'LOGIN_REJECTED',
          ip: meta?.ipAddress,
          userAgent: meta?.userAgent,
          metadata: { provider: 'google', reason: 'google_id_mismatch', userId: existingByEmail.id },
        });
      }
      throw new UnauthorizedException('Account already linked to a different Google account');
    }

    await this.verifyAdmin(existingByEmail, identity, meta);
    await this.pinAdmin(existingByEmail, identity, meta);
    await this.audit.logDeferred({ action: 'LOGIN_SUCCESS', userId: existingByEmail.id, ip: meta?.ipAddress, userAgent: meta?.userAgent, metadata: { provider: 'google' } });
    return this.issueTokens(existingByEmail.id, meta);
  }

  /**
   * Figma is a secondary login provider. It can create accounts and link to an
   * existing email, but ADMIN accounts must keep using Google so the
   * `adminGoogleId` pin remains the only way to authenticate an administrator.
   */
  async loginWithFigma(identity: FigmaIdentity, meta?: RequestMeta) {
    const email = identity.email.toLowerCase().trim();

    const existingByFigmaId = await this.prisma.client.user.findUnique({
      where: { figmaId: identity.figmaId },
    });
    if (existingByFigmaId) {
      await this.rejectFigmaAdmin(existingByFigmaId, meta);
      await this.audit.logDeferred({ action: 'LOGIN_SUCCESS', userId: existingByFigmaId.id, ip: meta?.ipAddress, userAgent: meta?.userAgent, metadata: { provider: 'figma' } });
      return this.issueTokens(existingByFigmaId.id, meta);
    }

    const existingByEmail = await this.prisma.client.user.findUnique({ where: { email } });
    if (!existingByEmail) {
      let user: { id: string };
      try {
        user = await this.prisma.client.user.create({
          data: { email, figmaId: identity.figmaId, name: identity.name },
        });
      } catch (error) {
        if (!isUniqueConstraintError(error)) throw error;

        // Resolve a concurrent first login instead of surfacing a unique
        // constraint error to the user.
        const concurrentByFigmaId = await this.prisma.client.user.findUnique({
          where: { figmaId: identity.figmaId },
        });
        if (concurrentByFigmaId) {
          await this.rejectFigmaAdmin(concurrentByFigmaId, meta);
          await this.audit.logDeferred({ action: 'LOGIN_SUCCESS', userId: concurrentByFigmaId.id, ip: meta?.ipAddress, userAgent: meta?.userAgent, metadata: { provider: 'figma' } });
          return this.issueTokens(concurrentByFigmaId.id, meta);
        }

        const concurrentByEmail = await this.prisma.client.user.findUnique({ where: { email } });
        if (concurrentByEmail?.figmaId) {
          await this.audit.logCritical({ action: 'LOGIN_REJECTED', userId: concurrentByEmail.id, ip: meta?.ipAddress, userAgent: meta?.userAgent, metadata: { provider: 'figma', reason: 'figma_id_mismatch' } });
          throw new UnauthorizedException('Account already linked to a different Figma account');
        }
        throw error;
      }
      await this.audit.logDeferred({ action: 'LOGIN_SUCCESS', userId: user.id, ip: meta?.ipAddress, userAgent: meta?.userAgent, metadata: { provider: 'figma' } });
      return this.issueTokens(user.id, meta);
    }

    await this.rejectFigmaAdmin(existingByEmail, meta);

    if (existingByEmail.figmaId == null) {
      // Match Google's email-first linking so one person does not end up with
      // two accounts. Figma accounts are not admin-eligible (checked above).
      const user = await this.prisma.client.user.update({
        where: { id: existingByEmail.id },
        data: { figmaId: identity.figmaId },
      });
      await this.audit.logDeferred({ action: 'LOGIN_SUCCESS', userId: user.id, ip: meta?.ipAddress, userAgent: meta?.userAgent, metadata: { provider: 'figma' } });
      return this.issueTokens(user.id, meta);
    }

    if (existingByEmail.figmaId !== identity.figmaId) {
      await this.audit.logCritical({
        action: 'LOGIN_REJECTED',
        userId: existingByEmail.id,
        ip: meta?.ipAddress,
        userAgent: meta?.userAgent,
        metadata: { provider: 'figma', reason: 'figma_id_mismatch' },
      });
      throw new UnauthorizedException('Account already linked to a different Figma account');
    }

    await this.audit.logDeferred({ action: 'LOGIN_SUCCESS', userId: existingByEmail.id, ip: meta?.ipAddress, userAgent: meta?.userAgent, metadata: { provider: 'figma' } });
    return this.issueTokens(existingByEmail.id, meta);
  }

  async refresh(raw: string | undefined, meta?: RequestMeta) {
    if (!raw) throw new UnauthorizedException('Invalid refresh token');
    try {
      const rotated = await this.tokens.rotate(raw, meta);
      await this.audit.logDeferred({ action: 'TOKEN_REFRESH', userId: rotated.userId, ip: meta?.ipAddress, userAgent: meta?.userAgent });
      return { access_token: this.jwtService.sign({ sub: rotated.userId, typ: 'access' }), refresh_token: rotated.raw, userId: rotated.userId };
    } catch (error) {
      if (error instanceof UnauthorizedException && error.message === 'Refresh token reuse detected') await this.audit.logCritical({ action: 'TOKEN_REUSE_DETECTED', ip: meta?.ipAddress, userAgent: meta?.userAgent });
      throw error;
    }
  }

  async logout(raw?: string) { await this.tokens.revoke(raw); return { success: true }; }
  auditLogout(userId?: string) { this.audit.log({ action: 'LOGOUT', userId }); }
  async logoutAll(userId: string) { await this.tokens.revokeAll(userId); await this.audit.logCritical({ action: 'LOGOUT_ALL', userId }); return { success: true }; }
  metadata(req: import('express').Request): RequestMeta { return this.tokens.metadata(req); }

  /**
   * ADMIN accounts are pinned to Google. A Figma login can never authenticate
   * an administrator, even if it presents the configured admin email.
   */
  private async rejectFigmaAdmin(user: AdminCandidate, meta?: RequestMeta): Promise<void> {
    if (user.role !== 'ADMIN') return;

    await this.audit.logCritical({
      action: 'ADMIN_LOGIN_REJECTED',
      userId: user.id,
      ip: meta?.ipAddress,
      userAgent: meta?.userAgent,
      metadata: { provider: 'figma', reason: 'figma_not_permitted_for_admin' },
    });
    throw new UnauthorizedException('Admin access denied');
  }

  private async verifyAdmin(user: AdminCandidate, identity: GoogleIdentity, meta?: RequestMeta): Promise<void> {
    if (user.role !== 'ADMIN') return;

    const adminEmail = process.env.ADMIN_EMAIL?.toLowerCase().trim();
    const emailMatches = Boolean(
      adminEmail &&
      user.email.toLowerCase().trim() === adminEmail &&
      identity.email.toLowerCase().trim() === adminEmail,
    );
    const pinnedSubMatches =
      (!user.adminGoogleId || user.adminGoogleId === identity.googleId) &&
      (!user.googleId || user.googleId === identity.googleId);

    if (emailMatches && pinnedSubMatches) return;

    await this.audit.logCritical({
      action: 'ADMIN_LOGIN_REJECTED',
      userId: user.id,
      ip: meta?.ipAddress,
      userAgent: meta?.userAgent,
      metadata: {
        provider: 'google',
        reason: emailMatches ? 'admin_google_sub_mismatch' : 'admin_email_mismatch',
        googleSub: identity.googleId,
      },
    });
    throw new UnauthorizedException('Admin access denied');
  }

  private async pinAdmin(user: AdminCandidate, identity: GoogleIdentity, meta?: RequestMeta): Promise<void> {
    if (user.role !== 'ADMIN' || user.adminGoogleId) return;

    await this.prisma.client.user.update({
      where: { id: user.id },
      data: { adminGoogleId: identity.googleId },
    });
    await this.audit.logCritical({
      action: 'ADMIN_PINNED',
      userId: user.id,
      ip: meta?.ipAddress,
      userAgent: meta?.userAgent,
      metadata: { provider: 'google', googleSub: identity.googleId },
    });
  }

  private async issueTokens(userId: string, meta?: RequestMeta) {
    const { raw } = await this.tokens.issueRefreshToken(userId, undefined, undefined, meta);
    return { access_token: this.jwtService.sign({ sub: userId, typ: 'access' }), refresh_token: raw };
  }
}
