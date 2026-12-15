/**
 * engine-bridge.ts
 *
 * Adapts @dr/color-engine (the shared canonical engine) to the backend's
 * internal Palette shape, which the exporters, PNG/PDF generators and existing
 * tests depend on.
 *
 * Rules:
 * - Config validation always uses the shared engine (single source of truth).
 * - Palette generation dispatches by resolved engine version:
 *     v1 config  → backend's own generatePalette (preserves historical output)
 *     v2 config  → shared engine's generatePalette (canonical v2 output)
 * - The result is always mapped to the backend Palette type so the exporter
 *   layer never needs to change.
 * - The shared engine is the authority for tetradic + all six harmony modes.
 * - themeOverrides from extensions are applied after generation (backend-only
 *   feature not implemented in the shared engine).
 */

import {
  generatePalette as sharedGeneratePalette,
  resolveEngineVersion,
  validateConfig as sharedValidateConfig,
  parseConfig as sharedParseConfig,
  type PaletteConfig,
} from '@dr/color-engine';
import type { ConfigValidationResult } from './config.js';
import {
  generatePalette as legacyGeneratePalette,
  generateDarkTheme as legacyGenerateDarkTheme,
  applyOverrides,
} from './color-engine.js';
import {
  SHADE_STEPS,
  COLOR_ROLES,
  type ColorRole,
  type ColorScale,
  type DesignSystemConfigV1,
  type Palette,
  type PaletteV2,
} from './types.js';

// ---------------------------------------------------------------------------
// Config validation — shared engine is canonical
// ---------------------------------------------------------------------------

/**
 * Ensures that if engineVersion is set at the top level, it is also reflected
 * in extensions.colorEngineVersion — the path the backend services and
 * resolveEngineVersion both check.
 */
function bridgeEngineVersion(config: PaletteConfig): PaletteConfig {
  const v = config.engineVersion;
  if (v !== 1 && v !== 2) return config;
  const existing = config.extensions?.['colorEngineVersion'];
  if (existing !== undefined) return config;
  return {
    ...config,
    extensions: { ...(config.extensions ?? {}), colorEngineVersion: v },
  };
}

/**
 * Validates using the shared engine's validator, which accepts all six harmony
 * modes (including tetradic) and top-level engineVersion.
 *
 * The backend's themeOverrides extension validation is applied on top because
 * the shared engine treats extensions as opaque.
 */
export function validateConfigShared(value: unknown): ConfigValidationResult {
  // The shared engine returns PaletteConfig which is structurally compatible
  // with DesignSystemConfigV1 (same fields; shared engine has wider HarmonyMode
  // union and accepts top-level engineVersion).
  const result = sharedValidateConfig(value);
  if (!result.valid) return result;

  // Apply the backend's additional themeOverrides validation on top.
  const errors = validateThemeOverrides(result.config.extensions);
  if (errors.length > 0) return { valid: false, errors };

  return {
    valid: true,
    errors: [],
    // Cast is safe: PaletteConfig is a strict superset of DesignSystemConfigV1
    // fields that the backend cares about. The only runtime difference is the
    // wider HarmonyMode type, which the backend now also accepts.
    //
    // Bridge engineVersion → extensions.colorEngineVersion so the existing
    // read path (which checks extensions.colorEngineVersion) sees a consistent
    // value regardless of whether the caller sent it at the top level or in
    // extensions.
    config: bridgeEngineVersion(result.config) as unknown as DesignSystemConfigV1,
  };
}

export function parseConfigShared(value: unknown): DesignSystemConfigV1 {
  const result = validateConfigShared(value);
  if (!result.valid) throw new Error(`Invalid design system config: ${result.errors.join('; ')}`);
  return result.config;
}

// ---------------------------------------------------------------------------
// themeOverrides validation (backend-only feature)
// ---------------------------------------------------------------------------

const HEX_PATTERN = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
const SHADE_STEPS_STR = SHADE_STEPS.map(String);
const OVERRIDE_KEY_PATTERN = new RegExp(
  `^(?:(${COLOR_ROLES.join('|')})\\.(base|${SHADE_STEPS_STR.join('|')})|semantic\\.(?:success|warning|error|info)(?:\\.base)?)$`,
);

