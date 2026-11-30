import { describe, expect, it } from 'vitest';
import vercelConfig from '../vercel.json' with { type: 'json' };

describe('vercel.json serverless configuration', () => {
  it('deploys to the explicit region', () => {
    expect(vercelConfig.regions).toEqual(['sin1']);
  });

  it('sets an explicit function timeout', () => {
    expect(vercelConfig.functions['api/index.ts'].maxDuration).toBe(60);
  });

  it('runs the cleanup cron daily with a pinned path', () => {
    expect(vercelConfig.crons).toEqual([
      { path: '/internal/cleanup', schedule: '0 2 * * *' },
    ]);
  });

  it('keeps the canonical host redirects', () => {
    expect(vercelConfig.redirects).toHaveLength(2);
    for (const redirect of vercelConfig.redirects) {
      expect(redirect.destination).toBe('https://designersroom.anviklabs.site/:path*');
      expect(redirect.statusCode).toBe(301);
    }
  });
});
