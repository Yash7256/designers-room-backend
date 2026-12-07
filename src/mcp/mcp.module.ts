import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { DesignSystemsModule } from '../design-systems/design-systems.module.js';
import { McpAuthGuard } from './mcp-auth.guard.js';
import { McpController } from './mcp.controller.js';
import { McpTokenController } from './mcp-token.controller.js';
import { McpTokenService } from './mcp-token.service.js';
import { McpOAuthController } from './mcp-oauth.controller.js';

@Module({
  imports: [DatabaseModule, AuthModule, DesignSystemsModule],
  controllers: [McpController, McpTokenController, McpOAuthController],
  providers: [McpTokenService, McpAuthGuard],
})
export class McpModule {}
