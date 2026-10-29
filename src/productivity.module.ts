import { Module } from '@nestjs/common';
import { NoteService } from './notes/notes.js';
import { ReminderService } from './reminders/reminders.js';
import { ReminderScheduler } from './reminders/scheduler.js';
import { ObsidianExporter } from './notes/obsidian.js';

@Module({
  providers: [
    NoteService,
    ReminderService,
    ReminderScheduler,
    ObsidianExporter,
  ],
  exports: [NoteService, ReminderService, ReminderScheduler],
})
export class ProductivityModule {}
