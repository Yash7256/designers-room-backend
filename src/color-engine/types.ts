export const SHADE_STEPS = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950] as const;

export type ShadeStep = (typeof SHADE_STEPS)[number];

export const COLOR_ROLES = [
  'primary',
  'secondary',
  'accent',
  'neutral',
  'success',
  'warning',
  'error',
  'info',
  'surface',
  'background',
  'text',
  'border',
] as const;

export type ColorRole = (typeof COLOR_ROLES)[number];

export const HARMONY_MODES = [
  'complementary',
  'analogous',
  'triadic',
  'split-complementary',
  'monochrome',
] as const;

export type HarmonyMode = (typeof HARMONY_MODES)[number];

export const NEUTRAL_TINTS = ['warm', 'cool', 'neutral'] as const;
export type NeutralTint = (typeof NEUTRAL_TINTS)[number];

export const DESIGN_SYSTEM_VISIBILITIES = ['PRIVATE', 'PUBLIC'] as const;
export type DesignSystemVisibility = (typeof DESIGN_SYSTEM_VISIBILITIES)[number];

export const EXPORT_FORMATS = [
  'css-variables',
  'tailwind-v4',
  'tailwind-v3',
  'design-tokens',
  'figma',
  'png',
  'pdf',
] as const;

export type ExportFormat = (typeof EXPORT_FORMATS)[number];

export interface DesignSystemConfigV1 {
  schemaVersion: 1;
  baseColors: {
    primary: string;
    secondary: string | null;
    accent: string | null;
  };
  harmonyMode: HarmonyMode;
  overrides: Record<string, string>;
  locks: ColorRole[];
  themeModes: { light: boolean; dark: boolean };
  neutralTint: NeutralTint;
  /** Extension point for future phases; validation keeps arbitrary JSON bounded. */
  extensions?: Record<string, unknown>;
}

export type ColorScale = { base: string } & { [K in ShadeStep]: string };

export interface Palette {
  roles: Record<ColorRole, ColorScale>;
  meta: {
    schemaVersion: 1;
    harmonyMode: HarmonyMode;
    neutralTint: NeutralTint;
    locks: ColorRole[];
    theme: 'light' | 'dark';
  };
}

export interface WcagContrast {
  ratio: number;
  aa: boolean;
  aaLarge: boolean;
  aaa: boolean;
  level: 'AAA' | 'AA' | 'AA Large' | 'Fail';
}

export interface ExportResult {
  body: string | Buffer;
  contentType: string;
  extension: string;
}
