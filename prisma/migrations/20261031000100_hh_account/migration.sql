CREATE TABLE "HhProposal" (
  "id" UUID NOT NULL,
  "ownerId" UUID NOT NULL,
  "kind" VARCHAR(10) NOT NULL,
  "status" VARCHAR(12) NOT NULL DEFAULT 'PENDING',
  "payload" JSONB NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(3) NOT NULL,
  "expiresAt" TIMESTAMPTZ(3) NOT NULL,
  "sentAt" TIMESTAMPTZ(3),
  "errorCode" VARCHAR(80),
  CONSTRAINT "HhProposal_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "HhProposal_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "HhProposal_valid_kind" CHECK ("kind" IN ('APPLY', 'MESSAGE')),
  CONSTRAINT "HhProposal_valid_status" CHECK ("status" IN ('PENDING', 'SENDING', 'SENT', 'FAILED', 'CANCELLED'))
);
CREATE INDEX "HhProposal_ownerId_status_expiresAt_idx" ON "HhProposal"("ownerId", "status", "expiresAt");
