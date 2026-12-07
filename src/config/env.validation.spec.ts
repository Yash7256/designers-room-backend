import { describe, expect, it } from 'vitest';
import {
  PRODUCTION_CORS_ORIGIN,
  PRODUCTION_FIGMA_CALLBACK_URL,
  PRODUCTION_GOOGLE_CALLBACK_URL,
  envValidationSchema,
} from './env.validation.js';

const base = {
  DATABASE_URL: 'postgresql://user:pass@localhost:5432/designers_room?schema=public',
  JWT_SECRET: 'a1b2c3d4e5f60718293a4b5c6d7e8f90112233445566778899aabbccddeeff0',
  OAUTH_STATE_SECRET: 'f0e1d2c3b4a5968778695a4b3c2d1e0f0123456789abcdef0123456789abcdef',
  REFRESH_TOKEN_SECRET: '0f1e2d3c4b5a69788796a5b4c3d2e1f0fedcba9876543210fedcba9876543210',
  CRON_SECRET: 'cafe1234beef5678cafe1234beef5678cafe1234beef5678cafe1234beef5678',
  GOOGLE_CLIENT_ID: 'client-id',
  GOOGLE_CLIENT_SECRET: 'client-secret',
  GOOGLE_CALLBACK_URL: 'https://api.example.com/auth/google/callback',
  ADMIN_EMAIL: 'admin@example.com',
  UPSTASH_REDIS_REST_URL: 'https://example.upstash.io',
  UPSTASH_REDIS_REST_TOKEN: 'upstash-token',
};

const productionBase = {
  ...base,
  DIRECT_DATABASE_URL: 'postgresql://user:pass@direct.example.com:5432/designers_room?schema=public',
  NODE_ENV: 'production',
  CORS_ORIGINS: PRODUCTION_CORS_ORIGIN,
  WEB_APP_URL: PRODUCTION_CORS_ORIGIN,
  GOOGLE_CALLBACK_URL: PRODUCTION_GOOGLE_CALLBACK_URL,
};

const productionRequiredKeys = [
  'DATABASE_URL',
  'DIRECT_DATABASE_URL',
  'JWT_SECRET',
  'OAUTH_STATE_SECRET',
  'REFRESH_TOKEN_SECRET',
  'CRON_SECRET',
  'GOOGLE_CLIENT_ID',
  'GOOGLE_CLIENT_SECRET',
  'GOOGLE_CALLBACK_URL',
  'ADMIN_EMAIL',
  'CORS_ORIGINS',
  'WEB_APP_URL',
] as const;

