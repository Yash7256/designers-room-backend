export const SHADE_STEPS = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950] as const;
export type ShadeStep = (typeof SHADE_STEPS)[number];
export const SCALE_ROLES = ['primary', 'secondary', 'accent', 'neutral'] as const;
export const SEMANTIC_NAMES = ['success', 'warning', 'error', 'info'] as const;
export const COLOR_ROLES = ['primary', 'secondary', 'accent', 'neutral', 'success', 'warning', 'error', 'info', 'surface', 'background', 'text', 'border'] as const;
export type ColorRole = (typeof COLOR_ROLES)[number];
export const CONFIG_LOCK_ROLES = [...COLOR_ROLES, 'primary', 'secondary', 'accent', 'neutral', 'semantic', 'semantic.success', 'semantic.warning', 'semantic.error', 'semantic.info'] as const;
export type ConfigLockRole = (typeof CONFIG_LOCK_ROLES)[number];
export const HARMONY_MODES = ['complementary', 'analogous', 'triadic', 'split-complementary', 'tetradic', 'monochrome'] as const;
export type HarmonyMode = (typeof HARMONY_MODES)[number];
export const NEUTRAL_TINTS = ['warm', 'cool', 'neutral'] as const;
export type NeutralTint = (typeof NEUTRAL_TINTS)[number];
export const DESIGN_SYSTEM_VISIBILITIES = ['PRIVATE', 'PUBLIC', 'UNLISTED'] as const;
export type DesignSystemVisibility = (typeof DESIGN_SYSTEM_VISIBILITIES)[number];
export const API_VISIBILITIES = ['private', 'public', 'unlisted'] as const;
export type ApiVisibility = (typeof API_VISIBILITIES)[number];
export const EXPORT_FORMATS = ['css-variables', 'tailwind-v4', 'tailwind-v3', 'design-tokens', 'figma', 'png', 'pdf'] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];
export const CANONICAL_EXPORT_FORMATS = ['css', 'tailwind-v4', 'dtcg', 'figma', 'png', 'pdf'] as const;
export type CanonicalExportFormat = (typeof CANONICAL_EXPORT_FORMATS)[number];
export const EXPORT_REQUEST_FORMATS = [...CANONICAL_EXPORT_FORMATS, 'tailwind', 'json', 'css-variables', 'tailwind-v3', 'design-tokens'] as const;
export type ExportRequestFormat = (typeof EXPORT_REQUEST_FORMATS)[number];
export interface DesignSystemConfigV1 {
  schemaVersion: 1;
  engineVersion?: 1 | 2;
  baseColors: { primary: string; secondary: string | null; accent: string | null };
  harmonyMode: HarmonyMode;
  overrides: Record<string, string>;
  locks: ConfigLockRole[];
  themeModes: { light: boolean; dark: boolean };
  neutralTint: NeutralTint;
  extensions?: Record<string, unknown>;
}
export type ColorScale = { base: string } & { [K in ShadeStep]: string };
export interface Palette { roles: Record<ColorRole, ColorScale>; meta: { schemaVersion: 1; harmonyMode: HarmonyMode; neutralTint: NeutralTint; locks: ConfigLockRole[]; theme: 'light' | 'dark' } }
export interface PaletteV2 {
  engineVersion: 2;
  roles: Record<(typeof SCALE_ROLES)[number], ColorScale>;
  semantic: Record<(typeof SEMANTIC_NAMES)[number], string>;
  tokens: { background: string; surface: string };
  /** Display P3 equivalents used only by serializers that can preserve a CSS fallback. */
  displayP3: {
    roles: Record<(typeof SCALE_ROLES)[number], ColorScale>;
    semantic: Record<(typeof SEMANTIC_NAMES)[number], string>;
    tokens: { background: string; surface: string };
  };
  meta: Palette['meta'];
}
export interface WcagContrast { ratio: number; aa: boolean; aaLarge: boolean; aaa: boolean; level: 'AAA' | 'AA' | 'AA Large' | 'Fail' }
export interface ExportResult { body: string | Buffer; contentType: string; extension: string }
