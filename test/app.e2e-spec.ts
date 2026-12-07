import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { createHmac } from 'node:crypto';
import request from 'supertest';
import { App } from 'supertest/types.js';
import 'dotenv/config';
import { AllExceptionsFilter } from './../src/common/filters/http-exception.filter.js';
import {
  defaultCacheControl,
  privateCacheControl,
} from './../src/common/http/cache-control.js';
import { AppModule } from './../src/app.module.js';
import { PrismaService } from './../src/database/prisma.service.js';
import type { DesignSystemConfigV1 } from './../src/color-engine/types.js';

function signAccessToken(userId: string): string {
  const secret = process.env['JWT_SECRET'];
  if (!secret) throw new Error('JWT_SECRET is not set');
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
  return `${header}.${payload}.${signature}`;
}

const config: DesignSystemConfigV1 = {
  schemaVersion: 1,
  baseColors: { primary: '#f97316', secondary: null, accent: null },
  harmonyMode: 'analogous',
  overrides: {},
  locks: [],
  themeModes: { light: true, dark: true },
  neutralTint: 'warm',
};

describe('AppController (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let accessToken: string;
  let otherAccessToken: string;
  let userIds: string[] = [];

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.use(defaultCacheControl);
    app.use(privateCacheControl);
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }),
    );
    app.useGlobalFilters(new AllExceptionsFilter());
    await app.init();

    prisma = moduleFixture.get(PrismaService);

    const user = await prisma.client.user.upsert({
      where: { email: 'app-e2e-user@example.com' },
      create: { email: 'app-e2e-user@example.com', name: 'App E2E User' },
      update: {},
    });
    const otherUser = await prisma.client.user.upsert({
      where: { email: 'app-e2e-other-user@example.com' },
      create: { email: 'app-e2e-other-user@example.com', name: 'Other E2E User' },
      update: {},
    });
    userIds = [user.id, otherUser.id];
    accessToken = signAccessToken(user.id);
    otherAccessToken = signAccessToken(otherUser.id);

    await prisma.client.mcpToken.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.client.designSystem.deleteMany({ where: { userId: { in: userIds } } });
  });

  afterAll(async () => {
    if (prisma) {
      await prisma.client.mcpToken.deleteMany({ where: { userId: { in: userIds } } });
      await prisma.client.designSystem.deleteMany({ where: { userId: { in: userIds } } });
    }
    await app.close();
  });

  describe('Root', () => {
    it('GET / serves the static landing page with noindex', async () => {
      const response = await request(app.getHttpServer())
        .get('/')
        .expect(200)
        .expect('Content-Type', /text\/html/);

      expect(response.headers['x-robots-tag']).toBe('noindex');
      expect(response.text).toContain("Designer's Room API");
      expect(response.text).toContain('GET /presets');
    });
  });

  describe('Health', () => {
    it('GET /health/live returns ok', () => {
      return request(app.getHttpServer())
        .get('/health/live')
        .expect(200)
        .expect({ status: 'ok' });
    });
  });

  describe('Auth flow', () => {
    it('POST /auth/refresh returns 401 without a refresh cookie', () => {
      return request(app.getHttpServer()).post('/auth/refresh').expect(401);
    });
  });

  describe('Users', () => {
    it('GET /users/me returns profile', async () => {
      const res = await request(app.getHttpServer())
        .get('/users/me')
        .set('Authorization', `Bearer ${accessToken}`)
        .expect(200);

      expect(res.body).toHaveProperty('email');
      expect(res.body).not.toHaveProperty('password');
      expect(res.headers['cache-control']).toContain('private');
    });

    it('GET /users/me returns 401 without token', () => {
      return request(app.getHttpServer()).get('/users/me').expect(401);
    });
  });

  describe('Presets', () => {
    it('GET /presets is public and cacheable', async () => {
      const res = await request(app.getHttpServer()).get('/presets').expect(200);

      expect(Array.isArray(res.body)).toBe(true);
      expect(res.headers['cache-control']).toContain('public');
    });
  });

  describe('Design systems', () => {
    let id: string;
    let slug: string;

    it('requires authentication', () => {
      return request(app.getHttpServer()).get('/design-systems').expect(401);
    });

    it('rejects an invalid config with 400', () => {
      return request(app.getHttpServer())
        .post('/design-systems')
        .set('Authorization', `Bearer ${accessToken}`)
        .send({ name: 'Invalid', config: { ...config, schemaVersion: 2 } })
        .expect(400);
    });

    it('creates a private design system with version 1', async () => {
      const res = await request(app.getHttpServer())
        .post('/design-systems')
        .set('Authorization', `Bearer ${accessToken}`)
        .send({ name: 'E2E palette', config })
        .expect(201);

      id = res.body.id as string;
      slug = res.body.slug as string;
      expect(id).toBeTruthy();
      expect(slug).toBeTruthy();
      expect(res.body.visibility).toBe('private');
      expect(res.body.latestVersionNo).toBe(1);
      expect(res.headers['cache-control']).toContain('no-store');
    });

    it('lists and reads only the owner\'s systems', async () => {
      const list = await request(app.getHttpServer())
        .get('/design-systems')
        .set('Authorization', `Bearer ${accessToken}`)
        .expect(200);
      expect(list.body.items).toEqual(expect.arrayContaining([expect.objectContaining({ id })]));
      expect(list.body).toHaveProperty('nextCursor');

      await request(app.getHttpServer())
        .get(`/design-systems/${id}`)
        .set('Authorization', `Bearer ${otherAccessToken}`)
        .expect(404);

      const read = await request(app.getHttpServer())
        .get(`/design-systems/${id}`)
        .set('Authorization', `Bearer ${accessToken}`)
        .expect(200);
      expect(read.body.latestVersionNo).toBe(1);
      expect(read.body.config.baseColors.primary).toBe('#f97316');
    });

    it('writes an explicit version snapshot on request', async () => {
      const updatedConfig: DesignSystemConfigV1 = {
        ...config,
        baseColors: { primary: '#0284c7', secondary: null, accent: null },
      };
      const res = await request(app.getHttpServer())
        .patch(`/design-systems/${id}`)
        .set('Authorization', `Bearer ${accessToken}`)
        .send({ config: updatedConfig, snapshot: true })
        .expect(200);

      expect(res.body.latestVersionNo).toBe(2);
      expect(res.body.config.baseColors.primary).toBe('#0284c7');
    });

    it('does not snapshot without a config payload', () => {
      return request(app.getHttpServer())
        .patch(`/design-systems/${id}`)
        .set('Authorization', `Bearer ${accessToken}`)
        .send({ name: 'Renamed', snapshot: true })
        .expect(400);
    });

    it('publishes a cacheable public view without owner metadata', async () => {
      await request(app.getHttpServer())
        .patch(`/design-systems/${id}`)
        .set('Authorization', `Bearer ${accessToken}`)
        .send({ visibility: 'public' })
        .expect(200);

      const res = await request(app.getHttpServer()).get(`/s/${slug}`).expect(200);
      expect(res.body.id).toBe(id);
      expect(res.body.config).toBeTruthy();
      expect(res.body).not.toHaveProperty('userId');
      expect(res.headers['cache-control']).toContain('public');
    });

    it('forks a public system into the other user\'s private collection', async () => {
      const res = await request(app.getHttpServer())
        .post(`/design-systems/${id}/fork`)
        .set('Authorization', `Bearer ${otherAccessToken}`)
        .send({ name: 'Forked palette' })
        .expect(201);

      expect(res.body.forkedFromId).toBe(id);
      expect(res.body.visibility).toBe('private');
      expect(res.body.slug).not.toBe(slug);
    });

    it('generates a server-side export', async () => {
      const res = await request(app.getHttpServer())
        .get(`/design-systems/${id}/export?format=css`)
        .set('Authorization', `Bearer ${accessToken}`)
        .expect(200)
        .expect('Content-Type', /application\/json/);

      expect(res.body.format).toBe('css');
      expect(res.body.filename).toContain('.css');
      expect(res.body.content).toContain(':root {');
      expect(res.body.content).toContain('--color-primary-600:');
    });
  });

  describe('MCP', () => {
    let writeToken: string;
    let writeTokenId: string;
    let readToken: string;
    let createdSystemId: string | undefined;

    const rpc = (token: string, body: Record<string, unknown>) =>
      request(app.getHttpServer())
        .post('/mcp')
        .set('Authorization', `Bearer ${token}`)
        .set('Accept', 'application/json, text/event-stream')
        .send(body);

    it('creates a scoped token and returns the raw value only once', async () => {
      const res = await request(app.getHttpServer())
        .post('/mcp/tokens')
        .set('Authorization', `Bearer ${accessToken}`)
        .send({ name: 'E2E AI client', scopes: ['read', 'write'], expiresInDays: 1 })
        .expect(201);

      expect(res.body.token).toMatch(/^drm_[A-Za-z0-9_-]{43}$/);
      expect(res.body.warning).toMatch(/not be shown again/i);
      expect(res.body.scopes).toEqual(['read', 'write']);
      writeToken = res.body.token as string;
      writeTokenId = res.body.id as string;

      const list = await request(app.getHttpServer())
        .get('/mcp/tokens')
        .set('Authorization', `Bearer ${accessToken}`)
        .expect(200);
      const summary = (list.body as Array<Record<string, unknown>>).find(
        (item) => item.id === writeTokenId,
      );
      expect(summary).toBeTruthy();
      expect(summary).not.toHaveProperty('token');
      expect(summary).not.toHaveProperty('tokenHash');
      expect(summary!['tokenPrefix']).toBe(writeToken.slice(0, 12));
    });

    it('creates a read-only token for scope checks', async () => {
      const res = await request(app.getHttpServer())
        .post('/mcp/tokens')
        .set('Authorization', `Bearer ${accessToken}`)
        .send({ name: 'E2E read client', scopes: ['read'] })
        .expect(201);

      readToken = res.body.token as string;
    });

    it('rejects the web session JWT at the MCP endpoint', async () => {
      const res = await rpc(accessToken, {
        jsonrpc: '2.0',
        id: 1,
        method: 'ping',
      }).expect(401);

      expect(res.headers['www-authenticate']).toContain('designers-room-mcp');
    });

    it('initializes JSON-RPC and returns the protocol header', async () => {
      const res = await rpc(writeToken, {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'e2e', version: '1.0.0' },
        },
      }).expect(200);

      expect(res.headers['mcp-protocol-version']).toBe('2025-03-26');
      expect(res.body.result.protocolVersion).toBe('2025-03-26');
      expect(res.body.result.capabilities.tools).toEqual({ listChanged: false });
      expect(res.body.result.serverInfo.name).toBe('designers-room');
    });

    it('acknowledges notifications with 202 and no body', async () => {
      const res = await rpc(writeToken, {
        jsonrpc: '2.0',
        method: 'notifications/initialized',
      }).expect(202);

      expect(res.text).toBe('');
    });

    it('lists only tools allowed by the token scopes', async () => {
      const writeList = await rpc(writeToken, {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/list',
      }).expect(200);
      const writeNames = (writeList.body.result.tools as Array<{ name: string }>).map(
        (tool) => tool.name,
      );
      expect(writeNames).toContain('create_color_system');
      expect(writeNames).toContain('get_color_system');

      const readList = await rpc(readToken, {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/list',
      }).expect(200);
      const readNames = (readList.body.result.tools as Array<{ name: string }>).map(
        (tool) => tool.name,
      );
      expect(readNames).toContain('get_color_system');
      expect(readNames).not.toContain('create_color_system');
    });

    it('refuses write tools for a read-only token', async () => {
      const res = await rpc(readToken, {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: {
          name: 'create_color_system',
          arguments: { name: 'Not allowed', brandColors: { primary: '#2563eb' } },
        },
      }).expect(200);

      expect(res.body.result.isError).toBe(true);
      expect(res.body.result.content[0].text).toMatch(/"write" scope/);
    });

    it('creates a palette from brand colors with a write token', async () => {
      const res = await rpc(writeToken, {
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: {
          name: 'create_color_system',
          arguments: {
            name: 'MCP e2e palette',
            brandColors: { primary: '#0ea5e9', harmonyMode: 'analogous' },
          },
        },
      }).expect(200);

      expect(res.body.result.isError).toBeUndefined();
      createdSystemId = res.body.result.structuredContent.id as string;
      expect(createdSystemId).toBeTruthy();
      expect(res.body.result.structuredContent.url).toContain('/craftroom?id=');

      await request(app.getHttpServer())
        .get(`/design-systems/${createdSystemId}`)
        .set('Authorization', `Bearer ${accessToken}`)
        .expect(200);
    });

    it('reads the created palette back through MCP', async () => {
      const res = await rpc(readToken, {
        jsonrpc: '2.0',
        id: 6,
        method: 'tools/call',
        params: { name: 'get_color_system', arguments: { id: createdSystemId } },
      }).expect(200);

      expect(res.body.result.isError).toBeUndefined();
      expect(res.body.result.structuredContent.id).toBe(createdSystemId);
      expect(res.body.result.structuredContent.config.baseColors.primary).toBe('#0ea5e9');
    });

    it('answers GET with 405 and DELETE with 204', async () => {
      const get = await request(app.getHttpServer())
        .get('/mcp')
        .set('Authorization', `Bearer ${writeToken}`)
        .expect(405);
      expect(get.headers['allow']).toBe('POST, DELETE');

      await request(app.getHttpServer())
        .delete('/mcp')
        .set('Authorization', `Bearer ${writeToken}`)
        .expect(204);
    });

    it('revokes a token and rejects it afterwards', async () => {
      await request(app.getHttpServer())
        .delete(`/mcp/tokens/${writeTokenId}`)
        .set('Authorization', `Bearer ${accessToken}`)
        .expect(204);

      await rpc(writeToken, { jsonrpc: '2.0', id: 7, method: 'ping' }).expect(401);

      await request(app.getHttpServer())
        .delete(`/mcp/tokens/${writeTokenId}`)
        .set('Authorization', `Bearer ${accessToken}`)
        .expect(204);
    });
  });
});
