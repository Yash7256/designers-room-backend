import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { AuditService } from '../auth/audit.service.js';
import { requestContext } from '../common/http/request-context.js';
import { CreateMcpTokenDto } from './dto/create-mcp-token.dto.js';
import { McpTokenService } from './mcp-token.service.js';

type AuthedRequest = Request & { user: { userId: string } };

@ApiTags('mcp')
@ApiBearerAuth()
@Controller('mcp/tokens')
export class McpTokenController {
  constructor(
    private readonly tokens: McpTokenService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  list(@Req() request: AuthedRequest) {
    return this.tokens.list(request.user.userId);
  }

  @Post()
  async create(@Req() request: AuthedRequest, @Body() dto: CreateMcpTokenDto) {
    const scopes = dto.scopes ?? ['read', 'write'];
    const created = await this.tokens.create(
      request.user.userId,
      dto.name.trim(),
      [...scopes],
      dto.expiresInDays,
    );
    this.audit.log({
      action: 'MCP_TOKEN_CREATED',
      userId: request.user.userId,
      ...requestContext(request),
      metadata: { id: created.id, name: created.name, scopes: created.scopes },
    });
    return {
      ...created,
      // The raw token is returned exactly once. Clients must store it now.
      warning: 'Copy this token now. It will not be shown again.',
    };
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async revoke(@Req() request: AuthedRequest, @Param('id') id: string): Promise<void> {
    const revoked = await this.tokens.revoke(request.user.userId, id);
    if (revoked) {
      this.audit.log({
        action: 'MCP_TOKEN_REVOKED',
        userId: request.user.userId,
        ...requestContext(request),
        metadata: { id },
      });
    }
  }
}
