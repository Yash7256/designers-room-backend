import Joi from 'joi';

export const PRODUCTION_CORS_ORIGIN = 'https://designersroom.anviklabs.site';
export const PRODUCTION_GOOGLE_CALLBACK_URL = 'https://auth.anviklabs.site/auth/google/callback';
export const PRODUCTION_FIGMA_CALLBACK_URL = 'https://auth.anviklabs.site/auth/figma/callback';

// Figma login is optional so an existing deployment can start before the
// Figma OAuth app exists. When configured, all three values must be present.
const FIGMA_ENV_KEYS = [
  'FIGMA_CLIENT_ID',
  'FIGMA_CLIENT_SECRET',
  'FIGMA_CALLBACK_URL',
] as const;

// On Vercel the app sits behind the Vercel router, so trust one proxy hop by
// default. This makes req.ip and req.protocol (HTTPS detection) correct, which
// Google OAuth state cookies and per-client rate limiting depend on. Set
// TRUST_PROXY=2 when another proxy (e.g. Cloudflare) fronts Vercel.
const onVercel = Boolean(process.env['VERCEL']);

const PRODUCTION_REQUIRED_ENV_KEYS = [
  'DATABASE_URL',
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

const SIGNING_SECRET_KEYS = [
  'JWT_SECRET',
  'OAUTH_STATE_SECRET',
  'REFRESH_TOKEN_SECRET',
  'CRON_SECRET',
] as const;

// These names existed in older local/seed setups. They must never reach a
// production process, even if some other code path happens to read them.
const forbiddenInProduction = () =>
  Joi.any().when('NODE_ENV', {
    is: 'production',
    // oxlint-disable-next-line unicorn/no-thenable -- Joi conditional schema, not a promise
    then: Joi.any().forbidden(),
    otherwise: Joi.any().optional(),
  });

function isPlaceholderSecret(value: string): boolean {
  const normalized = value.trim().toLowerCase();
  return (
    normalized.includes('<') ||
    normalized.includes('>') ||
    normalized.includes('placeholder') ||
    normalized.includes('changeme') ||
    normalized.includes('change-me') ||
    normalized.includes('change_me') ||
    normalized.includes('replace-me') ||
    normalized.includes('replace_me') ||
    normalized.includes('your-secret') ||
    normalized.includes('your_secret') ||
    normalized.includes('example') ||
    /^(.)\1+$/.test(normalized)
  );
}

export const envValidationSchema = Joi.object({
  // Database
  // Request traffic uses the pooled endpoint (PgBouncer / Neon / Supabase
  // pooler). Migrations use DIRECT_DATABASE_URL from the Prisma config only.
  DATABASE_URL: Joi.string().uri().required(),
  // One of these URL names is required in production by the custom validator.
  DIRECT_DATABASE_URL: Joi.string().uri().allow('').optional(),
  // Accept the historic Vercel variable spelling while deployments migrate to
  // the canonical DIRECT_DATABASE_URL name.
  DATABASE_DIRECT_URL: Joi.string().uri().allow('').optional(),
  DB_POOL_MAX: Joi.number().integer().min(1).max(20).default(3),

  // JWT / OAuth secrets. Every signing key has one purpose; reusing a value
  // across purposes would let one leaked token compromise another subsystem.
  JWT_SECRET: Joi.string().min(32).required(),
  OAUTH_STATE_SECRET: Joi.string().min(32).required(),
  GOOGLE_CLIENT_ID: Joi.string().required(),
  GOOGLE_CLIENT_SECRET: Joi.string().min(1).required(),
  // The value must match the redirect URI registered in Google Cloud exactly,
  // including scheme, host, path, and the absence of a trailing slash.
  GOOGLE_CALLBACK_URL: Joi.string()
    .uri()
    .required()
    .when('NODE_ENV', {
      is: 'production',
      // oxlint-disable-next-line unicorn/no-thenable -- Joi conditional schema, not a promise
      then: Joi.string().valid(PRODUCTION_GOOGLE_CALLBACK_URL),
    }),
  // Optional secondary provider. Set all three together or leave all empty;
  // an incomplete set is rejected in the custom validation below.
  FIGMA_CLIENT_ID: Joi.string().allow('').optional(),
  FIGMA_CLIENT_SECRET: Joi.string().allow('').optional(),
  FIGMA_CALLBACK_URL: Joi.string().uri().allow('').optional(),
  REFRESH_TOKEN_SECRET: Joi.string().min(32).required(),

  // Cross-subdomain hint cookie for the SPA. Defaults to the anviklabs.site
  // parent domain in production; contains no token and is JavaScript-readable.
  COOKIE_DOMAIN: Joi.string().optional(),

  // CORS / CSRF origin allowlist. Production is locked to one canonical origin.
  CORS_ORIGINS: Joi.string()
    .min(1)
    .invalid('*')
    .default('http://localhost:3000')
    .when('NODE_ENV', {
      is: 'production',
      // oxlint-disable-next-line unicorn/no-thenable -- Joi conditional schema, not a promise
      then: Joi.string().valid(PRODUCTION_CORS_ORIGIN).required(),
    }),

  // Google account that receives ADMIN role on first successful OAuth login.
  ADMIN_EMAIL: Joi.string()
    .email({ tlds: { allow: false } })
    // oxlint-disable-next-line unicorn/no-thenable -- Joi conditional schema, not a promise
    .when('NODE_ENV', { is: 'production', then: Joi.required(), otherwise: Joi.optional() }),

  REFRESH_GRACE_SECONDS: Joi.number().integer().min(0).max(60).default(10),
  AUTHZ_CACHE_TTL_SECONDS: Joi.number().integer().min(0).max(300).default(5),
  // Vercel's edge compresses responses, so app-level compression is off by
  // default to keep cold starts and CPU per invocation low.
  ENABLE_APP_COMPRESSION: Joi.boolean().default(false),
  AUDIT_RETENTION_DAYS: Joi.number().integer().min(1).max(3650).default(365),
  // Daily server-side export quota per user. Minute-level export throttling is
  // handled by the shared 'design-system-export' throttler policy.
  EXPORT_DAILY_QUOTA: Joi.number().integer().min(1).max(10_000).default(50),

  // Maximum lifetime for scoped MCP personal access tokens. Clients may request
  // a shorter lifetime, but never a longer one.
  MCP_TOKEN_TTL_DAYS: Joi.number().integer().min(1).max(365).default(90),
  MCP_PUBLIC_URL: Joi.string().uri().optional(),

  // Required by the Vercel Cron cleanup endpoint in production.
  // oxlint-disable-next-line unicorn/no-thenable -- Joi conditional schema, not a promise
  CRON_SECRET: Joi.string().min(32).when('NODE_ENV', { is: 'production', then: Joi.required() }),

  // Shared rate-limit storage is optional. Without it, Nest uses its local
  // in-process throttler storage, which is not shared between serverless instances.
  UPSTASH_REDIS_REST_URL: Joi.string().uri().allow('').optional(),
  UPSTASH_REDIS_REST_TOKEN: Joi.string().allow('').optional(),

  // Legacy password-style variables must never be present in production.
  SEED_USER_PASSWORD: forbiddenInProduction(),
  DEFAULT_PASSWORD: forbiddenInProduction(),
  ADMIN_PASSWORD: forbiddenInProduction(),

  // Server
  // The Vercel router is always in front of the function, so on Vercel the
  // effective value is never below 1 even if the variable is set to 0.
  TRUST_PROXY: Joi.number()
    .integer()
    .min(0)
    .max(255)
    .default(onVercel ? 1 : 0)
    .custom((value: number) => (onVercel ? Math.max(value, 1) : value)),
  PORT: Joi.number().integer().min(1).max(65535).default(3000),
  NODE_ENV: Joi.string()
    .valid('development', 'production', 'test')
    .default('development'),
  WEB_APP_URL: Joi.string()
    .uri()
    .when('NODE_ENV', {
      is: 'production',
      // oxlint-disable-next-line unicorn/no-thenable -- Joi conditional schema, not a promise
      then: Joi.string().uri().valid(PRODUCTION_CORS_ORIGIN).required(),
      otherwise: Joi.string().uri().default('http://localhost:3000'),
    }),
})
  .custom((value: Record<string, unknown>, helpers) => {
    if (value['NODE_ENV'] === 'production') {
      for (const key of PRODUCTION_REQUIRED_ENV_KEYS) {
        const current = value[key];
        if (current === undefined || current === null || current === '') {
          return helpers.message({ custom: `${key} is required in production` });
        }
      }

      const directDatabaseUrl = value['DIRECT_DATABASE_URL'] || value['DATABASE_DIRECT_URL'];
      if (typeof directDatabaseUrl !== 'string' || directDatabaseUrl === '') {
        return helpers.message({ custom: 'DIRECT_DATABASE_URL is required in production' });
      }
      if (
        value['DIRECT_DATABASE_URL'] &&
        value['DATABASE_DIRECT_URL'] &&
        value['DIRECT_DATABASE_URL'] !== value['DATABASE_DIRECT_URL']
      ) {
        return helpers.message({
          custom: 'DIRECT_DATABASE_URL and DATABASE_DIRECT_URL must match when both are set',
        });
      }
      if (directDatabaseUrl === value['DATABASE_URL']) {
        return helpers.message({
          custom: 'DIRECT_DATABASE_URL must be a separate direct connection, not the pooled DATABASE_URL',
        });
      }

      if (
        typeof value['FIGMA_CALLBACK_URL'] === 'string' &&
        value['FIGMA_CALLBACK_URL'] !== '' &&
        value['FIGMA_CALLBACK_URL'] !== PRODUCTION_FIGMA_CALLBACK_URL
      ) {
        return helpers.message({
          custom: `FIGMA_CALLBACK_URL must be ${PRODUCTION_FIGMA_CALLBACK_URL} in production`,
        });
      }

      for (const key of SIGNING_SECRET_KEYS) {
        const secret = value[key];
        // Length and type are enforced above; this only catches values that
        // look like an unreplaced template or a repeated-character filler.
        if (typeof secret === 'string' && isPlaceholderSecret(secret)) {
          return helpers.message({ custom: `${key} must not be a placeholder or default value in production` });
        }
      }
    }

    const configuredUpstashKeys = ['UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN'].filter(
      (key) => {
        const current = value[key];
        return typeof current === 'string' && current !== '';
      },
    );
    if (configuredUpstashKeys.length === 1) {
      return helpers.message({
        custom:
          'UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN must be configured together, or both left empty',
      });
    }

    const configuredFigmaKeys = FIGMA_ENV_KEYS.filter((key) => {
      const current = value[key];
      return typeof current === 'string' && current !== '';
    });
    if (
      configuredFigmaKeys.length !== 0 &&
      configuredFigmaKeys.length !== FIGMA_ENV_KEYS.length
    ) {
      return helpers.message({
        custom: `${FIGMA_ENV_KEYS.join(', ')} must be set together, or all left empty to disable Figma login`,
      });
    }

    const presentSecrets = SIGNING_SECRET_KEYS.flatMap((key) => {
      const secret = value[key];
      return typeof secret === 'string' ? [[key, secret] as const] : [];
    });
    for (let index = 0; index < presentSecrets.length; index++) {
      for (let other = index + 1; other < presentSecrets.length; other++) {
        const [firstKey, firstValue] = presentSecrets[index]!;
        const [secondKey, secondValue] = presentSecrets[other]!;
        if (firstValue === secondValue) {
          return helpers.message({ custom: `${firstKey} and ${secondKey} must be different values` });
        }
      }
    }

    return value;
  });
