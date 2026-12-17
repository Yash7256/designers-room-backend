import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ExportsService } from '../exports/exports.service.js';
import { DesignSystemsService } from '../design-systems/design-systems.service.js';
import type { DesignSystemsRepository } from '../design-systems/design-systems.repository.js';
import type { DesignSystemRecord } from '../design-systems/dto/design-system.dto.js';
import type { AuditService } from '../auth/audit.service.js';
import type { SharedCacheService } from '../common/cache/shared-cache.service.js';
import type { SocialRepository } from '../social/social.repository.js';
import { McpController } from '../mcp/mcp.controller.js';
import { generatePalette as generateLegacyPalette, generateDarkTheme as generateLegacyDarkTheme } from './color-engine.js';
import { parseConfigShared } from './engine-bridge.js';
import { SHADE_STEPS } from './types.js';

const artifactPath = process.env.DESIGNERS_ROOM_PARITY_ARTIFACT ?? resolve(process.cwd(), '../designer-room-frontend/.test-output/designers-room-preview-parity.json');
const mismatchReportPath = process.env.DESIGNERS_ROOM_PARITY_REPORT ?? resolve(process.cwd(), '.test-output/frontend-preview-parity-mismatches.json');
type Scenario = { id: string; config: Record<string, unknown>; normalizedConfig?: Record<string, unknown>; sharedV1DerivedBases?: Record<string, string>; engineVersion: number; harmonyMode: string; seed: number; savedConfig?: Record<string, unknown>; previewTokens: Record<'light' | 'dark', Record<string, string>> };
type Mismatch = { scenario: string; harmonyMode: string; engineVersion: number; theme: 'light' | 'dark'; role: string; shade: string; semanticToken?: string; exportFormat: string; tokenPath: string; frontendValue: string; backendValue: string };

