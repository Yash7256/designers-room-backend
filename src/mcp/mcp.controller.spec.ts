import { ConflictException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { Response } from 'express';
import { describe, expect, it, vi } from 'vitest';
import type { DesignSystemConfigV1 } from '../color-engine/types.js';
import type { DesignSystemsService } from '../design-systems/design-systems.service.js';
import type { McpAuthedRequest } from './mcp-auth.guard.js';
import { McpController } from './mcp.controller.js';

const VALID_CONFIG: DesignSystemConfigV1 = {
  schemaVersion: 1,
  baseColors: { primary: '#2563eb', secondary: null, accent: null },
  harmonyMode: 'analogous',
  overrides: {},
  locks: [],
  themeModes: { light: true, dark: true },
  neutralTint: 'cool',
};

function makeRecord(overrides: Record<string, unknown> = {}) {
  const now = new Date();
  return {
    id: 'system-1',
    name: 'Sunset',
    slug: 'sunset',
    visibility: 'PRIVATE',
    config: VALID_CONFIG,
    viewCount: 0,
    createdAt: now,
    updatedAt: now,
    latestVersionNo: 1,
    revision: 1,
    lastEditedBy: 'mcp',
    ...overrides,
  };
}

function makeController(scopes: Array<'read' | 'write'> = ['read', 'write']) {
  const systems = {
    list: vi.fn(),
    create: vi.fn(),
    getOwned: vi.fn(),
    update: vi.fn(),
    remove: vi.fn(),
    fork: vi.fn(),
    listVersions: vi.fn(),
  };
  const config = {
    get: vi.fn((key: string, fallback?: string) =>
      key === 'WEB_APP_URL' ? 'https://designersroom.test' : fallback,
    ),
  };
  const controller = new McpController(
    systems as unknown as DesignSystemsService,
    config as unknown as ConfigService,
  );
  const request = {
    user: {
      userId: 'user-1',
      mcp: { userId: 'user-1', scopes, name: 'Test client' },
    },
    ip: '127.0.0.1',
    get: () => 'vitest',
  } as unknown as McpAuthedRequest;
  const response = {
    setHeader: vi.fn(),
    status: vi.fn(),
  };
  response.status.mockReturnValue(response);
  return {
    controller,
    systems,
    request,
    response: response as unknown as Response,
    responseMock: response,
  };
}

async function call(
  controller: McpController,
  request: McpAuthedRequest,
  response: Response,
  body: Record<string, unknown>,
) {
  return controller.handle(request, body as never, response) as Promise<Record<string, any>>;
}

describe('McpController', () => {
  it('initializes with a supported protocol version and instructions', async () => {
    const { controller, request, response, responseMock } = makeController();

    const result = await call(controller, request, response, {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-03-26' },
    });

    expect(result.result.protocolVersion).toBe('2025-03-26');
    expect(result.result.capabilities.tools).toEqual({ listChanged: false });
    expect(result.result.serverInfo.name).toBe('designers-room');
    expect(responseMock.setHeader).toHaveBeenCalledWith('MCP-Protocol-Version', '2025-03-26');
  });

  it('lists only tools allowed by the token scopes', async () => {
    const readOnly = makeController(['read']);
    const readResult = await call(readOnly.controller, readOnly.request, readOnly.response, {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/list',
    });
    const readNames = readResult.result.tools.map((tool: { name: string }) => tool.name);
    expect(readNames).toContain('get_color_system');
    expect(readNames).not.toContain('create_color_system');

    const readWrite = makeController(['read', 'write']);
    const writeResult = await call(readWrite.controller, readWrite.request, readWrite.response, {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/list',
    });
    const writeNames = writeResult.result.tools.map((tool: { name: string }) => tool.name);
    expect(writeNames).toContain('create_color_system');
    expect(writeNames).toContain('delete_color_system');
  });

  it('refuses write tools for a read-only token', async () => {
    const { controller, systems, request, response } = makeController(['read']);

    const result = await call(controller, request, response, {
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'create_color_system', arguments: { name: 'Nope', brandColors: { primary: '#000000' } } },
    });

    expect(result.result.isError).toBe(true);
    expect(result.result.content[0].text).toMatch(/write/);
    expect(systems.create).not.toHaveBeenCalled();
  });

  it('creates a palette from brand colors and returns an app URL', async () => {
    const { controller, systems, request, response } = makeController();
    systems.create.mockResolvedValue(makeRecord());

    const result = await call(controller, request, response, {
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: {
        name: 'create_color_system',
        arguments: {
          name: '  Sunset  ',
          brandColors: { primary: '#F97316', harmonyMode: 'analogous' },
        },
      },
    });

    expect(result.result.isError).toBeUndefined();
    expect(result.result.structuredContent.id).toBe('system-1');
    expect(result.result.structuredContent.url).toBe(
      'https://designersroom.test/craftroom?id=system-1',
    );
    const [userId, dto] = systems.create.mock.calls[0]!;
    expect(userId).toBe('user-1');
    expect(dto).toMatchObject({
      name: 'Sunset',
      visibility: 'PRIVATE',
      config: { baseColors: { primary: '#f97316' } },
    });
    expect(systems.create.mock.calls[0]![3]).toBe('mcp');
  });

  it('generates tokens through the MCP tool for every saved harmony mode', async () => {
    const modes = ['analogous', 'complementary', 'triadic', 'split-complementary', 'tetradic', 'monochrome'] as const;
    const { controller, systems, request, response } = makeController();
    const outputs = new Map<string, unknown>();

    for (const [index, harmonyMode] of modes.entries()) {
      systems.getOwned.mockResolvedValueOnce(makeRecord({
        config: { ...VALID_CONFIG, harmonyMode },
      }) as never);
      const result = await call(controller, request, response, {
        jsonrpc: '2.0',
        id: 100 + index,
        method: 'tools/call',
        params: { name: 'get_color_tokens', arguments: { id: 'system-1', theme: 'light' } },
      });

      expect(result.result.isError).toBeUndefined();
      expect(result.result.structuredContent.roles.secondary['500']).toMatch(/^#[0-9a-f]{6}$/i);
      expect(result.result.structuredContent).not.toHaveProperty('semantic');
      expect(result.result.structuredContent).not.toHaveProperty('tokens');
      outputs.set(harmonyMode, result.result.structuredContent.roles);
    }

    expect(outputs.get('complementary')).not.toEqual(outputs.get('analogous'));
    expect(outputs.get('triadic')).not.toEqual(outputs.get('analogous'));
    expect(outputs.get('split-complementary')).not.toEqual(outputs.get('analogous'));
    expect(outputs.get('tetradic')).not.toEqual(outputs.get('analogous'));
    expect(outputs.get('monochrome')).not.toEqual(outputs.get('analogous'));
  });

  it('returns structured engine diagnostics for an invalid saved palette', async () => {
    const { controller, systems, request, response } = makeController();
    systems.getOwned.mockResolvedValue(makeRecord({
      config: { ...VALID_CONFIG, baseColors: { primary: 'not-a-color', secondary: null, accent: null } },
    }) as never);

    const result = await call(controller, request, response, {
      jsonrpc: '2.0',
      id: 101,
      method: 'tools/call',
      params: { name: 'get_color_tokens', arguments: { id: 'system-1', theme: 'light' } },
    });

    expect(result.result.isError).toBe(true);
    expect(result.result.structuredContent.diagnostic).toMatchObject({
      code: 'PALETTE_INVALID_INPUT',
      category: 'invalid-input',
      stage: 'input-validation',
      recoverable: true,
      suggestedAction: expect.any(String),
    });
    expect(JSON.stringify(result)).not.toContain('stack');
  });

  it('returns safe structured diagnostics for unexpected MCP engine failures', async () => {
    const { controller, systems, request, response } = makeController();
    systems.getOwned.mockRejectedValueOnce(new Error('secret path /srv/private.ts'));
    const result = await call(controller, request, response, {
      jsonrpc: '2.0', id: 102, method: 'tools/call',
      params: { name: 'get_color_tokens', arguments: { id: 'system-1', theme: 'light' } },
    });
    expect(result.result.isError).toBe(true);
    expect(result.result.structuredContent.diagnostic).toMatchObject({
      code: 'PALETTE_UNEXPECTED_FAILURE', category: 'generation-failure', stage: 'candidate-generation', engineVersion: 2,
    });
    expect(JSON.stringify(result)).not.toContain('/srv/private.ts');
  });

  it('updates a palette with an expected revision and mcp edit source', async () => {
    const { controller, systems, request, response } = makeController();
    systems.update.mockResolvedValue({ record: makeRecord({ revision: 5 }), latestVersionNo: 2 });

    const result = await call(controller, request, response, {
      jsonrpc: '2.0',
      id: 60,
      method: 'tools/call',
      params: {
        name: 'update_color_system',
        arguments: {
          id: 'system-1',
          config: VALID_CONFIG,
          expectedRevision: 4,
        },
      },
    });

    expect(result.result.isError).toBeUndefined();
    expect(result.result.structuredContent.revision).toBe(5);
    const [id, userId, dto, , source] = systems.update.mock.calls[0]!;
    expect(id).toBe('system-1');
    expect(userId).toBe('user-1');
    expect(dto).toMatchObject({ expectedRevision: 4 });
    expect(source).toBe('mcp');
  });

  it('reports a revision conflict as a retryable tool error', async () => {
    const { controller, systems, request, response } = makeController();
    systems.update.mockRejectedValue(
      new ConflictException({
        statusCode: 409,
        error: 'Conflict',
        message: 'This palette changed in another session.',
        currentRevision: 9,
      }),
    );

    const result = await call(controller, request, response, {
      jsonrpc: '2.0',
      id: 61,
      method: 'tools/call',
      params: {
        name: 'update_color_system',
        arguments: { id: 'system-1', name: 'Renamed', expectedRevision: 8 },
      },
    });

    expect(result.result.isError).toBe(true);
    expect(result.result.content[0].text).toContain('current revision is 9');
  });

  it('rejects a create request without a config or brand colors', async () => {
    const { controller, systems, request, response } = makeController();

    const result = await call(controller, request, response, {
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: { name: 'create_color_system', arguments: { name: 'Missing' } },
    });

    expect(result.result.isError).toBe(true);
    expect(result.result.content[0].text).toMatch(/exactly one of config or brandColors/);
    expect(systems.create).not.toHaveBeenCalled();
  });

  it('returns protocol-level errors for malformed JSON-RPC and unknown methods', async () => {
    const { controller, request, response } = makeController();

    const malformed = await call(controller, request, response, { id: 1, method: 'ping' });
    expect(malformed.error.code).toBe(-32600);

    const unknown = await call(controller, request, response, {
      jsonrpc: '2.0',
      id: 2,
      method: 'resources/list',
    });
    expect(unknown.error.code).toBe(-32601);
  });

  it('acknowledges notifications without a JSON-RPC result', async () => {
    const { controller, request, response, responseMock } = makeController();

    const result = await call(controller, request, response, {
      jsonrpc: '2.0',
      method: 'notifications/initialized',
    });

    expect(result).toBeUndefined();
    expect(responseMock.status).toHaveBeenCalledWith(202);
  });
});
