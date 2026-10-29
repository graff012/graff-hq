-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "TaskStatus" AS ENUM ('OPEN', 'DONE');

-- CreateEnum
CREATE TYPE "DueKind" AS ENUM ('NONE', 'DATE', 'TIME');

-- CreateEnum
CREATE TYPE "WorkStatus" AS ENUM ('PENDING', 'PROCESSING', 'SUCCEEDED', 'FAILED');

-- CreateTable
CREATE TABLE "User" (
    "id" UUID NOT NULL,
    "telegramId" TEXT NOT NULL,
    "timezone" TEXT NOT NULL DEFAULT 'Asia/Tashkent',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "taskCounter" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Task" (
    "id" UUID NOT NULL,
    "ownerId" UUID NOT NULL,
    "number" INTEGER NOT NULL,
    "title" VARCHAR(300) NOT NULL,
    "description" VARCHAR(2000),
    "status" "TaskStatus" NOT NULL DEFAULT 'OPEN',
    "dueKind" "DueKind" NOT NULL DEFAULT 'NONE',
    "dueDate" DATE,
    "dueAt" TIMESTAMPTZ(3),
    "dueTimezone" TEXT,
    "sourceKey" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Task_pkey" PRIMARY KEY ("id")
);

-- Application-level validation is also enforced for deadline shape and title.
ALTER TABLE "Task" ADD CONSTRAINT "Task_deadline_shape" CHECK (
    ("dueKind" = 'NONE' AND "dueDate" IS NULL AND "dueAt" IS NULL AND "dueTimezone" IS NULL)
 OR ("dueKind" = 'DATE' AND "dueDate" IS NOT NULL AND "dueAt" IS NULL AND "dueTimezone" IS NOT NULL)
 OR ("dueKind" = 'TIME' AND "dueDate" IS NULL AND "dueAt" IS NOT NULL AND "dueTimezone" IS NOT NULL)
);
ALTER TABLE "Task" ADD CONSTRAINT "Task_nonempty_title" CHECK (length(btrim("title")) > 0);
ALTER TABLE "Task" ADD CONSTRAINT "Task_positive_number" CHECK ("number" > 0);

-- CreateTable
CREATE TABLE "TelegramPollingState" (
    "botId" TEXT NOT NULL,
    "offset" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "TelegramPollingState_pkey" PRIMARY KEY ("botId")
);

-- CreateTable
CREATE TABLE "TelegramUpdate" (
    "key" TEXT NOT NULL,
    "botId" TEXT NOT NULL,
    "updateId" INTEGER NOT NULL,
    "ownerId" UUID NOT NULL,
    "chatId" TEXT NOT NULL,
    "text" TEXT,
    "receivedAt" TIMESTAMPTZ(3) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "status" "WorkStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "leaseUntil" TIMESTAMPTZ(3),
    "leaseToken" TEXT,
    "nextAttemptAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "errorCode" TEXT,

    CONSTRAINT "TelegramUpdate_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "PendingAction" (
    "id" UUID NOT NULL,
    "ownerId" UUID NOT NULL,
    "sourceKey" TEXT NOT NULL,
    "proposal" JSONB NOT NULL,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "PendingAction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OutboundMessage" (
    "id" UUID NOT NULL,
    "operationKey" TEXT NOT NULL,
    "botId" TEXT NOT NULL,
    "ownerId" UUID NOT NULL,
    "chatId" TEXT NOT NULL,
    "text" TEXT,
    "status" "WorkStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "leaseUntil" TIMESTAMPTZ(3),
    "leaseToken" TEXT,
    "nextAttemptAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "errorCode" TEXT,

    CONSTRAINT "OutboundMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ExecutionRecord" (
    "id" UUID NOT NULL,
    "requestId" TEXT NOT NULL,
    "operation" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ExecutionRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AiUsage" (
    "id" UUID NOT NULL,
    "requestId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "period" TEXT NOT NULL,
    "amount" DECIMAL(14,8) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'RESERVED',
    "inputTokens" INTEGER,
    "outputTokens" INTEGER,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AiUsage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "User_telegramId_key" ON "User"("telegramId");

-- CreateIndex
CREATE UNIQUE INDEX "Task_sourceKey_key" ON "Task"("sourceKey");

-- CreateIndex
CREATE INDEX "Task_ownerId_status_dueDate_dueAt_idx" ON "Task"("ownerId", "status", "dueDate", "dueAt");

-- CreateIndex
CREATE UNIQUE INDEX "Task_ownerId_number_key" ON "Task"("ownerId", "number");

-- CreateIndex
CREATE INDEX "TelegramUpdate_botId_status_nextAttemptAt_idx" ON "TelegramUpdate"("botId", "status", "nextAttemptAt");

-- CreateIndex
CREATE UNIQUE INDEX "TelegramUpdate_botId_updateId_key" ON "TelegramUpdate"("botId", "updateId");

-- CreateIndex
CREATE UNIQUE INDEX "PendingAction_ownerId_key" ON "PendingAction"("ownerId");

-- CreateIndex
CREATE UNIQUE INDEX "PendingAction_sourceKey_key" ON "PendingAction"("sourceKey");

-- CreateIndex
CREATE UNIQUE INDEX "OutboundMessage_operationKey_key" ON "OutboundMessage"("operationKey");

-- CreateIndex
CREATE INDEX "OutboundMessage_botId_status_nextAttemptAt_idx" ON "OutboundMessage"("botId", "status", "nextAttemptAt");

-- CreateIndex
CREATE UNIQUE INDEX "ExecutionRecord_requestId_key" ON "ExecutionRecord"("requestId");

-- CreateIndex
CREATE INDEX "AiUsage_period_idx" ON "AiUsage"("period");

-- AddForeignKey
ALTER TABLE "Task" ADD CONSTRAINT "Task_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TelegramUpdate" ADD CONSTRAINT "TelegramUpdate_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PendingAction" ADD CONSTRAINT "PendingAction_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

