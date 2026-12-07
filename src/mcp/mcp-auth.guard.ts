import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { McpTokenService, type McpTokenIdentity } from './mcp-token.service.js';
import { ConfigService } from '@nestjs/config';

export interface McpAuthedRequest extends Request {
  user: { userId: string; mcp: McpTokenIdentity };
}

/**
 * MCP clients authenticate with a dedicated `drm_...` personal access token.
 * App session JWTs are intentionally rejected here: they are broad, short
 * lived, and must never be pasted into a third-party AI client.
 */
@Injectable()
export class McpAuthGuard implements CanActivate {
  constructor(private readonly tokens: McpTokenService, private readonly config: ConfigService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const http = context.switchToHttp();
    const request = http.getRequest<Request>();
    const response = http.getResponse<Response>();

    const header = request.get('authorization') ?? '';
    const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
    const configuredUrl = this.config.get<string>('MCP_PUBLIC_URL')?.replace(/\/$/, '');
    const publicUrl = configuredUrl ?? (this.config.get<string>('NODE_ENV') === 'production' ? 'https://api.anviklabs.site' : `${request.protocol}://${request.get('host')}`);
    const resourceMetadata = `${publicUrl}/.well-known/oauth-protected-resource`;
    if (!match) {
      response.setHeader('WWW-Authenticate', `Bearer realm="designers-room-mcp", resource_metadata="${resourceMetadata}"`);
      throw new UnauthorizedException(
        'MCP requires a scoped token. Create one in Designer’s Room → Integrations → MCP.',
      );
    }

    const raw = match[1]!;
    if (!raw.startsWith('drm_') && !raw.startsWith('drmoa_')) {
      response.setHeader('WWW-Authenticate', `Bearer realm="designers-room-mcp", resource_metadata="${resourceMetadata}"`);
      throw new UnauthorizedException(
        'MCP requires a scoped MCP token, not an app session token.',
      );
    }

    const identity = await this.tokens.verify(raw).catch((error: unknown) => {
      response.setHeader('WWW-Authenticate', `Bearer realm="designers-room-mcp", resource_metadata="${resourceMetadata}"`);
      throw error;
    });
    (request as McpAuthedRequest).user = {
      userId: identity.userId,
      mcp: identity,
    };
    return true;
  }
}
