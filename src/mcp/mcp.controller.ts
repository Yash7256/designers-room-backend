import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Logger,
  NotFoundException,
  Post,
  Req,
  Res,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Response } from 'express';
import { PaletteEngineError, toPaletteFailureDiagnostic } from '@dr/color-engine';
import { Public } from '../auth/decorators/public.decorator.js';
import {
  checkContrast,
  suggestFix,
} from '../color-engine/color-engine.js';
import {
  generatePaletteShared,
  generateDarkPaletteShared,
  parseConfigShared,
  validateConfigShared,
} from '../color-engine/engine-bridge.js';
import { exportDesignSystem } from '../color-engine/exporters.js';
import { safePaletteDiagnostic } from '../color-engine/safe-diagnostic.js';
import {
  CONFIG_LOCK_ROLES,
  COLOR_ROLES,
  HARMONY_MODES,
  NEUTRAL_TINTS,
  SHADE_STEPS,
  type DesignSystemConfigV1,
  type DesignSystemVisibility,
  type ExportFormat,
  type HarmonyMode,
  type NeutralTint,
} from '../color-engine/types.js';
import { requestContext } from '../common/http/request-context.js';
import {
  DesignSystemsService,
  type RequestContext,
} from '../design-systems/design-systems.service.js';
import type { CreateDesignSystemDto } from '../design-systems/dto/create-design-system.dto.js';
import type { UpdateDesignSystemDto } from '../design-systems/dto/update-design-system.dto.js';
import { McpAuthGuard, type McpAuthedRequest } from './mcp-auth.guard.js';
import type { McpScope } from './dto/create-mcp-token.dto.js';

type JsonRpcRequest = {
  jsonrpc?: unknown;
  id?: string | number | null;
  method?: unknown;
  params?: unknown;
};

interface ToolDefinition {
  name: string;
  description: string;
  scope: McpScope;
  inputSchema: Record<string, unknown>;
}

const PROTOCOL_VERSION = '2025-03-26';
const SUPPORTED_PROTOCOL_VERSIONS = new Set(['2025-06-18', '2025-03-26', '2024-11-05']);
const SERVER_VERSION = '1.1.0';
const HEX = /^#(?:[\da-f]{3}|[\da-f]{6})$/i;
const MCP_EXPORT_FORMATS = [
  'css',
  'tailwind-v4',
  'dtcg',
  'figma',
  'tailwind',
  'json',
  'css-variables',
  'tailwind-v3',
  'design-tokens',
] as const;
const VISIBILITIES = ['private', 'public', 'unlisted'] as const;

const HEX_SCHEMA = {
  type: 'string',
  pattern: '^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$',
  description: 'HEX color, for example #2563eb.',
};

const CONFIG_SCHEMA = {
  type: 'object',
  description:
    'Palette config schema v1. Prefer brandColors for a new palette; use this when editing an existing config returned by get_color_system.',
  properties: {
    schemaVersion: { type: 'integer', const: 1 },
    engineVersion: {
      type: 'integer',
      enum: [1, 2],
      description: 'Optional convenience field. Stored as extensions.colorEngineVersion.',
    },
    baseColors: {
      type: 'object',
      properties: {
        primary: HEX_SCHEMA,
        secondary: { oneOf: [HEX_SCHEMA, { type: 'null' }] },
        accent: { oneOf: [HEX_SCHEMA, { type: 'null' }] },
      },
      required: ['primary', 'secondary', 'accent'],
      additionalProperties: false,
    },
    harmonyMode: { type: 'string', enum: [...HARMONY_MODES] },
    overrides: {
      type: 'object',
      description:
        'Optional token overrides. Keys look like "primary.600" or "semantic.success.base".',
      additionalProperties: { type: 'string' },
    },
    locks: { type: 'array', items: { type: 'string', enum: [...CONFIG_LOCK_ROLES] } },
    themeModes: {
      type: 'object',
      properties: { light: { type: 'boolean' }, dark: { type: 'boolean' } },
      required: ['light', 'dark'],
      additionalProperties: false,
    },
    neutralTint: { type: 'string', enum: [...NEUTRAL_TINTS] },
    extensions: {
      type: 'object',
      description: 'Optional extension data. Never include secrets.',
    },
  },
  required: [
    'schemaVersion',
    'baseColors',
    'harmonyMode',
    'overrides',
    'locks',
    'themeModes',
    'neutralTint',
  ],
  additionalProperties: false,
};

