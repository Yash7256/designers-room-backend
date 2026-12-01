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

    await prisma.client.designSystem.deleteMany({ where: { userId: { in: userIds } } });
  });

  afterAll(async () => {
    if (prisma) {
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
});
