ALTER TABLE "User" ADD COLUMN "researchCounter" INTEGER NOT NULL DEFAULT 0;

CREATE TABLE "ResearchItem" (
    "id" UUID NOT NULL,
    "ownerId" UUID NOT NULL,
    "number" INTEGER NOT NULL,
    "sourceUrl" VARCHAR(2048) NOT NULL,
    "canonicalUrl" VARCHAR(2048) NOT NULL,
    "sourceDomain" VARCHAR(253) NOT NULL,
    "note" VARCHAR(2000) NOT NULL,
    "sourceKey" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ResearchItem_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ResearchItem_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "ResearchItem_sourceKey_key" ON "ResearchItem"("sourceKey");
CREATE UNIQUE INDEX "ResearchItem_ownerId_number_key" ON "ResearchItem"("ownerId", "number");
CREATE UNIQUE INDEX "ResearchItem_ownerId_canonicalUrl_key" ON "ResearchItem"("ownerId", "canonicalUrl");
CREATE INDEX "ResearchItem_ownerId_createdAt_idx" ON "ResearchItem"("ownerId", "createdAt");
