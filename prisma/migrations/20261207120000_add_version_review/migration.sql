CREATE TYPE "DesignSystemReviewStatus" AS ENUM ('DRAFT', 'IN_REVIEW', 'APPROVED', 'CHANGES_REQUESTED');

ALTER TABLE "DesignSystemVersion"
  ADD COLUMN "name" TEXT NOT NULL DEFAULT 'Version',
  ADD COLUMN "reviewStatus" "DesignSystemReviewStatus" NOT NULL DEFAULT 'DRAFT';

UPDATE "DesignSystemVersion"
SET "name" = 'Version ' || "versionNo"::TEXT;

CREATE TABLE "DesignSystemComment" (
  "id" TEXT NOT NULL,
  "versionId" TEXT NOT NULL,
  "authorId" TEXT NOT NULL,
  "body" VARCHAR(2000) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "DesignSystemComment_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "DesignSystemComment_versionId_createdAt_idx"
  ON "DesignSystemComment"("versionId", "createdAt");
CREATE INDEX "DesignSystemComment_authorId_createdAt_idx"
  ON "DesignSystemComment"("authorId", "createdAt");

ALTER TABLE "DesignSystemComment"
  ADD CONSTRAINT "DesignSystemComment_versionId_fkey"
  FOREIGN KEY ("versionId") REFERENCES "DesignSystemVersion"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "DesignSystemComment"
  ADD CONSTRAINT "DesignSystemComment_authorId_fkey"
  FOREIGN KEY ("authorId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
