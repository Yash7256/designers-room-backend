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

const artifactPath = process.env.DESIGNERS_ROOM_PARITY_ARTIFACT ?? resolve(process.cwd(), '../designer-room-frontend/.test-output/designers-room-preview-parity.json');
const mismatchReportPath = process.env.DESIGNERS_ROOM_PARITY_REPORT ?? resolve(process.cwd(), '.test-output/frontend-preview-parity-mismatches.json');
type Scenario = { id: string; config: Record<string, unknown>; engineVersion: number; harmonyMode: string; seed: number; savedConfig?: Record<string, unknown>; previewTokens: Record<'light' | 'dark', Record<string, string>> };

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

function frontendExportPath(path: string): string {
  const [, role, key, shade] = path.split('.');
  if (role === 'semantic') return `${key}.base`;
  return `${role}.${key === 'base' ? 'base' : shade ?? key}`;
}

function jsonExportMap(source: string, format: 'design-tokens' | 'figma', theme: 'light' | 'dark') {
  assertNoDuplicateJsonKeys(source, `${format} ${theme}`);
  const parsed = JSON.parse(source) as Record<string, any>;
  const roleData = format === 'design-tokens' ? parsed.color?.[theme] : parsed.variables?.[theme];
  if (!roleData) throw new Error(`Missing ${format} ${theme} theme`);
  const entries: Array<[string, string]> = [];
  for (const [role, values] of Object.entries(roleData as Record<string, Record<string, any>>)) {
    if (format === 'figma') {
      const [figmaRole, shade] = role.split('/');
      const value = (values as unknown as { value?: unknown }).value;
      if (figmaRole && shade && typeof value === 'string') entries.push([`${figmaRole}.${shade}`, value]);
      continue;
    }
    for (const [shade, raw] of Object.entries(values)) {
      const value = format === 'design-tokens' ? (raw as { $value?: unknown }).$value : (raw as { value?: unknown }).value;
      if (typeof value === 'string') entries.push([`${role}.${shade}`, value]);
    }
  }
  return uniqueMap(entries, `${format} ${theme}`);
}

function tailwindV3Map(source: string, theme: 'light' | 'dark') {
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
    if (!['primary', 'secondary', 'accent', 'neutral', 'success', 'warning', 'error', 'info'].includes(role)) continue;
    const roleBody = match[2]!;
    const base = roleBody.match(/DEFAULT:\s*'(#[\da-f]{6})'/i)?.[1];
    if (base) entries.push([`${role}.base`, base]);
    for (const match of roleBody.matchAll(/'(\d+)':\s*'(#[\da-f]{6})'/gi)) entries.push([`${role}.${match[1]}`, match[2]!]);
  }
  return uniqueMap(entries, `tailwind-v3 ${theme}`);
}

function cssExportMap(source: string, format: 'css' | 'tailwind-v4', theme: 'light' | 'dark') {
  const selector = format === 'css' ? (theme === 'light' ? ':root' : '.dark') : (theme === 'light' ? '@theme' : '.dark');
  const raw = cssMap(source, selector);
  return uniqueMap(Object.entries(raw).map(([key, value]) => {
    const dot = key.lastIndexOf('-');
    return [`${key.slice(0, dot)}.${key.slice(dot + 1)}`, value];
  }), `${format} ${theme}`);
}

function frontendParityIssues(scenario: Scenario, theme: 'light' | 'dark', frontend: Record<string, string>, backend: Record<string, string>, label: string) {
  const expectedEntries = Object.entries(frontend).map(([path, value]) => [frontendExportPath(path), value.toLowerCase()] as [string, string]);
  const expected = uniqueMap(expectedEntries, `${scenario.id} ${theme} frontend`);
  const scaleRoles = ['primary', 'secondary', 'accent', 'neutral'];
  const semanticRoles = ['success', 'warning', 'error', 'info'];
  const actual = Object.fromEntries(Object.entries(backend).filter(([path]) =>
    scaleRoles.some((role) => path.startsWith(`${role}.`)) || semanticRoles.some((role) => path === `${role}.base`),
  ));
  const issues: string[] = [];
  for (const [path, value] of Object.entries(expected)) {
    if (actual[path] !== value) issues.push(`${scenario.id} ${theme} ${label} ${path}: frontend=${value}, backend=${actual[path] ?? '<missing>'}`);
  }
  for (const path of Object.keys(actual)) {
    if (!(path in expected)) issues.push(`${scenario.id} ${theme} ${label} ${path}: frontend=<missing>, backend=${actual[path]}`);
  }
  return issues;
}

describe('frontend preview artifact to backend export', () => {
  it('compares actual Builder token maps against persisted backend export maps', async () => {
    const artifact = JSON.parse(readFileSync(artifactPath, 'utf8')) as { schemaVersion: number; scenarios: Scenario[] };
    expect(artifact.schemaVersion).toBe(1);
    const scenarios = process.env.DESIGNERS_ROOM_PARITY_ENGINE_VERSION
      ? artifact.scenarios.filter((scenario) => scenario.engineVersion === Number(process.env.DESIGNERS_ROOM_PARITY_ENGINE_VERSION))
      : artifact.scenarios;
    expect(scenarios.length).toBeGreaterThan(0);
    const mismatches: string[] = [];
    for (const scenario of scenarios) {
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
        const result = await callTool('parity-user', ['read'], 'get_color_tokens', { id: 'artifact', theme }, {} as never) as { roles: Record<string, { base: string } & Record<string, string>> };
        const tokens = Object.fromEntries(Object.entries(result.roles).flatMap(([role, scale]) => [
          [`${role}.base`, scale.base],
          ...Object.entries(scale).filter(([key]) => /^\d+$/.test(key)).map(([shade, value]) => [`${role}.${shade}`, value]),
        ]));
        return [theme, tokens];
      })));
      for (const theme of ['light', 'dark'] as const) mismatches.push(...frontendParityIssues(scenario, theme, scenario.previewTokens[theme], tokenMaps[theme]!, 'MCP'));
      for (const theme of ['light', 'dark'] as const) {
        const frontend = scenario.previewTokens[theme];
        for (const [format, parser] of formats) {
          const response = await exports.export('artifact', 'parity-user', format, request);
          const output = response.body.toString();
          const backend = parser === 'css' || parser === 'tailwind-v4'
            ? cssExportMap(output, parser, theme)
            : parser === 'tailwind-v3'
              ? tailwindV3Map(output, theme)
              : jsonExportMap(output, parser, theme);
          mismatches.push(...frontendParityIssues(scenario, theme, frontend, backend, format));
        }
      }
    }
    if (mismatches.length) {
      mkdirSync(dirname(mismatchReportPath), { recursive: true });
      writeFileSync(mismatchReportPath, `${JSON.stringify(mismatches, null, 2)}\n`);
    }
    expect(mismatches.length, `${mismatches.length} mismatches; full details: ${mismatchReportPath}\n${mismatches.slice(0, 12).join('\n')}`).toBe(0);
  });
});
