import Color from 'colorjs.io';
import { diagnoseContrastPairs } from '@dr/color-engine';
import { normalizeHex, parseConfig } from './config.js';
import {
  COLOR_ROLES,
  SHADE_STEPS,
  type ColorRole,
  type ColorScale,
  type DesignSystemConfigV1,
  type HarmonyMode,
  type Palette,
  type WcagContrast,
} from './types.js';

const LIGHTNESS_STEPS = [0.975, 0.905, 0.835, 0.765, 0.695, 0.625, 0.555, 0.485, 0.415, 0.33, 0.16] as const;
const CHROMA_FACTORS = [0.18, 0.38, 0.62, 0.82, 0.96, 1, 0.96, 0.86, 0.7, 0.48, 0.24] as const;

const HARMONY_OFFSETS: Record<HarmonyMode, [number, number]> = {
  complementary: [180, 150],
  analogous: [30, -30],
  triadic: [120, 240],
  'split-complementary': [150, 210],
  tetradic: [90, 270],
  monochrome: [0, 0],
};

function toHex(color: Color): string {
  // colorjs.io may emit shorthand hex; exports and stored overrides always use
  // the canonical six-digit lowercase form.
  return normalizeHex(
    color.toGamut({ space: 'srgb', method: 'css' }).to('srgb').toString({ format: 'hex' }),
  );
}

function oklchToHex(lightness: number, chroma: number, hue: number): string {
  return toHex(new Color('oklch', [lightness, Math.max(0, Math.min(chroma, 0.37)), hue]));
}

/** 11 OKLCH shades with even lightness steps and a natural chroma curve. */
export function generateScale(baseHex: string): ColorScale {
  const base = new Color(normalizeHex(baseHex));
  const [, chroma, hue] = base.to('oklch').coords;
  const scale: Partial<ColorScale> = { base: toHex(base) };

  SHADE_STEPS.forEach((step, index) => {
    scale[step] = oklchToHex(
      LIGHTNESS_STEPS[index]!,
      chroma * CHROMA_FACTORS[index]!,
      hue,
    );
  });

  return scale as ColorScale;
}

function deriveRoleBases(config: DesignSystemConfigV1): Record<ColorRole, string> {
  const primary = normalizeHex(config.baseColors.primary);
  const [primaryLightness, primaryChroma, primaryHue] = new Color(primary).to('oklch').coords;
  const [secondaryOffset, accentOffset] = HARMONY_OFFSETS[config.harmonyMode];
  const monochrome = config.harmonyMode === 'monochrome';

  const derive = (override: string | null, offset: number, chromaFactor: number, lightnessDelta: number) =>
    override
      ? normalizeHex(override)
      : oklchToHex(
          primaryLightness + lightnessDelta,
          primaryChroma * chromaFactor,
          primaryHue + offset,
        );

  const neutralChroma =
    config.neutralTint === 'warm' ? 0.024 : config.neutralTint === 'cool' ? 0.016 : 0.006;
  const neutralHue =
    primaryHue + (config.neutralTint === 'warm' ? 25 : config.neutralTint === 'cool' ? -25 : 0);

  return {
    primary,
    secondary: derive(config.baseColors.secondary, secondaryOffset, monochrome ? 0.6 : 0.9, monochrome ? -0.06 : 0),
    accent: derive(config.baseColors.accent, accentOffset, monochrome ? 0.35 : 0.75, monochrome ? 0.06 : 0),
    neutral: oklchToHex(0.55, neutralChroma, neutralHue),
    success: '#16a34a',
    warning: '#f59e0b',
    error: '#dc2626',
    info: '#2563eb',
    surface: oklchToHex(0.98, neutralChroma * 0.25, neutralHue),
    background: '#ffffff',
    text: oklchToHex(0.16, neutralChroma * 0.3, neutralHue),
    border: oklchToHex(0.88, neutralChroma * 0.5, neutralHue),
  };
}

/** Overrides win over generated colors; keys are `role.base` or `role.<shade>`. */
export function applyOverrides(palette: Palette, overrides: Record<string, string>): Palette {
  const roles = { ...palette.roles };
  for (const [key, value] of Object.entries(overrides)) {
    const [rawRole, rawLevel, extra] = key.split('.');
    const semanticRole = rawRole === 'semantic' ? rawLevel : undefined;
    const role = semanticRole ?? rawRole;
    const level = semanticRole ? (extra === 'base' ? 'base' : undefined) : rawLevel;
    if (!COLOR_ROLES.includes(role as ColorRole) || !level) continue;
    const target = { ...roles[role as ColorRole] };
    (target as Record<string, string>)[level] = normalizeHex(value);
    roles[role as ColorRole] = target;
  }
  return { roles, meta: { ...palette.meta } };
}

