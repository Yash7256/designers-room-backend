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
import { SHADE_STEPS, SCALE_ROLES, type DesignSystemConfigV1 } from './types.js';

const modes = ['analogous', 'complementary', 'triadic', 'split-complementary', 'tetradic', 'monochrome'] as const;
const exportedRoles = ['primary', 'secondary', 'accent', 'neutral', 'success', 'warning', 'error', 'info', 'surface', 'background', 'text', 'border'] as const;

function cssThemeMap(source: string, selector: string): Record<string, string> {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = source.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`));
  if (!match) throw new Error(`Missing CSS theme block ${selector}`);
  return Object.fromEntries([...match[1]!.matchAll(/--color-([\w-]+):\s*(#[\da-f]{6});/gi)].map((entry) => [entry[1]!, entry[2]!.toLowerCase()]));
}

function backendThemeMap(palette: Awaited<ReturnType<typeof generatePaletteShared>>): Record<string, string> {
  return Object.fromEntries(exportedRoles.flatMap((role) => {
    const scale = palette.roles[role];
    return [[`${role}-base`, scale.base.toLowerCase()], ...SHADE_STEPS.map((shade) => [`${role}-${shade}`, scale[shade].toLowerCase()])];
  }));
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
      for (const name of ['success', 'warning', 'error', 'info'] as const) themed[theme][`semantic.${name}.base`] = palette.semantic[name];
    }
    const materialized = { ...base, extensions: { colorEngineVersion: 2, themeOverrides: themed } };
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
    const config = parseConfigShared(JSON.parse(JSON.stringify(retrieved.config)));
    const savedLight = generatePaletteShared(config);
    const savedDark = generateDarkPaletteShared(savedLight, config);

    for (const [actual, expected] of [[savedLight, originalLight], [savedDark, originalDark]] as const) {
      for (const role of SCALE_ROLES) for (const shade of SHADE_STEPS) expect(actual.roles[role][shade]).toBe(expected[role][shade]);
      for (const name of ['success', 'warning', 'error', 'info'] as const) expect(actual.roles[name].base).toBe(expected.semantic[name]);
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
    for (const name of ['success', 'warning', 'error', 'info'] as const) {
      expect(exported.body).toContain(savedLight.roles[name][500]);
      expect(exported.body).toContain(savedDark.roles[name][500]);
    }
    for (const format of ['css-variables', 'tailwind-v4', 'tailwind-v3', 'design-tokens', 'figma'] as const) {
      const document = exportDesignSystem(config, savedLight, format).body.toString();
      for (const role of SCALE_ROLES) for (const shade of SHADE_STEPS) {
        expect(document, `${format} light ${role}.${shade}`).toContain(savedLight.roles[role][shade]);
        expect(document, `${format} dark ${role}.${shade}`).toContain(savedDark.roles[role][shade]);
      }
      for (const name of ['success', 'warning', 'error', 'info'] as const) {
        expect(document, `${format} semantic.${name}`).toContain(savedLight.roles[name][500]);
      }
    }

    const mcp = new McpController(
      { getOwned: vi.fn(async () => stored) } as never,
      { get: vi.fn((_key: string, fallback: string) => fallback) } as never,
    );
    const request = { user: { userId: 'user', mcp: { userId: 'user', scopes: ['read'], name: 'test' } }, ip: '127.0.0.1', get: () => 'test' } as unknown as McpAuthedRequest;
    const response = { setHeader: vi.fn(), status: vi.fn().mockReturnThis() } as never;
    const result = await mcp.handle(request, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_color_tokens', arguments: { id: 'saved', theme: 'light' } } } as never, response) as { result: { structuredContent: { roles: Record<string, Record<string, string>> } } };
    for (const role of SCALE_ROLES) for (const shade of SHADE_STEPS) expect(result.result.structuredContent.roles[role][shade]).toBe(savedLight.roles[role][shade]);
    for (const name of ['success', 'warning', 'error', 'info'] as const) expect(result.result.structuredContent.roles[name].base).toBe(savedLight.roles[name].base);
    const darkResult = await mcp.handle(request, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'get_color_tokens', arguments: { id: 'saved', theme: 'dark' } } } as never, response) as { result: { structuredContent: { roles: Record<string, Record<string, string>> } } };
    for (const role of SCALE_ROLES) for (const shade of SHADE_STEPS) expect(darkResult.result.structuredContent.roles[role][shade]).toBe(savedDark.roles[role][shade]);
    for (const name of ['success', 'warning', 'error', 'info'] as const) expect(darkResult.result.structuredContent.roles[name].base).toBe(savedDark.roles[name].base);
    const mcpExport = await mcp.handle(request, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'export_color_system', arguments: { id: 'saved', format: 'css' } } } as never, response) as { result: { structuredContent: { content: string } } };
    for (const role of SCALE_ROLES) for (const shade of SHADE_STEPS) expect(mcpExport.result.structuredContent.content).toContain(savedLight.roles[role][shade]);
  });
});
