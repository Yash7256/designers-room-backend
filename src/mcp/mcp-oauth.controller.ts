import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Req,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { Request, Response } from 'express';
import { Public } from '../auth/decorators/public.decorator.js';
import { PrismaService } from '../database/prisma.service.js';

const ACCESS_TTL_SECONDS = 15 * 60;
const REFRESH_TTL_SECONDS = 30 * 24 * 60 * 60;
const CODE_TTL_MS = 60 * 1000;
const ALLOWED_SCOPES = new Set(['read', 'write']);
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const randomToken = (prefix: string) => `${prefix}${randomBytes(32).toString('base64url')}`;

type SignedRequest = {
  clientId: string;
  redirectUri: string;
  state: string;
  scopes: string[];
  codeChallenge: string;
  resource: string;
  expiresAt: number;
};

@Controller()
export class McpOAuthController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  @Get('mcp/oauth/grants')
  async listUserGrants(@Req() req: Request & { user: { userId: string } }) {
    const grants = await this.prisma.client.mcpOAuthGrant.findMany({
      where: { userId: req.user.userId },
      select: {
        id: true,
        scopes: true,
        createdAt: true,
        lastUsedAt: true,
        revokedAt: true,
        accessExpiresAt: true,
        client: { select: { name: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
    return grants.map((grant) => ({
      id: grant.id,
      clientName: grant.client.name,
      scopes: grant.scopes.filter((scope) => ALLOWED_SCOPES.has(scope)),
      createdAt: grant.createdAt,
      lastUsedAt: grant.lastUsedAt,
      revokedAt: grant.revokedAt,
      accessExpiresAt: grant.accessExpiresAt,
    }));
  }

  @Post('mcp/oauth/grants/:id/revoke')
  @HttpCode(HttpStatus.NO_CONTENT)
  async revokeUserGrant(@Req() req: Request & { user: { userId: string } }, @Param('id') id: string) {
    await this.prisma.client.mcpOAuthGrant.updateMany({
      where: { id, userId: req.user.userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  @Get('.well-known/oauth-protected-resource')
  @Public()
  protectedResource(@Req() req: Request) {
    const issuer = this.origin(req);
    return {
      resource: `${issuer}/mcp`,
      authorization_servers: [issuer],
      bearer_methods_supported: ['header'],
      scopes_supported: ['read', 'write'],
    };
  }

  @Get('.well-known/oauth-protected-resource/mcp')
  @Public()
  protectedMcpResource(@Req() req: Request) {
    return this.protectedResource(req);
  }

  @Get('.well-known/oauth-authorization-server')
  @Public()
  authorizationServer(@Req() req: Request) {
    const issuer = this.origin(req);
    return {
      issuer,
      authorization_endpoint: `${issuer}/oauth/authorize`,
      token_endpoint: `${issuer}/oauth/token`,
      registration_endpoint: `${issuer}/oauth/register`,
      revocation_endpoint: `${issuer}/oauth/revoke`,
      response_types_supported: ['code'],
      response_modes_supported: ['query'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      token_endpoint_auth_methods_supported: ['none'],
      code_challenge_methods_supported: ['S256'],
      scopes_supported: ['read', 'write', 'offline_access'],
    };
  }

  @Post('oauth/register')
  @Public()
  @HttpCode(HttpStatus.CREATED)
  async register(@Body() body: Record<string, unknown>) {
    const name = typeof body['client_name'] === 'string' ? body['client_name'].trim() : '';
    const redirectUris = body['redirect_uris'];
    if (!name || name.length > 100 || !Array.isArray(redirectUris) || redirectUris.length < 1 || redirectUris.length > 20) {
      throw new BadRequestException('client_name and redirect_uris are required.');
    }
    const redirects = redirectUris.filter((value): value is string => typeof value === 'string');
    if (redirects.length !== redirectUris.length || redirects.some((uri) => !this.validRedirect(uri))) {
      throw new BadRequestException('Every redirect URI must be an absolute HTTPS URL or localhost loopback URL.');
    }
    const clientId = randomUUID();
    await this.prisma.client.mcpOAuthClient.create({
      data: { clientId, name, redirectUris: [...new Set(redirects)] },
    });
    return {
      client_id: clientId,
      client_id_issued_at: Math.floor(Date.now() / 1000),
      client_name: name,
      redirect_uris: [...new Set(redirects)],
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
    };
  }

  @Get('oauth/authorize')
  @Public()
  async authorize(@Req() req: Request, @Res() res: Response) {
    const query = req.query as Record<string, string | undefined>;
    const clientId = query['client_id'];
    const redirectUri = query['redirect_uri'];
    const state = query['state'];
    const codeChallenge = query['code_challenge'];
    const resource = query['resource'];
    if ([clientId, redirectUri, codeChallenge].some((value) => typeof value !== 'string')) {
      throw new BadRequestException('Invalid authorization request.');
    }
    const client = clientId
      ? await this.prisma.client.mcpOAuthClient.findUnique({ where: { clientId } })
      : null;
    if (!clientId || !client || !redirectUri || !client.redirectUris.includes(redirectUri)) {
      throw new BadRequestException('Unknown client or redirect_uri.');
    }
    if (query['response_type'] !== 'code' || query['code_challenge_method'] !== 'S256' || !codeChallenge || !/^[A-Za-z0-9_-]{43,128}$/.test(codeChallenge)) {
      throw new BadRequestException('Authorization code flow with PKCE S256 is required.');
    }
    const origin = this.origin(req);
    if (resource && resource !== `${origin}/mcp`) throw new BadRequestException('Invalid resource parameter.');
    const requestedScopes = (query['scope'] ?? 'read write offline_access').split(/\s+/).filter(Boolean);
    if (requestedScopes.length > 8 || requestedScopes.some((scope) => !ALLOWED_SCOPES.has(scope) && scope !== 'offline_access')) {
      throw new BadRequestException('The requested scope is not supported.');
    }
    const scopes = [...new Set(requestedScopes)];
    if (!scopes.some((scope) => ALLOWED_SCOPES.has(scope))) {
      throw new BadRequestException('Request at least one of the read or write scopes.');
    }
    const signed: SignedRequest = {
      clientId,
      redirectUri,
      state: state ?? '',
      scopes,
      codeChallenge,
      resource: `${origin}/mcp`,
      expiresAt: Date.now() + 5 * 60 * 1000,
    };
    const requestToken = this.signRequest(signed);
    const webUrl = this.config.get<string>('WEB_APP_URL', 'http://localhost:5173').replace(/\/$/, '');
    return res.redirect(302, `${webUrl}/mcp/authorize?request=${encodeURIComponent(requestToken)}&client=${encodeURIComponent(client.name)}&scope=${encodeURIComponent(scopes.join(' '))}`);
  }

  // The app's authenticated consent screen calls this after the user approves.
  @Post('mcp/oauth/decision')
  @HttpCode(HttpStatus.OK)
  async decision(
    @Req() req: Request & { user: { userId: string } },
    @Body() body: { requestToken?: unknown; approved?: unknown },
  ) {
    if (typeof body.requestToken !== 'string' || typeof body.approved !== 'boolean') {
      throw new BadRequestException('Invalid OAuth decision.');
    }
    const data = this.verifyRequest(body.requestToken);
    const client = await this.prisma.client.mcpOAuthClient.findUnique({ where: { clientId: data.clientId } });
    if (!client || !client.redirectUris.includes(data.redirectUri)) throw new BadRequestException('OAuth request is no longer valid.');
    const destination = new URL(data.redirectUri);
    if (!body.approved) {
      destination.searchParams.set('error', 'access_denied');
      destination.searchParams.set('error_description', 'The user denied access.');
      if (data.state) destination.searchParams.set('state', data.state);
      return { redirectUrl: destination.toString() };
    }
    const code = randomToken('drm_code_');
    await this.prisma.client.mcpOAuthCode.create({
      data: {
        codeHash: hash(code),
        clientId: data.clientId,
        userId: req.user.userId,
        redirectUri: data.redirectUri,
        scopes: data.scopes,
        codeChallenge: data.codeChallenge,
        codeChallengeMethod: 'S256',
        resource: data.resource,
        expiresAt: new Date(Date.now() + CODE_TTL_MS),
      },
    });
    destination.searchParams.set('code', code);
    if (data.state) destination.searchParams.set('state', data.state);
    return { redirectUrl: destination.toString() };
  }

  @Post('oauth/token')
  @Public()
  @HttpCode(HttpStatus.OK)
  async token(@Body() body: Record<string, unknown>, @Res({ passthrough: true }) res: Response) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Pragma', 'no-cache');
    if (body['grant_type'] === 'authorization_code') return this.exchangeCode(body);
    if (body['grant_type'] === 'refresh_token') return this.rotateRefresh(body);
    throw new BadRequestException({ error: 'unsupported_grant_type' });
  }

  @Post('oauth/revoke')
  @Public()
  @HttpCode(HttpStatus.OK)
  async revoke(@Body() body: Record<string, unknown>) {
    const token = body['token'];
    if (typeof token === 'string') {
      await this.prisma.client.mcpOAuthGrant.updateMany({
        where: { OR: [{ accessTokenHash: hash(token) }, { refreshTokenHash: hash(token) }], revokedAt: null },
        data: { revokedAt: new Date() },
      });
    }
    return {};
  }

  private async exchangeCode(body: Record<string, unknown>) {
    const code = body['code'];
    const clientId = body['client_id'];
    const redirectUri = body['redirect_uri'];
    const verifier = body['code_verifier'];
    if (typeof code !== 'string' || typeof clientId !== 'string' || typeof redirectUri !== 'string' || typeof verifier !== 'string') {
      throw new BadRequestException({ error: 'invalid_request' });
    }
    const record = await this.prisma.client.mcpOAuthCode.findUnique({ where: { codeHash: hash(code) } });
    if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) throw new UnauthorizedException({ error: 'invalid_grant' });
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    if (!record || record.usedAt || record.expiresAt.getTime() <= Date.now() || record.clientId !== clientId || record.redirectUri !== redirectUri || record.codeChallenge !== challenge) {
      throw new UnauthorizedException({ error: 'invalid_grant' });
    }
    const claimed = await this.prisma.client.mcpOAuthCode.updateMany({ where: { id: record.id, usedAt: null }, data: { usedAt: new Date() } });
    if (claimed.count !== 1) throw new UnauthorizedException({ error: 'invalid_grant' });
    const accessToken = randomToken('drmoa_');
    const refreshToken = randomToken('drmor_');
    const now = Date.now();
    await this.prisma.client.mcpOAuthGrant.create({
      data: {
        userId: record.userId,
        clientId: record.clientId,
        scopes: record.scopes,
        accessTokenHash: hash(accessToken),
        refreshTokenHash: hash(refreshToken),
        accessExpiresAt: new Date(now + ACCESS_TTL_SECONDS * 1000),
        refreshExpiresAt: new Date(now + REFRESH_TTL_SECONDS * 1000),
      },
    });
    return { access_token: accessToken, token_type: 'Bearer', expires_in: ACCESS_TTL_SECONDS, refresh_token: refreshToken, scope: record.scopes.join(' ') };
  }

  private async rotateRefresh(body: Record<string, unknown>) {
    const raw = body['refresh_token'];
    const clientId = body['client_id'];
    if (typeof raw !== 'string' || typeof clientId !== 'string') throw new BadRequestException({ error: 'invalid_request' });
    const grant = await this.prisma.client.mcpOAuthGrant.findUnique({ where: { refreshTokenHash: hash(raw) } });
    if (!grant || grant.clientId !== clientId || grant.revokedAt || grant.refreshExpiresAt.getTime() <= Date.now()) throw new UnauthorizedException({ error: 'invalid_grant' });
    const accessToken = randomToken('drmoa_');
    const refreshToken = randomToken('drmor_');
    const updated = await this.prisma.client.mcpOAuthGrant.updateMany({
      where: { id: grant.id, refreshTokenHash: hash(raw), revokedAt: null },
      data: {
        accessTokenHash: hash(accessToken),
        refreshTokenHash: hash(refreshToken),
        accessExpiresAt: new Date(Date.now() + ACCESS_TTL_SECONDS * 1000),
        lastUsedAt: new Date(),
      },
    });
    if (updated.count !== 1) throw new UnauthorizedException({ error: 'invalid_grant' });
    return { access_token: accessToken, token_type: 'Bearer', expires_in: ACCESS_TTL_SECONDS, refresh_token: refreshToken, scope: grant.scopes.join(' ') };
  }

  private signRequest(data: SignedRequest): string {
    const body = Buffer.from(JSON.stringify(data)).toString('base64url');
    const signature = createHmac('sha256', this.config.getOrThrow<string>('JWT_SECRET')).update(body).digest('base64url');
    return `${body}.${signature}`;
  }

  private verifyRequest(token: string): SignedRequest {
    const [body, supplied] = token.split('.');
    if (!body || !supplied) throw new BadRequestException('OAuth request expired or invalid.');
    const expected = createHmac('sha256', this.config.getOrThrow<string>('JWT_SECRET')).update(body).digest();
    let actual: Buffer;
    try { actual = Buffer.from(supplied, 'base64url'); } catch { throw new BadRequestException('OAuth request expired or invalid.'); }
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) throw new BadRequestException('OAuth request expired or invalid.');
    const value = JSON.parse(Buffer.from(body, 'base64url').toString()) as SignedRequest;
    if (value.expiresAt <= Date.now()) throw new BadRequestException('OAuth request expired. Start the connection again.');
    return value;
  }

  private validRedirect(value: string): boolean {
    try {
      const url = new URL(value);
      if (url.hash || url.username || url.password) return false;
      if (url.protocol === 'https:') return true;
      return url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]');
    } catch { return false; }
  }

  private origin(req: Request): string {
    const configured = this.config.get<string>('MCP_PUBLIC_URL');
    if (configured) return configured.replace(/\/$/, '');
    if (this.config.get<string>('NODE_ENV') === 'production') return 'https://api.anviklabs.site';
    return `${req.protocol}://${req.get('host')}`;
  }
}
