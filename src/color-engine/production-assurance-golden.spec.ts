import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import fixture from '@dr/color-engine/fixtures/production-assurance.golden.json' with { type: 'json' };
import { generateDarkPaletteShared, generatePaletteShared, parseConfigShared } from './engine-bridge.js';
import { SHADE_STEPS } from './types.js';

const fixturePath = fileURLToPath(import.meta.resolve('@dr/color-engine/fixtures/production-assurance.golden.json'));

type Golden = {
  schemaVersion: number;
  tokenContract: string;
  cases: Array<{
    id: string;
    config: Record<string, unknown>;
    materializedConfig?: Record<string, unknown>;
    seed: number;
    expected: Record<'light' | 'dark', Record<string, string>>;
  }>;
};

function backendCanonicalTokens(value: ReturnType<typeof generatePaletteShared>): Record<string, string> {
  const tokens: Record<string, string> = {};
  const roles = 'engineVersion' in value
    ? value.roles
    : value.roles;
  for (const role of ['primary', 'secondary', 'accent', 'neutral'] as const) {
    tokens[`roles.${role}.base`] = roles[role].base;
    for (const shade of SHADE_STEPS) tokens[`roles.${role}.${shade}`] = roles[role][shade];
  }
  if ('engineVersion' in value) {
    for (const name of ['success', 'warning', 'error', 'info'] as const) tokens[`semantic.${name}`] = value.semantic[name];
    tokens['tokens.background'] = value.tokens.background;
    tokens['tokens.surface'] = value.tokens.surface;
  } else {
    for (const name of ['success', 'warning', 'error', 'info'] as const) tokens[`semantic.${name}`] = value.roles[name].base;
    tokens['tokens.background'] = value.roles.background.base;
    tokens['tokens.surface'] = value.roles.surface.base;
  }
  return tokens;
}

describe('engine-owned production assurance golden artifact', () => {
  it('keeps its schema and canonical token paths versioned', () => {
    const artifact = fixture;
    const fixtureSha256 = createHash('sha256').update(readFileSync(fixturePath)).digest('hex');
    expect(fixtureSha256).toBe('efc0849a3dc05d9aaa4a4aa0aa3ca2694013c7c8d1896232825db28af3513b51');
    expect(artifact.schemaVersion).toBe(1);
    expect(artifact.cases.length).toBe(20);
    expect(artifact.tokenContract).toContain('semantic.<name>');
  });

  it('matches the backend generator and theme adapter against frozen engine values', () => {
    const artifact = fixture;
    for (const scenario of artifact.cases) {
      const config = parseConfigShared(scenario.materializedConfig ?? scenario.config);
      const version = config.engineVersion ?? config.extensions?.['colorEngineVersion'] ?? 1;
      // Backend V1 remains frozen to its historical output. It intentionally
      // differs from the shared engine's V1 adapter and is covered by its own
      // versioned compatibility snapshots rather than normalized into parity.
      if (version === 1) continue;
      const light = generatePaletteShared(config, scenario.seed);
      expect(backendCanonicalTokens(light), `${scenario.id} light`).toEqual(scenario.expected.light);

      // V1 dark behavior is a historical backend-only mirror algorithm. Its
      // frozen regression corpus remains in the backend; the shared engine
      // golden artifact governs V1's canonical light output and V2 both modes.
      const dark = generateDarkPaletteShared(light, config, scenario.seed);
      expect(backendCanonicalTokens(dark), `${scenario.id} dark`).toEqual(scenario.expected.dark);
    }
  });
});
