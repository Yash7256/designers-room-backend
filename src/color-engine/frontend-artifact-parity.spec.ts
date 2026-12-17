import { describe, expect, it } from 'vitest';
import sharedGolden from '@dr/color-engine/fixtures/production-assurance.golden.json' with { type: 'json' };
import { ExportsService } from '../exports/exports.service.js';
import { DesignSystemsService } from '../design-systems/design-systems.service.js';
import type { DesignSystemsRepository } from '../design-systems/design-systems.repository.js';
import type { DesignSystemRecord } from '../design-systems/dto/design-system.dto.js';
import type { AuditService } from '../auth/audit.service.js';
import type { SharedCacheService } from '../common/cache/shared-cache.service.js';
import type { SocialRepository } from '../social/social.repository.js';
import { McpController } from '../mcp/mcp.controller.js';
type Scenario = { id: string; config: Record<string, unknown>; engineVersion: number; harmonyMode: string; seed: number; savedConfig?: Record<string, unknown>; previewTokens: Record<'light' | 'dark', Record<string, string>> };
type Mismatch = { scenario: string; harmonyMode: string; engineVersion: number; theme: 'light' | 'dark'; role: string; shade: string; semanticToken?: string; exportFormat: string; tokenPath: string; frontendValue: string; backendValue: string };

function cssMap(source: string, selector: string): Record<string, string> {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const block = source.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`));
  if (!block) throw new Error(`Missing export theme ${selector}`);
  const declarations = [...block[1]!.matchAll(/--color-([\w-]+):\s*([^;]+);/gi)];
  const malformed = declarations.find((match) => !/^#[\da-f]{6}$/i.test(match[2]!.trim()));
  if (malformed) throw new Error(`Malformed CSS color token --color-${malformed[1]} in ${selector}: ${malformed[2]!.trim()}`);
  const entries = declarations.map((m) => [m[1]!, m[2]!.trim().toLowerCase()]);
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
        if (typeof value !== 'string') throw new Error(`Malformed DTCG token ${role}.${shade} in ${theme}`);
        entries.push([`${role}.${shade}`, value]);
      }
    }
    for (const [name, raw] of Object.entries(roleData.semantic ?? {})) {
      const colorValue = (raw as { $value?: unknown }).$value;
      const value = typeof colorValue === 'string' ? colorValue : colorValue && typeof colorValue === 'object' && 'hex' in colorValue && typeof colorValue.hex === 'string' ? colorValue.hex : undefined;
      if (typeof value !== 'string') throw new Error(`Malformed DTCG semantic token semantic.${name} in ${theme}`);
      entries.push([`semantic.${name}`, value]);
    }
    for (const name of ['background', 'surface']) {
      const colorValue = (roleData[name] as { $value?: unknown } | undefined)?.$value;
      const value = typeof colorValue === 'string' ? colorValue : colorValue && typeof colorValue === 'object' && 'hex' in colorValue && typeof colorValue.hex === 'string' ? colorValue.hex : undefined;
      if (typeof value !== 'string') throw new Error(`Malformed DTCG token ${name} in ${theme}`);
      entries.push([name, value]);
    }
    return uniqueMap(entries, `${format} ${theme}`);
  }
  for (const [role, values] of Object.entries(roleData as Record<string, Record<string, any>>)) {
    if (format === 'figma') {
      const path = role.split('/');
      const value = (values as unknown as { value?: unknown }).value;
      if (path.length > 1) {
        if (typeof value !== 'string') throw new Error(`Malformed Figma token ${role} in ${theme}`);
        entries.push([path.join('.'), value]);
      } else if (engineVersion === 2 && (role === 'background' || role === 'surface')) {
        if (typeof value !== 'string') throw new Error(`Malformed Figma token ${role} in ${theme}`);
        entries.push([role, value]);
      }
      continue;
    }
    for (const [shade, raw] of Object.entries(values)) {
      const value = format === 'design-tokens' ? (raw as { $value?: unknown }).$value : (raw as { value?: unknown }).value;
      if (typeof value !== 'string') throw new Error(`Malformed ${format} token ${role}.${shade} in ${theme}`);
      entries.push([`${role}.${shade}`, value]);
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
    const baseDecl = roleBody.match(/DEFAULT:\s*'([^']+)'/i)?.[1];
    if (baseDecl !== undefined) {
      if (!/^#[\da-f]{6}$/i.test(baseDecl)) throw new Error(`Malformed Tailwind v3 token ${role}.base in ${theme}`);
      entries.push([`${role}.base`, baseDecl]);
    }
    for (const match of roleBody.matchAll(/'(\d+)':\s*'([^']+)'/gi)) {
      if (!/^#[\da-f]{6}$/i.test(match[2]!)) throw new Error(`Malformed Tailwind v3 token ${role}.${match[1]} in ${theme}`);
      entries.push([`${role}.${match[1]}`, match[2]!]);
    }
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

function previewMap(tokens: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(tokens).map(([path, value]) => {
    if (path.startsWith('roles.')) return [`color.${path.slice('roles.'.length)}`, value];
    if (path.startsWith('semantic.')) return [`color.${path}`, value];
    if (path === 'tokens.background' || path === 'tokens.surface') return [`color.${path.slice('tokens.'.length)}`, value];
    return [path, value];
  }));
}

describe('engine golden V2 preview, persistence, MCP, and semantic export parity', () => {
  it('compares every shared-fixture V2 canonical map against persisted backend token and export maps', async () => {
    const scenarios: Scenario[] = sharedGolden.cases
      .filter((item) => {
        const config = item.materializedConfig ?? item.config;
        const version = config.engineVersion ?? config.extensions?.['colorEngineVersion'] ?? 1;
        return version === 2 && (item.seed === 0 || item.materializedConfig !== undefined);
      })
      .map((item) => {
        const config = item.materializedConfig ?? item.config;
        return {
          id: item.id,
          config: config as unknown as Record<string, unknown>,
          savedConfig: config as unknown as Record<string, unknown>,
          engineVersion: 2,
          harmonyMode: String(config.harmonyMode),
          seed: item.seed,
          previewTokens: { light: previewMap(item.expected.light), dark: previewMap(item.expected.dark) },
        };
      });
    expect(scenarios.length).toBeGreaterThan(0);
    const mismatches: Mismatch[] = [];
    for (const scenario of scenarios) {
      let stored: DesignSystemRecord | null = null;
      const persistJson = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
      const repository = {
        slugExists: async () => false,
        create: async (data: { name: string; userId: string; config: never; visibility: 'PRIVATE'; slug: string }) => {
          stored = persistJson({ id: 'artifact', userId: data.userId, name: data.name, config: data.config, visibility: data.visibility, slug: data.slug, forkedFromId: null, createdAt: new Date(), updatedAt: new Date(), revision: 1, lastEditedBy: 'web' });
          return persistJson(stored);
        },
        findOwned: async () => stored ? persistJson(stored) : null,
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
    expect(mismatches.length, `${mismatches.length} mismatches; grouped report: ${JSON.stringify(mismatchSummary(mismatches))}\n${JSON.stringify(mismatches.slice(0, 12), null, 2)}`).toBe(0);
  }, 30_000);
});
