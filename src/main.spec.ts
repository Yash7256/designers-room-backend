import { ValidationPipe } from '@nestjs/common';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PRODUCTION_CORS_ORIGIN } from './config/env.validation.js';

const mocks = vi.hoisted(() => ({
  create: vi.fn(),
  createDocument: vi.fn(() => ({ openapi: '3.0.0' })),
  setup: vi.fn(),
}));

vi.mock('@nestjs/core', () => ({
  NestFactory: { create: mocks.create },
}));

vi.mock('./app.module.js', () => ({ AppModule: class AppModule {} }));

vi.mock('@nestjs/swagger', () => ({
  DocumentBuilder: class DocumentBuilder {
    setTitle() {
      return this;
    }
    setVersion() {
      return this;
    }
    addBearerAuth() {
      return this;
    }
    build() {
      return { openapi: '3.0.0' };
    }
  },
  SwaggerModule: {
    createDocument: mocks.createDocument,
    setup: mocks.setup,
  },
}));

type MainModule = typeof import('./main.js');
type CreateNestApp = MainModule['createNestApp'];
type Bootstrap = MainModule['bootstrap'];

describe('createNestApp Swagger setup', () => {
  let createNestApp: CreateNestApp;
  let bootstrap: Bootstrap;

  beforeAll(async () => {
    // Prevent main.ts from auto-booting a listening server during the test.
    vi.stubEnv('VERCEL', '1');
    ({ bootstrap, createNestApp } = await import('./main.js'));
  });

  beforeEach(() => {
    mocks.create.mockReset();
    mocks.createDocument.mockClear();
    mocks.setup.mockClear();
  });

  function setupApp(nodeEnv: string) {
    const values: Record<string, unknown> = {
      NODE_ENV: nodeEnv,
      CORS_ORIGINS: PRODUCTION_CORS_ORIGIN,
      OAUTH_STATE_SECRET: 'o'.repeat(32),
      ENABLE_APP_COMPRESSION: false,
      TRUST_PROXY: 0,
    };
    const config = {
      get: (key: string, fallback?: unknown) => values[key] ?? fallback,
      getOrThrow: (key: string) => values[key],
    };
    const app = {
      use: vi.fn(),
      get: vi.fn(() => config),
      getHttpAdapter: vi.fn(() => ({ getInstance: () => ({ set: vi.fn() }) })),
      enableCors: vi.fn(),
      useGlobalPipes: vi.fn(),
      useGlobalFilters: vi.fn(),
      enableShutdownHooks: vi.fn(),
      listen: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
    };
    mocks.create.mockResolvedValue(app);
    return app;
  }

  it('does not register Swagger in production', async () => {
    setupApp('production');

    await createNestApp();

    expect(mocks.createDocument).not.toHaveBeenCalled();
    expect(mocks.setup).not.toHaveBeenCalled();
  });

  it('registers the strict ValidationPipe globally', async () => {
    const app = setupApp('development');

    await createNestApp();

    expect(app.useGlobalPipes).toHaveBeenCalledOnce();
    const pipe = app.useGlobalPipes.mock.calls[0]![0] as ValidationPipe;
    expect(pipe).toBeInstanceOf(ValidationPipe);
    expect(pipe.validatorOptions).toMatchObject({
      whitelist: true,
      forbidNonWhitelisted: true,
    });
    expect(pipe.isTransformEnabled).toBe(true);
  });

  it('registers Swagger outside production', async () => {
    const app = setupApp('development');

    await createNestApp();

    expect(mocks.createDocument).toHaveBeenCalledOnce();
    expect(mocks.setup).toHaveBeenCalledWith('api/docs', app, { openapi: '3.0.0' });
  });

  it('closes the app when the port is already in use', async () => {
    const app = setupApp('development');
    app.listen.mockRejectedValueOnce(new Error('EADDRINUSE'));

    await expect(bootstrap()).rejects.toThrow('EADDRINUSE');

    expect(app.listen).toHaveBeenCalledWith(3000);
    expect(app.close).toHaveBeenCalledOnce();
  });
});