const BRAND_COLORS_SCHEMA = {
  type: 'object',
  description: 'Simplified input for creating a new palette from brand colors.',
  properties: {
    primary: { ...HEX_SCHEMA, description: 'Required brand color.' },
    secondary: { oneOf: [HEX_SCHEMA, { type: 'null' }] },
    accent: { oneOf: [HEX_SCHEMA, { type: 'null' }] },
    harmonyMode: { type: 'string', enum: [...HARMONY_MODES], default: 'analogous' },
    neutralTint: { type: 'string', enum: [...NEUTRAL_TINTS], default: 'warm' },
    lightTheme: { type: 'boolean', default: true },
    darkTheme: { type: 'boolean', default: true },
    engineVersion: { type: 'integer', enum: [1, 2] },
    overrides: { type: 'object', additionalProperties: { type: 'string' } },
    locks: { type: 'array', items: { type: 'string', enum: [...CONFIG_LOCK_ROLES] } },
  },
  required: ['primary'],
  additionalProperties: false,
};

const TOOLS: ToolDefinition[] = [
  {
    name: 'list_color_systems',
    scope: 'read',
    description: 'List color systems owned by the token’s user.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'integer', minimum: 1, maximum: 50, default: 20 },
        cursor: { type: 'string', maxLength: 128 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_color_system',
    scope: 'read',
    description: 'Get one of the user’s color systems, including its validated config.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' } },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_color_tokens',
    scope: 'read',
    description: 'Generate the full color scale and semantic tokens for one theme.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        theme: { type: 'string', enum: ['light', 'dark'] },
      },
      required: ['id', 'theme'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_color_system_versions',
    scope: 'read',
    description: 'List saved versions of a color system, newest first.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' } },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_palette_schema',
    scope: 'read',
    description:
      'Explain the palette config schema, allowed values, override key format, and a valid example.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'check_color_contrast',
    scope: 'read',
    description: 'Check WCAG contrast for two HEX colors and return a suggested foreground fix.',
    inputSchema: {
      type: 'object',
      properties: { foreground: HEX_SCHEMA, background: HEX_SCHEMA },
      required: ['foreground', 'background'],
      additionalProperties: false,
    },
  },
  {
    name: 'suggest_palette_changes',
    scope: 'read',
    description: 'Suggest a foreground color that reaches WCAG AA against a background.',
    inputSchema: {
      type: 'object',
      properties: { foreground: HEX_SCHEMA, background: HEX_SCHEMA },
      required: ['foreground', 'background'],
      additionalProperties: false,
    },
  },
  {
    name: 'export_color_system',
    scope: 'read',
    description: 'Export a color system as CSS, Tailwind, DTCG, or Figma interchange text.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        format: { type: 'string', enum: [...MCP_EXPORT_FORMATS] },
      },
      required: ['id', 'format'],
      additionalProperties: false,
    },
  },
  {
    name: 'create_color_system',
    scope: 'write',
    description:
      'Create a new palette in the user’s Designer’s Room account. Pass brandColors for a simple start, or a complete config.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', minLength: 1, maxLength: 120 },
        visibility: { type: 'string', enum: [...VISIBILITIES], default: 'private' },
        brandColors: BRAND_COLORS_SCHEMA,
        config: CONFIG_SCHEMA,
      },
      required: ['name'],
      anyOf: [{ required: ['brandColors'] }, { required: ['config'] }],
      additionalProperties: false,
    },
  },
  {
    name: 'update_color_system',
    scope: 'write',
    description:
      'Update a palette’s name, visibility, or complete config. Set snapshot=true with a config to save a version. Pass expectedRevision to guarantee you are not overwriting a concurrent edit.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        name: { type: 'string', minLength: 1, maxLength: 120 },
        visibility: { type: 'string', enum: [...VISIBILITIES] },
        config: CONFIG_SCHEMA,
        snapshot: { type: 'boolean', default: false },
        expectedRevision: { type: 'integer', minimum: 1 },
      },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'delete_color_system',
    scope: 'write',
    description: 'Delete one of the user’s palettes permanently.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' } },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'fork_color_system',
    scope: 'write',
    description: 'Copy an accessible public palette (or one of the user’s own) into their account.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        name: { type: 'string', minLength: 1, maxLength: 120 },
      },
      required: ['id'],
      additionalProperties: false,
    },
  },
];

