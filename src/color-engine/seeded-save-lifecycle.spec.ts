import { describe, expect, it, vi } from 'vitest';
import {
  generatePalette as generateShared,
  generateDarkPalette as generateSharedDark,
  type PaletteConfig,
} from '@dr/color-engine';
import { DesignSystemsService } from '../design-systems/design-systems.service.js';
import type { DesignSystemsRepository } from '../design-systems/design-systems.repository.js';
import type { AuditService } from '../auth/audit.service.js';
import type { SharedCacheService } from '../common/cache/shared-cache.service.js';
import type { SocialRepository } from '../social/social.repository.js';
import type { DesignSystemRecord } from '../design-systems/dto/design-system.dto.js';
import { ExportsService } from '../exports/exports.service.js';
import { McpController } from '../mcp/mcp.controller.js';
import type { McpAuthedRequest } from '../mcp/mcp-auth.guard.js';
import { parseConfigShared, generatePaletteShared, generateDarkPaletteShared } from './engine-bridge.js';
import { exportDesignSystem } from './exporters.js';
import { SHADE_STEPS, SCALE_ROLES, type DesignSystemConfigV1, type PaletteV2 } from './types.js';

const modes = ['analogous', 'complementary', 'triadic', 'split-complementary', 'tetradic', 'monochrome'] as const;
const semanticNames = ['success', 'warning', 'error', 'info'] as const;