describe('envValidationSchema', () => {
  it('defaults DB_POOL_MAX to 3', () => {
    const { value, error } = envValidationSchema.validate(base);

    expect(error).toBeUndefined();
    expect(value.DB_POOL_MAX).toBe(3);
  });

  it('defaults app-level compression to false so Vercel edge handles it', () => {
    const { value, error } = envValidationSchema.validate(base);

    expect(error).toBeUndefined();
    expect(value.ENABLE_APP_COMPRESSION).toBe(false);
  });

  it('defaults EXPORT_DAILY_QUOTA to 50', () => {
    const { value, error } = envValidationSchema.validate(base);

    expect(error).toBeUndefined();
    expect(value.EXPORT_DAILY_QUOTA).toBe(50);
  });

  it('rejects EXPORT_DAILY_QUOTA outside 1-10000', () => {
    expect(envValidationSchema.validate({ ...base, EXPORT_DAILY_QUOTA: 0 }).error).toBeDefined();
    expect(envValidationSchema.validate({ ...base, EXPORT_DAILY_QUOTA: 10_001 }).error).toBeDefined();
  });

  it('rejects a direct database URL identical to the pooled URL in production', () => {
    const { error } = envValidationSchema.validate({
      ...productionBase,
      DIRECT_DATABASE_URL: productionBase.DATABASE_URL,
    });

    expect(error).toBeDefined();
    expect(error?.message).toContain('DIRECT_DATABASE_URL');
  });

  it('accepts the existing DATABASE_DIRECT_URL spelling as a production alias', () => {
    const expected = 'postgresql://user:pass@direct.example.com:5432/designers_room?schema=public';
    const { error, value } = envValidationSchema.validate({
      ...productionBase,
      DIRECT_DATABASE_URL: undefined,
      DATABASE_DIRECT_URL: expected,
    });

    expect(error).toBeUndefined();
    expect(value.DATABASE_DIRECT_URL).toBe(expected);
    expect(value.DIRECT_DATABASE_URL).toBeUndefined();
  });

  it('requires one direct database URL name in production', () => {
    const { error } = envValidationSchema.validate({
      ...productionBase,
      DIRECT_DATABASE_URL: undefined,
      DATABASE_DIRECT_URL: undefined,
    });

    expect(error).toBeDefined();
    expect(error?.message).toContain('DIRECT_DATABASE_URL is required');
  });

  it('rejects DB_POOL_MAX above 20', () => {
    const { error } = envValidationSchema.validate({ ...base, DB_POOL_MAX: 21 });

    expect(error).toBeDefined();
  });

  it('defaults WEB_APP_URL to localhost outside production', () => {
    const { value, error } = envValidationSchema.validate(base);

    expect(error).toBeUndefined();
    expect(value.WEB_APP_URL).toBe('http://localhost:3000');
  });

  it('defaults AUTHZ_CACHE_TTL_SECONDS to 5 seconds', () => {
    const { value, error } = envValidationSchema.validate(base);

    expect(error).toBeUndefined();
    expect(value.AUTHZ_CACHE_TTL_SECONDS).toBe(5);
  });

  it('rejects AUTHZ_CACHE_TTL_SECONDS above 300 seconds', () => {
    const { error } = envValidationSchema.validate({
      ...base,
      AUTHZ_CACHE_TTL_SECONDS: 301,
    });

    expect(error).toBeDefined();
  });

  it.each(['JWT_SECRET', 'OAUTH_STATE_SECRET', 'REFRESH_TOKEN_SECRET', 'CRON_SECRET'])(
    'requires %s to be at least 32 characters',
    (key) => {
      const { error } = envValidationSchema.validate({ ...base, [key]: 'too-short' });

      expect(error).toBeDefined();
      expect(error?.message).toContain(key);
    },
  );

  it('requires OAUTH_STATE_SECRET even when REFRESH_TOKEN_SECRET is present', () => {
    const withoutOAuthStateSecret = Object.fromEntries(
      Object.entries(base).filter(([key]) => key !== 'OAUTH_STATE_SECRET'),
    );
    const { error } = envValidationSchema.validate(withoutOAuthStateSecret);

    expect(error).toBeDefined();
    expect(error?.message).toContain('OAUTH_STATE_SECRET');
  });

  it.each([
    { values: { JWT_SECRET: base.OAUTH_STATE_SECRET }, expected: 'JWT_SECRET and OAUTH_STATE_SECRET' },
    { values: { JWT_SECRET: base.REFRESH_TOKEN_SECRET }, expected: 'JWT_SECRET and REFRESH_TOKEN_SECRET' },
    { values: { JWT_SECRET: base.CRON_SECRET }, expected: 'JWT_SECRET and CRON_SECRET' },
    { values: { OAUTH_STATE_SECRET: base.REFRESH_TOKEN_SECRET }, expected: 'OAUTH_STATE_SECRET and REFRESH_TOKEN_SECRET' },
    { values: { OAUTH_STATE_SECRET: base.CRON_SECRET }, expected: 'OAUTH_STATE_SECRET and CRON_SECRET' },
    { values: { REFRESH_TOKEN_SECRET: base.CRON_SECRET }, expected: 'REFRESH_TOKEN_SECRET and CRON_SECRET' },
  ])('rejects reused signing secrets', ({ values, expected }) => {
    const { error } = envValidationSchema.validate({ ...base, ...values });

    expect(error).toBeDefined();
    expect(error?.message).toContain(expected);
    expect(error?.message).toContain('must be different values');
  });

  it('accepts a complete production configuration', () => {
    const { error } = envValidationSchema.validate(productionBase);

    expect(error).toBeUndefined();
  });

  it.each(productionRequiredKeys)('requires %s in production', (key) => {
    const values = Object.fromEntries(
      Object.entries(productionBase).filter(([candidate]) => candidate !== key),
    );
    const { error } = envValidationSchema.validate(values);

    expect(error, `${key} should be required in production`).toBeDefined();
    expect(error?.message).toContain(key);
  });

  it.each([
    { JWT_SECRET: 'changeme-'.repeat(5) },
    { OAUTH_STATE_SECRET: 'placeholder-'.repeat(4) },
    { REFRESH_TOKEN_SECRET: 'your-secret-here-'.repeat(3) },
    { CRON_SECRET: 'x'.repeat(40) },
  ])('rejects placeholder production secrets: %j', (patch) => {
    const { error } = envValidationSchema.validate({ ...productionBase, ...patch });

    expect(error).toBeDefined();
    expect(error?.message).toContain('placeholder or default value');
  });

  it.each(['SEED_USER_PASSWORD', 'DEFAULT_PASSWORD', 'ADMIN_PASSWORD'])(
    'rejects legacy password variable %s in production',
    (key) => {
      const { error } = envValidationSchema.validate({ ...productionBase, [key]: 'not-a-real-secret' });

      expect(error).toBeDefined();
    },
  );

  it('locks production CORS to the canonical origin', () => {
    const { value, error } = envValidationSchema.validate(productionBase);

    expect(error).toBeUndefined();
    expect(value.CORS_ORIGINS).toBe(PRODUCTION_CORS_ORIGIN);
  });

  it('rejects non-canonical production CORS origins', () => {
    for (const corsOrigins of [
      '*',
      'http://localhost:5173',
      `https://designersroom.anviklabs.site,http://localhost:5173`,
    ]) {
      const { error } = envValidationSchema.validate({
        ...productionBase,
        CORS_ORIGINS: corsOrigins,
      });

      expect(error).toBeDefined();
    }
  });

  it('requires the canonical WEB_APP_URL in production', () => {
    for (const webAppUrl of [
      'http://localhost:5173',
      'https://www.designersroom.anviklabs.site',
      'https://designersroom.vercel.app',
    ]) {
      const { error } = envValidationSchema.validate({
        ...productionBase,
        WEB_APP_URL: webAppUrl,
      });

      expect(error).toBeDefined();
    }
  });

  it('requires the exact Google callback URL in production', () => {
    const { value, error } = envValidationSchema.validate(productionBase);

    expect(error).toBeUndefined();
    expect(value.GOOGLE_CALLBACK_URL).toBe(PRODUCTION_GOOGLE_CALLBACK_URL);
  });

  it('rejects non-canonical Google callback URLs in production', () => {
    for (const googleCallbackUrl of [
      'https://auth.anviklabs.site/auth/google/callback/',
      'https://auth.anviklabs.site/auth/google',
      'https://designersroom.anviklabs.site/auth/google/callback',
      'http://auth.anviklabs.site/auth/google/callback',
      'https://api.anviklabs.site/auth/google/callback',
      'https://api.example.com/auth/google/callback',
    ]) {
      const { error } = envValidationSchema.validate({
        ...productionBase,
        GOOGLE_CALLBACK_URL: googleCallbackUrl,
      });

      expect(error, `${googleCallbackUrl} should be rejected`).toBeDefined();
    }
  });

  it('allows a local Google callback URL outside production', () => {
    const { error } = envValidationSchema.validate(base);

    expect(error).toBeUndefined();
  });

  it('allows Figma login to be omitted entirely', () => {
    const { error } = envValidationSchema.validate(productionBase);

    expect(error).toBeUndefined();
  });

  it('accepts a complete Figma configuration with the canonical production callback', () => {
    const { error } = envValidationSchema.validate({
      ...productionBase,
      FIGMA_CLIENT_ID: 'figma-client-id',
      FIGMA_CLIENT_SECRET: 'figma-client-secret',
      FIGMA_CALLBACK_URL: PRODUCTION_FIGMA_CALLBACK_URL,
    });

    expect(error).toBeUndefined();
  });

  it('requires Figma variables to be configured together', () => {
    for (const patch of [
      { FIGMA_CLIENT_ID: 'figma-client-id' },
      { FIGMA_CLIENT_ID: 'figma-client-id', FIGMA_CLIENT_SECRET: 'figma-client-secret' },
      { FIGMA_CLIENT_SECRET: 'figma-client-secret', FIGMA_CALLBACK_URL: PRODUCTION_FIGMA_CALLBACK_URL },
    ]) {
      const { error } = envValidationSchema.validate({ ...productionBase, ...patch });

      expect(error, JSON.stringify(patch)).toBeDefined();
      expect(error?.message).toContain('must be set together');
    }
  });

  it('rejects a non-canonical Figma callback URL in production', () => {
    for (const figmaCallbackUrl of [
      'http://auth.anviklabs.site/auth/figma/callback',
      'https://designersroom.anviklabs.site/auth/figma/callback',
      'https://auth.anviklabs.site/auth/figma/callback/',
      'https://api.anviklabs.site/auth/figma/callback',
    ]) {
      const { error } = envValidationSchema.validate({
        ...productionBase,
        FIGMA_CLIENT_ID: 'figma-client-id',
        FIGMA_CLIENT_SECRET: 'figma-client-secret',
        FIGMA_CALLBACK_URL: figmaCallbackUrl,
      });

      expect(error, `${figmaCallbackUrl} should be rejected`).toBeDefined();
    }
  });

  it('allows a local Figma callback URL outside production', () => {
    const { error } = envValidationSchema.validate({
      ...base,
      FIGMA_CLIENT_ID: 'figma-client-id',
      FIGMA_CLIENT_SECRET: 'figma-client-secret',
      FIGMA_CALLBACK_URL: 'http://localhost:3000/auth/figma/callback',
    });

    expect(error).toBeUndefined();
  });

  it('allows production startup without shared rate-limit storage', () => {
    const withoutUpstash = Object.fromEntries(
      Object.entries(productionBase).filter(([key]) => !key.startsWith('UPSTASH_')),
    );
    const { error } = envValidationSchema.validate(withoutUpstash);

    expect(error).toBeUndefined();
  });

  it('requires Upstash credentials to be configured as a pair', () => {
    for (const patch of [
      { UPSTASH_REDIS_REST_URL: 'https://example.upstash.io', UPSTASH_REDIS_REST_TOKEN: '' },
      { UPSTASH_REDIS_REST_URL: '', UPSTASH_REDIS_REST_TOKEN: 'token' },
    ]) {
      const { error } = envValidationSchema.validate({
        ...productionBase,
        ...patch,
      });

      expect(error).toBeDefined();
    }
  });

  it('allows both Upstash values to be empty in production', () => {
    const { error } = envValidationSchema.validate({
      ...productionBase,
      UPSTASH_REDIS_REST_URL: '',
      UPSTASH_REDIS_REST_TOKEN: '',
    });

    expect(error).toBeUndefined();
  });

  it('allows local rate limiting without Upstash credentials', () => {
    const { error } = envValidationSchema.validate({
      ...base,
      UPSTASH_REDIS_REST_URL: '',
      UPSTASH_REDIS_REST_TOKEN: '',
    });

    expect(error).toBeUndefined();
  });
});
