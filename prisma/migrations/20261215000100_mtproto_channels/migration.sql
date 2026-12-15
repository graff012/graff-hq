-- CreateTable
CREATE TABLE "MtprotoChannelCursor" (
    "id" UUID NOT NULL,
    "ownerId" UUID NOT NULL,
    "username" VARCHAR(64) NOT NULL,
    "channelId" VARCHAR(40),
    "title" VARCHAR(200),
    "lastMessageId" INTEGER NOT NULL DEFAULT 0,
    "nextAllowedAt" TIMESTAMPTZ(3),
    "lastSyncedAt" TIMESTAMPTZ(3),
    "lastError" VARCHAR(120),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "MtprotoChannelCursor_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "MtprotoChannelCursor_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "MtprotoChannelCursor_username_check" CHECK ("username" ~ '^[a-z][a-z0-9_]{3,31}$'),
    CONSTRAINT "MtprotoChannelCursor_lastMessageId_check" CHECK ("lastMessageId" >= 0)
);

-- CreateIndex
CREATE UNIQUE INDEX "MtprotoChannelCursor_ownerId_username_key" ON "MtprotoChannelCursor"("ownerId", "username");

-- CreateIndex
CREATE INDEX "MtprotoChannelCursor_ownerId_lastSyncedAt_idx" ON "MtprotoChannelCursor"("ownerId", "lastSyncedAt");