export function generatePalette(config: DesignSystemConfigV1): Palette {
  const parsed = parseConfig(config);
  const bases = deriveRoleBases(parsed);
  const roles = Object.fromEntries(
    COLOR_ROLES.map((role) => [role, generateScale(bases[role])]),
  ) as Record<ColorRole, ColorScale>;

  const palette: Palette = {
    roles,
    meta: {
      schemaVersion: 1,
      harmonyMode: parsed.harmonyMode,
      neutralTint: parsed.neutralTint,
      locks: [...parsed.locks],
      theme: 'light',
    },
  };

  const themeOverrides = parsed.extensions?.['themeOverrides'];
  const lightOverrides = typeof themeOverrides === 'object' && themeOverrides !== null
    ? (themeOverrides as Record<string, Record<string, string>>).light ?? {}
    : {};
  return applyOverrides(palette, { ...lightOverrides, ...parsed.overrides });
}

/** Dark mode mirrors the light scale around the 500 shade. */
export function generateDarkTheme(palette: Palette, config?: DesignSystemConfigV1): Palette {
  const roles = Object.fromEntries(
    COLOR_ROLES.map((role) => {
      const scale = palette.roles[role];
      return [
        role,
        {
          base: scale[950],
          50: scale[950],
          100: scale[900],
          200: scale[800],
          300: scale[700],
          400: scale[600],
          500: scale[500],
          600: scale[400],
          700: scale[300],
          800: scale[200],
          900: scale[100],
          950: scale[50],
        } satisfies ColorScale,
      ];
    }),
  ) as Record<ColorRole, ColorScale>;

  const darkPalette = { roles, meta: { ...palette.meta, theme: 'dark' as const } };
  const themeOverrides = config ? parseConfig(config).extensions?.['themeOverrides'] : undefined;
  const darkOverrides = typeof themeOverrides === 'object' && themeOverrides !== null
    ? (themeOverrides as Record<string, Record<string, string>>).dark ?? {}
    : {};
  const configOverrides = config ? parseConfig(config).overrides : {};
  return applyOverrides(darkPalette, { ...darkOverrides, ...configOverrides });
}

export function contrastRatio(foreground: string, background: string): number {
  const [diagnostic] = diagnoseContrastPairs([{
    id: 'backend-contrast-check',
    theme: 'light',
    foregroundToken: 'foreground',
    foreground: normalizeHex(foreground),
    backgroundToken: 'background',
    background: normalizeHex(background),
    requirement: 'aa-normal-text',
  }]);
  if (diagnostic.value === null) throw new TypeError('Contrast colors must be valid.');
  return diagnostic.value;
}

export function checkContrast(foreground: string, background: string): WcagContrast {
  const ratio = contrastRatio(foreground, background);
  const aa = ratio >= 4.5;
  const aaLarge = ratio >= 3;
  const aaa = ratio >= 7;
  return {
    ratio: Math.round(ratio * 100) / 100,
    aa,
    aaLarge,
    aaa,
    level: aaa ? 'AAA' : aa ? 'AA' : aaLarge ? 'AA Large' : 'Fail',
  };
}

/** Nearest lightness variant of `foreground` that reaches WCAG AA on `background`. */
export function suggestFix(foreground: string, background: string): string {
  const [originalLightness, chroma, hue] = new Color(normalizeHex(foreground)).to('oklch').coords;
  let best: { hex: string; distance: number } | undefined;

  for (let lightness = 0.02; lightness <= 0.99; lightness += 0.01) {
    const hex = oklchToHex(lightness, chroma, hue);
    if (contrastRatio(hex, background) >= 4.5) {
      const distance = Math.abs(lightness - originalLightness);
      if (!best || distance < best.distance) best = { hex, distance };
    }
  }

  if (best) return best.hex;
  return contrastRatio('#ffffff', background) >= contrastRatio('#000000', background)
    ? '#ffffff'
    : '#000000';
}
