import {
  COLOR_ROLES,
  CONFIG_LOCK_ROLES,
  HARMONY_MODES,
  NEUTRAL_TINTS,
  SHADE_STEPS,
  type ConfigLockRole,
  type DesignSystemConfigV1,
  type HarmonyMode,
  type NeutralTint,
} from './types.js';

export const MAX_CONFIG_BYTES = 20_480;
const MAX_OVERRIDES = 256;
const MAX_JSON_DEPTH = 12;
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const HEX_PATTERN = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
const OVERRIDE_KEY_PATTERN = new RegExp(
  `^(?:(${COLOR_ROLES.join('|')})\\.(base|${SHADE_STEPS.join('|')})|semantic\\.(?:${['success', 'warning', 'error', 'info'].join('|')})\\.base)$`,
);

export type ConfigValidationResult =
  | { valid: true; config: DesignSystemConfigV1; errors: [] }
  | { valid: false; errors: string[] };

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function normalizeHex(value: string): string {
  const trimmed = value.trim().toLowerCase();
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(trimmed);
  if (!short) return trimmed;
  return `#${short[1]!}${short[1]!}${short[2]!}${short[2]!}${short[3]!}${short[3]!}`;
}

function isHex(value: unknown): value is string {
  return typeof value === 'string' && HEX_PATTERN.test(value.trim());
}

function isSafeJson(value: unknown, depth = 0): boolean {
  if (depth > MAX_JSON_DEPTH) return false;
  if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return typeof value !== 'number' || Number.isFinite(value);
  }
  if (Array.isArray(value)) return value.every((item) => isSafeJson(item, depth + 1));
  if (!isObject(value)) return false;
  return Object.entries(value).every(
    ([key, item]) => !UNSAFE_KEYS.has(key) && isSafeJson(item, depth + 1),
  );
}

/**
 * Strict validation for config schema v1. Unknown top-level fields are rejected
 * so malformed payloads cannot hide in the JSONB column; new phases extend the
 * schema through `extensions` without a database migration.
 */
