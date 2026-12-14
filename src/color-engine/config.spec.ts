import { describe, expect, it } from 'vitest';
import { MAX_CONFIG_BYTES, normalizeHex, validateConfig } from './config.js';
import type { DesignSystemConfigV1 } from './types.js';

function validConfig(): DesignSystemConfigV1 {
  return {
    schemaVersion: 1,
    baseColors: { primary: '#f97316', secondary: null, accent: null },
    harmonyMode: 'analogous',
    overrides: {},
    locks: [],
    themeModes: { light: true, dark: true },
    neutralTint: 'warm',
  };
}

describe('normalizeHex', () => {
  it('expands shorthand hex to lowercase six-digit form', () => {
    expect(normalizeHex('#FaB')).toBe('#ffaabb');
    expect(normalizeHex(' #123456 ')).toBe('#123456');
  });
});

describe('validateConfig', () => {
  it('accepts a valid config and normalizes hex values', () => {
    const config = validConfig();
    config.baseColors.primary = '#F97316';
    config.overrides = { 'primary.600': '#c2410c' };
    config.extensions = { typography: { scale: 'minor-third' } };

    const result = validateConfig(config);
    expect(result.valid).toBe(true);
    if (result.valid) {
      expect(result.config.baseColors.primary).toBe('#f97316');
      expect(result.config.overrides['primary.600']).toBe('#c2410c');
      expect(result.config.extensions).toEqual(config.extensions);
    }
  });

  it('keeps the color engine version in extensions without changing the schema', () => {
    const result = validateConfig({
      ...validConfig(),
      extensions: { colorEngineVersion: 2 },
    });
    expect(result.valid).toBe(true);
    if (result.valid) expect(result.config.extensions).toEqual({ colorEngineVersion: 2 });

    // Top-level engineVersion is now accepted (bridged into extensions).
    const withTopLevel = validateConfig({ ...validConfig(), engineVersion: 2 });
    expect(withTopLevel.valid).toBe(true);
    if (withTopLevel.valid) {
      expect(withTopLevel.config.engineVersion).toBe(2);
      expect(withTopLevel.config.extensions?.['colorEngineVersion']).toBe(2);
    }

    // Invalid engineVersion values are still rejected.
    const invalid = validateConfig({ ...validConfig(), engineVersion: 3 });
    expect(invalid.valid).toBe(false);
    if (!invalid.valid) expect(invalid.errors).toContain('engineVersion must be 1 or 2');
  });

  it('accepts frontend semantic overrides and locks while retaining legacy keys', () => {
    const result = validateConfig({
      ...validConfig(),
      overrides: {
        'semantic.success.base': '#16a34a',
        'error.base': '#dc2626',
      },
      locks: ['semantic', 'semantic.success', 'success'],
    });
    expect(result.valid).toBe(true);
  });

  it('rejects unsupported schema versions', () => {
    const result = validateConfig({ ...validConfig(), schemaVersion: 2 });
    expect(result.valid).toBe(false);
    if (!result.valid) expect(result.errors).toContain('schemaVersion must be 1');
  });

  it('rejects invalid hex and unknown override keys', () => {
    const result = validateConfig({
      ...validConfig(),
      baseColors: { primary: 'red', secondary: null, accent: null },
      overrides: { 'primary.1000': '#ffffff' },
    });
    expect(result.valid).toBe(false);
    if (!result.valid) {
      expect(result.errors.join(' ')).toContain('baseColors.primary');
      expect(result.errors.join(' ')).toContain('invalid override key');
    }
  });

  it('rejects configs larger than 20 KB', () => {
    const result = validateConfig({
      ...validConfig(),
      extensions: { blob: 'x'.repeat(MAX_CONFIG_BYTES) },
    });
    expect(result.valid).toBe(false);
    if (!result.valid) expect(result.errors.join(' ')).toContain('at most');
  });

  it('rejects unsafe JSON and unusable theme combinations', () => {
    const unsafe = validateConfig({
      ...validConfig(),
      extensions: JSON.parse('{"__proto__":{"polluted":true}}'),
    });
    expect(unsafe.valid).toBe(false);

    const noThemes = validateConfig({
      ...validConfig(),
      themeModes: { light: false, dark: false },
    });
    expect(noThemes.valid).toBe(false);
  });
});
