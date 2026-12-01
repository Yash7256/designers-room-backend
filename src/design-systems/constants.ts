export const SHARE_CACHE_PREFIX = 'design-system:share:';
export const SHARE_CACHE_TTL_SECONDS = 60;
export const PRESETS_CACHE_KEY = 'design-system:presets';
export const PRESETS_CACHE_TTL_SECONDS = 300;

export function shareCacheKey(slug: string): string {
  return `${SHARE_CACHE_PREFIX}${slug}`;
}
