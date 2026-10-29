-- Existing one-off reminders and their delivery history remain unchanged.
ALTER TABLE "Reminder"
  ADD COLUMN "recurrence" TEXT,
  ADD COLUMN "recurrenceHour" INTEGER,
  ADD COLUMN "recurrenceMinute" INTEGER;

ALTER TABLE "Reminder" ADD CONSTRAINT "Reminder_valid_recurrence" CHECK (
  ("recurrence" IS NULL AND "recurrenceHour" IS NULL AND "recurrenceMinute" IS NULL)
  OR
  ("recurrence" IS NOT NULL AND "recurrenceHour" IS NOT NULL AND "recurrenceMinute" IS NOT NULL
   AND "recurrence" IN ('DAILY', 'WEEKLY') AND "recurrenceHour" BETWEEN 0 AND 23 AND "recurrenceMinute" BETWEEN 0 AND 59)
);

-- Keep each occurrence's outbox row. operationKey remains unique.
DROP INDEX "OutboundMessage_reminderId_key";
CREATE INDEX "OutboundMessage_reminderId_idx" ON "OutboundMessage"("reminderId");