function object(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function rpcError(id: JsonRpcRequest['id'], code: number, message: string) {
  return { jsonrpc: '2.0', id: id ?? null, error: { code, message } };
}

class ToolInputError extends Error {}

function normalizeName(value: unknown): string {
  if (typeof value !== 'string') throw new ToolInputError('name must be a string.');
  const name = value.trim();
  if (name.length === 0 || name.length > 120) {
    throw new ToolInputError('name must be between 1 and 120 characters.');
  }
  return name;
}

function normalizeId(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 128) {
    throw new ToolInputError('id must be a valid color system id.');
  }
  return value;
}

function normalizeVisibility(value: unknown, fallback?: DesignSystemVisibility): DesignSystemVisibility {
  if (value === undefined) {
    if (fallback) return fallback;
    throw new ToolInputError(`visibility must be one of: ${VISIBILITIES.join(', ')}.`);
  }
  if (typeof value !== 'string') {
    throw new ToolInputError(`visibility must be one of: ${VISIBILITIES.join(', ')}.`);
  }
  const match = VISIBILITIES.find((item) => item === value.toLowerCase());
  if (!match) throw new ToolInputError(`visibility must be one of: ${VISIBILITIES.join(', ')}.`);
  return match.toUpperCase() as DesignSystemVisibility;
}

/** Accept engineVersion as an MCP convenience and store it where the app expects it. */
function sanitizeConfigInput(value: unknown): unknown {
  const input = object(value);
  if (!input) return value;
  const clone: Record<string, unknown> = { ...input };
  const engineVersion = clone['engineVersion'];
  delete clone['engineVersion'];
  if (engineVersion === 1 || engineVersion === 2) {
    const extensions = object(clone['extensions']) ?? {};
    clone['extensions'] = { ...extensions, colorEngineVersion: engineVersion };
  }
  return clone;
}

function configOrThrow(value: unknown): DesignSystemConfigV1 {
  const result = validateConfigShared(sanitizeConfigInput(value));
  if (!result.valid) {
    throw new ToolInputError(`config is invalid: ${result.errors.slice(0, 5).join('; ')}`);
  }
  return result.config;
}

function buildBrandConfig(input: Record<string, unknown>): DesignSystemConfigV1 {
  const optionalHex = (key: string): string | null => {
    const value = input[key];
    if (value === undefined || value === null) return null;
    if (typeof value !== 'string' || !HEX.test(value)) {
      throw new ToolInputError(`brandColors.${key} must be null or a HEX color.`);
    }
    return value;
  };

  if (typeof input['primary'] !== 'string' || !HEX.test(input['primary'])) {
    throw new ToolInputError('brandColors.primary must be a HEX color.');
  }
  const harmonyMode = input['harmonyMode'] ?? 'analogous';
  if (typeof harmonyMode !== 'string' || !HARMONY_MODES.includes(harmonyMode as HarmonyMode)) {
    throw new ToolInputError(`brandColors.harmonyMode must be one of: ${HARMONY_MODES.join(', ')}.`);
  }
  const neutralTint = input['neutralTint'] ?? 'warm';
  if (typeof neutralTint !== 'string' || !NEUTRAL_TINTS.includes(neutralTint as NeutralTint)) {
    throw new ToolInputError(`brandColors.neutralTint must be one of: ${NEUTRAL_TINTS.join(', ')}.`);
  }
  const lightTheme = input['lightTheme'] ?? true;
  const darkTheme = input['darkTheme'] ?? true;
  if (typeof lightTheme !== 'boolean' || typeof darkTheme !== 'boolean') {
    throw new ToolInputError('brandColors.lightTheme and darkTheme must be booleans.');
  }
  if (!lightTheme && !darkTheme) {
    throw new ToolInputError('At least one theme mode must be enabled.');
  }
  const overrides = input['overrides'] === undefined ? {} : object(input['overrides']);
  if (!overrides) throw new ToolInputError('brandColors.overrides must be an object.');
  const locks = input['locks'] === undefined ? [] : input['locks'];
  if (!Array.isArray(locks)) throw new ToolInputError('brandColors.locks must be an array.');

  return configOrThrow({
    schemaVersion: 1,
    baseColors: {
      primary: input['primary'],
      secondary: optionalHex('secondary'),
      accent: optionalHex('accent'),
    },
    harmonyMode,
    overrides,
    locks,
    themeModes: { light: lightTheme, dark: darkTheme },
    neutralTint,
    ...(input['engineVersion'] !== undefined ? { engineVersion: input['engineVersion'] } : {}),
  });
}

