-- Community engagement used by the personalized dashboard:
--   * viewCount on public designs
--   * likes on designs
--   * follower relationships between users
-- All statements are idempotent so the migration can be re-run safely.

ALTER TABLE "DesignSystem" ADD COLUMN IF NOT EXISTS "viewCount" INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS "DesignSystemLike" (
    "id" TEXT NOT NULL,
    "systemId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "DesignSystemLike_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "UserFollow" (
    "id" TEXT NOT NULL,
    "followerId" TEXT NOT NULL,
    "followingId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "UserFollow_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "DesignSystemLike_systemId_userId_key"
  ON "DesignSystemLike"("systemId", "userId");
CREATE INDEX IF NOT EXISTS "DesignSystemLike_systemId_createdAt_idx"
  ON "DesignSystemLike"("systemId", "createdAt");
CREATE INDEX IF NOT EXISTS "DesignSystemLike_userId_createdAt_idx"
  ON "DesignSystemLike"("userId", "createdAt");

CREATE UNIQUE INDEX IF NOT EXISTS "UserFollow_followerId_followingId_key"
  ON "UserFollow"("followerId", "followingId");
CREATE INDEX IF NOT EXISTS "UserFollow_followingId_createdAt_idx"
  ON "UserFollow"("followingId", "createdAt");
CREATE INDEX IF NOT EXISTS "UserFollow_followerId_createdAt_idx"
  ON "UserFollow"("followerId", "createdAt");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'DesignSystemLike_systemId_fkey') THEN
    ALTER TABLE "DesignSystemLike" ADD CONSTRAINT "DesignSystemLike_systemId_fkey"
      FOREIGN KEY ("systemId") REFERENCES "DesignSystem"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'DesignSystemLike_userId_fkey') THEN
    ALTER TABLE "DesignSystemLike" ADD CONSTRAINT "DesignSystemLike_userId_fkey"
      FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'UserFollow_followerId_fkey') THEN
    ALTER TABLE "UserFollow" ADD CONSTRAINT "UserFollow_followerId_fkey"
      FOREIGN KEY ("followerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'UserFollow_followingId_fkey') THEN
    ALTER TABLE "UserFollow" ADD CONSTRAINT "UserFollow_followingId_fkey"
      FOREIGN KEY ("followingId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END
$$;
