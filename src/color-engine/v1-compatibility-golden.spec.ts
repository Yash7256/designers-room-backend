import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { generateDarkPaletteShared, generatePaletteShared, parseConfigShared } from './engine-bridge.js';
import { exportDesignSystem } from './exporters.js';
import { SHADE_STEPS, type DesignSystemConfigV1 } from './types.js';

const fixturePath = resolve(import.meta.dirname, './fixtures/v1-compatibility.golden.json');
const formats = ['css-variables', 'tailwind-v4', 'tailwind-v3', 'design-tokens', 'figma', 'png', 'pdf'] as const;
const configs: Array<{ id: string; config: DesignSystemConfigV1 }> = [
  {
    id: 'omitted-version-defaults-to-v1',
    config: { schemaVersion: 1, baseColors: { primary: '#f97316', secondary: null, accent: null }, harmonyMode: 'analogous', overrides: {}, locks: [], themeModes: { light: true, dark: true }, neutralTint: 'warm' },
  },
  {
    id: 'explicit-v1-complementary-dark-disabled',
    config: { schemaVersion: 1, engineVersion: 1, baseColors: { primary: '#336699', secondary: '#7b2cbf', accent: null }, harmonyMode: 'complementary', overrides: {}, locks: ['primary'], themeModes: { light: true, dark: false }, neutralTint: 'cool' },
  },
  {
    id: 'v1-manual-shade-and-semantic-overrides',
    config: { schemaVersion: 1, extensions: { colorEngineVersion: 1 }, baseColors: { primary: '#d946ef', secondary: null, accent: '#16a34a' }, harmonyMode: 'triadic', overrides: { 'primary.500': '#c026d3', 'secondary.700': '#7e22ce', 'success.base': '#15803d', 'error.base': '#b91c1c' }, locks: ['primary', 'accent'], themeModes: { light: true, dark: true }, neutralTint: 'neutral' },
  },
];

type Snapshot = { config: DesignSystemConfigV1; tokens: Record<'light' | 'dark', Record<string, string>>; exportSha256: Record<string, string> };
type Fixture = { schemaVersion: number; contract: string; cases: Record<string, Snapshot> };

function canonical(palette: ReturnType<typeof generatePaletteShared>): Record<string, string> {
  const tokens: Record<string, string> = {};
  for (const role of ['primary', 'secondary', 'accent', 'neutral'] as const) {
    const scale = palette.roles[role];
    tokens[`roles.${role}.base`] = scale.base;
    for (const shade of SHADE_STEPS) tokens[`roles.${role}.${shade}`] = scale[shade];
  }
  for (const role of ['success', 'warning', 'error', 'info'] as const) tokens[`semantic.${role}`] = palette.roles[role].base;
  tokens['tokens.background'] = palette.roles.background.base;
  tokens['tokens.surface'] = palette.roles.surface.base;
  return tokens;
}

function snapshot(config: DesignSystemConfigV1): Snapshot {
  const parsed = parseConfigShared(config);
  const light = generatePaletteShared(parsed);
  const dark = generateDarkPaletteShared(light, parsed);
  const exportSha256 = Object.fromEntries(formats.map((format) => {
    const body = exportDesignSystem(parsed, light, format).body;
    return [format, createHash('sha256').update(body).digest('hex')];
  }));
  return { config, tokens: { light: canonical(light), dark: canonical(dark) }, exportSha256 };
}

describe('backend V1 compatibility contract', () => {
  it('matches frozen historical palette and export snapshots', () => {
    const expected = Object.fromEntries(configs.map(({ id, config }) => [id, snapshot(config)]));
    if (process.env.UPDATE_V1_COMPATIBILITY_GOLDEN === '1') {
      mkdirSync(dirname(fixturePath), { recursive: true });
      writeFileSync(fixturePath, `${JSON.stringify({ schemaVersion: 1, contract: 'Backend V1 legacy generation; intentionally separate from shared-engine V1 parity.', cases: expected }, null, 2)}\n`);
    }
    const fixture = JSON.parse(readFileSync(fixturePath, 'utf8')) as Fixture;
    expect(fixture.schemaVersion).toBe(1);
    expect(fixture.contract).toContain('intentionally separate');
    expect(Object.keys(fixture.cases)).toHaveLength(configs.length);
    expect(expected).toEqual(fixture.cases);
  });
});
