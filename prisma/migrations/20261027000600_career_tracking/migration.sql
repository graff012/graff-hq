ALTER TABLE "User" ADD COLUMN "jobCounter" INTEGER NOT NULL DEFAULT 0;

CREATE TABLE "TrackedJob" (
  "id" UUID NOT NULL,
  "ownerId" UUID NOT NULL,
  "number" INTEGER NOT NULL,
  "vacancyId" VARCHAR(20) NOT NULL,
  "sourceUrl" VARCHAR(100) NOT NULL,
  "note" VARCHAR(2000) NOT NULL,
  "status" VARCHAR(20) NOT NULL DEFAULT 'SAVED',
  "sourceKey" TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "TrackedJob_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "TrackedJob_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "TrackedJob_valid_status" CHECK ("status" IN ('SAVED', 'REVIEWED', 'IGNORED', 'APPLIED')),
  CONSTRAINT "TrackedJob_valid_vacancy" CHECK ("vacancyId" ~ '^[1-9][0-9]{0,19}$')
);
CREATE UNIQUE INDEX "TrackedJob_sourceKey_key" ON "TrackedJob"("sourceKey");
CREATE UNIQUE INDEX "TrackedJob_ownerId_number_key" ON "TrackedJob"("ownerId", "number");
CREATE UNIQUE INDEX "TrackedJob_ownerId_vacancyId_key" ON "TrackedJob"("ownerId", "vacancyId");
CREATE INDEX "TrackedJob_ownerId_status_createdAt_idx" ON "TrackedJob"("ownerId", "status", "createdAt");