function cssThemeMap(source: string, selector: string): Record<string, string> {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = source.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`));
  if (!match) throw new Error(`Missing CSS theme block ${selector}`);
  return Object.fromEntries([...match[1]!.matchAll(/--color-([\w-]+):\s*(#[\da-f]{6});/gi)].map((entry) => [entry[1]!, entry[2]!.toLowerCase()]));
}

function backendThemeMap(palette: PaletteV2): Record<string, string> {
  return Object.fromEntries([
    ...SCALE_ROLES.flatMap((role) => [
      [`${role}-base`, palette.roles[role].base.toLowerCase()],
      ...SHADE_STEPS.map((shade) => [`${role}-${shade}`, palette.roles[role][shade].toLowerCase()]),
    ]),
    ...semanticNames.map((name) => [`semantic-${name}`, palette.semantic[name].toLowerCase()]),
    ...Object.entries(palette.tokens).map(([name, value]) => [name, value.toLowerCase()]),
  ]);
}

function asV2(palette: ReturnType<typeof generatePaletteShared>): PaletteV2 {
  if (!('engineVersion' in palette)) throw new Error('Expected V2 palette');
  return palette;
}

describe('seeded palette save lifecycle', () => {
  it.each(modes)('%s survives materialization, persistence, and default-seed consumers', async (harmonyMode) => {
    const base: DesignSystemConfigV1 = {
      schemaVersion: 1,
      engineVersion: 2,
      baseColors: { primary: '#f97316', secondary: null, accent: null },
      harmonyMode,
      overrides: {}, locks: [], themeModes: { light: true, dark: true }, neutralTint: 'warm',
    };
    const originalLight = generateShared(base as unknown as PaletteConfig, 7, 'light');
    const originalDark = generateSharedDark(base as unknown as PaletteConfig, 7);
    const themed = { light: {} as Record<string, string>, dark: {} as Record<string, string> };
    for (const theme of ['light', 'dark'] as const) {
      const palette = theme === 'light' ? originalLight : originalDark;
      for (const role of SCALE_ROLES) for (const shade of SHADE_STEPS) themed[theme][`${role}.${shade}`] = palette[role][shade];
      for (const name of semanticNames) themed[theme][`semantic.${name}.base`] = palette.semantic[name];
      themed[theme]['background.base'] = palette.meta.background;
      themed[theme]['surface.base'] = palette.meta.surface;
    }
    const materialized = { ...base, extensions: { colorEngineVersion: 2, generationSeed: 7, themeOverrides: themed } };
    let stored: DesignSystemRecord | null = null;
    const repository = {
      slugExists: vi.fn(async () => false),
      create: vi.fn(async (data: { config: DesignSystemConfigV1; name: string; userId: string; visibility: 'PRIVATE'; slug: string }) => {
        stored = { id: 'saved', userId: data.userId, name: data.name, config: data.config, visibility: data.visibility, slug: data.slug, forkedFromId: null, createdAt: new Date(), updatedAt: new Date(), revision: 1, lastEditedBy: 'web' };
        return stored;
      }),
      findOwned: vi.fn(async () => stored),
    };
    const service = new DesignSystemsService(
      repository as unknown as DesignSystemsRepository,
      { log: vi.fn() } as unknown as AuditService,
      { del: vi.fn() } as unknown as SharedCacheService,
      {} as SocialRepository,
    );
    await service.create('user', { name: 'Seeded', config: materialized }, { });
    const retrieved = await service.getOwned('saved', 'user');
    expect(retrieved.config.extensions?.['generationSeed']).toBe(7);
    const config = parseConfigShared(JSON.parse(JSON.stringify(retrieved.config)));
    const savedLight = asV2(generatePaletteShared(config));
    const savedDark = asV2(generateDarkPaletteShared(savedLight, config));

    for (const [actual, expected] of [[savedLight, originalLight], [savedDark, originalDark]] as const) {
      for (const role of SCALE_ROLES) for (const shade of SHADE_STEPS) expect(actual.roles[role][shade]).toBe(expected[role][shade]);
      for (const name of semanticNames) expect(actual.semantic[name]).toBe(expected.semantic[name]);
      expect(actual.tokens.background).toBe(expected.meta.background);
      expect(actual.tokens.surface).toBe(expected.meta.surface);
    }

    const exports = new ExportsService(
      { findOwned: vi.fn(async () => stored), countExportsSince: vi.fn(async () => 0), recordExport: vi.fn() } as unknown as DesignSystemsRepository,
      { log: vi.fn() } as unknown as AuditService,
      { get: vi.fn(() => 50) } as never,
    );
    const exported = await exports.export('saved', 'user', 'css', { ip: '127.0.0.1', get: () => 'test' } as never);
    const css = exported.body.toString();
    expect(cssThemeMap(css, ':root')).toEqual(backendThemeMap(savedLight));
    expect(cssThemeMap(css, '.dark')).toEqual(backendThemeMap(savedDark));
    for (const role of SCALE_ROLES) for (const shade of SHADE_STEPS) {
      expect(exported.body).toContain(savedLight.roles[role][shade]);
      if (materialized.themeModes.dark) expect(exported.body).toContain(savedDark.roles[role][shade]);
    }
    for (const name of semanticNames) {
      expect(exported.body).toContain(savedLight.semantic[name]);
      expect(exported.body).toContain(savedDark.semantic[name]);
    }
    for (const format of ['css-variables', 'tailwind-v4', 'tailwind-v3', 'design-tokens', 'figma'] as const) {
      const document = exportDesignSystem(config, savedLight, format).body.toString();
      for (const role of SCALE_ROLES) for (const shade of SHADE_STEPS) {
        expect(document, `${format} light ${role}.${shade}`).toContain(savedLight.roles[role][shade]);
        expect(document, `${format} dark ${role}.${shade}`).toContain(savedDark.roles[role][shade]);
      }
      for (const name of ['success', 'warning', 'error', 'info'] as const) {
        expect(document, `${format} semantic.${name}`).toContain(savedLight.semantic[name]);
        expect(document, `${format} dark semantic.${name}`).toContain(savedDark.semantic[name]);
      }
      for (const name of ['background', 'surface'] as const) {
        expect(document, `${format} token ${name}`).toContain(savedLight.tokens[name]);
        expect(document, `${format} dark token ${name}`).toContain(savedDark.tokens[name]);
      }
    }

    const mcp = new McpController(
      { getOwned: vi.fn(async () => stored) } as never,
      { get: vi.fn((_key: string, fallback: string) => fallback) } as never,
    );
    const request = { user: { userId: 'user', mcp: { userId: 'user', scopes: ['read'], name: 'test' } }, ip: '127.0.0.1', get: () => 'test' } as unknown as McpAuthedRequest;
    const response = { setHeader: vi.fn(), status: vi.fn().mockReturnThis() } as never;
    const result = await mcp.handle(request, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_color_tokens', arguments: { id: 'saved', theme: 'light' } } } as never, response) as { result: { structuredContent: { roles: PaletteV2['roles']; semantic: PaletteV2['semantic']; tokens: PaletteV2['tokens'] } } };
    expect(Object.keys(result.result.structuredContent.roles).sort()).toEqual([...SCALE_ROLES].sort());
    for (const role of SCALE_ROLES) for (const shade of SHADE_STEPS) expect(result.result.structuredContent.roles[role][shade]).toBe(savedLight.roles[role][shade]);
    expect(result.result.structuredContent.semantic).toEqual(savedLight.semantic);
    expect(result.result.structuredContent.tokens).toEqual(savedLight.tokens);
    const darkResult = await mcp.handle(request, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'get_color_tokens', arguments: { id: 'saved', theme: 'dark' } } } as never, response) as { result: { structuredContent: { roles: PaletteV2['roles']; semantic: PaletteV2['semantic']; tokens: PaletteV2['tokens'] } } };
    expect(Object.keys(darkResult.result.structuredContent.roles).sort()).toEqual([...SCALE_ROLES].sort());
    for (const role of SCALE_ROLES) for (const shade of SHADE_STEPS) expect(darkResult.result.structuredContent.roles[role][shade]).toBe(savedDark.roles[role][shade]);
    expect(darkResult.result.structuredContent.semantic).toEqual(savedDark.semantic);
    expect(darkResult.result.structuredContent.tokens).toEqual(savedDark.tokens);
    const mcpExport = await mcp.handle(request, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'export_color_system', arguments: { id: 'saved', format: 'css' } } } as never, response) as { result: { structuredContent: { content: string } } };
    for (const role of SCALE_ROLES) for (const shade of SHADE_STEPS) expect(mcpExport.result.structuredContent.content).toContain(savedLight.roles[role][shade]);
  });
});
