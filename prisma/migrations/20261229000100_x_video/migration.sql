-- CreateTable
CREATE TABLE "XVideoJob" (
    "id" UUID NOT NULL,
    "ownerId" UUID NOT NULL,
    "botId" TEXT NOT NULL,
    "chatId" TEXT NOT NULL,
    "statusId" VARCHAR(24) NOT NULL,
    "canonicalUrl" VARCHAR(128) NOT NULL,
    "title" VARCHAR(300),
    "durationSeconds" INTEGER,
    "status" "WorkStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "partsTotal" INTEGER,
    "partsSent" INTEGER NOT NULL DEFAULT 0,
    "lastError" VARCHAR(120),
    "sourceKey" TEXT NOT NULL,
    "leaseToken" TEXT,
    "leaseUntil" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "XVideoJob_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "XVideoJob_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "XVideoJob_statusId_check" CHECK ("statusId" ~ '^[1-9][0-9]{0,19}$'),
    CONSTRAINT "XVideoJob_canonicalUrl_check" CHECK ("canonicalUrl" = 'https://x.com/i/status/' || "statusId"),
    CONSTRAINT "XVideoJob_counts_check" CHECK ("attempts" >= 0 AND "partsSent" >= 0 AND ("partsTotal" IS NULL OR "partsTotal" >= 1))
);

-- CreateIndex
CREATE UNIQUE INDEX "XVideoJob_sourceKey_key" ON "XVideoJob"("sourceKey");

-- CreateIndex
CREATE INDEX "XVideoJob_ownerId_createdAt_idx" ON "XVideoJob"("ownerId", "createdAt");

-- CreateIndex
CREATE INDEX "XVideoJob_botId_status_createdAt_idx" ON "XVideoJob"("botId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "XVideoJob_status_leaseUntil_idx" ON "XVideoJob"("status", "leaseUntil");
