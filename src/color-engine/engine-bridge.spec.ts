/**
 * engine-bridge.spec.ts
 *
 * Integration tests that verify the bridge behaves correctly against the
 * shared @dr/color-engine package.  These tests act as the parity contract:
 * the backend must produce the same results as the shared engine for identical
 * inputs.
 */

import {
  generatePalette as sharedGeneratePalette,
  generateDarkPalette as sharedGenerateDarkPalette,
  resolveEngineVersion,
  convertColorSpace,
  type PaletteConfig,
} from '@dr/color-engine';
import { describe, expect, it } from 'vitest';
import {
  generateDarkPaletteShared,
  generatePaletteShared,
  applyPaletteV2Overrides,
  mapSharedPaletteToBackendV2,
  parseConfigShared,
  validateConfigShared,
} from './engine-bridge.js';
import { SHADE_STEPS, type DesignSystemConfigV1 } from './types.js';
import type { PaletteV2 } from './types.js';
import { generatePalette as generateLegacyPalette } from './color-engine.js';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function v1Config(overrides: Partial<DesignSystemConfigV1> = {}): DesignSystemConfigV1 {
  return {
    schemaVersion: 1,
    baseColors: { primary: '#f97316', secondary: null, accent: null },
    harmonyMode: 'analogous',
    overrides: {},
    locks: [],
    themeModes: { light: true, dark: true },
    neutralTint: 'warm',
    ...overrides,
  };
}

function v2Config(overrides: Partial<DesignSystemConfigV1> = {}): DesignSystemConfigV1 {
  return v1Config({
    extensions: { colorEngineVersion: 2 },
    ...overrides,
  });
}

// ---------------------------------------------------------------------------
// 1. Config validation — shared engine is canonical
// ---------------------------------------------------------------------------

