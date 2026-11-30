import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppController } from './app.controller.js';

describe('AppController', () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [AppController],
    }).compile();

    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('serves a static HTML landing page with noindex', async () => {
    const response = await request(app.getHttpServer())
      .get('/')
      .expect(200)
      .expect('Content-Type', /text\/html/);

    expect(response.headers['x-robots-tag']).toBe('noindex');
    expect(response.text).toContain("Designer's Room API");
    expect(response.text).toContain('/health/live');
    expect(response.text).toContain('/health/ready');
    expect(response.text).not.toContain('/api/docs');
  });
});