function errorMessage(error: unknown): string {
  if (error instanceof ToolInputError) return error.message;
  if (error instanceof NotFoundException) return 'Color system not found or unavailable.';
  if (error instanceof UnauthorizedException) return 'This token is not authorized for that action.';
  if (error instanceof ConflictException) {
    const response = error.getResponse() as { message?: unknown; currentRevision?: unknown };
    const revision =
      typeof response.currentRevision === 'number' ? ` The current revision is ${response.currentRevision}.` : '';
    return `The palette was edited by another client after you read it. Re-read it and retry.${revision}`;
  }
  if (error instanceof BadRequestException) {
    const response = error.getResponse();
    if (typeof response === 'string') return response;
    const message = (response as { message?: unknown }).message;
    if (typeof message === 'string') return message;
    if (Array.isArray(message)) return message.join(' ');
    return 'The request was rejected.';
  }
  return 'Tool call failed. Check the request and try again.';
}

@Controller('mcp')
@Public()
@UseGuards(McpAuthGuard)
export class McpController {
  private readonly logger = new Logger(McpController.name);
  constructor(
    private readonly systems: DesignSystemsService,
    private readonly config: ConfigService,
  ) {}

  @Post()
  @HttpCode(HttpStatus.OK)
  async handle(
    @Req() request: McpAuthedRequest,
    @Body() body: JsonRpcRequest,
    @Res({ passthrough: true }) response: Response,
  ) {
    const id = body?.id;
    if (!body || body.jsonrpc !== '2.0' || typeof body.method !== 'string') {
      return rpcError(id, -32600, 'Invalid JSON-RPC request.');
    }
    const params = object(body.params) ?? {};

    if (body.method === 'initialize') {
      const requested = params['protocolVersion'];
      const protocolVersion =
        typeof requested === 'string' && SUPPORTED_PROTOCOL_VERSIONS.has(requested)
          ? requested
          : PROTOCOL_VERSION;
      response.setHeader('MCP-Protocol-Version', protocolVersion);
      return {
        jsonrpc: '2.0',
        id: id ?? null,
        result: {
          protocolVersion,
          capabilities: { tools: { listChanged: false } },
          serverInfo: {
            name: 'designers-room',
            title: 'Designer’s Room',
            version: SERVER_VERSION,
          },
          instructions:
            'Use read tools to inspect the user’s palettes and design tokens. Use write tools only when the user explicitly asks to create, update, or delete a palette. Colors returned by this server are the source of truth; do not invent token values.',
        },
      };
    }
    if (body.method.startsWith('notifications/')) {
      response.status(HttpStatus.ACCEPTED);
      return;
    }
    if (body.method === 'ping') return { jsonrpc: '2.0', id: id ?? null, result: {} };
    if (body.method === 'tools/list') {
      const scopes = request.user.mcp.scopes;
      return {
        jsonrpc: '2.0',
        id: id ?? null,
        result: {
          tools: TOOLS.filter((tool) => scopes.includes(tool.scope)).map((tool) => ({
            name: tool.name,
            description: tool.description,
            inputSchema: tool.inputSchema,
            _meta: { securitySchemes: [{ type: 'oauth2', scopes: [tool.scope] }] },
          })),
        },
      };
    }
    if (body.method !== 'tools/call') return rpcError(id, -32601, 'Method not found.');

    const name = params['name'];
    if (typeof name !== 'string') return rpcError(id, -32602, 'Tool name is required.');
    const tool = TOOLS.find((item) => item.name === name);
    if (!tool) {
      return {
        jsonrpc: '2.0',
        id: id ?? null,
        result: {
          isError: true,
          content: [{ type: 'text', text: 'Unknown tool. Call tools/list to see available tools.' }],
        },
      };
    }
    if (!request.user.mcp.scopes.includes(tool.scope)) {
      return {
        jsonrpc: '2.0',
        id: id ?? null,
        result: {
          isError: true,
          content: [
            {
              type: 'text',
              text: `This MCP token does not have the "${tool.scope}" scope required for ${tool.name}.`,
            },
          ],
        },
      };
    }

    const args = object(params['arguments']) ?? {};
    try {
      const result = await this.callTool(
        request.user.userId,
        request.user.mcp.scopes,
        name,
        args,
        requestContext(request),
      );
      return {
        jsonrpc: '2.0',
        id: id ?? null,
        result: {
          content: [{ type: 'text', text: JSON.stringify(result) }],
          structuredContent: result,
        },
      };
    } catch (error) {
      if (error instanceof PaletteEngineError) {
        const diagnostic = safePaletteDiagnostic(error.diagnostic);
        return {
          jsonrpc: '2.0',
          id: id ?? null,
          result: {
            isError: true,
            content: [{ type: 'text', text: `${diagnostic.message} ${diagnostic.suggestedAction}` }],
            structuredContent: { diagnostic },
          },
        };
      }
      const diagnostic = error instanceof ToolInputError
        ? { schemaVersion: 1, code: 'PALETTE_INVALID_INPUT', category: 'invalid-input', message: 'The palette request contains invalid input.', stage: 'input-validation', recoverable: true, suggestedAction: 'Correct the highlighted request fields and try again.' } as const
        : error instanceof ConflictException || error instanceof NotFoundException || error instanceof UnauthorizedException || error instanceof BadRequestException
          ? undefined
          : toPaletteFailureDiagnostic(error, { stage: 'candidate-generation', engineVersion: 2 });
      const safeDiagnostic = diagnostic && 'schemaVersion' in diagnostic ? safePaletteDiagnostic(diagnostic) : undefined;
      if (safeDiagnostic && !(error instanceof ToolInputError)) this.logger.error(`MCP palette operation failed (${safeDiagnostic.code})`, error instanceof Error ? error.stack : undefined);
      return {
        jsonrpc: '2.0',
        id: id ?? null,
        result: {
          isError: true,
          content: [{ type: 'text', text: error instanceof ToolInputError ? errorMessage(error) : safeDiagnostic ? `${safeDiagnostic.message} ${safeDiagnostic.suggestedAction}` : errorMessage(error) }],
          ...(safeDiagnostic ? { structuredContent: { diagnostic: safeDiagnostic } } : {}),
        },
      };
    }
  }

