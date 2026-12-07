-- Personal access tokens for MCP clients. Raw token is shown once; only the
-- SHA-256 hash is stored. Scopes gate read/write tool access.
CREATE TABLE IF NOT EXISTS "McpToken" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "tokenPrefix" TEXT NOT NULL,
    "scopes" TEXT[] DEFAULT ARRAY['read', 'write']::TEXT[],
    "lastUsedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "McpToken_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "McpToken_tokenHash_key" ON "McpToken"("tokenHash");
CREATE INDEX IF NOT EXISTS "McpToken_userId_createdAt_idx" ON "McpToken"("userId", "createdAt");
CREATE INDEX IF NOT EXISTS "McpToken_userId_revokedAt_idx" ON "McpToken"("userId", "revokedAt");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'McpToken_userId_fkey') THEN
    ALTER TABLE "McpToken" ADD CONSTRAINT "McpToken_userId_fkey"
      FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
