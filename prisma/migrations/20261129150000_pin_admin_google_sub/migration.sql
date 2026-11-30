-- Pin existing ADMIN accounts to the Google subject they already linked.
ALTER TABLE "User" ADD COLUMN "adminGoogleId" TEXT;

UPDATE "User"
SET "adminGoogleId" = "googleId"
WHERE "role" = 'ADMIN' AND "googleId" IS NOT NULL;

CREATE UNIQUE INDEX "User_adminGoogleId_key" ON "User"("adminGoogleId");
