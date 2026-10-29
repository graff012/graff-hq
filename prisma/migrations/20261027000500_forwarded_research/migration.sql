ALTER TABLE "ResearchItem"
  ADD COLUMN "origin" TEXT NOT NULL DEFAULT 'MANUAL',
  ADD COLUMN "sourcePublishedAt" TIMESTAMPTZ(3);

ALTER TABLE "ResearchItem" ADD CONSTRAINT "ResearchItem_origin_check"
  CHECK ("origin" IN ('MANUAL', 'TELEGRAM_CHANNEL'));
