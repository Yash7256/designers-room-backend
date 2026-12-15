import { UnauthorizedException, type ExecutionContext } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { describe, expect, it, vi } from 'vitest';
import { McpAuthGuard } from './mcp-auth.guard.js';
import type { McpTokenService } from './mcp-token.service.js';

function makeContext(authorization?: string) {
  const request: {
    protocol: string;
    get: (name: string) => string | undefined;
    user?: unknown;
  } = {
    protocol: 'http',
    get: (name: string) => name === 'authorization' ? authorization : name === 'host' ? 'api.test' : undefined,
  };
  const response = { setHeader: vi.fn() };
  const context = {
    switchToHttp: () => ({
      getRequest: () => request,
      getResponse: () => response,
    }),
  } as unknown as ExecutionContext;
  return { context, request, response };
}

function makeGuard(verify: ReturnType<typeof vi.fn>) {
  return new McpAuthGuard({ verify } as unknown as McpTokenService, { get: () => undefined } as unknown as ConfigService);
}

describe('McpAuthGuard', () => {
  it('attaches the token identity for a valid drm_ token', async () => {
    const verify = vi.fn().mockResolvedValue({
      userId: 'user-1',
      scopes: ['read', 'write'],
      name: 'Claude Desktop',
    });
    const { context, request } = makeContext(`Bearer drm_${'a'.repeat(43)}`);

    await expect(makeGuard(verify).canActivate(context)).resolves.toBe(true);

    expect(verify).toHaveBeenCalledWith(`drm_${'a'.repeat(43)}`);
    expect(request.user).toEqual({
      userId: 'user-1',
      mcp: { userId: 'user-1', scopes: ['read', 'write'], name: 'Claude Desktop' },
    });
  });

  it('rejects a missing bearer credential with a challenge header', async () => {
    const { context, response } = makeContext();

    await expect(makeGuard(vi.fn()).canActivate(context)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(response.setHeader).toHaveBeenCalledWith(
      'WWW-Authenticate',
      'Bearer realm="designers-room-mcp", resource_metadata="http://api.test/.well-known/oauth-protected-resource"',
    );
  });

  it('rejects an app session JWT before any token lookup', async () => {
    const verify = vi.fn();
    const { context, response } = makeContext('Bearer eyJhbGciOiJIUzI1NiJ9.payload.signature');

    await expect(makeGuard(verify).canActivate(context)).rejects.toThrow(/scoped MCP token/);
    expect(verify).not.toHaveBeenCalled();
    expect(response.setHeader).toHaveBeenCalledWith(
      'WWW-Authenticate',
      'Bearer realm="designers-room-mcp", resource_metadata="http://api.test/.well-known/oauth-protected-resource"',
    );
  });

  it('adds a challenge header when verification fails', async () => {
    const verify = vi.fn().mockRejectedValue(new UnauthorizedException('Invalid MCP token'));
    const { context, response } = makeContext(`Bearer drm_${'b'.repeat(43)}`);

    await expect(makeGuard(verify).canActivate(context)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(response.setHeader).toHaveBeenCalledWith(
      'WWW-Authenticate',
      'Bearer realm="designers-room-mcp", resource_metadata="http://api.test/.well-known/oauth-protected-resource"',
    );
  });
});
