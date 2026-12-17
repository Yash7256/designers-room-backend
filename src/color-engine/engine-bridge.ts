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
  configFailureDiagnostic,
  generatePalette as sharedGeneratePalette,
  PaletteEngineError,
  resolveEngineVersion,
  validateConfig as sharedValidateConfig,
  parseConfig as sharedParseConfig,
  convertColorSpace,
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

  // V2 overrides use the canonical palette paths that the application layer applies.
  // V1 retains its existing validation and historical generation behavior.
  const version = resolveEngineVersion(result.config);
  const errors = version === 2
    ? [
        ...validateV2OverrideMap(result.config.overrides, 'overrides'),
        ...validateThemeOverrides(result.config.extensions, 2),
      ]
    : validateThemeOverrides(result.config.extensions, 1);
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
  if (!result.valid) throw new PaletteEngineError(configFailureDiagnostic(result.errors));
  return result.config;
}

// ---------------------------------------------------------------------------
// themeOverrides validation (backend-only feature)
// ---------------------------------------------------------------------------

const HEX_PATTERN = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
const SHADE_STEPS_STR = SHADE_STEPS.map(String);
const LEGACY_THEME_OVERRIDE_KEY_PATTERN = new RegExp(
  `^(?:(${COLOR_ROLES.join('|')})\\.(base|${SHADE_STEPS_STR.join('|')})|semantic\\.(?:success|warning|error|info)(?:\\.base)?)$`,
);
const V2_OVERRIDE_KEY_PATTERN = new RegExp(
  `^(?:(?:primary|secondary|accent|neutral)\\.(?:base|${SHADE_STEPS_STR.join('|')})|semantic\\.(?:success|warning|error|info)\\.base|(?:background|surface)\\.base)$`,
);

