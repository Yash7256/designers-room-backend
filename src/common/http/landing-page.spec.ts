import { describe, expect, it } from 'vitest';
import { LANDING_PAGE_HTML, LANDING_PAGE_ROBOTS_HEADER } from './landing-page.js';

describe('static API landing page', () => {
  it('renders fully without any client-side API calls', () => {
    expect(LANDING_PAGE_HTML).not.toMatch(/<script\b/i);
    expect(LANDING_PAGE_HTML).not.toMatch(/\bfetch\s*\(/i);
    expect(LANDING_PAGE_HTML).not.toMatch(/XMLHttpRequest/i);
    expect(LANDING_PAGE_HTML).toContain('<h1>Designer\'s Room API</h1>');
  });

  it('keeps the noindex robots directive', () => {
    expect(LANDING_PAGE_HTML).toContain(
      `<meta name="robots" content="${LANDING_PAGE_ROBOTS_HEADER}" />`,
    );
  });
});
