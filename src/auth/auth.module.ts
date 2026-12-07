import { MiddlewareConsumer, Module, NestModule, RequestMethod } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { UsersModule } from '../users/users.module.js';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { JwtStrategy } from './jwt.strategy.js';
import { TokenService } from './token.service.js';
import { JwtAuthGuard } from './guards/jwt-auth.guard.js';
import { AuditService } from './audit.service.js';
import { CleanupJob } from './cleanup.job.js';
import { CleanupService } from './cleanup.service.js';
import { CleanupController } from './cleanup.controller.js';
import { GoogleStrategy } from './google.strategy.js';
import { GoogleAuthGuard } from './google-auth.guard.js';
import { FigmaOAuthService } from './figma-oauth.service.js';
import { OAuthCallbackRedirectMiddleware } from './oauth-callback-redirect.middleware.js';
import { createJwtModuleOptions } from './jwt.config.js';

@Module({
  imports: [
    ConfigModule,
    PassportModule,
    UsersModule,
    JwtModule.registerAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => createJwtModuleOptions(config),
    }),
  ],
  controllers: [AuthController, CleanupController],
  providers: [
    AuthService,
    JwtStrategy,
    GoogleStrategy,
    GoogleAuthGuard,
    FigmaOAuthService,
    TokenService,
    JwtAuthGuard,
    AuditService,
    CleanupService,
    ...(process.env['VERCEL'] ? [] : [CleanupJob]),
  ],
  exports: [TokenService, AuditService],
})
export class AuthModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer
      .apply(OAuthCallbackRedirectMiddleware)
      .forRoutes(
        { path: 'auth/google/callback', method: RequestMethod.GET },
        { path: 'auth/figma/callback', method: RequestMethod.GET },
      );
  }
}
