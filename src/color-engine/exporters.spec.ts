import { describe, expect, it } from 'vitest';
import { generatePalette } from './color-engine.js';
import { parseConfig } from './config.js';
import { generateDarkPaletteShared, generatePaletteShared, parseConfigShared } from './engine-bridge.js';
import { convertColorSpace, isInP3Gamut } from '@dr/color-engine';
import { exportDesignSystem, exportFilename } from './exporters.js';
import { EXPORT_FORMATS, type DesignSystemConfigV1, type ExportFormat } from './types.js';

function setup() {
  const raw: DesignSystemConfigV1 = {
    schemaVersion: 1,
    baseColors: { primary: '#f97316', secondary: null, accent: null },
    harmonyMode: 'analogous',
    overrides: {},
    locks: [],
    themeModes: { light: true, dark: true },
    neutralTint: 'warm',
  };
  const config = parseConfig(raw);
  return { config, palette: generatePalette(config) };
}

function exportAs(format: ExportFormat) {
  const { config, palette } = setup();
  return exportDesignSystem(config, palette, format);
}

describe('text exporters', () => {
  it('exports CSS variables for light and dark themes', () => {
    const result = exportAs('css-variables');
    expect(result.contentType).toContain('text/css');
    const css = result.body as string;
    expect(css).toContain(':root {');
    expect(css).toContain('.dark {');
    expect(css).toContain('--color-primary-600:');
    expect(css).not.toContain('color(display-p3');
  });

  it('exports Tailwind v4 and v3 configs', () => {
    expect(exportAs('tailwind-v4').body).toContain('@theme');
    const v3 = exportAs('tailwind-v3').body as string;
    expect(v3).toContain('module.exports');
    expect(v3).toContain("DEFAULT: '#");
    expect(v3).toContain('dark:');
  });

  it('exports parseable design token and Figma JSON', () => {
    const tokens = JSON.parse(exportAs('design-tokens').body as string) as Record<string, unknown>;
    expect(tokens).toHaveProperty('color.light.primary.600.$value');

    const figma = JSON.parse(exportAs('figma').body as string) as Record<string, unknown>;
    expect(figma).toHaveProperty('variables.dark.primary/600.value');
  });

  it('omits dark blocks when dark mode is disabled', () => {
    const { config, palette } = setup();
    config.themeModes.dark = false;
    const css = exportDesignSystem(config, palette, 'css-variables').body as string;
    expect(css).not.toContain('.dark {');
  });
});