  /**
   * Streamable HTTP servers may answer GET with 405 when they do not offer an
   * SSE stream. This server is stateless and POST-only; clients should send
   * JSON-RPC messages with POST.
   */
  @Get()
  describe(@Res() response: Response): void {
    response.setHeader('Allow', 'POST, DELETE');
    response.status(HttpStatus.METHOD_NOT_ALLOWED).json({
      error: 'This MCP endpoint accepts JSON-RPC over POST.',
    });
  }

  @Delete()
  @HttpCode(HttpStatus.NO_CONTENT)
  closeSession(): void {
    // No server-side session is created, so there is nothing to tear down.
  }

  private webUrl(id: string, slug: string, visibility: string): string {
    const base = this.config.get<string>('WEB_APP_URL', 'http://localhost:3000').replace(/\/+$/, '');
    return visibility === 'private' ? `${base}/craftroom?id=${id}` : `${base}/s/${slug}`;
  }

  private summary(record: {
    id: string;
    name: string;
    slug: string;
    visibility: string;
    updatedAt: Date;
    revision?: number;
    lastEditedBy?: string | null;
    latestVersionNo?: number;
  }) {
    const visibility = record.visibility.toLowerCase();
    return {
      id: record.id,
      name: record.name,
      visibility,
      slug: record.slug,
      updatedAt: record.updatedAt,
      ...(record.revision !== undefined ? { revision: record.revision } : {}),
      ...(record.lastEditedBy !== undefined ? { lastEditedBy: record.lastEditedBy } : {}),
      ...(record.latestVersionNo !== undefined ? { latestVersionNo: record.latestVersionNo } : {}),
      url: this.webUrl(record.id, record.slug, visibility),
    };
  }

