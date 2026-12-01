-- CreateEnum
DO $$
BEGIN
  CREATE TYPE "DesignSystemVisibility" AS ENUM ('PRIVATE', 'PUBLIC');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END
$$;

-- CreateTable
CREATE TABLE IF NOT EXISTS "DesignSystem" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "config" JSONB NOT NULL,
    "visibility" "DesignSystemVisibility" NOT NULL DEFAULT 'PRIVATE',
    "slug" TEXT NOT NULL,
    "forkedFromId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "DesignSystem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "DesignSystemVersion" (
    "id" TEXT NOT NULL,
    "systemId" TEXT NOT NULL,
    "versionNo" INTEGER NOT NULL,
    "config" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "DesignSystemVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "Preset" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "config" JSONB NOT NULL,
    "tags" TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Preset_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "ExportLog" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "systemId" TEXT NOT NULL,
    "format" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ExportLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "DesignSystem_slug_key" ON "DesignSystem"("slug");
CREATE INDEX IF NOT EXISTS "DesignSystem_userId_updatedAt_idx" ON "DesignSystem"("userId", "updatedAt");
CREATE INDEX IF NOT EXISTS "DesignSystem_visibility_slug_idx" ON "DesignSystem"("visibility", "slug");
CREATE INDEX IF NOT EXISTS "DesignSystem_forkedFromId_idx" ON "DesignSystem"("forkedFromId");
CREATE UNIQUE INDEX IF NOT EXISTS "DesignSystemVersion_systemId_versionNo_key" ON "DesignSystemVersion"("systemId", "versionNo");
CREATE INDEX IF NOT EXISTS "DesignSystemVersion_systemId_createdAt_idx" ON "DesignSystemVersion"("systemId", "createdAt");
CREATE INDEX IF NOT EXISTS "Preset_name_idx" ON "Preset"("name");
CREATE INDEX IF NOT EXISTS "ExportLog_userId_createdAt_idx" ON "ExportLog"("userId", "createdAt");
CREATE INDEX IF NOT EXISTS "ExportLog_systemId_idx" ON "ExportLog"("systemId");

-- AddForeignKey
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'DesignSystem_userId_fkey') THEN
    ALTER TABLE "DesignSystem" ADD CONSTRAINT "DesignSystem_userId_fkey"
      FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'DesignSystem_forkedFromId_fkey') THEN
    ALTER TABLE "DesignSystem" ADD CONSTRAINT "DesignSystem_forkedFromId_fkey"
      FOREIGN KEY ("forkedFromId") REFERENCES "DesignSystem"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'DesignSystemVersion_systemId_fkey') THEN
    ALTER TABLE "DesignSystemVersion" ADD CONSTRAINT "DesignSystemVersion_systemId_fkey"
      FOREIGN KEY ("systemId") REFERENCES "DesignSystem"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ExportLog_userId_fkey') THEN
    ALTER TABLE "ExportLog" ADD CONSTRAINT "ExportLog_userId_fkey"
      FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ExportLog_systemId_fkey') THEN
    ALTER TABLE "ExportLog" ADD CONSTRAINT "ExportLog_systemId_fkey"
      FOREIGN KEY ("systemId") REFERENCES "DesignSystem"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END
$$;

-- Seed curated presets. They use config schema v1 and are safe to re-run.
INSERT INTO "Preset" ("id", "name", "config", "tags")
VALUES
  ('preset-sunset-analogous', 'Sunset Analogous', '{"schemaVersion":1,"baseColors":{"primary":"#f97316","secondary":null,"accent":null},"harmonyMode":"analogous","overrides":{},"locks":[],"themeModes":{"light":true,"dark":true},"neutralTint":"warm"}', ARRAY['warm','analogous','starter']),
  ('preset-ocean-complementary', 'Ocean Complementary', '{"schemaVersion":1,"baseColors":{"primary":"#0284c7","secondary":null,"accent":null},"harmonyMode":"complementary","overrides":{},"locks":[],"themeModes":{"light":true,"dark":true},"neutralTint":"cool"}', ARRAY['cool','complementary','starter']),
  ('preset-violet-triadic', 'Violet Triadic', '{"schemaVersion":1,"baseColors":{"primary":"#7c3aed","secondary":null,"accent":null},"harmonyMode":"triadic","overrides":{},"locks":[],"themeModes":{"light":true,"dark":true},"neutralTint":"cool"}', ARRAY['violet','triadic','starter']),
  ('preset-forest-split', 'Forest Split Complementary', '{"schemaVersion":1,"baseColors":{"primary":"#15803d","secondary":null,"accent":null},"harmonyMode":"split-complementary","overrides":{},"locks":[],"themeModes":{"light":true,"dark":true},"neutralTint":"neutral"}', ARRAY['green','split-complementary','starter'])
ON CONFLICT ("id") DO NOTHING;
