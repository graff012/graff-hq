-- CreateEnum
CREATE TYPE "ReminderStatus" AS ENUM ('SCHEDULED', 'READY', 'SENT', 'CANCELLED', 'FAILED');

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "noteCounter" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "reminderCounter" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "OutboundMessage" ADD COLUMN     "reminderId" UUID;

-- CreateTable
CREATE TABLE "Note" (
    "id" UUID NOT NULL,
    "ownerId" UUID NOT NULL,
    "number" INTEGER NOT NULL,
    "title" VARCHAR(200) NOT NULL,
    "content" VARCHAR(4000) NOT NULL,
    "sourceKey" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Note_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Reminder" (
    "id" UUID NOT NULL,
    "ownerId" UUID NOT NULL,
    "number" INTEGER NOT NULL,
    "botId" TEXT NOT NULL,
    "chatId" TEXT NOT NULL,
    "message" VARCHAR(500) NOT NULL,
    "dueAt" TIMESTAMPTZ(3) NOT NULL,
    "timezone" TEXT NOT NULL,
    "status" "ReminderStatus" NOT NULL DEFAULT 'SCHEDULED',
    "sourceKey" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Reminder_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Note_sourceKey_key" ON "Note"("sourceKey");

-- CreateIndex
CREATE INDEX "Note_ownerId_createdAt_idx" ON "Note"("ownerId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "Note_ownerId_number_key" ON "Note"("ownerId", "number");

-- CreateIndex
CREATE UNIQUE INDEX "Reminder_sourceKey_key" ON "Reminder"("sourceKey");

-- CreateIndex
CREATE INDEX "Reminder_status_dueAt_idx" ON "Reminder"("status", "dueAt");

-- CreateIndex
CREATE INDEX "Reminder_ownerId_status_dueAt_idx" ON "Reminder"("ownerId", "status", "dueAt");

-- CreateIndex
CREATE UNIQUE INDEX "Reminder_ownerId_number_key" ON "Reminder"("ownerId", "number");

-- CreateIndex
CREATE UNIQUE INDEX "OutboundMessage_reminderId_key" ON "OutboundMessage"("reminderId");

ALTER TABLE "Note" ADD CONSTRAINT "Note_valid_content" CHECK ("number" > 0 AND length(btrim("title")) > 0 AND length(btrim("content")) > 0);
ALTER TABLE "Reminder" ADD CONSTRAINT "Reminder_valid_message" CHECK ("number" > 0 AND length(btrim("message")) > 0);

-- AddForeignKey
ALTER TABLE "OutboundMessage" ADD CONSTRAINT "OutboundMessage_reminderId_fkey" FOREIGN KEY ("reminderId") REFERENCES "Reminder"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Note" ADD CONSTRAINT "Note_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Reminder" ADD CONSTRAINT "Reminder_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