  private async callTool(
    userId: string,
    scopes: McpScope[],
    name: string,
    args: Record<string, unknown>,
    context: RequestContext,
  ): Promise<unknown> {
    if (name === 'list_color_systems') {
      const limit = args['limit'] === undefined ? 20 : args['limit'];
      if (!Number.isInteger(limit) || (limit as number) < 1 || (limit as number) > 50) {
        throw new ToolInputError('limit must be an integer from 1 to 50.');
      }
      if (
        args['cursor'] !== undefined &&
        (typeof args['cursor'] !== 'string' || args['cursor'].length > 128)
      ) {
        throw new ToolInputError('cursor must be a string of at most 128 characters.');
      }
      const page = await this.systems.list(userId, limit as number, args['cursor'] as string | undefined);
      return {
        items: page.items.map((item) => this.summary(item)),
        nextCursor: page.nextCursor,
      };
    }

    if (name === 'get_palette_schema') {
      return {
        schemaVersion: 1,
        baseColors: { primary: 'HEX (required)', secondary: 'HEX or null', accent: 'HEX or null' },
        harmonyModes: [...HARMONY_MODES],
        neutralTints: [...NEUTRAL_TINTS],
        lockRoles: [...CONFIG_LOCK_ROLES],
        colorRoles: [...COLOR_ROLES],
        shadeSteps: [...SHADE_STEPS],
        overrideKeys:
          'role.shade (for example primary.600), role.base, or semantic.success.base (also warning, error, info).',
        exampleConfig: {
          schemaVersion: 1,
          baseColors: { primary: '#2563eb', secondary: null, accent: null },
          harmonyMode: 'analogous',
          overrides: {},
          locks: [],
          themeModes: { light: true, dark: true },
          neutralTint: 'cool',
        },
        tip: 'For a new palette you can also call create_color_system with brandColors: { primary: "#2563eb" }.',
      };
    }

    if (name === 'check_color_contrast' || name === 'suggest_palette_changes') {
      const foreground = args['foreground'];
      const background = args['background'];
      if (
        typeof foreground !== 'string' ||
        !HEX.test(foreground) ||
        typeof background !== 'string' ||
        !HEX.test(background)
      ) {
        throw new ToolInputError('foreground and background must be valid HEX colors.');
      }
      const contrast = checkContrast(foreground, background);
      return { ...contrast, suggestedForeground: suggestFix(foreground, background) };
    }

    if (name === 'create_color_system') {
      const visibility = normalizeVisibility(args['visibility'], 'PRIVATE');
      const hasConfig = args['config'] !== undefined;
      const hasBrandColors = args['brandColors'] !== undefined;
      if (hasConfig === hasBrandColors) {
        throw new ToolInputError('Provide exactly one of config or brandColors.');
      }
      const config = hasConfig
        ? configOrThrow(args['config'])
        : buildBrandConfig(object(args['brandColors']) ?? {});
      const record = await this.systems.create(
        userId,
        { name: normalizeName(args['name']), config, visibility } as CreateDesignSystemDto,
        context,
        'mcp',
      );
      return {
        ...this.summary(record),
        config: parseConfigShared(record.config),
        message: 'Palette created in Designer’s Room.',
      };
    }

    if (name === 'update_color_system') {
      const id = normalizeId(args['id']);
      const dto: UpdateDesignSystemDto = {};
      let hasField = false;
      if (args['name'] !== undefined) {
        dto.name = normalizeName(args['name']);
        hasField = true;
      }
      if (args['config'] !== undefined) {
        dto.config = configOrThrow(args['config']);
        hasField = true;
      }
      if (args['visibility'] !== undefined) {
        dto.visibility = normalizeVisibility(args['visibility']);
        hasField = true;
      }
      if (args['snapshot'] !== undefined) {
        if (typeof args['snapshot'] !== 'boolean') {
          throw new ToolInputError('snapshot must be a boolean.');
        }
        dto.snapshot = args['snapshot'];
      }
      if (args['expectedRevision'] !== undefined) {
        const expectedRevision = args['expectedRevision'];
        if (!Number.isInteger(expectedRevision) || (expectedRevision as number) < 1) {
          throw new ToolInputError('expectedRevision must be a positive integer.');
        }
        dto.expectedRevision = expectedRevision as number;
      }
      if (!hasField) {
        throw new ToolInputError('Provide at least one of name, config, or visibility.');
      }
      const result = await this.systems.update(id, userId, dto, context, 'mcp');
      return {
        ...this.summary({ ...result.record, latestVersionNo: result.latestVersionNo }),
        config: parseConfigShared(result.record.config),
        message: 'Palette updated.',
      };
    }

    if (name === 'delete_color_system') {
      const id = normalizeId(args['id']);
      await this.systems.remove(id, userId, context);
      return { deleted: true, id };
    }

    if (name === 'fork_color_system') {
      const id = normalizeId(args['id']);
      const forkName = args['name'] === undefined ? undefined : normalizeName(args['name']);
      const record = await this.systems.fork(
        id,
        userId,
        forkName === undefined ? {} : { name: forkName },
        context,
      );
      return {
        ...this.summary(record),
        config: parseConfigShared(record.config),
        message: 'Palette copied into the user’s account.',
      };
    }

    if (name === 'list_color_system_versions') {
      const id = normalizeId(args['id']);
      const versions = await this.systems.listVersions(id, userId);
      return {
        id,
        items: versions.map((version) => ({
          id: version.id,
          versionNo: version.versionNo,
          name: version.name,
          reviewStatus: version.reviewStatus,
          createdAt: version.createdAt,
          config: parseConfigShared(version.config),
        })),
      };
    }

    if (name === 'get_color_system' || name === 'get_color_tokens' || name === 'export_color_system') {
      const id = normalizeId(args['id']);
      const record = await this.systems.getOwned(id, userId);
      const config = parseConfigShared(record.config);
      if (name === 'get_color_system') {
        return {
          ...this.summary(record),
          config,
          viewCount: record.viewCount ?? 0,
          createdAt: record.createdAt,
        };
      }
      if (name === 'get_color_tokens') {
        const theme = args['theme'];
        if (theme !== 'light' && theme !== 'dark') {
          throw new ToolInputError('theme must be light or dark.');
        }
        if (!config.themeModes[theme]) {
          throw new ToolInputError(`The ${theme} theme is disabled for this color system.`);
        }
        const palette = generatePaletteShared(config);
        const themed = theme === 'dark' ? generateDarkPaletteShared(palette, config) : palette;
        if ('engineVersion' in themed) {
          return {
            id: record.id,
            name: record.name,
            theme,
            shadeSteps: SHADE_STEPS,
            roles: themed.roles,
            semantic: themed.semantic,
            tokens: themed.tokens,
          };
        }
        return {
          id: record.id,
          name: record.name,
          theme,
          shadeSteps: SHADE_STEPS,
          roles: themed.roles,
        };
      }
      const format = args['format'];
      if (
        typeof format !== 'string' ||
        !MCP_EXPORT_FORMATS.includes(format as (typeof MCP_EXPORT_FORMATS)[number])
      ) {
        throw new ToolInputError(`format must be one of: ${MCP_EXPORT_FORMATS.join(', ')}.`);
      }
      const internalFormat: ExportFormat =
        format === 'css'
          ? 'css-variables'
          : format === 'tailwind'
            ? 'tailwind-v4'
            : format === 'json' || format === 'dtcg'
              ? 'design-tokens'
              : (format as ExportFormat);
      const result = exportDesignSystem(config, generatePaletteShared(config), internalFormat);
      return {
        id: record.id,
        format,
        contentType: result.contentType,
        extension: result.extension,
        content: result.body.toString(),
      };
    }

    // The scope check above should prevent this, but keep a defensive branch.
    throw new ToolInputError(
      scopes.includes('write')
        ? 'Unknown tool. Use tools/list to see the available tools.'
        : 'Unknown tool. Use tools/list to see the available read-only tools.',
    );
  }
}
