import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';
import { ThrottlerModule, ThrottlerGuard } from '@nestjs/throttler';
import { AuthzCacheModule } from './auth/authz-cache.module.js';
import { AuthModule } from './auth/auth.module.js';
import { JwtAuthGuard } from './auth/guards/jwt-auth.guard.js';
import { RolesGuard } from './auth/guards/roles.guard.js';
import { SharedCacheModule } from './common/cache/shared-cache.module.js';
import { createThrottlerOptions } from './common/throttler/throttler.config.js';
import { envValidationSchema } from './config/env.validation.js';
import { DashboardModule } from './dashboard/dashboard.module.js';
import { DatabaseModule } from './database/database.module.js';
import { DesignSystemsModule } from './design-systems/design-systems.module.js';
import { ExportsModule } from './exports/exports.module.js';
import { HealthModule } from './health/health.module.js';
import { McpModule } from './mcp/mcp.module.js';
import { PresetsModule } from './presets/presets.module.js';
import { ShareModule } from './share/share.module.js';
import { UsersModule } from './users/users.module.js';
import { AppController } from './app.controller.js';

const configModule = ConfigModule.forRoot({
  isGlobal: true,
  validationSchema: envValidationSchema,
});

// The validation error rejects this promise; keep it from becoming an
// unhandled rejection that kills the process before Nest can report it.
void configModule.catch(() => undefined);

@Module({
  imports: [
    configModule,
    ThrottlerModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => createThrottlerOptions(config),
    }),
    ...(process.env['VERCEL'] ? [] : [ScheduleModule.forRoot()]),
    DatabaseModule,
    SharedCacheModule,
    AuthzCacheModule,
    AuthModule,
    UsersModule,
    DashboardModule,
    DesignSystemsModule,
    ShareModule,
    PresetsModule,
    ExportsModule,
    HealthModule,
    McpModule,
  ],
  controllers: [AppController],
  providers: [
    {
      provide: APP_GUARD,
      useClass: ThrottlerGuard,
    },
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
  ],
})
export class AppModule {}
