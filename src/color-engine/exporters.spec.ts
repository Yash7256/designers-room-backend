import { describe, expect, it } from 'vitest';
import { generatePalette } from './color-engine.js';
import { parseConfig } from './config.js';
import { generatePaletteShared, parseConfigShared } from './engine-bridge.js';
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
    expect(dtcg).toHaveProperty('color.light.semantic.success.$value', semantic);
    expect(dtcg).toHaveProperty('color.light.background.$value', background);
    expect(dtcg).toHaveProperty('color.light.surface.$value', surface);
    expect(dtcg).not.toHaveProperty('color.light.semantic.success.500');

    const figma = JSON.parse(exportDesignSystem(config, palette, 'figma').body as string) as Record<string, unknown>;
    expect(figma).toHaveProperty('variables.light.semantic/success.value', semantic);
    expect(figma).toHaveProperty('variables.light.background.value', background);
    expect(figma).toHaveProperty('variables.light.surface.value', surface);
    expect(figma).not.toHaveProperty('variables.light.semantic/success/500');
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
