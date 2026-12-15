import Color from 'colorjs.io';
import { describe, expect, it } from 'vitest';
import { diagnoseContrastPairs } from '@dr/color-engine';
import {
  checkContrast,
  contrastRatio,
  generateDarkTheme,
  generatePalette,
  generateScale,
  suggestFix,
} from './color-engine.js';
import { parseConfig } from './config.js';
import { SHADE_STEPS, type DesignSystemConfigV1 } from './types.js';

function baseConfig(overrides: Partial<DesignSystemConfigV1> = {}): DesignSystemConfigV1 {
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

describe('generateScale', () => {
  it('returns the base plus 11 monotonically lighter-to-darker OKLCH shades', () => {
    const scale = generateScale('#f97316');
    expect(scale.base).toBe('#f97316');
    expect(Object.keys(scale)).toHaveLength(SHADE_STEPS.length + 1);

    const lightness = SHADE_STEPS.map((step) => new Color(scale[step]).to('oklch').coords[0]);
    for (let index = 1; index < lightness.length; index++) {
      expect(lightness[index]!).toBeLessThan(lightness[index - 1]!);
    }
  });
});

describe('generatePalette', () => {
  it('derives distinct harmony roles and applies overrides with highest precedence', () => {
    const config = baseConfig({
      overrides: { 'secondary.base': '#0ea5e9', 'primary.600': '#c2410c' },
      locks: ['primary'],
    });
    const palette = generatePalette(config);

    expect(palette.roles.secondary.base).toBe('#0ea5e9');
    expect(palette.roles.primary['600']).toBe('#c2410c');
    expect(palette.roles.primary.base).toBe('#f97316');
    expect(palette.meta.locks).toEqual(['primary']);
    expect(palette.meta.theme).toBe('light');
  });

  it('changes derived colors when the harmony mode changes', () => {
    const analogous = generatePalette(baseConfig({ harmonyMode: 'analogous' }));
    const triadic = generatePalette(baseConfig({ harmonyMode: 'triadic' }));
    expect(analogous.roles.secondary.base).not.toBe(triadic.roles.secondary.base);
  });

  it('produces a dark theme that mirrors the light scale', () => {
    const palette = generatePalette(baseConfig());
    const dark = generateDarkTheme(palette);

    expect(dark.meta.theme).toBe('dark');
    expect(dark.roles.primary['50']).toBe(palette.roles.primary['950']);
    expect(dark.roles.primary['950']).toBe(palette.roles.primary['50']);
  });
});

describe('contrast helpers', () => {
  it('uses WCAG 2.1 contrast ratios', () => {
    expect(contrastRatio('#ffffff', '#000000')).toBeCloseTo(21, 1);
    expect(checkContrast('#ffffff', '#000000').level).toBe('AAA');
    expect(checkContrast('#777777', '#ffffff').aa).toBe(false);
    const [shared] = diagnoseContrastPairs([{
      id: 'mcp-check', theme: 'light', foregroundToken: 'foreground', foreground: '#777777',
      backgroundToken: 'background', background: '#ffffff', requirement: 'aa-normal-text',
    }]);
    expect(contrastRatio('#777777', '#ffffff')).toBe(shared.value);
    expect(checkContrast('#777777', '#ffffff').ratio).toBe(Math.round(shared.value! * 100) / 100);
  });

  it('suggests a nearest passing shade for a failing foreground', () => {
    const suggestion = suggestFix('#aaaaaa', '#ffffff');
    expect(checkContrast(suggestion, '#ffffff').aa).toBe(true);
  });

  it('round-trips validated configs through the engine', () => {
    const config = parseConfig(baseConfig({ baseColors: { primary: '#abc', secondary: null, accent: null } }));
    expect(config.baseColors.primary).toBe('#aabbcc');
    expect(generatePalette(config).roles.primary.base).toBe('#aabbcc');
  });
});
