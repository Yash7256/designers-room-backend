import { Test } from '@nestjs/testing';
import { beforeAll, describe, expect, it, vi } from 'vitest';

const env = {
  DATABASE_URL: 'postgresql://user:pass@localhost:5432/test',
  JWT_SECRET: 'a'.repeat(64),
  OAUTH_STATE_SECRET: 'b'.repeat(64),
  REFRESH_TOKEN_SECRET: 'c'.repeat(64),
  CRON_SECRET: 'd'.repeat(64),
  GOOGLE_CLIENT_ID: 'test-client',
  GOOGLE_CLIENT_SECRET: 'test-secret',
  GOOGLE_CALLBACK_URL: 'http://localhost:3000/auth/google/callback',
  ADMIN_EMAIL: 'admin@example.com',
};

describe('AppModule dependency injection', () => {
  let appModule: typeof import('./app.module.js').AppModule;

  beforeAll(async () => {
    for (const [key, value] of Object.entries(env)) {
      vi.stubEnv(key, value);
    }
    appModule = (await import('./app.module.js')).AppModule;
  });

  it('resolves all providers including the global RolesGuard', async () => {
    const module = await Test.createTestingModule({ imports: [appModule] }).compile();
    expect(module).toBeDefined();
  });
});