describe('V2 canonical scalar token exports', () => {
  it('keeps semantic, background, and surface values scalar in every text format', () => {
    const config = parseConfigShared({
      schemaVersion: 1,
      engineVersion: 2,
      baseColors: { primary: '#f97316', secondary: null, accent: null },
      harmonyMode: 'analogous',
      overrides: {},
      locks: [],
      themeModes: { light: true, dark: true },
      neutralTint: 'warm',
      extensions: { colorEngineVersion: 2 },
    });
    const palette = generatePaletteShared(config);
    if (!('engineVersion' in palette)) throw new Error('Expected V2 palette');
    const semantic = palette.semantic.success;
    const background = palette.tokens.background;
    const surface = palette.tokens.surface;

    const css = exportDesignSystem(config, palette, 'css-variables').body as string;
    expect(css).toContain(`--color-semantic-success: ${semantic};`);
    expect(css).toContain(`--color-background: ${background};`);
    expect(css).toContain(`--color-surface: ${surface};`);
    expect(css).not.toContain('--color-semantic-success-500:');

    const tailwindV4 = exportDesignSystem(config, palette, 'tailwind-v4').body as string;
    expect(tailwindV4).toContain(`--color-semantic-success: ${semantic};`);
    expect(tailwindV4).toContain(`--color-background: ${background};`);
    const tailwindV3 = exportDesignSystem(config, palette, 'tailwind-v3').body as string;
    expect(tailwindV3).toContain(`'success': '${semantic}'`);
    expect(tailwindV3).toContain(`background: '${background}'`);
    expect(tailwindV3).not.toContain("'success': {");

    const dtcg = JSON.parse(exportDesignSystem(config, palette, 'design-tokens').body as string) as Record<string, unknown>;
    expect(dtcg).toHaveProperty('color.light.semantic.success.$value.hex', semantic);
    expect(dtcg).toHaveProperty('color.light.background.$value.hex', background);
    expect(dtcg).toHaveProperty('color.light.surface.$value.hex', surface);
    expect(dtcg).toHaveProperty('color.light.semantic.success.$value.colorSpace', 'display-p3');
    expect(dtcg).toHaveProperty('$schema', 'https://www.designtokens.org/schemas/2025.10/format.json');
    expect(dtcg).not.toHaveProperty('color.light.semantic.success.500');

    const figma = JSON.parse(exportDesignSystem(config, palette, 'figma').body as string) as Record<string, unknown>;
    expect(figma).toHaveProperty('variables.light.semantic/success.value', semantic);
    expect(figma).toHaveProperty('variables.light.background.value', background);
    expect(figma).toHaveProperty('variables.light.surface.value', surface);
    expect(figma).not.toHaveProperty('variables.light.semantic/success/500');
  });

  it('keeps sRGB fallbacks and adds P3 overrides only to CSS-capable V2 exports', () => {
    const config = parseConfigShared({
      schemaVersion: 1,
      engineVersion: 2,
      baseColors: { primary: '#f97316', secondary: null, accent: null },
      harmonyMode: 'analogous',
      overrides: { 'primary.700': '#123456', 'semantic.error.base': '#ab1234', 'surface.base': '#fefefe' },
      locks: [],
      themeModes: { light: true, dark: true },
      neutralTint: 'warm',
      extensions: { colorEngineVersion: 2, themeOverrides: { dark: { 'primary.700': '#234567' } } },
    });
    const light = generatePaletteShared(config);
    if (!('engineVersion' in light)) throw new Error('Expected V2 palette');
    const darkConfig = parseConfigShared({
      ...config,
      overrides: { 'semantic.error.base': '#ab1234', 'surface.base': '#fefefe' },
      extensions: { colorEngineVersion: 2, themeOverrides: { dark: { 'primary.700': '#234567' } } },
    });
    const darkLight = generatePaletteShared(darkConfig);
    const dark = generateDarkPaletteShared(darkLight, darkConfig);
    if (!('engineVersion' in dark)) throw new Error('Expected V2 palette');
    expect(light.roles.primary[700]).toBe('#123456');
    expect(light.displayP3.roles.primary[700]).toBe(convertColorSpace('#123456', 'srgb', 'display-p3'));
    expect(isInP3Gamut(light.displayP3.roles.primary[700])).toBe(true);
    expect(light.displayP3.semantic.error).toBe(convertColorSpace('#ab1234', 'srgb', 'display-p3'));
    expect(light.displayP3.tokens.surface).toBe(convertColorSpace('#fefefe', 'srgb', 'display-p3'));

    const css = exportDesignSystem(config, light, 'css-variables').body as string;
    expect(css).toContain(`--color-primary-700: #123456;`);
    expect(css).toContain('@supports (color: color(display-p3 1 1 1))');
    expect(css).toContain(`--color-primary-700: ${light.displayP3.roles.primary[700]};`);
    expect(css).toContain(`--color-semantic-error: ${light.displayP3.semantic.error};`);
    expect(css).toContain(`--color-surface: ${light.displayP3.tokens.surface};`);

    const tailwindV4 = exportDesignSystem(config, light, 'tailwind-v4').body as string;
    expect(tailwindV4).toContain(`--color-primary-700: ${light.displayP3.roles.primary[700]};`);
    const tailwindV3 = exportDesignSystem(config, light, 'tailwind-v3').body as string;
    expect(tailwindV3).toContain("'700': '#123456'");
    expect(tailwindV3).not.toContain('color(display-p3');
    const dtcg = exportDesignSystem(config, light, 'design-tokens').body as string;
    const dtcgDocument = JSON.parse(dtcg) as Record<string, unknown>;
    expect(dtcgDocument).toHaveProperty('color.light.roles.primary.700.$value.colorSpace', 'display-p3');
    expect(dtcgDocument).toHaveProperty('color.light.roles.primary.700.$value.hex', '#123456');
    expect(dtcgDocument).toHaveProperty('color.light.semantic.error.$value.colorSpace', 'display-p3');
    expect(dtcgDocument).toHaveProperty('color.light.surface.$value.hex', '#fefefe');
    const figma = exportDesignSystem(config, light, 'figma').body as string;
    const figmaDocument = JSON.parse(figma) as Record<string, unknown>;
    expect(figmaDocument).toHaveProperty('variables.light.primary/700.value', '#123456');
    expect(figmaDocument).toHaveProperty('variables.light.primary/700.sourceColor.colorSpace', 'DISPLAY_P3');
    expect(figmaDocument).toHaveProperty('variables.light.semantic/error.sourceColor.colorSpace', 'DISPLAY_P3');
    expect(figmaDocument).toHaveProperty('variables.light.surface.sourceColor.colorSpace', 'DISPLAY_P3');
    const p3Components = light.displayP3.roles.primary[700].match(/^color\(display-p3\s+([0-9.]+)\s+([0-9.]+)\s+([0-9.]+)\)$/)!.slice(1).map(Number);
    expect(figmaDocument).toHaveProperty('variables.light.primary/700.value', light.roles.primary[700]);
    expect(figmaDocument).toHaveProperty('variables.light.primary/700.sourceColor.components', p3Components);
    expect(dark.roles.primary[700]).toBe('#234567');
    expect(dark.displayP3.roles.primary[700]).toBe(convertColorSpace('#234567', 'srgb', 'display-p3'));
    const darkCss = exportDesignSystem(darkConfig, darkLight, 'css-variables').body as string;
    expect(darkCss).toContain(`.dark {`);
    expect(darkCss).toContain(`--color-primary-700: ${dark.displayP3.roles.primary[700]};`);
    const darkDtcg = JSON.parse(exportDesignSystem(darkConfig, darkLight, 'design-tokens').body as string) as Record<string, unknown>;
    expect(darkDtcg).toHaveProperty('color.dark.roles.primary.700.$value.colorSpace', 'display-p3');
    expect(darkDtcg).toHaveProperty('color.dark.roles.primary.700.$value.hex', '#234567');
    const darkFigma = JSON.parse(exportDesignSystem(darkConfig, darkLight, 'figma').body as string) as Record<string, unknown>;
    expect(darkFigma).toHaveProperty('variables.dark.primary/700.sourceColor.colorSpace', 'DISPLAY_P3');
  });
});

