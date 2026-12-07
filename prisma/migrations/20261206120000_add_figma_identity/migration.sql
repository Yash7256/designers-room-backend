-- Additional login provider. Google remains the only provider allowed to
-- authenticate ADMIN accounts, so no admin pin column is added for Figma.
ALTER TABLE "User" ADD COLUMN "figmaId" TEXT;

CREATE UNIQUE INDEX "User_figmaId_key" ON "User"("figmaId");
