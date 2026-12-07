import { NestFactory } from '@nestjs/core';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import express from 'express';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import cookieSession from 'cookie-session';
import helmetImport, { type HelmetOptions } from 'helmet';
import { AppModule } from './app.module.js';
import { AllExceptionsFilter } from './common/filters/http-exception.filter.js';
import { defaultCacheControl, privateCacheControl } from './common/http/cache-control.js';
import { createCsrfMiddleware, normalizeOrigin } from './common/middleware/csrf.middleware.js';
import { serverTimingMiddleware } from './common/middleware/server-timing.middleware.js';

type HelmetFactory = (options?: Readonly<HelmetOptions>) => RequestHandler;

const helmet = helmetImport as unknown as HelmetFactory;

const CORS_ALLOWED_METHODS = ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'] as const;
const CORS_ALLOWED_HEADERS = [
  'Accept',
  'Authorization',
  'Content-Type',
  'MCP-Protocol-Version',
  'X-Requested-With',
] as const;
const CORS_EXPOSED_HEADERS = ['MCP-Protocol-Version', 'WWW-Authenticate'] as const;

export async function createNestApp(): Promise<INestApplication> {
  // abortOnError: false turns a bootstrap failure into a rejected promise
  // instead of killing the process, so serverless invocations can respond.
  const app = await NestFactory.create(AppModule, { abortOnError: false });

  app.use(serverTimingMiddleware);
  app.use(defaultCacheControl);

  const config = app.get(ConfigService);
  const nodeEnv = config.get<string>('NODE_ENV', 'development');
  const trustProxy = config.get<number>(
    'TRUST_PROXY',
    process.env['VERCEL'] ? 1 : 0,
  );
  const corsOrigins = [
    ...new Set(
      config
        .get<string>('CORS_ORIGINS', '')
        .split(',')
        .map((value) => normalizeOrigin(value.trim()))
        .filter((value): value is string => value !== undefined),
    ),
  ];

  app.use(privateCacheControl);

  app.use((req: Request, res: Response, next: NextFunction) => {
    const rawOrigin = req.get('origin');
    if (rawOrigin && !corsOrigins.includes(normalizeOrigin(rawOrigin) ?? rawOrigin)) {
      res.status(403).json({ statusCode: 403, message: 'Origin is not allowed' });
      return;
    }
    next();
  });

  // Cookie-authenticated endpoints must prove the request came from the
  // configured frontend origin. Origin is preferred; Referer is the fallback.
  app.use(createCsrfMiddleware(corsOrigins));

  // The catch-all rewrite routes /favicon.ico here; answer it directly.
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (req.path === '/favicon.ico') {
      res.status(204).end();
      return;
    }
    next();
  });

  // Configure Express trust proxy (for correct IP behind reverse proxies)
  if (trustProxy > 0) {
    app.getHttpAdapter().getInstance().set('trust proxy', trustProxy);
  }

  // Used only to preserve OAuth (Google/Figma) short-lived anti-forgery state.
  // Application sessions remain the signed access token plus refresh cookie.
  app.use(
    '/auth',
    cookieSession({
      name: 'oauth-state',
      keys: [config.getOrThrow<string>('OAUTH_STATE_SECRET')],
      httpOnly: true,
      secure: nodeEnv === 'production',
      sameSite: 'lax',
      maxAge: 10 * 60 * 1000,
    }),
  );

  // Body size limits — must come before other middleware. 32 KB leaves room
  // for a max-size (20 KB) design system config plus request envelope.
  app.use(express.json({ limit: '32kb' }));
  app.use(express.urlencoded({ extended: true, limit: '32kb' }));

  // Security middleware
  app.use(helmet());
  if (config.get<boolean>('ENABLE_APP_COMPRESSION', false)) {
    // Loaded only when explicitly enabled; Vercel compresses at the edge.
    const { default: compression } = await import('compression');
    app.use(compression());
  }

  // CORS — only allow configured origins with a fixed method/header allowlist.
  if (corsOrigins.length > 0) {
    app.enableCors({
      origin: corsOrigins,
      credentials: true,
      methods: [...CORS_ALLOWED_METHODS],
      allowedHeaders: [...CORS_ALLOWED_HEADERS],
      exposedHeaders: [...CORS_EXPOSED_HEADERS],
    });
  }

  // Validation
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  // Global exception filter (handles Prisma + HTTP errors)
  app.useGlobalFilters(new AllExceptionsFilter(config));

  // Swagger — disabled in production
  if (nodeEnv !== 'production') {
    // Swagger is development-only; keep it out of the production bundle.
    const { DocumentBuilder, SwaggerModule } = await import('@nestjs/swagger');
    const docConfig = new DocumentBuilder()
      .setTitle("Designer's Room API")
      .setVersion('1.0')
      .addBearerAuth()
      .build();
    const document = SwaggerModule.createDocument(app, docConfig);
    SwaggerModule.setup('api/docs', app, document);
  }

  // Graceful shutdown
  app.enableShutdownHooks();

  return app;
}

export async function bootstrap() {
  const app = await createNestApp();
  try {
    const config = app.get(ConfigService);
    const port = config.get<number>('PORT', 3000);
    await app.listen(port);
  } catch (error) {
    // A failed listen otherwise leaves Prisma handles open and the process
    // hangs with only exitCode set. Close the app so it can terminate cleanly.
    await app.close().catch(() => undefined);
    throw error;
  }
}

// Vercel imports createNestApp through api/index.ts. Keep the local server
// entrypoint for Docker and `npm run start:prod`.
if (!process.env['VERCEL']) {
  void bootstrap().catch((error: unknown) => {
    console.error('Failed to start the application', error);
    process.exitCode = 1;
  });
}