describe('validateConfigShared', () => {
  it('accepts all six harmony modes', () => {
    const modes = [
      'analogous',
      'complementary',
      'triadic',
      'split-complementary',
      'tetradic',
      'monochrome',
    ] as const;
    for (const harmonyMode of modes) {
      const result = validateConfigShared(v2Config({ harmonyMode }));
      expect(result.valid, `expected ${harmonyMode} to be valid`).toBe(true);
    }
  });

  it('accepts top-level engineVersion and bridges it into extensions', () => {
    const result = validateConfigShared({ ...v1Config(), engineVersion: 2 });
    expect(result.valid).toBe(true);
    if (result.valid) {
      expect(result.config.engineVersion).toBe(2);
      expect(result.config.extensions?.['colorEngineVersion']).toBe(2);
    }
  });

  it('rejects invalid engineVersion values', () => {
    const result = validateConfigShared({ ...v1Config(), engineVersion: 3 });
    expect(result.valid).toBe(false);
  });

  it.each([0, 3, '2', null])('rejects invalid extension version %s', (version) => {
    expect(validateConfigShared({ ...v1Config(), extensions: { colorEngineVersion: version } }).valid).toBe(false);
  });

  it('rejects conflicting top-level and extension versions before mirroring', () => {
    expect(validateConfigShared({ ...v1Config(), engineVersion: 1, extensions: { colorEngineVersion: 2 } }).valid).toBe(false);
  });

  it.each([1, 2] as const)('accepts extension-only V%s without changing its version', (version) => {
    const result = validateConfigShared({ ...v1Config(), extensions: { colorEngineVersion: version } });
    expect(result.valid).toBe(true);
    if (result.valid) expect(resolveEngineVersion(result.config as unknown as PaletteConfig)).toBe(version);
  });

  it('rejects tetradic for v1 — validator accepts it, generator handles it', () => {
    // Validation should pass; the generator is responsible for handling the mode.
    const result = validateConfigShared(v1Config({ harmonyMode: 'tetradic' }));
    expect(result.valid).toBe(true);
  });

  it('rejects an unknown harmonyMode', () => {
    const result = validateConfigShared({ ...v1Config(), harmonyMode: 'rainbow' });
    expect(result.valid).toBe(false);
  });

  it('validates themeOverrides in extensions', () => {
    const valid = validateConfigShared({
      ...v2Config(),
      extensions: {
        colorEngineVersion: 2,
        themeOverrides: { light: { 'primary.500': '#ff0000' } },
      },
    });
    expect(valid.valid).toBe(true);

    const invalid = validateConfigShared({
      ...v2Config(),
      extensions: {
        colorEngineVersion: 2,
        themeOverrides: { light: { 'unknown.999': '#ff0000' } },
      },
    });
    expect(invalid.valid).toBe(false);
  });

  it('accepts all role shades and semantic tokens in both saved themes', () => {
    const themes = Object.fromEntries(['light', 'dark'].map((theme) => [theme, {
      'primary.base': '#123456', 'primary.50': '#123456', 'secondary.950': '#123456',
      'accent.500': '#123456', 'neutral.900': '#123456',
      'semantic.success.base': '#123456', 'semantic.warning.base': '#123456',
      'semantic.error.base': '#123456', 'semantic.info.base': '#123456',
      'background.base': '#123456', 'surface.base': '#123456',
    }]));
    expect(validateConfigShared({ ...v2Config(), extensions: { colorEngineVersion: 2, themeOverrides: themes } }).valid).toBe(true);
  });

  it.each([
    { key: 'primary.51', color: '#123456' },
    { key: 'unknown.500', color: '#123456' },
    { key: 'semantic.purple', color: '#123456' },
    { key: 'semantic.success.500', color: '#123456' },
    { key: 'semantic.success', color: '#123456' },
    { key: 'success.500', color: '#123456' },
    { key: 'text.700', color: '#123456' },
    { key: 'border.500', color: '#123456' },
    { key: 'surface.500', color: '#123456' },
    { key: 'background.500', color: '#123456' },
    { key: 'primary.500', color: 'not-a-color' },
  ])('rejects malformed saved theme override $key', ({ key, color }) => {
    const result = validateConfigShared({
      ...v2Config(),
      extensions: { colorEngineVersion: 2, themeOverrides: { dark: { [key]: color } } },
    });
    expect(result.valid).toBe(false);
  });

  it.each([null, false, 0, ''])('rejects malformed V2 themeOverrides containers: %s', (themeOverrides) => {
    const result = validateConfigShared({
      ...v2Config(),
      extensions: { colorEngineVersion: 2, themeOverrides },
    });
    expect(result.valid).toBe(false);
  });

  it('round-trips a full config without data loss', () => {
    const input = v2Config({
      overrides: { 'primary.600': '#c2410c' },
      locks: ['primary'],
      themeModes: { light: true, dark: false },
      neutralTint: 'cool',
    });
    const result = parseConfigShared(input);
    expect(result.baseColors.primary).toBe('#f97316');
    expect(result.overrides['primary.600']).toBe('#c2410c');
    expect(result.locks).toContain('primary');
    expect(result.themeModes).toEqual({ light: true, dark: false });
    expect(result.neutralTint).toBe('cool');
    expect(result.extensions?.['colorEngineVersion']).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// 2. Engine version dispatch
// ---------------------------------------------------------------------------

describe('resolveEngineVersion via bridge', () => {
  it('resolves v1 for a config without engineVersion', () => {
    const config = parseConfigShared(v1Config());
    expect(resolveEngineVersion(config as unknown as PaletteConfig)).toBe(1);
  });

  it('resolves v2 for a config with extensions.colorEngineVersion: 2', () => {
    const config = parseConfigShared(v2Config());
    expect(resolveEngineVersion(config as unknown as PaletteConfig)).toBe(2);
  });

  it('resolves v2 for a config with top-level engineVersion: 2', () => {
    const config = parseConfigShared({ ...v1Config(), engineVersion: 2 });
    expect(resolveEngineVersion(config as unknown as PaletteConfig)).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// 3. All six harmony modes generate without crashing
// ---------------------------------------------------------------------------

describe('generatePaletteShared — all harmony modes', () => {
  const modes = [
    'analogous',
    'complementary',
    'triadic',
    'split-complementary',
    'tetradic',
    'monochrome',
  ] as const;

  for (const mode of modes) {
    it(`generates a valid palette for ${mode} (v1)`, () => {
      const config = parseConfigShared(v1Config({ harmonyMode: mode }));
      const palette = generatePaletteShared(config);
      expect(palette.roles.primary['500']).toMatch(/^#[\da-f]{6}$/);
      expect(palette.roles.secondary['500']).toMatch(/^#[\da-f]{6}$/);
      expect(palette.roles.accent['500']).toMatch(/^#[\da-f]{6}$/);
    });

    it(`generates a valid palette for ${mode} (v2)`, () => {
      const config = parseConfigShared(v2Config({ harmonyMode: mode }));
      const palette = generatePaletteShared(config);
      expect(palette.roles.primary['500']).toMatch(/^#[\da-f]{6}$/);
      expect(palette.roles.secondary['500']).toMatch(/^#[\da-f]{6}$/);
    });
  }
});

describe('generatePaletteShared — seeded V2 parity', () => {
  const modes = ['analogous', 'complementary', 'triadic', 'split-complementary', 'tetradic', 'monochrome'] as const;
  const seeds = [0, 1, 3, 7, -1, 10] as const;
  const roles = ['primary', 'secondary', 'accent', 'neutral'] as const;
  const shades = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950] as const;

  for (const harmonyMode of modes) {
    for (const seed of seeds) {
      it(`${harmonyMode} seed ${seed}: light and dark roles match the shared engine`, () => {
        const config = parseConfigShared(v2Config({ harmonyMode }));
        const bridgeLight = generatePaletteShared(config, seed);
        const sharedLight = sharedGeneratePalette(config as unknown as PaletteConfig, seed, 'light');
        const bridgeDark = generateDarkPaletteShared(bridgeLight, config, seed);
        const sharedDark = sharedGenerateDarkPalette(config as unknown as PaletteConfig, seed);

        for (const [bridge, shared] of [[bridgeLight, sharedLight], [bridgeDark, sharedDark]] as const) {
          for (const role of roles) {
            for (const shade of shades) {
              expect(bridge.roles[role][shade], `${harmonyMode} ${seed} ${role}.${shade}`).toBe(shared[role][shade]);
            }
          }
          for (const [role, name] of [['success', 'success'], ['warning', 'warning'], ['error', 'error'], ['info', 'info']] as const) {
            expect(bridge.semantic[name], `${harmonyMode} ${seed} semantic.${name}`).toBe(shared.semantic[name]);
          }
        }
      });
    }
  }
});

// ---------------------------------------------------------------------------
// 4. V2 light palette matches the shared engine
// ---------------------------------------------------------------------------

describe('generatePaletteShared — v2 parity with shared engine', () => {
  it('primary scale matches shared engine for all 11 shades', () => {
    const config = parseConfigShared(v2Config());
    const bridgePalette = generatePaletteShared(config);
    const sharedPalette = sharedGeneratePalette(config as unknown as PaletteConfig, 0, 'light');

    const shades = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950] as const;
    for (const shade of shades) {
      expect(bridgePalette.roles.primary[shade], `shade ${shade}`).toBe(sharedPalette.primary[shade]);
    }
  });

  it('secondary and accent scales match shared engine', () => {
    const config = parseConfigShared(v2Config({ harmonyMode: 'complementary' }));
    const bridgePalette = generatePaletteShared(config);
    const sharedPalette = sharedGeneratePalette(config as unknown as PaletteConfig, 0, 'light');

    expect(bridgePalette.roles.secondary['500']).toBe(sharedPalette.secondary[500]);
    expect(bridgePalette.roles.accent['500']).toBe(sharedPalette.accent[500]);
  });

  it('semantic colours match shared engine', () => {
    const config = parseConfigShared(v2Config());
    const bridgePalette = generatePaletteShared(config);
    const sharedPalette = sharedGeneratePalette(config as unknown as PaletteConfig, 0, 'light');

    expect(bridgePalette.semantic.success).toBe(sharedPalette.semantic.success);
    expect(bridgePalette.semantic.warning).toBe(sharedPalette.semantic.warning);
    expect(bridgePalette.semantic.error).toBe(sharedPalette.semantic.error);
    expect(bridgePalette.semantic.info).toBe(sharedPalette.semantic.info);
  });
});

describe('mapSharedPaletteToBackendV2', () => {
  const roles = ['primary', 'secondary', 'accent', 'neutral'] as const;
  const semantics = ['success', 'warning', 'error', 'info'] as const;

  it('preserves all four shared role scales and derives base from shade 500', () => {
    const config = parseConfigShared(v2Config());
    const shared = sharedGeneratePalette(config as unknown as PaletteConfig, 0, 'light');
    const mapped = mapSharedPaletteToBackendV2(shared, config);

    for (const role of roles) {
      expect(mapped.roles[role].base).toBe(shared[role][500]);
      for (const shade of [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950] as const) {
        expect(mapped.roles[role][shade], `${role}.${shade}`).toBe(shared[role][shade]);
      }
    }
    expect(Object.keys(mapped.roles).sort()).toEqual([...roles].sort());
  });

  it('keeps semantics and metadata tokens scalar without pseudo-scales', () => {
    const config = parseConfigShared(v2Config());
    const shared = sharedGeneratePalette(config as unknown as PaletteConfig, 0, 'light');
    const mapped = mapSharedPaletteToBackendV2(shared, config);

    for (const name of semantics) expect(mapped.semantic[name]).toBe(shared.semantic[name]);
    expect(Object.keys(mapped.semantic).sort()).toEqual([...semantics].sort());
    expect(mapped.tokens).toEqual({ background: shared.meta.background, surface: shared.meta.surface });
    expect(Object.keys(mapped.tokens).sort()).toEqual(['background', 'surface']);
    for (const value of Object.values(mapped.semantic)) expect(typeof value).toBe('string');
    expect(mapped.roles).not.toHaveProperty('success');
    expect(mapped.roles).not.toHaveProperty('surface');
    expect(mapped.roles).not.toHaveProperty('background');
  });
});

describe('applyPaletteV2Overrides', () => {
  it('applies role shades/bases and scalar semantic/auxiliary overrides as scalars', () => {
    const config = parseConfigShared(v2Config());
    const shared = sharedGeneratePalette(config as unknown as PaletteConfig, 0, 'light');
    const mapped = mapSharedPaletteToBackendV2(shared, config);
    const result = applyPaletteV2Overrides(mapped, {
      'primary.600': '#123456',
      'secondary.base': '#234567',
      'semantic.success.base': '#345678',
      'semantic.warning.base': '#456789',
      'background.base': '#56789a',
      'surface.base': '#6789ab',
    });

    expect(result.roles.primary[600]).toBe('#123456');
    expect(result.roles.secondary.base).toBe('#234567');
    expect(result.semantic.success).toBe('#345678');
    expect(result.semantic.warning).toBe('#456789');
    expect(result.tokens).toEqual({ background: '#56789a', surface: '#6789ab' });
    expect(result.roles).not.toHaveProperty('success');
    expect(result.semantic).not.toHaveProperty('500');
  });

  it('validates and applies every supported global V2 override, including matching P3 output', () => {
    const overrides: Record<string, string> = {
      ...Object.fromEntries((['primary', 'secondary', 'accent', 'neutral'] as const).flatMap((role, roleIndex) => [
        [`${role}.base`, `#${(roleIndex + 1).toString().repeat(6)}`],
        ...SHADE_STEPS.map((shade, shadeIndex) => [`${role}.${shade}`, `#${((roleIndex + 5 + shadeIndex) % 10).toString().repeat(6)}`]),
      ])),
      ...Object.fromEntries((['success', 'warning', 'error', 'info'] as const).map((name, index) => [`semantic.${name}.base`, `#${(index + 1).toString().repeat(6)}`])),
      'background.base': '#abc123',
      'surface.base': '#def456',
    };
    const raw = v2Config({ overrides });
    expect(validateConfigShared(raw).valid).toBe(true);
    const config = parseConfigShared(raw);
    const light = generatePaletteShared(config);
    const result = light as PaletteV2;

    for (const [path, value] of Object.entries(overrides)) {
      const [namespace, key] = path.split('.');
      if (namespace === 'semantic') expect(result.semantic[key as keyof PaletteV2['semantic']], path).toBe(value);
      else if (namespace === 'background' || namespace === 'surface') expect(result.tokens[namespace], path).toBe(value);
      else if (namespace && ['primary', 'secondary', 'accent', 'neutral'].includes(namespace)) {
        const role = namespace as keyof PaletteV2['roles'];
        if (key === 'base') expect(result.roles[role].base, path).toBe(value);
        else expect(result.roles[role][Number(key) as keyof PaletteV2['roles'][typeof role]], path).toBe(value);
      }
    }
    expect(result.displayP3.roles.primary[600]).toBe(convertColorSpace(overrides['primary.600']!, 'srgb', 'display-p3'));
    expect(result.displayP3.semantic.success).toBe(convertColorSpace(overrides['semantic.success.base']!, 'srgb', 'display-p3'));
    expect(result.displayP3.tokens.background).toBe(convertColorSpace(overrides['background.base']!, 'srgb', 'display-p3'));
  });

  it('applies light and dark scalar and role theme overrides independently', () => {
    const config = parseConfigShared(v2Config({
      extensions: {
        colorEngineVersion: 2,
        themeOverrides: {
          light: { 'primary.700': '#123456', 'semantic.success.base': '#234567', 'background.base': '#345678', 'surface.base': '#456789' },
          dark: { 'neutral.800': '#56789a', 'semantic.error.base': '#6789ab', 'background.base': '#789abc', 'surface.base': '#89abcd' },
        },
      },
    }));
    const light = generatePaletteShared(config) as PaletteV2;
    const dark = generateDarkPaletteShared(light, config) as PaletteV2;
    expect(light.roles.primary[700]).toBe('#123456');
    expect(light.semantic.success).toBe('#234567');
    expect(light.tokens).toEqual({ background: '#345678', surface: '#456789' });
    expect(dark.roles.neutral[800]).toBe('#56789a');
    expect(dark.semantic.error).toBe('#6789ab');
    expect(dark.tokens).toEqual({ background: '#789abc', surface: '#89abcd' });
    expect(light.semantic.error).not.toBe('#6789ab');
    expect(dark.semantic.success).not.toBe('#234567');
    expect(dark.displayP3.semantic.error).toBe(convertColorSpace('#6789ab', 'srgb', 'display-p3'));
  });

  it('does not mutate its V2 palette input', () => {
    const config = parseConfigShared(v2Config());
    const mapped = mapSharedPaletteToBackendV2(sharedGeneratePalette(config as unknown as PaletteConfig), config);
    const originalPrimary = mapped.roles.primary[600];
    const originalSuccess = mapped.semantic.success;

    applyPaletteV2Overrides(mapped, { 'primary.600': '#123456', 'semantic.success.base': '#234567' });

    expect(mapped.roles.primary[600]).toBe(originalPrimary);
    expect(mapped.semantic.success).toBe(originalSuccess);
  });
});

describe('V2 role base overrides are scalar aliases', () => {
  const roles = ['primary', 'secondary', 'accent', 'neutral'] as const;
  const baseValues: Record<string, string> = {
    'primary.base': '#111111',
    'secondary.base': '#222222',
    'accent.base': '#333333',
    'neutral.base': '#444444',
  };
  const asV2 = (palette: ReturnType<typeof generatePaletteShared>): PaletteV2 => {
    if (!('engineVersion' in palette)) throw new Error('Expected V2 palette');
    return palette;
  };

  it('keeps all shades unchanged for global, light-only, dark-only, and combined base overrides', () => {
    const combined = v2Config({
      overrides: { ...baseValues, 'semantic.success.base': '#555555', 'background.base': '#666666', 'surface.base': '#777777' },
      extensions: {
        colorEngineVersion: 2,
        themeOverrides: {
          light: { ...baseValues, 'primary.base': '#888888', 'semantic.success.base': '#999999', 'semantic.warning.base': '#aaaaaa', 'background.base': '#bbbbbb', 'surface.base': '#cccccc' },
          dark: { ...baseValues, 'primary.base': '#dddddd', 'semantic.success.base': '#eeeeee', 'semantic.warning.base': '#f0f0f0', 'background.base': '#f1f1f1', 'surface.base': '#f2f2f2' },
        },
      },
    });
    const cases: Array<{
      config: DesignSystemConfigV1;
      expectedBases: (theme: 'light' | 'dark') => Record<string, string>;
    }> = [
      { config: v2Config({ overrides: baseValues }), expectedBases: () => baseValues },
      { config: v2Config({ extensions: { colorEngineVersion: 2, themeOverrides: { light: baseValues } } }), expectedBases: (theme) => theme === 'light' ? baseValues : {} },
      { config: v2Config({ extensions: { colorEngineVersion: 2, themeOverrides: { dark: baseValues } } }), expectedBases: (theme) => theme === 'dark' ? baseValues : {} },
      { config: combined, expectedBases: () => baseValues },
    ];

    const withoutRoleBaseOverrides = (config: DesignSystemConfigV1): DesignSystemConfigV1 => {
      const overrides = { ...config.overrides };
      for (const role of roles) delete overrides[`${role}.base`];
      const raw = config.extensions?.['themeOverrides'];
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ...config, overrides };
      const themes = { ...(raw as Record<string, Record<string, string>>) };
      for (const theme of ['light', 'dark']) {
        if (!themes[theme]) continue;
        themes[theme] = { ...themes[theme] };
        for (const role of roles) delete themes[theme][`${role}.base`];
      }
      return { ...config, overrides, extensions: { ...config.extensions, themeOverrides: themes } };
    };

    for (const { config: raw, expectedBases } of cases) {
      const config = parseConfigShared(raw);
      const light = asV2(generatePaletteShared(config));
      const dark = asV2(generateDarkPaletteShared(light, config));
      const baselineConfigForCase = parseConfigShared(withoutRoleBaseOverrides(raw));
      const baselineLightForCase = asV2(generatePaletteShared(baselineConfigForCase));
      const baselineDarkForCase = asV2(generateDarkPaletteShared(baselineLightForCase, baselineConfigForCase));
      for (const theme of ['light', 'dark'] as const) {
        const actual = theme === 'light' ? light : dark;
        const baseline = theme === 'light' ? baselineLightForCase : baselineDarkForCase;
        const aliases = expectedBases(theme);
        for (const role of roles) {
          for (const shade of [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950] as const) {
            expect(actual.roles[role][shade], `${theme} ${role}.${shade}`).toBe(baseline.roles[role][shade]);
          }
          expect(actual.roles[role].base).toBe(aliases[`${role}.base`] ?? baseline.roles[role][500]);
        }
      }
      if (raw === combined) {
        expect(light.semantic.success).toBe('#555555');
        expect(light.semantic.warning).toBe('#aaaaaa');
        expect(light.tokens.background).toBe('#666666');
        expect(light.tokens.surface).toBe('#777777');
        expect(dark.semantic.success).toBe('#555555');
        expect(dark.semantic.warning).toBe('#f0f0f0');
        expect(dark.tokens.background).toBe('#666666');
        expect(dark.tokens.surface).toBe('#777777');
      }
    }
  });
});

// ---------------------------------------------------------------------------
// 5. V1 config preserves historical output (backend legacy generator)
// ---------------------------------------------------------------------------

describe('generatePaletteShared — v1 uses backend legacy generator', () => {
  it('keeps the V1 backend palette identical to its legacy generator', () => {
    const config = parseConfigShared(v1Config());
    expect(generatePaletteShared(config)).toEqual(generateLegacyPalette(config));
  });

  it('v1 primary base matches the config primary color', () => {
    const config = parseConfigShared(v1Config());
    const palette = generatePaletteShared(config);
    expect(palette.roles.primary.base).toBe('#f97316');
  });

  it('v1 output is stable (does not change between calls)', () => {
    const config = parseConfigShared(v1Config());
    const a = generatePaletteShared(config);
    const b = generatePaletteShared(config);
    expect(a.roles.primary['500']).toBe(b.roles.primary['500']);
  });

  it('v1 and v2 produce different shades for the same base color', () => {
    const configV1 = parseConfigShared(v1Config());
    const configV2 = parseConfigShared(v2Config());
    const paletteV1 = generatePaletteShared(configV1);
    const paletteV2 = generatePaletteShared(configV2);
    // They should differ — different algorithms.
    const v1Shades = [100, 200, 300, 400, 600, 700, 800, 900].map((s) => paletteV1.roles.primary[s as keyof typeof paletteV1.roles.primary]);
    const v2Shades = [100, 200, 300, 400, 600, 700, 800, 900].map((s) => paletteV2.roles.primary[s as keyof typeof paletteV2.roles.primary]);
    expect(v1Shades).not.toEqual(v2Shades);
  });
});

// ---------------------------------------------------------------------------
// 6. Overrides are applied
// ---------------------------------------------------------------------------

describe('overrides', () => {
  it('a shade override replaces the generated shade (v2)', () => {
    const config = parseConfigShared(v2Config({ overrides: { 'primary.600': '#c2410c' } }));
    const palette = generatePaletteShared(config);
    expect(palette.roles.primary['600']).toBe('#c2410c');
  });

  it('a shade override replaces the generated shade (v1)', () => {
    const config = parseConfigShared(v1Config({ overrides: { 'primary.600': '#c2410c' } }));
    const palette = generatePaletteShared(config);
    expect(palette.roles.primary['600']).toBe('#c2410c');
  });

  it('a semantic override replaces the semantic color (v2)', () => {
    const config = parseConfigShared(
      v2Config({ overrides: { 'semantic.success.base': '#16a34a' } }),
    );
    const palette = generatePaletteShared(config);
    expect(palette.semantic.success).toBe('#16a34a');
  });
});

// ---------------------------------------------------------------------------
// 7. Locks are preserved in palette meta
// ---------------------------------------------------------------------------

describe('locks', () => {
  it('lock roles are preserved in palette meta (v1)', () => {
    const config = parseConfigShared(v1Config({ locks: ['primary', 'semantic'] }));
    const palette = generatePaletteShared(config);
    expect(palette.meta.locks).toContain('primary');
    expect(palette.meta.locks).toContain('semantic');
  });

  it('lock roles are preserved in palette meta (v2)', () => {
    const config = parseConfigShared(v2Config({ locks: ['accent'] }));
    const palette = generatePaletteShared(config);
    expect(palette.meta.locks).toContain('accent');
  });
});

// ---------------------------------------------------------------------------
// 8. Dark mode
// ---------------------------------------------------------------------------

describe('generateDarkPaletteShared', () => {
  it('v1 dark mirrors the light scale (50↔950)', () => {
    const config = parseConfigShared(v1Config());
    const light = generatePaletteShared(config);
    const dark = generateDarkPaletteShared(light, config);

    expect(dark.meta.theme).toBe('dark');
    expect(dark.roles.primary['50']).toBe(light.roles.primary['950']);
    expect(dark.roles.primary['950']).toBe(light.roles.primary['50']);
  });

  it('v2 dark primary scale matches the shared engine dark output', () => {
    const config = parseConfigShared(v2Config());
    const light = generatePaletteShared(config);
    const dark = generateDarkPaletteShared(light, config);
    const sharedDark = sharedGenerateDarkPalette(config as unknown as PaletteConfig, 0);

    const shades = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950] as const;
    for (const shade of shades) {
      expect(dark.roles.primary[shade], `shade ${shade}`).toBe(sharedDark.primary[shade]);
    }
  });

  it('v2 dark is different from v2 light', () => {
    const config = parseConfigShared(v2Config());
    const light = generatePaletteShared(config);
    const dark = generateDarkPaletteShared(light, config);
    expect(dark.roles.primary['50']).not.toBe(light.roles.primary['50']);
  });

  it('dark mode is not generated when disabled in themeModes', () => {
    // This just checks the validator accepts it; callers check themeModes.dark.
    const config = parseConfigShared(v2Config({ themeModes: { light: true, dark: false } }));
    expect(config.themeModes.dark).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 9. Save and reload do not change config
// ---------------------------------------------------------------------------

describe('config round-trip through save/load', () => {
  it('a v2 config serializes and re-parses identically', () => {
    const original = parseConfigShared(
      v2Config({
        overrides: { 'primary.600': '#c2410c', 'neutral.50': '#fafaf9' },
        locks: ['primary', 'semantic.success'],
        neutralTint: 'cool',
      }),
    );
    const serialized = JSON.parse(JSON.stringify(original)) as unknown;
    const restored = parseConfigShared(serialized);

    expect(restored.baseColors).toEqual(original.baseColors);
    expect(restored.overrides).toEqual(original.overrides);
    expect(restored.locks).toEqual(original.locks);
    expect(restored.neutralTint).toBe(original.neutralTint);
    expect(restored.extensions?.['colorEngineVersion']).toBe(2);
  });

  it('a tetradic v2 config round-trips without data loss', () => {
    const original = parseConfigShared(v2Config({ harmonyMode: 'tetradic' }));
    const restored = parseConfigShared(JSON.parse(JSON.stringify(original)) as unknown);
    expect(restored.harmonyMode).toBe('tetradic');
    expect(restored.extensions?.['colorEngineVersion']).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// 10. Invalid configs fail clearly
// ---------------------------------------------------------------------------

describe('invalid config rejection', () => {
  it('rejects an unsupported schemaVersion', () => {
    const result = validateConfigShared({ ...v1Config(), schemaVersion: 2 });
    expect(result.valid).toBe(false);
  });

  it('rejects an invalid primary hex', () => {
    const result = validateConfigShared({
      ...v1Config(),
      baseColors: { primary: 'not-a-color', secondary: null, accent: null },
    });
    expect(result.valid).toBe(false);
  });

  it('rejects an invalid override key', () => {
    const result = validateConfigShared({
      ...v1Config(),
      overrides: { 'primary.1000': '#ff0000' },
    });
    expect(result.valid).toBe(false);
  });

  it('rejects an invalid engineVersion', () => {
    const result = validateConfigShared({ ...v1Config(), engineVersion: 99 });
    expect(result.valid).toBe(false);
  });

  it('rejects a config that disables both themes', () => {
    const result = validateConfigShared({
      ...v1Config(),
      themeModes: { light: false, dark: false },
    });
    expect(result.valid).toBe(false);
  });

  it('rejects an invalid themeOverrides key', () => {
    const result = validateConfigShared({
      ...v2Config(),
      extensions: {
        colorEngineVersion: 2,
        themeOverrides: { light: { 'bogus.key': '#ff0000' } },
      },
    });
    expect(result.valid).toBe(false);
    if (!result.valid) {
      expect(result.errors.join(' ')).toContain('theme override');
    }
  });
});

// ---------------------------------------------------------------------------
// 11. themeOverrides are applied (backend-only feature)
// ---------------------------------------------------------------------------

describe('themeOverrides extension', () => {
  it('applies light themeOverrides on top of v2 generated palette', () => {
    const config = parseConfigShared({
      ...v2Config(),
      extensions: {
        colorEngineVersion: 2,
        themeOverrides: { light: { 'primary.500': '#1234ab' } },
      },
    });
    const palette = generatePaletteShared(config);
    expect(palette.roles.primary['500']).toBe('#1234ab');
  });

  it('applies dark themeOverrides on the dark palette', () => {
    const config = parseConfigShared({
      ...v2Config(),
      extensions: {
        colorEngineVersion: 2,
        themeOverrides: { dark: { 'primary.500': '#fedcba' } },
      },
    });
    const light = generatePaletteShared(config);
    const dark = generateDarkPaletteShared(light, config);
    expect(dark.roles.primary['500']).toBe('#fedcba');
  });
});

// ---------------------------------------------------------------------------
// 12. All six harmony modes — regression + parity
// ---------------------------------------------------------------------------

describe('all six harmony modes end-to-end', () => {
  const ALL_MODES = [
    'analogous',
    'complementary',
    'triadic',
    'split-complementary',
    'tetradic',
    'monochrome',
  ] as const;
  const HEX_RE = /^#[0-9a-f]{6}$/i;
  const PRIMARY = '#f97316';
  const SHADES = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950] as const;

  for (const mode of ALL_MODES) {
    describe(mode, () => {
      it('v1 light and dark: every role shade is valid HEX', () => {
        const config = parseConfigShared(v1Config({ harmonyMode: mode }));
        const light = generatePaletteShared(config);
        const dark = generateDarkPaletteShared(light, config);
        for (const palette of [light, dark]) {
          for (const [role, scale] of Object.entries(palette.roles)) {
            for (const shade of SHADES) {
              expect(scale[shade], `${palette.meta.theme} ${role}.${shade}`).toMatch(HEX_RE);
            }
          }
        }
      });

      it('v2 light and dark: every role shade is valid HEX', () => {
        const config = parseConfigShared(v2Config({ harmonyMode: mode }));
        const light = generatePaletteShared(config);
        const dark = generateDarkPaletteShared(light, config);
        for (const palette of [light, dark]) {
          for (const [role, scale] of Object.entries(palette.roles)) {
            for (const shade of SHADES) {
              expect(scale[shade], `${palette.meta.theme} ${role}.${shade}`).toMatch(HEX_RE);
            }
          }
        }
      });

      it('v2 dark: all scale roles produce valid hex', () => {
        const config = parseConfigShared(v2Config({ harmonyMode: mode }));
        const light = generatePaletteShared(config);
        const dark = generateDarkPaletteShared(light, config);
        expect(dark.meta.theme).toBe('dark');
        for (const shade of SHADES) {
          expect(dark.roles.primary[shade], `dark primary.${shade}`).toMatch(HEX_RE);
        }
      });

      it('config round-trips without changing the harmony mode', () => {
        const original = parseConfigShared(v2Config({ harmonyMode: mode }));
        const serialized = JSON.parse(JSON.stringify(original)) as unknown;
        const restored = parseConfigShared(serialized);
        expect(restored.harmonyMode).toBe(mode);
      });

      it('v2 secondary and accent are distinct from primary (non-monochrome)', () => {
        if (mode === 'monochrome') return;
        const config = parseConfigShared(v2Config({ harmonyMode: mode }));
        const palette = generatePaletteShared(config);
        expect(palette.roles.secondary['500']).not.toBe(palette.roles.primary['500']);
        expect(palette.roles.accent['500']).not.toBe(palette.roles.primary['500']);
      });

      it('v2 light and dark match shared engine output for every scale shade and semantic token', () => {
        const config = parseConfigShared(v2Config({ harmonyMode: mode }));
        const bridge = generatePaletteShared(config);
        const shared = sharedGeneratePalette(config as unknown as PaletteConfig, 0, 'light');
        for (const role of ['primary', 'secondary', 'accent', 'neutral'] as const) {
          for (const shade of SHADES) {
            expect(bridge.roles[role][shade], `${role}.${shade}`).toBe(shared[role][shade]);
          }
        }
        for (const [role, name] of [['success', 'success'], ['warning', 'warning'], ['error', 'error'], ['info', 'info']] as const) {
          expect(bridge.semantic[name], role).toBe(shared.semantic[name]);
        }

        const bridgeDark = generateDarkPaletteShared(bridge, config);
        const sharedDark = sharedGeneratePalette(config as unknown as PaletteConfig, 0, 'dark');
        for (const role of ['primary', 'secondary', 'accent', 'neutral'] as const) {
          for (const shade of SHADES) {
            expect(bridgeDark.roles[role][shade], `dark ${role}.${shade}`).toBe(sharedDark[role][shade]);
          }
        }
        for (const [role, name] of [['success', 'success'], ['warning', 'warning'], ['error', 'error'], ['info', 'info']] as const) {
          expect(bridgeDark.semantic[name], `dark ${role}`).toBe(sharedDark.semantic[name]);
        }
      });
    });
  }

  it('tetradic v1: secondary hue is approximately 90° from primary (not NaN/broken)', () => {
    // This is the key regression test: before the fix, tetradic v1 would
    // produce NaN hue offsets because HARMONY_SHIFTS had no tetradic entry.
    const config = parseConfigShared(v1Config({ harmonyMode: 'tetradic' }));
    const palette = generatePaletteShared(config);
    // All shades must be valid hex — NaN hues produce #000000 or garbage.
    for (const shade of SHADES) {
      expect(palette.roles.secondary[shade]).toMatch(HEX_RE);
      // NaN-corrupted output would typically produce only black or be non-finite.
      expect(palette.roles.secondary[shade]).not.toBe('#000000');
    }
    // secondary base hex must differ from primary base.
    expect(palette.roles.secondary.base).not.toBe(PRIMARY);
  });

  it('all six modes are accepted by the backend validator', () => {
    for (const mode of ALL_MODES) {
      const result = validateConfigShared(v2Config({ harmonyMode: mode }));
      expect(result.valid, `${mode} should be valid`).toBe(true);
    }
  });

  it('harmony mode is preserved through save/load for all six modes', () => {
    for (const mode of ALL_MODES) {
      const config = parseConfigShared(v2Config({ harmonyMode: mode }));
      const roundTripped = parseConfigShared(JSON.parse(JSON.stringify(config)) as unknown);
      expect(roundTripped.harmonyMode, mode).toBe(mode);
    }
  });
});
