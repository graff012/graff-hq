DROP TABLE "HhProposal";

CREATE TABLE "HhAlertMessage" (
  "id" UUID NOT NULL,
  "ownerId" UUID NOT NULL,
  "gmailId" VARCHAR(128) NOT NULL,
  "processedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "found" INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT "HhAlertMessage_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "HhAlertMessage_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "HhAlertMessage_ownerId_gmailId_key" ON "HhAlertMessage"("ownerId", "gmailId");

CREATE TABLE "HhAlertVacancy" (
  "id" UUID NOT NULL,
  "ownerId" UUID NOT NULL,
  "vacancyId" VARCHAR(20) NOT NULL,
  "title" VARCHAR(300) NOT NULL,
  "url" VARCHAR(1000) NOT NULL,
  "gmailId" VARCHAR(128) NOT NULL,
  "foundAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "notifiedAt" TIMESTAMPTZ(3),
  CONSTRAINT "HhAlertVacancy_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "HhAlertVacancy_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "HhAlertVacancy_valid_id" CHECK ("vacancyId" ~ '^[1-9][0-9]{0,19}$')
);
CREATE UNIQUE INDEX "HhAlertVacancy_ownerId_vacancyId_key" ON "HhAlertVacancy"("ownerId", "vacancyId");
CREATE INDEX "HhAlertVacancy_ownerId_foundAt_idx" ON "HhAlertVacancy"("ownerId", "foundAt");
