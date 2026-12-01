# Design System Builder: Implementation Plan

Feature of Designers Room. Phase 1 = Color System Builder.

---

## Product Summary

An interface where anyone builds a design system. The system auto-generates; the user can override anything. Output is extractable and downloadable.

**Principles**
- Auto-generate by default, override anywhere
- Backend stores config, not computed colors
- Color math runs client-side; server is the source of truth only for exports
- Guest mode works with zero API calls; login unlocks save/export
- Schema is extensible so phases 2-3 need no migration

---

## Phase 0: Foundations (Week 1)

**Goal:** lock decisions before building.

- Define color roles: primary, secondary, accent, neutral, semantic (success / warning / error / info), surface, background, text, border
- Define shade scale: 50, 100, 200 ... 900, 950
- Pick color engine: OKLCH (use `culori` or `colorjs.io`)
- Define harmony modes: complementary, analogous, triadic, split-complementary, monochrome
- Write config JSON schema v1 (see below)
- Create shared package `@dr/color-engine` (pure functions, used by both client and server)
- Wireframe builder layout (controls left, live preview right)

**Config schema v1**

```json
{
  "schemaVersion": 1,
  "baseColors": { "primary": "#f97316", "secondary": null, "accent": null },
  "harmonyMode": "analogous",
  "overrides": { "secondary.base": "#0ea5e9", "primary.600": "#c2410c" },
  "locks": ["primary"],
  "themeModes": { "light": true, "dark": true },
  "neutralTint": "warm"
}
```

**Exit criteria:** schema signed off, engine package scaffolded, wireframes approved.

---

## Phase 1: Color Engine + Builder UI, Client Only (Weeks 2-3)

**Goal:** a fully working builder with no backend. Guests can use it.

**Engine (`@dr/color-engine`)**
- `generateScale(baseHex)` returns 11 shades in OKLCH with even lightness steps
- `generatePalette(config)` returns all roles + scales
- `generateDarkTheme(palette)` returns dark mode mapping
- `applyOverrides(palette, overrides)`
- `contrastRatio(a, b)` plus WCAG AA/AAA check
- `suggestFix(fg, bg)` returns the nearest passing shade
- Unit tests: scale monotonicity, contrast correctness, override precedence

**Builder UI**
- Base color input: picker, hex, OKLCH sliders
- Preset palette picker + random generate
- Harmony mode selector
- Per-role manual override (base level and individual shade level)
- Lock/unlock per color; "Regenerate" only changes unlocked colors
- "Edited" indicator + reset-to-auto per color
- Light/dark toggle
- Live preview panel: buttons, cards, form inputs, navbar, alerts, text hierarchy
- Contrast checker panel with warnings (non-blocking) and one-click fix
- Undo/redo (client-side history stack)
- State in URL hash or localStorage so a refresh doesn't lose work

**Exit criteria:** user can build, tweak and preview a full palette in-browser; contrast warnings work; no network calls.

---

## Phase 2: Export (Week 4)

**Goal:** extract and download the system.

**Formats**
- CSS variables (`:root` + `.dark`)
- Tailwind v4 `@theme` block
- Tailwind v3 `tailwind.config.js` colors
- W3C design tokens JSON
- Figma variables/tokens JSON
- PNG / PDF palette sheet

**Approach**
- Client-side exports first (fast, no backend dependency): generate from the shared engine and trigger a file download
- Export modal: format tabs, copy button, download button, code preview
- Analytics events per format to see what people use

**Exit criteria:** all formats download correctly; spot-check imports in a real Tailwind project and Figma.

---

## Phase 3: Backend, Save and Share (Weeks 5-6)

**Goal:** persistence, accounts, public links.

**Module layout (NestJS)**
- `design-systems`: CRUD
- `presets`: curated palettes
- `share`: public view by slug
- `exports`: server-side generation (optional, see Phase 4)

**Tables (PostgreSQL)**

| Table | Key columns |
|---|---|
| `design_systems` | id, user_id, name, config (JSONB), visibility, slug, forked_from_id, created_at, updated_at |
| `design_system_versions` | id, system_id, version_no, config (JSONB), created_at |
| `presets` | id, name, config (JSONB), tags, created_at |

**Endpoints**
- `POST /design-systems`
- `GET /design-systems` (list mine)
- `GET | PATCH | DELETE /design-systems/:id`
- `POST /design-systems/:id/fork`
- `GET /s/:slug` (public, cacheable)
- `GET /presets`

**Rules**
- Validate config with zod / class-validator: hex format, known role names, max size (~20 KB), supported `schemaVersion`
- Slugs via nanoid (unguessable, short)
- Autosave: client debounce ~2s, `PATCH` config only
- Version snapshot only on explicit save or every N edits
- Rate limits on save, fork, export (per user and per IP)
- Cache public views and presets (CDN or Redis)

**Frontend**
- Login gate on Save / Export (guests keep working)
- "My design systems" dashboard
- Share modal: visibility toggle + copy link
- Public view page `/s/:slug` with "Fork and edit" CTA

**Exit criteria:** user can sign in, save, reopen, share and fork a palette.

---

## Phase 4: Server-Side Exports + Gating (Week 7)

**Goal:** single source of truth for exports, ready for monetization.

- `GET /design-systems/:id/export?format=...` using the shared engine
- Rate limit and quota exports per user
- Optional: gate premium formats (Figma, PDF sheet) behind a plan
- Export history (what was downloaded, when)

**Exit criteria:** server exports match client previews byte-for-byte; quotas enforced.

---

## Phase 5: Polish and Launch (Week 8)

- Accessibility pass on the builder itself (keyboard nav, focus, ARIA, color-blind simulation toggle)
- Performance: memoize palette generation, keep UI at 60fps while dragging sliders
- Onboarding: first-run tooltip tour, 3-4 starter presets
- Empty, loading and error states
- SEO landing page for the tool (`/tools/color-system-builder`)
- Analytics funnel: open builder → edit → export → signup
- Tie into Lab / Challenge: a "design system" challenge using the builder
- Soft launch to early users, collect feedback

---

## Later Phases (Out of Scope for Now)

| Phase | Adds |
|---|---|
| 2.0 | Typography scale (font pairs, size ratios, line heights) |
| 2.1 | Spacing, radius, shadow, border tokens |
| 2.2 | Component previews/library (buttons, inputs, cards) mapped to tokens |
| 2.3 | Full-system export (all tokens in one package) |
| 3.0 | Community: public gallery, likes, forks, trending systems |
| 3.1 | Import from existing (paste CSS / Tailwind / Figma tokens) |
| 3.2 | Team workspaces, versioning UI, AI-assisted palette suggestions |

---

## Risks and Mitigations

| Risk | Mitigation |
|---|---|
| Generated shades look muddy or uneven | OKLCH, tune lightness/chroma curves, test with 20+ base colors |
| Config schema changes break saved palettes | `schemaVersion` + migration functions from day one |
| Client/server export drift | One shared package used by both |
| Arbitrary JSON abuse | Strict validation, size cap, rate limits |
| Scope creep into typography/components | Hold phase 1 strictly to color |

---

## Success Metrics

- Builder opens → palette exported (conversion rate)
- Guest → signed-up user rate
- Saved systems per active user
- Share link opens / forks
- Most-used export format