function cssMap(source: string, selector: string): Record<string, string> {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const block = source.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`));
  if (!block) throw new Error(`Missing export theme ${selector}`);
  const entries = [...block[1]!.matchAll(/--color-([\w-]+):\s*(#[\da-f]{6});/gi)].map((m) => [m[1]!, m[2]!.toLowerCase()]);
  if (entries.length !== new Set(entries.map(([key]) => key)).size) throw new Error(`Duplicate tokens in ${selector}`);
  return Object.fromEntries(entries);
}

function uniqueMap(entries: Array<[string, string]>, label: string): Record<string, string> {
  const keys = entries.map(([key]) => key);
  if (keys.length !== new Set(keys).size) throw new Error(`Duplicate tokens in ${label}`);
  return Object.fromEntries(entries.map(([key, value]) => [key, value.toLowerCase()]));
}

function assertNoDuplicateJsonKeys(source: string, label: string) {
  const objects: Array<{ keys: Set<string>; expectingKey: boolean }> = [];
  for (let index = 0; index < source.length; index++) {
    const char = source[index];
    if (char === '{') objects.push({ keys: new Set(), expectingKey: true });
    else if (char === '}') objects.pop();
    else if (char === ',' && objects.length) objects[objects.length - 1]!.expectingKey = true;
    else if (char === '"') {
      const start = index++;
      while (index < source.length) {
        if (source[index] === '\\') index += 2;
        else if (source[index++] === '"') break;
      }
      const key = JSON.parse(source.slice(start, index)) as string;
      const current = objects.at(-1);
      if (current?.expectingKey) {
        if (current.keys.has(key)) throw new Error(`Duplicate JSON token/key "${key}" in ${label}`);
        current.keys.add(key);
        current.expectingKey = false;
      }
      index--;
    }
  }
}

function frontendExportPath(path: string, engineVersion: number): string {
  const [, role, key, shade] = path.split('.');
  if (engineVersion === 2) {
    if (role === 'semantic') return `${role}.${key}`;
    if (role === 'background' || role === 'surface') return role;
  }
  if (role === 'semantic') return `${key}.base`;
  return `${role}.${key === 'base' ? 'base' : shade ?? key}`;
}

function jsonExportMap(source: string, format: 'design-tokens' | 'figma', theme: 'light' | 'dark', engineVersion: number) {
  assertNoDuplicateJsonKeys(source, `${format} ${theme}`);
  const parsed = JSON.parse(source) as Record<string, any>;
  const roleData = format === 'design-tokens' ? parsed.color?.[theme] : parsed.variables?.[theme];
  if (!roleData) throw new Error(`Missing ${format} ${theme} theme`);
  const entries: Array<[string, string]> = [];
  if (format === 'design-tokens' && engineVersion === 2) {
    for (const [role, values] of Object.entries(roleData.roles ?? {})) {
      for (const [shade, raw] of Object.entries(values as Record<string, { $value?: unknown }>)) {
        const colorValue = raw.$value;
        const value = typeof colorValue === 'string' ? colorValue : colorValue && typeof colorValue === 'object' && 'hex' in colorValue && typeof colorValue.hex === 'string' ? colorValue.hex : undefined;
        if (value) entries.push([`${role}.${shade}`, value]);
      }
    }
    for (const [name, raw] of Object.entries(roleData.semantic ?? {})) {
      const colorValue = (raw as { $value?: unknown }).$value;
      const value = typeof colorValue === 'string' ? colorValue : colorValue && typeof colorValue === 'object' && 'hex' in colorValue && typeof colorValue.hex === 'string' ? colorValue.hex : undefined;
      if (value) entries.push([`semantic.${name}`, value]);
    }
    for (const name of ['background', 'surface']) {
      const colorValue = (roleData[name] as { $value?: unknown } | undefined)?.$value;
      const value = typeof colorValue === 'string' ? colorValue : colorValue && typeof colorValue === 'object' && 'hex' in colorValue && typeof colorValue.hex === 'string' ? colorValue.hex : undefined;
      if (value) entries.push([name, value]);
    }
    return uniqueMap(entries, `${format} ${theme}`);
  }
  for (const [role, values] of Object.entries(roleData as Record<string, Record<string, any>>)) {
    if (format === 'figma') {
      const path = role.split('/');
      const value = (values as unknown as { value?: unknown }).value;
      if (path.length > 1 && typeof value === 'string') entries.push([path.join('.'), value]);
      else if (engineVersion === 2 && (role === 'background' || role === 'surface') && typeof value === 'string') entries.push([role, value]);
      continue;
    }
    for (const [shade, raw] of Object.entries(values)) {
      const value = format === 'design-tokens' ? (raw as { $value?: unknown }).$value : (raw as { value?: unknown }).value;
      if (typeof value === 'string') entries.push([`${role}.${shade}`, value]);
    }
  }
  return uniqueMap(entries, `${format} ${theme}`);
}

function tailwindV3Map(source: string, theme: 'light' | 'dark', engineVersion: number) {
  const marker = theme === 'light' ? 'colors: {' : 'dark: {\n      colors: {';
  const start = source.indexOf(marker);
  if (start < 0) throw new Error(`Missing Tailwind v3 ${theme} colors`);
  const open = source.indexOf('{', start);
  let depth = 0;
  let end = open;
  for (; end < source.length; end++) {
    if (source[end] === '{') depth++;
    else if (source[end] === '}' && --depth === 0) break;
  }
  const body = source.slice(open + 1, end);
  const entries: Array<[string, string]> = [];
  for (const match of body.matchAll(/'([\w-]+)'\s*:\s*\{([\s\S]*?)\n\s{6}\},/g)) {
    const role = match[1]!;
    const roleBody = match[2]!;
    const base = roleBody.match(/DEFAULT:\s*'(#[\da-f]{6})'/i)?.[1];
    if (base) entries.push([`${role}.base`, base]);
    for (const match of roleBody.matchAll(/'(\d+)':\s*'(#[\da-f]{6})'/gi)) entries.push([`${role}.${match[1]}`, match[2]!]);
  }
  if (engineVersion === 2) {
    const semantic = body.match(/semantic\s*:\s*\{([\s\S]*?)\n\s{6}\}/)?.[1] ?? '';
    for (const match of semantic.matchAll(/'([\w-]+)'\s*:\s*'(#[\da-f]{6})'/gi)) entries.push([`semantic.${match[1]}`, match[2]!]);
    for (const match of body.matchAll(/(?:^|,)\s*(background|surface)\s*:\s*'(#[\da-f]{6})'/gi)) entries.push([match[1]!, match[2]!]);
  }
  return uniqueMap(entries, `tailwind-v3 ${theme}`);
}

function cssExportMap(source: string, format: 'css' | 'tailwind-v4', theme: 'light' | 'dark', engineVersion: number) {
  const selector = format === 'css' ? (theme === 'light' ? ':root' : '.dark') : (theme === 'light' ? '@theme' : '.dark');
  const raw = cssMap(source, selector);
  return uniqueMap(Object.entries(raw).map(([key, value]) => {
    if (engineVersion === 2 && key.startsWith('semantic-')) return [`semantic.${key.slice('semantic-'.length)}`, value];
    if (engineVersion === 2 && (key === 'background' || key === 'surface' || key === 'color-background' || key === 'color-surface')) return [key.replace(/^color-/, ''), value];
    const dot = key.lastIndexOf('-');
    return [`${key.slice(0, dot)}.${key.slice(dot + 1)}`, value];
  }), `${format} ${theme}`);
}

export function frontendParityIssues(scenario: Scenario, theme: 'light' | 'dark', frontend: Record<string, string>, backend: Record<string, string>, label: string): Mismatch[] {
  const sourcePathByExportPath = new Map<string, string>();
  const expectedEntries = Object.entries(frontend).map(([path, value]) => {
    const exportPath = frontendExportPath(path, scenario.engineVersion);
    sourcePathByExportPath.set(exportPath, path);
    return [exportPath, value.toLowerCase()] as [string, string];
  });
  const expected = uniqueMap(expectedEntries, `${scenario.id} ${theme} frontend`);
  const actual = backend;
  const issues: Mismatch[] = [];
  const addIssue = (path: string, frontendValue: string, backendValue: string) => {
    const sourcePath = sourcePathByExportPath.get(path) ?? path;
    const parts = sourcePath.split('.');
    const semantic = parts[1] === 'semantic';
    const pathRole = semantic ? parts[2] : parts[1] ?? path.split('.')[0];
    const pathKey = semantic ? 'base' : parts[2] ?? path.split('.')[1];
    const pathShade = semantic ? 'base' : parts[3];
    issues.push({
      scenario: scenario.id,
      harmonyMode: scenario.harmonyMode,
      engineVersion: scenario.engineVersion,
      theme,
      role: String(pathRole),
      shade: String(pathKey === 'base' ? 'base' : pathShade ?? pathKey),
      ...(semantic ? { semanticToken: String(pathKey) } : {}),
      exportFormat: label,
      tokenPath: path,
      frontendValue,
      backendValue,
    });
  };
  for (const [path, value] of Object.entries(expected)) {
    if (actual[path] !== value) addIssue(path, value, actual[path] ?? '<missing>');
  }
  for (const path of Object.keys(actual)) {
    if (!(path in expected)) addIssue(path, '<missing>', actual[path]!);
  }
  return issues;
}

describe('frontendParityIssues strict path comparison', () => {
  const scenario: Scenario = { id: 'strict-map', config: {}, engineVersion: 2, harmonyMode: 'analogous', seed: 0, previewTokens: { light: {}, dark: {} } };

  it('reports an unexpected namespace and token path as extras', () => {
    const issues = frontendParityIssues(scenario, 'light', { 'color.primary.500': '#123456' }, {
      'primary.500': '#123456',
      'brand.primary.500': '#abcdef',
      'unexpected.token.path': '#fedcba',
    }, 'regression');

    expect(issues.map(({ tokenPath, frontendValue, backendValue }) => ({ tokenPath, frontendValue, backendValue }))).toEqual([
      { tokenPath: 'brand.primary.500', frontendValue: '<missing>', backendValue: '#abcdef' },
      { tokenPath: 'unexpected.token.path', frontendValue: '<missing>', backendValue: '#fedcba' },
    ]);
  });

  it('reports missing and mismatched paths alongside extras', () => {
    const issues = frontendParityIssues(scenario, 'dark', {
      'color.primary.500': '#123456',
      'color.secondary.500': '#654321',
    }, {
      'primary.500': '#abcdef',
      'neutral.500': '#fedcba',
    }, 'regression');

    expect(issues.map(({ tokenPath, frontendValue, backendValue }) => ({ tokenPath, frontendValue, backendValue }))).toEqual([
      { tokenPath: 'primary.500', frontendValue: '#123456', backendValue: '#abcdef' },
      { tokenPath: 'secondary.500', frontendValue: '#654321', backendValue: '<missing>' },
      { tokenPath: 'neutral.500', frontendValue: '<missing>', backendValue: '#fedcba' },
    ]);
  });
});

function mismatchSummary(mismatches: Mismatch[]) {
  const dimensions: Array<keyof Mismatch> = ['harmonyMode', 'theme', 'role', 'shade', 'semanticToken', 'exportFormat'];
  return Object.fromEntries(dimensions.map((dimension) => {
    const counts: Record<string, number> = {};
    for (const mismatch of mismatches) {
      const key = String(mismatch[dimension] ?? '(not semantic)');
      counts[key] = (counts[key] ?? 0) + 1;
    }
    return [dimension, counts];
  }));
}

function v1IntermediateDiagnostics(scenario: Scenario) {
  const config = parseConfigShared(scenario.config);
  const light = generateLegacyPalette(config);
  const dark = generateLegacyDarkTheme(light, config);
  const scale = (palette: typeof light) => Object.fromEntries(['primary', 'secondary', 'accent', 'neutral'].map((role) => [
    role,
    Object.fromEntries([['base', palette.roles[role as keyof typeof palette.roles].base], ...SHADE_STEPS.map((shade) => [shade, palette.roles[role as keyof typeof palette.roles][shade]])]),
  ]));
  const semantic = (palette: typeof light) => Object.fromEntries(['success', 'warning', 'error', 'info'].map((role) => [role, palette.roles[role as keyof typeof palette.roles].base]));
  const overrides = {
    topLevel: config.overrides,
    themeOverrides: config.extensions?.themeOverrides ?? {},
  };
  const frontendTokens = scenario.previewTokens;
  const probeKeys = ['color.primary.600', 'color.primary.700', 'color.semantic.success', 'color.semantic.warning'] as const;
  const overrideOutcomes = Object.fromEntries(probeKeys.map((key) => {
    const role = key.includes('semantic') ? key.split('.').at(-1)! : key.split('.')[1]!;
    const shade = key.includes('semantic') ? 'base' : key.split('.')[2]!;
    return [key, {
      configuredGlobal: config.overrides[`${role}.${shade}`],
      configuredLight: (overrides.themeOverrides as Record<string, Record<string, string>>).light?.[`${role}.${shade}`],
      configuredDark: (overrides.themeOverrides as Record<string, Record<string, string>>).dark?.[`${role}.${shade}`],
      frontendLight: frontendTokens.light[key],
      frontendDark: frontendTokens.dark[key],
      backendLight: light.roles[role as keyof typeof light.roles][shade as keyof typeof light.roles.primary],
      backendDark: dark.roles[role as keyof typeof dark.roles][shade as keyof typeof dark.roles.primary],
    }];
  }));
  return {
    normalizedConfiguration: {
      frontend: scenario.normalizedConfig ?? scenario.config,
      backend: config,
      equivalent: JSON.stringify(scenario.normalizedConfig ?? scenario.config) === JSON.stringify(config),
    },
    derivedRoleBases: {
      sharedV1: scenario.sharedV1DerivedBases ?? {},
      backendLegacy: Object.fromEntries(['primary', 'secondary', 'accent', 'neutral'].map((role) => [role, light.roles[role as keyof typeof light.roles].base])),
    },
    generatedLightRoleScales: {
      sharedV1: scenario.previewTokens.light,
      backendLegacy: scale(light),
    },
    darkThemeTransform: {
      frontendBuilderPreview: scenario.previewTokens.dark,
      backendLegacyMirror: scale(dark),
    },
    semanticColors: {
      sharedV1Light: Object.fromEntries(Object.entries(scenario.previewTokens.light).filter(([path]) => path.includes('.semantic.'))),
      sharedV1Dark: Object.fromEntries(Object.entries(scenario.previewTokens.dark).filter(([path]) => path.includes('.semantic.'))),
      backendLegacyLight: semantic(light),
      backendLegacyDark: semantic(dark),
    },
    appliedOverrides: overrides,
    overrideOutcomes,
    compatibilityBoundary: 'Shared V1 preview and backend legacy V1 generation intentionally remain distinct; backend legacy output is preserved for saved palettes and exports.',
  };
}

describe('frontend preview artifact to backend export', () => {
  it('compares actual Builder token maps against persisted backend export maps', async () => {
    const artifact = JSON.parse(readFileSync(artifactPath, 'utf8')) as { schemaVersion: number; scenarios: Scenario[] };
    expect(artifact.schemaVersion).toBe(1);
    const scenarios = process.env.DESIGNERS_ROOM_PARITY_ENGINE_VERSION
      ? artifact.scenarios.filter((scenario) => scenario.engineVersion === Number(process.env.DESIGNERS_ROOM_PARITY_ENGINE_VERSION))
      : artifact.scenarios;
    expect(scenarios.length).toBeGreaterThan(0);
    const mismatches: Mismatch[] = [];
    const intermediates: Record<string, ReturnType<typeof v1IntermediateDiagnostics>> = {};
    for (const scenario of scenarios) {
      if (scenario.engineVersion === 1) {
        // Shared V1 preview and backend legacy V1 are intentionally distinct.
        // The backend's frozen legacy outputs and export hashes are checked in
        // v1-compatibility-golden.spec.ts; only V2 is a cross-runtime parity contract.
        intermediates[scenario.id] = v1IntermediateDiagnostics(scenario);
        continue;
      }
      let stored: DesignSystemRecord | null = null;
      const repository = {
        slugExists: async () => false,
        create: async (data: { name: string; userId: string; config: never; visibility: 'PRIVATE'; slug: string }) => {
          stored = { id: 'artifact', userId: data.userId, name: data.name, config: data.config, visibility: data.visibility, slug: data.slug, forkedFromId: null, createdAt: new Date(), updatedAt: new Date(), revision: 1, lastEditedBy: 'web' };
          return stored;
        },
        findOwned: async () => stored,
      };
      const systems = new DesignSystemsService(repository as unknown as DesignSystemsRepository,
        { log: () => undefined } as unknown as AuditService,
        { del: async () => undefined } as unknown as SharedCacheService,
        {} as SocialRepository);
      const persistedConfig = scenario.savedConfig ?? scenario.config;
      await systems.create('parity-user', { name: scenario.id, config: persistedConfig as never }, {});
      const saved = await systems.getOwned('artifact', 'parity-user');
      const exports = new ExportsService({ findOwned: async () => saved, countExportsSince: async () => 0, recordExport: async () => undefined } as unknown as DesignSystemsRepository,
        { log: () => undefined } as unknown as AuditService,
        { get: () => 50 } as never);
      const request = { ip: '127.0.0.1', get: () => 'test' } as never;
      const formats = [
        ['css', 'css'], ['tailwind-v3', 'tailwind-v3'], ['tailwind-v4', 'tailwind-v4'],
        ['design-tokens', 'design-tokens'], ['figma', 'figma'],
      ] as const;
      const mcp = new McpController(systems, { get: () => 50 } as never);
      const callTool = (mcp as unknown as { callTool: (userId: string, scopes: string[], name: string, args: Record<string, unknown>, context: never) => Promise<unknown> }).callTool.bind(mcp);
      const tokenMaps = Object.fromEntries(await Promise.all((['light', 'dark'] as const).map(async (theme) => {
        const result = await callTool('parity-user', ['read'], 'get_color_tokens', { id: 'artifact', theme }, {} as never) as {
          roles: Record<string, { base: string } & Record<string, string>>;
          semantic?: Record<string, string>;
          tokens?: Record<string, string>;
        };
        const tokens = Object.fromEntries([
          ...Object.entries(result.roles).flatMap(([role, scale]) => [
            [`${role}.base`, scale.base] as [string, string],
            ...Object.entries(scale).filter(([key]) => /^\d+$/.test(key)).map(([shade, value]) => [`${role}.${shade}`, value] as [string, string]),
          ]),
          ...Object.entries(result.semantic ?? {}).map(([name, value]) => [`semantic.${name}`, value] as [string, string]),
          ...Object.entries(result.tokens ?? {}).map(([name, value]) => [name, value] as [string, string]),
        ]);
        return [theme, tokens];
      })));
      for (const theme of ['light', 'dark'] as const) mismatches.push(...frontendParityIssues(scenario, theme, scenario.previewTokens[theme], tokenMaps[theme]!, 'MCP'));
      for (const theme of ['light', 'dark'] as const) {
        const frontend = scenario.previewTokens[theme];
        for (const [format, parser] of formats) {
          const response = await exports.export('artifact', 'parity-user', format, request);
          const output = response.body.toString();
          const backend = parser === 'css' || parser === 'tailwind-v4'
            ? cssExportMap(output, parser, theme, scenario.engineVersion)
            : parser === 'tailwind-v3'
              ? tailwindV3Map(output, theme, scenario.engineVersion)
              : jsonExportMap(output, parser, theme, scenario.engineVersion);
          mismatches.push(...frontendParityIssues(scenario, theme, frontend, backend, format));
        }
      }
    }
    if (mismatches.length) {
      mkdirSync(dirname(mismatchReportPath), { recursive: true });
      writeFileSync(mismatchReportPath, `${JSON.stringify({
        total: mismatches.length,
        groupedCounts: mismatchSummary(mismatches),
        intermediates,
        mismatches,
      }, null, 2)}\n`);
    } else {
      mkdirSync(dirname(mismatchReportPath), { recursive: true });
      writeFileSync(mismatchReportPath, `${JSON.stringify({
        total: 0,
        groupedCounts: {},
        intermediates,
        mismatches: [],
      }, null, 2)}\n`);
    }
    expect(mismatches.length, `${mismatches.length} mismatches; grouped report: ${JSON.stringify(mismatchSummary(mismatches))}; details: ${mismatchReportPath}\n${JSON.stringify(mismatches.slice(0, 5))}`).toBe(0);
  }, 30_000);
});
