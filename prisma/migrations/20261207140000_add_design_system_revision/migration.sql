-- Live sync and optimistic concurrency for palettes.
-- `revision` is bumped on every content write (web autosave or MCP tool call)
-- and is polled by open editors. `lastEditedBy` labels the writer so the UI can
-- say whether a change came from the browser or an AI client.
ALTER TABLE "DesignSystem" ADD COLUMN IF NOT EXISTS "revision" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "DesignSystem" ADD COLUMN IF NOT EXISTS "lastEditedBy" TEXT;