function isHex(value: unknown): value is string {
  return typeof value === 'string' && HEX_PATTERN.test(value.trim());
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const MAX_OVERRIDES = 256;

function validateV2OverrideMap(overrides: Record<string, string>, location: string): string[] {
  const errors: string[] = [];
  for (const [key, color] of Object.entries(overrides)) {
    if (!V2_OVERRIDE_KEY_PATTERN.test(key)) errors.push(`invalid V2 ${location} key: ${key}`);
    if (!isHex(color)) errors.push(`V2 ${location} ${key} must be a hex color`);
  }
  return errors;
}

function validateThemeOverrides(extensions: Record<string, unknown> | undefined, version: 1 | 2): string[] {
  const themeOverrides = extensions?.['themeOverrides'];
  if (themeOverrides === undefined || (version === 1 && !themeOverrides)) return [];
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
      const pattern = version === 2 ? V2_OVERRIDE_KEY_PATTERN : LEGACY_THEME_OVERRIDE_KEY_PATTERN;
      if (!pattern.test(key)) errors.push(`invalid ${theme} theme override key: ${key}`);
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

  const p3 = shared.wideGamut ?? {};
  const displayP3 = Object.fromEntries(
    (['primary', 'secondary', 'accent', 'neutral'] as const).map((role) => [
      role,
      {
        base: p3[`--${role}-500`] ?? shared[role][500],
        ...SHADE_STEPS.reduce<Record<number, string>>((scale, shade) => {
          scale[shade] = p3[`--${role}-${shade}`] ?? shared[role][shade];
          return scale;
        }, {}),
      },
    ]),
  ) as PaletteV2['displayP3']['roles'];

  return {
    engineVersion: 2,
    roles,
    semantic: { ...shared.semantic },
    tokens: {
      background: shared.meta.background,
      surface: shared.meta.surface,
    },
    displayP3: {
      roles: displayP3,
      semantic: {
        success: p3['--semantic-success'] ?? shared.semantic.success,
        warning: p3['--semantic-warning'] ?? shared.semantic.warning,
        error: p3['--semantic-error'] ?? shared.semantic.error,
        info: p3['--semantic-info'] ?? shared.semantic.info,
      },
      tokens: {
        background: p3['--background'] ?? shared.meta.background,
        surface: p3['--surface'] ?? shared.meta.surface,
      },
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

/** Applies already-validated V2 overrides without introducing scalar scales. */
export function applyPaletteV2Overrides(
  palette: PaletteV2,
  overrides: Record<string, string>,
): PaletteV2 {
  const roles = { ...palette.roles };
  const semantic = { ...palette.semantic };
  const tokens = { ...palette.tokens };
  const displayP3 = {
    roles: { ...palette.displayP3.roles },
    semantic: { ...palette.displayP3.semantic },
    tokens: { ...palette.displayP3.tokens },
  };
  const toP3 = (value: string) => convertColorSpace(value, 'srgb', 'display-p3') ?? value;
  const scaleRoles = ['primary', 'secondary', 'accent', 'neutral'] as const;
  const semanticNames = ['success', 'warning', 'error', 'info'] as const;

  for (const [key, value] of Object.entries(overrides)) {
    const [name, level, extra] = key.split('.');
    if (name && scaleRoles.includes(name as (typeof scaleRoles)[number]) && level && extra === undefined) {
      const role = name as (typeof scaleRoles)[number];
      const scale = { ...roles[role] };
      if (level === 'base') scale.base = value;
      else if (SHADE_STEPS.includes(Number(level) as (typeof SHADE_STEPS)[number])) {
        scale[Number(level) as (typeof SHADE_STEPS)[number]] = value;
      }
      roles[role] = scale;
      const wideScale = { ...displayP3.roles[role] };
      if (level === 'base') wideScale.base = toP3(value);
      else if (SHADE_STEPS.includes(Number(level) as (typeof SHADE_STEPS)[number])) wideScale[Number(level) as (typeof SHADE_STEPS)[number]] = toP3(value);
      displayP3.roles[role] = wideScale;
      continue;
    }

    if (name === 'semantic' && level && semanticNames.includes(level as (typeof semanticNames)[number]) && extra === 'base') {
      semantic[level as (typeof semanticNames)[number]] = value;
      displayP3.semantic[level as (typeof semanticNames)[number]] = toP3(value);
      continue;
    }

    if ((name === 'background' || name === 'surface') && level === 'base' && extra === undefined) {
      tokens[name] = value;
      displayP3.tokens[name] = toP3(value);
    }
  }

  return { ...palette, roles, semantic, tokens, displayP3 };
}

/** Role `.base` overrides address the scalar alias, never the generated scale. */
function v2GenerationConfig(config: DesignSystemConfigV1, mode: 'light' | 'dark'): DesignSystemConfigV1 {
  const rawThemeOverrides = config.extensions?.['themeOverrides'];
  const themeOverrides = rawThemeOverrides && typeof rawThemeOverrides === 'object' && !Array.isArray(rawThemeOverrides)
    ? (rawThemeOverrides as Record<string, unknown>)[mode]
    : undefined;
  const overrides = {
    ...(themeOverrides && typeof themeOverrides === 'object' && !Array.isArray(themeOverrides)
      ? themeOverrides as Record<string, string>
      : {}),
    ...config.overrides,
  };
  for (const role of ['primary', 'secondary', 'accent', 'neutral'] as const) {
    delete overrides[`${role}.base`];
  }
  // The bridge applies theme overrides after canonical generation. Prevent
  // engines that support this extension natively from applying them twice.
  const extensions = { ...config.extensions };
  delete extensions['themeOverrides'];
  return { ...config, extensions, overrides };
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
export function generatePaletteShared(config: DesignSystemConfigV1, seed = 0): Palette | PaletteV2 {
  const version = resolveEngineVersion(config as unknown as PaletteConfig);

  if (version === 1) {
    // Legacy path: preserve historical v1 output exactly.
    return legacyGeneratePalette(config);
  }

  // v2 path: shared engine generates the palette.
  const shared = sharedGeneratePalette(v2GenerationConfig(config, 'light') as unknown as PaletteConfig, seed, 'light');
  const palette = mapSharedPaletteToBackendV2(shared, config);

  // Apply themeOverrides from extensions (backend-only feature).
  const themeOverrides = config.extensions?.['themeOverrides'];
  const lightOverrides =
    isObject(themeOverrides) ? (themeOverrides['light'] as Record<string, string> | undefined) ?? {} : {};
  return applyPaletteV2Overrides(palette, { ...lightOverrides, ...config.overrides });
}

/**
 * Generates a dark palette from an already-generated light palette.
 *
 * - v1 light palette → backend's shade-mirror dark algorithm
 * - v2 light palette → shared engine's full OKLCH dark recompute
 */
export function generateDarkPaletteShared(
  lightPalette: Palette | PaletteV2,
  config: DesignSystemConfigV1,
  seed = 0,
): Palette | PaletteV2 {
  const version = resolveEngineVersion(config as unknown as PaletteConfig);

  if (version === 1) {
    if ('engineVersion' in lightPalette) {
      throw new Error('V1 config cannot use a V2 palette');
    }
    return legacyGenerateDarkTheme(lightPalette, config);
  }

  // v2 path: re-run the shared engine in dark mode (more accurate than mirroring).
  const shared = sharedGeneratePalette(v2GenerationConfig(config, 'dark') as unknown as PaletteConfig, seed, 'dark');
  const palette = mapSharedPaletteToBackendV2(shared, config);

  const themeOverrides = config.extensions?.['themeOverrides'];
  const darkOverrides =
    isObject(themeOverrides) ? (themeOverrides['dark'] as Record<string, string> | undefined) ?? {} : {};
  return applyPaletteV2Overrides(palette, { ...darkOverrides, ...config.overrides });
}
