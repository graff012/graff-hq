CREATE TABLE "CareerAlert" (
  "ownerId" UUID NOT NULL,
  "botId" TEXT NOT NULL,
  "query" VARCHAR(200) NOT NULL,
  "enabled" BOOLEAN NOT NULL DEFAULT FALSE,
  "initialized" BOOLEAN NOT NULL DEFAULT FALSE,
  "version" INTEGER NOT NULL DEFAULT 1,
  "nextScanAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lastError" VARCHAR(80),
  "updatedAt" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "CareerAlert_pkey" PRIMARY KEY ("ownerId"),
  CONSTRAINT "CareerAlert_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "CareerAlert_version_positive" CHECK ("version" > 0)
);
CREATE INDEX "CareerAlert_botId_enabled_nextScanAt_idx" ON "CareerAlert"("botId", "enabled", "nextScanAt");

CREATE TABLE "CareerAlertNotice" (
  "id" UUID NOT NULL,
  "ownerId" UUID NOT NULL,
  "botId" TEXT NOT NULL,
  "version" INTEGER NOT NULL,
  "vacancyId" VARCHAR(20) NOT NULL,
  "text" VARCHAR(3500),
  "status" "WorkStatus" NOT NULL DEFAULT 'PENDING',
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CareerAlertNotice_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "CareerAlertNotice_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "CareerAlertNotice_version_positive" CHECK ("version" > 0),
  CONSTRAINT "CareerAlertNotice_vacancy_id" CHECK ("vacancyId" ~ '^[1-9][0-9]{0,19}$')
);
CREATE UNIQUE INDEX "CareerAlertNotice_ownerId_vacancyId_key" ON "CareerAlertNotice"("ownerId", "vacancyId");
CREATE INDEX "CareerAlertNotice_botId_status_createdAt_idx" ON "CareerAlertNotice"("botId", "status", "createdAt");
ALTER TABLE "OutboundMessage" ADD COLUMN "careerAlertNoticeId" UUID;
CREATE UNIQUE INDEX "OutboundMessage_careerAlertNoticeId_key" ON "OutboundMessage"("careerAlertNoticeId");
ALTER TABLE "OutboundMessage" ADD CONSTRAINT "OutboundMessage_careerAlertNoticeId_fkey"
  FOREIGN KEY ("careerAlertNoticeId") REFERENCES "CareerAlertNotice"("id") ON DELETE CASCADE ON UPDATE CASCADE;