export function validateConfig(value: unknown): ConfigValidationResult {
  const errors: string[] = [];

  if (!isObject(value)) return { valid: false, errors: ['config must be an object'] };
  if (!isSafeJson(value)) return { valid: false, errors: ['config contains unsafe or deeply nested JSON'] };

  let serialized: string;
  try {
    serialized = JSON.stringify(value);
  } catch {
    return { valid: false, errors: ['config must be JSON serializable'] };
  }
  if (Buffer.byteLength(serialized, 'utf8') > MAX_CONFIG_BYTES) {
    errors.push(`config must be at most ${MAX_CONFIG_BYTES} bytes`);
  }

  const allowedKeys = new Set([
    'schemaVersion',
    'engineVersion',
    'baseColors',
    'harmonyMode',
    'overrides',
    'locks',
    'themeModes',
    'neutralTint',
    'extensions',
  ]);
  for (const key of Object.keys(value)) {
    if (!allowedKeys.has(key)) errors.push(`unknown config field: ${key}`);
  }

  if (value['schemaVersion'] !== 1) errors.push('schemaVersion must be 1');

  if (
    value['engineVersion'] !== undefined &&
    value['engineVersion'] !== 1 &&
    value['engineVersion'] !== 2
  ) {
    errors.push('engineVersion must be 1 or 2');
  }

  const baseColors = value['baseColors'];
  if (!isObject(baseColors)) {
    errors.push('baseColors must be an object');
  } else {
    for (const key of Object.keys(baseColors)) {
      if (!['primary', 'secondary', 'accent'].includes(key)) {
        errors.push(`unknown baseColors field: ${key}`);
      }
    }
    if (!isHex(baseColors['primary'])) errors.push('baseColors.primary must be a hex color');
    if (baseColors['secondary'] !== null && !isHex(baseColors['secondary'])) {
      errors.push('baseColors.secondary must be null or a hex color');
    }
    if (baseColors['accent'] !== null && !isHex(baseColors['accent'])) {
      errors.push('baseColors.accent must be null or a hex color');
    }
  }

  if (
    typeof value['harmonyMode'] !== 'string' ||
    !HARMONY_MODES.includes(value['harmonyMode'] as HarmonyMode)
  ) {
    errors.push(`harmonyMode must be one of ${HARMONY_MODES.join(', ')}`);
  }

  const overrides = value['overrides'];
  if (!isObject(overrides)) {
    errors.push('overrides must be an object');
  } else {
    const entries = Object.entries(overrides);
    if (entries.length > MAX_OVERRIDES) errors.push(`overrides must have at most ${MAX_OVERRIDES} entries`);
    for (const [key, overrideValue] of entries) {
      if (!OVERRIDE_KEY_PATTERN.test(key)) {
        errors.push(`invalid override key: ${key}`);
      }
      if (!isHex(overrideValue)) errors.push(`override ${key} must be a hex color`);
    }
  }

  const locks = value['locks'];
  if (!Array.isArray(locks)) {
    errors.push('locks must be an array');
  } else {
    if (new Set(locks).size !== locks.length) errors.push('locks must not contain duplicates');
    for (const lock of locks) {
      if (typeof lock !== 'string' || !CONFIG_LOCK_ROLES.includes(lock as (typeof CONFIG_LOCK_ROLES)[number])) {
        errors.push(`unknown locked role: ${String(lock)}`);
      }
    }
  }

  const themeModes = value['themeModes'];
  if (!isObject(themeModes)) {
    errors.push('themeModes must be an object');
  } else {
    for (const key of Object.keys(themeModes)) {
      if (!['light', 'dark'].includes(key)) errors.push(`unknown themeModes field: ${key}`);
    }
    if (typeof themeModes['light'] !== 'boolean' || typeof themeModes['dark'] !== 'boolean') {
      errors.push('themeModes.light and themeModes.dark must be booleans');
    } else if (!themeModes['light'] && !themeModes['dark']) {
      errors.push('at least one theme mode must be enabled');
    }
  }

  if (
    typeof value['neutralTint'] !== 'string' ||
    !NEUTRAL_TINTS.includes(value['neutralTint'] as NeutralTint)
  ) {
    errors.push(`neutralTint must be one of ${NEUTRAL_TINTS.join(', ')}`);
  }

  if (value['extensions'] !== undefined && !isObject(value['extensions'])) {
    errors.push('extensions must be an object when present');
  }
  const extensions = isObject(value['extensions']) ? value['extensions'] : undefined;
  if (extensions?.['themeOverrides'] !== undefined) {
    const themeOverrides = extensions['themeOverrides'];
    if (!isObject(themeOverrides)) errors.push('extensions.themeOverrides must be an object');
    else for (const [theme, overrides] of Object.entries(themeOverrides)) {
      if (theme !== 'light' && theme !== 'dark') errors.push(`unknown theme override mode: ${theme}`);
      if (!isObject(overrides)) { errors.push(`themeOverrides.${theme} must be an object`); continue; }
      if (Object.keys(overrides).length > MAX_OVERRIDES) errors.push(`themeOverrides.${theme} has too many tokens`);
      for (const [key, color] of Object.entries(overrides)) {
        if (!OVERRIDE_KEY_PATTERN.test(key)) errors.push(`invalid ${theme} theme override key: ${key}`);
        if (!isHex(color)) errors.push(`theme override ${theme}.${key} must be a hex color`);
      }
    }
  }

  if (errors.length > 0) return { valid: false, errors };

  const base = baseColors as Record<string, string | null>;
  const modes = themeModes as Record<string, boolean>;
  const clonedExtensions = value['extensions']
    ? (JSON.parse(JSON.stringify(value['extensions'])) as Record<string, unknown>)
    : undefined;

  // Normalise engineVersion: accept it at top level (frontend sends it in
  // extensions.colorEngineVersion, but accept both paths). Store it in
  // extensions.colorEngineVersion so the existing read path is unchanged.
  const topLevelVersion = value['engineVersion'] === 1 || value['engineVersion'] === 2
    ? (value['engineVersion'] as 1 | 2)
    : undefined;
  const extVersion = isObject(value['extensions']) &&
    (value['extensions']['colorEngineVersion'] === 1 || value['extensions']['colorEngineVersion'] === 2)
    ? (value['extensions']['colorEngineVersion'] as 1 | 2)
    : undefined;
  const resolvedVersion: 1 | 2 | undefined = topLevelVersion ?? extVersion;

  const normalizedExtensions: Record<string, unknown> | undefined = resolvedVersion !== undefined
    ? { ...(clonedExtensions ?? {}), colorEngineVersion: resolvedVersion }
    : clonedExtensions;

  return {
    valid: true,
    errors: [],
    config: {
      schemaVersion: 1,
      ...(resolvedVersion !== undefined ? { engineVersion: resolvedVersion } : {}),
      baseColors: {
        primary: normalizeHex(base['primary']!),
        secondary: base['secondary'] ? normalizeHex(base['secondary']) : null,
        accent: base['accent'] ? normalizeHex(base['accent']) : null,
      },
      harmonyMode: value['harmonyMode'] as HarmonyMode,
      overrides: Object.fromEntries(
        Object.entries(overrides as Record<string, string>).map(([key, hex]) => [key, normalizeHex(hex)]),
      ),
      locks: [...(locks as ConfigLockRole[])],
      themeModes: { light: modes['light']!, dark: modes['dark']! },
      neutralTint: value['neutralTint'] as NeutralTint,
      ...(normalizedExtensions ? { extensions: normalizedExtensions } : {}),
    },
  };
}

export function parseConfig(value: unknown): DesignSystemConfigV1 {
  const result = validateConfig(value);
  if (!result.valid) throw new Error(`Invalid design system config: ${result.errors.join('; ')}`);
  return result.config;
}

export function isOverrideKey(key: string): boolean {
  return OVERRIDE_KEY_PATTERN.test(key);
}
