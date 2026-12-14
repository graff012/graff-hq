import { Module } from '@nestjs/common';
import { TasksModule } from './tasks/tasks.js';
import { NoteService } from './notes/notes.js';
import { ReminderService } from './reminders/reminders.js';
import { ReminderScheduler } from './reminders/scheduler.js';
import { ObsidianExporter } from './notes/obsidian.js';
import { DeleteConfirmService } from './productivity/delete-confirm.js';

@Module({
  imports: [TasksModule],
  providers: [
    NoteService,
    ReminderService,
    ReminderScheduler,
    ObsidianExporter,
    DeleteConfirmService,
  ],
  exports: [
    NoteService,
    ReminderService,
    ReminderScheduler,
    DeleteConfirmService,
  ],
})
export class ProductivityModule {}