describe('binary exporters', () => {
  it('writes a valid PNG signature and IHDR dimensions', () => {
    const result = exportAs('png');
    const png = result.body as Buffer;
    expect(result.contentType).toBe('image/png');
    expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
    expect(png.toString('ascii', 12, 16)).toBe('IHDR');
    expect(png.readUInt32BE(16)).toBeGreaterThan(0);
    expect(png.readUInt32BE(20)).toBeGreaterThan(0);
  });

  it('writes a complete PDF document', () => {
    const result = exportAs('pdf');
    const pdf = result.body as Buffer;
    expect(result.contentType).toBe('application/pdf');
    expect(pdf.subarray(0, 8).toString('ascii')).toBe('%PDF-1.4');
    expect(pdf.toString('latin1').trimEnd().endsWith('%%EOF')).toBe(true);
    expect(pdf.toString('latin1')).toContain('Designers Room Color System');
  });
});

describe('export metadata', () => {
  it('covers every declared format', () => {
    for (const format of EXPORT_FORMATS) {
      const result = exportAs(format);
      expect(result.extension).toBeTruthy();
      expect(result.body.length).toBeGreaterThan(0);
    }
  });

  it('sanitizes filenames', () => {
    expect(exportFilename('My / Cool System!', 'css-variables')).toBe('My-Cool-System.css');
  });
});
