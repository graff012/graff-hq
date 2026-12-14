-- CreateTable
CREATE TABLE "YoutubeAudioJob" (
    "id" UUID NOT NULL,
    "ownerId" UUID NOT NULL,
    "botId" TEXT NOT NULL,
    "chatId" TEXT NOT NULL,
    "videoId" VARCHAR(16) NOT NULL,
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

    CONSTRAINT "YoutubeAudioJob_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "YoutubeAudioJob_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "YoutubeAudioJob_videoId_check" CHECK ("videoId" ~ '^[A-Za-z0-9_-]{11}$'),
    CONSTRAINT "YoutubeAudioJob_canonicalUrl_check" CHECK ("canonicalUrl" = 'https://www.youtube.com/watch?v=' || "videoId"),
    CONSTRAINT "YoutubeAudioJob_counts_check" CHECK ("attempts" >= 0 AND "partsSent" >= 0 AND ("partsTotal" IS NULL OR "partsTotal" >= 1))
);

-- CreateIndex
CREATE UNIQUE INDEX "YoutubeAudioJob_sourceKey_key" ON "YoutubeAudioJob"("sourceKey");

-- CreateIndex
CREATE INDEX "YoutubeAudioJob_ownerId_createdAt_idx" ON "YoutubeAudioJob"("ownerId", "createdAt");

-- CreateIndex
CREATE INDEX "YoutubeAudioJob_botId_status_createdAt_idx" ON "YoutubeAudioJob"("botId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "YoutubeAudioJob_status_leaseUntil_idx" ON "YoutubeAudioJob"("status", "leaseUntil");
