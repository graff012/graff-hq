-- CreateTable
CREATE TABLE "DashboardSnapshot" (
    "id" UUID NOT NULL,
    "ownerId" UUID NOT NULL,
    "kind" VARCHAR(24) NOT NULL,
    "periodKey" VARCHAR(32) NOT NULL,
    "payload" JSONB NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "DashboardSnapshot_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "DashboardSnapshot_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "DashboardSnapshot_kind_check" CHECK ("kind" IN ('HOURLY', 'DAILY_ARTICLES'))
);

-- CreateIndex
CREATE UNIQUE INDEX "DashboardSnapshot_ownerId_kind_periodKey_key" ON "DashboardSnapshot"("ownerId", "kind", "periodKey");

-- CreateIndex
CREATE INDEX "DashboardSnapshot_ownerId_kind_createdAt_idx" ON "DashboardSnapshot"("ownerId", "kind", "createdAt");
