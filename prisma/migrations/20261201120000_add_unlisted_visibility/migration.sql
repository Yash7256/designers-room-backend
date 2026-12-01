ALTER TYPE "DesignSystemVisibility" ADD VALUE IF NOT EXISTS 'UNLISTED';

UPDATE "Preset"
SET "config" = jsonb_set(
  "config",
  '{extensions}',
  COALESCE("config"->'extensions', '{}'::jsonb) || '{"colorEngineVersion":2}'::jsonb,
  true
)
WHERE "config"->'extensions'->>'colorEngineVersion' IS DISTINCT FROM '2';