function isHex(value: unknown): value is string {
  return typeof value === 'string' && HEX_PATTERN.test(value.trim());
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const MAX_OVERRIDES = 256;

function validateThemeOverrides(extensions: Record<string, unknown> | undefined): string[] {
  if (!extensions?.['themeOverrides']) return [];
  const themeOverrides = extensions['themeOverrides'];
  if (!isObject(themeOverrides)) return ['extensions.themeOverrides must be an object'];
  const errors: string[] = [];
  for (const [theme, overrides] of Object.entries(themeOverrides)) {
    if (theme !== 'light' && theme !== 'dark') {
      errors.push(`unknown theme override mode: ${theme}`);
      continue;
    }
    if (!isObject(overrides)) { errors.push(`themeOverrides.${theme} must be an object`); continue; }
    if (Object.keys(overrides).length > MAX_OVERRIDES) errors.push(`themeOverrides.${theme} has too many tokens`);
    for (const [key, color] of Object.entries(overrides)) {
      if (!OVERRIDE_KEY_PATTERN.test(key)) errors.push(`invalid ${theme} theme override key: ${key}`);
      if (!isHex(color)) errors.push(`theme override ${theme}.${key} must be a hex color`);
    }
  }
  return errors;
}

// ---------------------------------------------------------------------------
// GeneratedPalette → Palette mapping
// ---------------------------------------------------------------------------

/**
 * Maps the shared engine's GeneratedPalette (which has only the four scale
 * roles + semantic) to the backend's wider Palette shape (12 roles including
 * surface/background/text/border).
 *
 * The semantic roles, surface, background, text and border colours are derived
 * from the generated palette when not present as direct scale roles.
 */
function mapSharedPaletteToBackend(
  shared: ReturnType<typeof sharedGeneratePalette>,
  config: DesignSystemConfigV1,
  mode: 'light' | 'dark',
): Palette {
  // Build the four canonical scale roles directly from the shared engine.
  const roles: Partial<Record<ColorRole, ColorScale>> = {};

  for (const role of ['primary', 'secondary', 'accent', 'neutral'] as const) {
    const scale = shared[role];
    // The shared engine Scale is Record<Shade, string> (no `base` key).
    // We derive `base` from the config override or the 500 shade.
    const baseHex =
      config.overrides[`${role}.base`] ??
      scale[500];
    roles[role] = {
      base: baseHex,
      ...SHADE_STEPS.reduce<Record<number, string>>((acc, shade) => {
        acc[shade] = scale[shade];
        return acc;
      }, {}),
    } as ColorScale;
  }

  // Map semantic colours to their own pseudo-scales (single colour, mirrored
  // across all shades) so the exporters can iterate COLOR_ROLES uniformly.
  const semanticToRole: Record<string, ColorRole> = {
    success: 'success',
    warning: 'warning',
    error: 'error',
    info: 'info',
  };
  for (const [semName, role] of Object.entries(semanticToRole)) {
    const hex = shared.semantic[semName as keyof typeof shared.semantic];
    const scale: Partial<ColorScale> = { base: hex };
    for (const shade of SHADE_STEPS) scale[shade] = hex;
    roles[role as ColorRole] = scale as ColorScale;
  }

  // Surface and background: derive from the shared palette meta.
  const bgHex = shared.meta.background;
  const surfaceHex = shared.meta.surface;

  for (const [role, hex] of [['background', bgHex], ['surface', surfaceHex]] as const) {
    const scale: Partial<ColorScale> = { base: hex };
    for (const shade of SHADE_STEPS) scale[shade] = hex;
    roles[role as ColorRole] = scale as ColorScale;
  }

  // Text and border: derive neutral-tinted values from neutral scale.
  const neutral = shared.neutral;
  const textHex = mode === 'dark' ? neutral[100] : neutral[900];
  const borderHex = mode === 'dark' ? neutral[700] : neutral[200];

  for (const [role, hex] of [['text', textHex], ['border', borderHex]] as const) {
    const scale: Partial<ColorScale> = { base: hex };
    for (const shade of SHADE_STEPS) scale[shade] = hex;
    roles[role as ColorRole] = scale as ColorScale;
  }

  return {
    roles: roles as Record<ColorRole, ColorScale>,
    meta: {
      schemaVersion: 1,
      harmonyMode: config.harmonyMode as Palette['meta']['harmonyMode'],
      neutralTint: config.neutralTint,
      locks: config.locks as Palette['meta']['locks'],
      theme: mode,
    },
  };
}

/** Stage 1 canonical V2 mapping; scalar engine values stay scalar. */
export function mapSharedPaletteToBackendV2(
  shared: ReturnType<typeof sharedGeneratePalette>,
  config: DesignSystemConfigV1,
): PaletteV2 {
  const roles = Object.fromEntries(
    (['primary', 'secondary', 'accent', 'neutral'] as const).map((role) => [
      role,
      {
        base: shared[role][500],
        ...SHADE_STEPS.reduce<Record<number, string>>((scale, shade) => {
          scale[shade] = shared[role][shade];
          return scale;
        }, {}),
      },
    ]),
  ) as PaletteV2['roles'];

  return {
    engineVersion: 2,
    roles,
    semantic: { ...shared.semantic },
    tokens: {
      background: shared.meta.background,
      surface: shared.meta.surface,
    },
    meta: {
      schemaVersion: 1,
      harmonyMode: config.harmonyMode as PaletteV2['meta']['harmonyMode'],
      neutralTint: config.neutralTint,
      locks: config.locks as PaletteV2['meta']['locks'],
      theme: shared.meta.mode,
    },
  };
}

// ---------------------------------------------------------------------------
// Palette generation — version-dispatched
// ---------------------------------------------------------------------------

/**
 * Generates a light palette using the canonical algorithm for the config's
 * resolved engine version.
 *
 * - v1 configs → backend's own generator (preserves all historical output)
 * - v2 configs → shared engine's generator (canonical OKLCH v2 output)
 */
export function generatePaletteShared(config: DesignSystemConfigV1, seed = 0): Palette {
  const version = resolveEngineVersion(config as unknown as PaletteConfig);

  if (version === 1) {
    // Legacy path: preserve historical v1 output exactly.
    return legacyGeneratePalette(config);
  }

  // v2 path: shared engine generates the palette.
  const shared = sharedGeneratePalette(config as unknown as PaletteConfig, seed, 'light');
  const palette = mapSharedPaletteToBackend(shared, config, 'light');

  // Apply themeOverrides from extensions (backend-only feature).
  const themeOverrides = config.extensions?.['themeOverrides'];
  const lightOverrides =
    isObject(themeOverrides) ? (themeOverrides['light'] as Record<string, string> | undefined) ?? {} : {};
  return applyOverrides(palette, { ...lightOverrides, ...config.overrides });
}

/**
 * Generates a dark palette from an already-generated light palette.
 *
 * - v1 light palette → backend's shade-mirror dark algorithm
 * - v2 light palette → shared engine's full OKLCH dark recompute
 */
export function generateDarkPaletteShared(
  lightPalette: Palette,
  config: DesignSystemConfigV1,
  seed = 0,
): Palette {
  const version = resolveEngineVersion(config as unknown as PaletteConfig);

  if (version === 1) {
    return legacyGenerateDarkTheme(lightPalette, config);
  }

  // v2 path: re-run the shared engine in dark mode (more accurate than mirroring).
  const shared = sharedGeneratePalette(config as unknown as PaletteConfig, seed, 'dark');
  const palette = mapSharedPaletteToBackend(shared, config, 'dark');

  const themeOverrides = config.extensions?.['themeOverrides'];
  const darkOverrides =
    isObject(themeOverrides) ? (themeOverrides['dark'] as Record<string, string> | undefined) ?? {} : {};
  return applyOverrides(palette, { ...darkOverrides, ...config.overrides });
}
