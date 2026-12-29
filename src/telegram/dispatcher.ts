import { Injectable, Optional } from '@nestjs/common';
import { Database } from '../database/database.js';
import { Authorization } from '../auth/auth.js';
import { TaskService } from '../tasks/tasks.js';
import {
  NO_DEADLINE,
  formatDeadline,
  resolveDeadline,
} from '../tasks/dates.js';
import type { RequestContext } from '../tasks/contracts.js';
import {
  Orchestrator,
  type PreparedAction,
} from '../orchestrator/orchestrator.js';
import { UserError, errorCode } from '../common/errors.js';
import { JsonLogger } from '../common/logger.js';
import type { Prisma, TelegramUpdate } from '../generated/prisma/client.js';
import { Inbox } from './inbox.js';
import { splitTelegramText } from './text.js';
import { extractReplyButtons } from './buttons.js';
import { ActionExecutor, renderTasks } from './actions.js';
import { validateToolAction } from '../tools/catalog.js';
import type { ReminderTarget } from '../reminders/reminders.js';
import { WorkService } from '../work/work.js';
import { workRequest } from '../work/commands.js';
import { VoiceService } from './voice.js';
import { VOICE_PREFIX, VOICE_REJECTED } from './voice-format.js';
import { ResearchService } from '../research/research.js';
import {
  parseResearchCommand,
  renderResearchResults,
  renderResearchSaved,
} from '../research/commands.js';
import { CareerPreferenceService } from '../career/preferences.js';
import { CareerDraftService } from '../career/drafts.js';
import { CareerAlertService } from '../career/alerts.js';
import { CareerTrackingService } from '../career/tracking.js';
import { HhAlertService } from '../career/hh-alerts.js';
import {
  decodeForwardedHh,
  HH_FORWARDED_PREFIX,
} from '../career/hh-forwarded.js';
import { XResearchService } from '../research/x-service.js';
import { ResearchDigestService } from '../research/digest.js';
import { CompoundPlanService } from '../productivity/compound-plan.js';
import { DeleteConfirmService } from '../productivity/delete-confirm.js';
import { OperatorAlertService } from '../ops/operator-alerts.js';
import { KnowledgeService } from '../knowledge/knowledge.js';
import { YoutubeAudioService } from '../media/youtube-audio.js';
import {
  extractBareYoutubeUrl,
  parseYoutubeAudioCommand,
} from '../media/youtube-url.js';
import { XVideoService } from '../media/x-video.js';
import {
  extractBareXVideoUrl,
  parseXVideoCommand,
} from '../media/x-video-url.js';
import {
  decodeForwardedChannel,
  FORWARDED_RESEARCH_PREFIX,
} from '../research/forwarded.js';
import { MtprotoChannelService } from '../research/mtproto-channels.js';
import {
  MtprotoMessagingService,
  TG_USAGE_TEXT,
  parseTgCommand,
} from '../research/mtproto-messaging.js';

const HELP =
  'GRAFF HQ — work, tasks, reminders and notes\n/work [source] — read work sources\n/briefing [source] — AI work briefing\n/connections — connection setup status\n/budget — monthly AI spend and remaining cap\n/search <query> — search tasks, notes, research, and jobs\n/ask <question> — cited AI answer from saved records\n/addtask <title> — save a task\n/plan <task> | <note> — review a task and note before creating them\n/tasks [open|done|all] [page] — list tasks\n/today — tasks due today\n/done <number> — complete a task\n/reopen <number> — reopen a completed task\n/edittask <number> <new title> — rename a task\n/editdue <number> <date|none> — change or clear a task deadline\n/deletetask <number> — confirm deleting a task\n/note <text> — save an idea or note\n/notes [search] — find notes\n/viewnote <number> — read a note\n/editnote <number> <text> — replace a note\n/appendnote <number> <text> — append to a note\n/deletenote <number> — confirm deleting a note\n/confirmdelete <id> — confirm a pending deletion\n/remind tomorrow 09:00 <message> — schedule a reminder\n/remind every day 09:00 <message> — recurring reminder\n/remind every monday 9am <message> — weekly reminder\n/reminders [all] [page] — list reminders\n/cancelreminder <number> — cancel a reminder\n/research add <https-url> [note] — save a source\n/research [search] or /news — list saved sources\n/digest research — review saved research\n/channels — MTProto allowlisted channel ingestion status\n/channels sync — sync allowlisted public channels now\n/tg unread — list unread Telegram DMs/groups (read-only)\n/tg read <peer> [limit] — read recent messages without marking read\n/tgsend <peer> <message> — prepare a confirmed Telegram DM\n/confirmsend <id> — confirm sending a prepared Telegram DM\n/xsearch <topic> — search X when configured (paid)\n/jobs — unavailable: HH closed its public search API; use /hhalerts\n/jobsave <link> [note] — track a vacancy\n/joblist [status] — list tracked jobs\n/jobstatus <number> <status> — update your record\n/career — view and update private job preferences\n/career alerts — unavailable: HH closed its public search API; use /hhalerts\n/hhalerts — recent HH email alerts\n/hhfind <text> — filter stored HH vacancies\nForward @hh_rabota_bot — save its vacancy links\n/hhalerts scan — check HH alert emails now\n/hhalerts status — HH alert setup status\n/draft <role> | <employer> | <requirements> | <experience> — prepare a draft\n/ytaudio <youtube-url> — extract podcast audio as MP3 (or paste a link directly when enabled)\n/ytaudio status — recent YouTube audio jobs\n/xvideo <x-url> — download X (Twitter) video as MP4 (or paste a link directly when enabled)\n/xvideo status — recent X video jobs\n/cancel — dismiss clarification\nYou can also ask naturally or send a voice message when transcription is configured. Reminders need GRAFF HQ and Redis running.';

function numbered(args: string, command: string): number {
  if (!/^[1-9]\d{0,9}$/.test(args) || Number(args) > 2147483647)
    throw new UserError('INVALID_ID', `Use ${command} <number>.`);
  return Number(args);
}

@Injectable()
export class Dispatcher {
  constructor(
    private readonly db: Database,
    private readonly auth: Authorization,
    private readonly tasks: TaskService,
    private readonly orchestrator: Orchestrator,
    private readonly inbox: Inbox,
    private readonly logger: JsonLogger,
    private readonly actions: ActionExecutor,
    @Optional() private readonly work?: WorkService,
    @Optional() private readonly voice?: VoiceService,
    @Optional() private readonly research?: ResearchService,
    @Optional() private readonly careerPreferences?: CareerPreferenceService,
    @Optional() private readonly xResearch?: XResearchService,
    @Optional() private readonly researchDigest?: ResearchDigestService,
    @Optional() private readonly careerDraft?: CareerDraftService,
    @Optional() private readonly careerAlerts?: CareerAlertService,
    @Optional() private readonly careerTracking?: CareerTrackingService,
    @Optional() private readonly compoundPlan?: CompoundPlanService,
    @Optional() private readonly hhAlerts?: HhAlertService,
    @Optional() private readonly deleteConfirm?: DeleteConfirmService,
    @Optional() private readonly operatorAlerts?: OperatorAlertService,
    @Optional() private readonly knowledge?: KnowledgeService,
    @Optional() private readonly youtubeAudio?: YoutubeAudioService,
    @Optional() private readonly mtproto?: MtprotoChannelService,
    @Optional() private readonly mtprotoMessaging?: MtprotoMessagingService,
    @Optional() private readonly xVideo?: XVideoService,
  ) {}

  async process(key: string): Promise<void> {
    const input = await this.db.telegramUpdate.findUniqueOrThrow({
      where: { key },
      include: { owner: true },
    });
    if (!input.leaseToken || input.status !== 'PROCESSING') return;
    const token = input.leaseToken;
    const ctx: RequestContext = {
      ownerId: input.ownerId,
      requestId: key,
      sourceKey: `${key}:createTask`,
      receivedAt: input.receivedAt,
      timezone: input.owner.timezone,
    };
    let renewing = false;
    const leaseHeartbeat = setInterval(() => {
      if (renewing) return;
      renewing = true;
      void this.inbox
        .renew(key, token)
        .catch((error: unknown) =>
          this.logger.diagnostic('input_lease_renewal_failed', error, key),
        )
        .finally(() => {
          renewing = false;
        });
    }, 30000);
    leaseHeartbeat.unref();
    try {
      await this.auth.requireOwner(this.db, ctx.ownerId);
      let text = input.text?.trim() ?? '';
      if (!text)
        throw new UserError(
          'EXPIRED_INPUT',
          'This input expired. Please send the request again.',
        );
      let voiceError: string | undefined;
      if (text.startsWith(VOICE_PREFIX) || text === VOICE_REJECTED) {
        try {
          if (!this.voice)
            throw new UserError(
              'VOICE_DISABLED',
              'Voice transcription is not configured. Please send a text message.',
            );
          const transcript = await this.voice.transcribe(ctx, text);
          if (
            transcript.startsWith(VOICE_PREFIX) ||
            transcript.startsWith(FORWARDED_RESEARCH_PREFIX) ||
            transcript.startsWith(HH_FORWARDED_PREFIX) ||
            transcript === VOICE_REJECTED
          )
            throw new UserError(
              'VOICE_TRANSCRIPT_INVALID',
              'The voice transcript could not be used. Please send text.',
            );
          const saved = await this.db.telegramUpdate.updateMany({
            where: {
              key,
              status: 'PROCESSING',
              leaseToken: token,
              leaseUntil: { gt: new Date() },
            },
            data: { text: transcript },
          });
          if (!saved.count)
            throw new UserError('STALE_LEASE', 'Request is being recovered.');
          text = transcript;
        } catch (error) {
          if (
            !(error instanceof UserError) ||
            ['FORBIDDEN', 'STALE_LEASE'].includes(error.code)
          )
            throw error;
          voiceError = error.friendly;
          text = 'voice transcription';
        }
      }
      const pending = await this.db.pendingAction.findUnique({
        where: { ownerId: ctx.ownerId },
      });
      let prepared: PreparedAction | undefined = voiceError
        ? { kind: 'reply', text: voiceError }
        : undefined;
      if (
        !voiceError &&
        !text.startsWith('/') &&
        !text.startsWith(FORWARDED_RESEARCH_PREFIX) &&
        !text.startsWith(HH_FORWARDED_PREFIX) &&
        !pending &&
        !(this.youtubeAudio?.enabled && extractBareYoutubeUrl(text)) &&
        !(this.xVideo?.enabled && extractBareXVideoUrl(text))
      ) {
        try {
          prepared = /^confirm(?:\s|$)/i.test(text)
            ? {
                kind: 'reply',
                text: 'No active clarification. Send a new task request.',
              }
            : await this.orchestrator.prepare(ctx, text);
        } catch (error) {
          if (error instanceof UserError)
            prepared = { kind: 'reply', text: error.friendly };
          else throw error;
        }
      }
      // A paid X search is triggered only by an explicit slash command.
      const xCommand = !voiceError
        ? /^\/xsearch(?:@\w+)?(?:\s+([\s\S]*))?$/i.exec(text)
        : null;
      if (xCommand) {
        try {
          if (!this.xResearch)
            throw new UserError(
              'X_SEARCH_DISABLED',
              'X Search is not configured.',
            );
          prepared = await this.xResearch.prepare(ctx, xCommand[1] ?? '');
        } catch (error) {
          if (error instanceof UserError)
            prepared = { kind: 'reply', text: error.friendly };
          else throw error;
        }
      }
      const isResearchDigest =
        !voiceError &&
        (/^\/(?:digest(?:@\w+)?\s+research|research(?:@\w+)?\s+digest)\s*$/i.test(
          text,
        ) ||
          (prepared?.kind === 'tool' &&
            prepared.action.name === 'getResearchDigest'));
      if (isResearchDigest) {
        try {
          if (!this.researchDigest)
            throw new UserError(
              'RESEARCH_UNAVAILABLE',
              'Research is unavailable. Please try again later.',
            );
          const lease = await this.db.telegramUpdate.findUnique({
            where: { key },
            select: { status: true, leaseToken: true, leaseUntil: true },
          });
          if (
            !lease ||
            lease.status !== 'PROCESSING' ||
            lease.leaseToken !== token ||
            !lease.leaseUntil ||
            lease.leaseUntil <= new Date()
          )
            throw new UserError('STALE_LEASE', 'Request is being recovered.');
          prepared = await this.researchDigest.prepare(ctx, {
            deadlineAt: lease.leaseUntil.getTime(),
          });
        } catch (error) {
          if (error instanceof UserError)
            prepared = { kind: 'reply', text: error.friendly };
          else throw error;
        }
      }
      const draftCommand = !voiceError
        ? /^\/draft(?:@\w+)?(?:\s+([\s\S]*))?$/i.exec(text)
        : null;
      if (draftCommand) {
        try {
          if (!this.careerDraft)
            throw new UserError(
              'DRAFT_UNAVAILABLE',
              'Draft preparation is unavailable.',
            );
          prepared = await this.careerDraft.prepare(ctx, draftCommand[1] ?? '');
        } catch (error) {
          if (error instanceof UserError)
            prepared = { kind: 'reply', text: error.friendly };
          else throw error;
        }
      }
      const hhAlertsCommand = !voiceError
        ? /^\/hhalerts(?:@\w+)?(?:\s+(scan|status))?\s*$/i.exec(text)
        : null;
      if (hhAlertsCommand) {
        try {
          if (!this.hhAlerts)
            throw new UserError(
              'HH_ALERTS_UNAVAILABLE',
              'HH email alerts are unavailable.',
            );
          const mode = hhAlertsCommand[1]?.toLowerCase();
          prepared = {
            kind: 'reply',
            text:
              mode === 'scan'
                ? await this.hhAlerts.scan(ctx.ownerId)
                : mode === 'status'
                  ? await this.hhAlerts.status(ctx.ownerId)
                  : await this.hhAlerts.list(ctx.ownerId),
          };
        } catch (error) {
          if (error instanceof UserError)
            prepared = { kind: 'reply', text: error.friendly };
          else throw error;
        }
      }
      const hhFindCommand = !voiceError
        ? /^\/hhfind(?:@\w+)?(?:\s+([\s\S]+))?$/i.exec(text)
        : null;
      if (hhFindCommand) {
        try {
          if (!this.hhAlerts)
            throw new UserError(
              'HH_ALERTS_UNAVAILABLE',
              'HH email alerts are unavailable.',
            );
          prepared = {
            kind: 'reply',
            text: await this.hhAlerts.find(ctx.ownerId, hhFindCommand[1] ?? ''),
          };
        } catch (error) {
          if (error instanceof UserError)
            prepared = { kind: 'reply', text: error.friendly };
          else throw error;
        }
      }
      const isBudgetRequest =
        !voiceError &&
        (/^\/budget(?:@\w+)?\s*$/i.test(text) ||
          (prepared?.kind === 'tool' &&
            prepared.action.name === 'getBudgetStatus'));
      if (isBudgetRequest) {
        try {
          if (!this.operatorAlerts)
            throw new UserError(
              'BUDGET_UNAVAILABLE',
              'Budget status is unavailable.',
            );
          prepared = {
            kind: 'reply',
            text: await this.operatorAlerts.budgetReport(ctx.ownerId),
          };
        } catch (error) {
          if (error instanceof UserError)
            prepared = { kind: 'reply', text: error.friendly };
          else throw error;
        }
      }
      const searchCommand = !voiceError
        ? /^\/search(?:@\w+)?(?:\s+([\s\S]*))?$/i.exec(text)
        : null;
      const searchToolQuery =
        !voiceError &&
        prepared?.kind === 'tool' &&
        prepared.action.name === 'searchKnowledge'
          ? prepared.action.args.query
          : null;
      if (searchCommand || searchToolQuery !== null) {
        try {
          if (!this.knowledge)
            throw new UserError(
              'KNOWLEDGE_UNAVAILABLE',
              'Knowledge search is unavailable.',
            );
          const query = searchCommand
            ? (searchCommand[1] ?? '').trim()
            : searchToolQuery!;
          prepared = {
            kind: 'reply',
            text: await this.knowledge.search(ctx.ownerId, query),
          };
        } catch (error) {
          if (error instanceof UserError)
            prepared = { kind: 'reply', text: error.friendly };
          else throw error;
        }
      }
      const askCommand = !voiceError
        ? /^\/ask(?:@\w+)?(?:\s+([\s\S]*))?$/i.exec(text)
        : null;
      const askToolQuestion =
        !voiceError &&
        prepared?.kind === 'tool' &&
        prepared.action.name === 'askKnowledge'
          ? prepared.action.args.question
          : null;
      if (askCommand || askToolQuestion !== null) {
        try {
          if (!this.knowledge)
            throw new UserError(
              'KNOWLEDGE_UNAVAILABLE',
              'Knowledge search is unavailable.',
            );
          const lease = await this.db.telegramUpdate.findUnique({
            where: { key },
            select: { status: true, leaseToken: true, leaseUntil: true },
          });
          if (
            !lease ||
            lease.status !== 'PROCESSING' ||
            lease.leaseToken !== token ||
            !lease.leaseUntil ||
            lease.leaseUntil <= new Date()
          )
            throw new UserError('STALE_LEASE', 'Request is being recovered.');
          const question = askCommand
            ? (askCommand[1] ?? '').trim()
            : askToolQuestion!;
          prepared = await this.knowledge.ask(ctx, question, {
            deadlineAt: lease.leaseUntil.getTime(),
          });
        } catch (error) {
          if (error instanceof UserError)
            prepared = { kind: 'reply', text: error.friendly };
          else throw error;
        }
      }
      const channelsSyncCommand = !voiceError
        ? /^\/channels(?:@\w+)?\s+sync\s*$/i.test(text)
        : false;
      if (channelsSyncCommand) {
        try {
          if (!this.mtproto)
            throw new UserError(
              'MTPROTO_UNAVAILABLE',
              'MTProto channel ingestion is unavailable.',
            );
          const latestLease = await this.db.telegramUpdate.findUnique({
            where: { key },
            select: { leaseToken: true, leaseUntil: true, status: true },
          });
          if (
            !latestLease ||
            latestLease.status !== 'PROCESSING' ||
            latestLease.leaseToken !== token ||
            !latestLease.leaseUntil ||
            latestLease.leaseUntil <= new Date()
          )
            throw new UserError('STALE_LEASE', 'Request is being recovered.');
          const result = await this.mtproto.syncNow(ctx.ownerId);
          prepared = {
            kind: 'work',
            operation: 'mtprotoChannelsSync',
            text: result.summary,
          };
        } catch (error) {
          if (error instanceof UserError)
            prepared = { kind: 'reply', text: error.friendly };
          else throw error;
        }
      }
      const tgCommand = !voiceError ? parseTgCommand(text) : null;
      if (
        tgCommand &&
        (tgCommand.kind === 'unread' ||
          tgCommand.kind === 'read' ||
          tgCommand.kind === 'confirmSend')
      ) {
        try {
          if (!this.mtprotoMessaging)
            throw new UserError(
              'MTPROTO_UNAVAILABLE',
              'MTProto messaging is unavailable.',
            );
          const latestLease = await this.db.telegramUpdate.findUnique({
            where: { key },
            select: { leaseToken: true, leaseUntil: true, status: true },
          });
          if (
            !latestLease ||
            latestLease.status !== 'PROCESSING' ||
            latestLease.leaseToken !== token ||
            !latestLease.leaseUntil ||
            latestLease.leaseUntil <= new Date()
          )
            throw new UserError('STALE_LEASE', 'Request is being recovered.');
          const replyText =
            tgCommand.kind === 'unread'
              ? await this.mtprotoMessaging.listUnread(ctx.ownerId)
              : tgCommand.kind === 'read'
                ? await this.mtprotoMessaging.readConversation(
                    ctx.ownerId,
                    tgCommand.target,
                    tgCommand.limit,
                  )
                : await this.mtprotoMessaging.consumeAndSend(
                    ctx.ownerId,
                    tgCommand.id,
                  );
          prepared = {
            kind: 'work',
            operation: 'mtprotoMessaging',
            text: replyText,
          };
        } catch (error) {
          if (error instanceof UserError)
            prepared = { kind: 'reply', text: error.friendly };
          else throw error;
        }
      }
      // Remote reads and AI synthesis finish before taking the inbox row lock.
      try {
        const request =
          !voiceError &&
          workRequest(
            text,
            prepared?.kind === 'tool' ? prepared.action : undefined,
          );
        if (request) {
          if (!this.work)
            throw new UserError(
              'WORK_NOT_AVAILABLE',
              'Work connections are not available in this installation.',
            );
          const latestLease = await this.db.telegramUpdate.findUnique({
            where: { key },
            select: { leaseToken: true, leaseUntil: true, status: true },
          });
          if (
            !latestLease ||
            latestLease.status !== 'PROCESSING' ||
            latestLease.leaseToken !== token ||
            !latestLease.leaseUntil ||
            latestLease.leaseUntil <= new Date()
          )
            throw new UserError('STALE_LEASE', 'Request is being recovered.');
          prepared = await this.work.prepare(
            ctx,
            { ...request, question: text.slice(0, 4096) },
            latestLease.leaseUntil.getTime(),
          );
        }
      } catch (error) {
        if (error instanceof UserError)
          prepared = { kind: 'reply', text: error.friendly };
        else throw error;
      }
      await this.db.$transaction(async (tx) => {
        await this.inbox.assertLease(tx, key, token);
        await this.auth.requireOwner(tx, ctx.ownerId);
        let reply: string;
        let outcome = 'success';
        // User errors must be handled before a failed SQL statement aborts a transaction.
        try {
          reply =
            voiceError ??
            (await this.execute(
              tx,
              ctx,
              text,
              { botId: input.botId, chatId: input.chatId },
              prepared,
            ));
        } catch (error) {
          if (error instanceof UserError) {
            reply = error.friendly;
            outcome = error.code;
          } else throw error;
        }
        await this.finish(
          tx,
          input,
          reply,
          outcome,
          text.startsWith(FORWARDED_RESEARCH_PREFIX)
            ? 'saveForwardedResearch'
            : text.startsWith(HH_FORWARDED_PREFIX)
              ? 'saveForwardedHh'
              : prepared?.kind === 'work'
                ? prepared.operation
                : prepared?.kind === 'tool'
                  ? prepared.action.name
                  : prepared?.kind === 'create'
                    ? 'createTask'
                    : undefined,
        );
      });
      this.logger.log('input_processed', { requestId: key });
    } catch (error) {
      if (error instanceof UserError && error.code === 'FORBIDDEN') {
        await this.db.telegramUpdate.updateMany({
          where: { key, leaseToken: token },
          data: {
            status: 'FAILED',
            text: null,
            errorCode: 'FORBIDDEN',
            leaseToken: null,
            leaseUntil: null,
          },
        });
        return;
      }
      this.logger.diagnostic('input_processing_failed', error, key);
      await this.inbox.fail(key, token, errorCode(error));
    } finally {
      clearInterval(leaseHeartbeat);
    }
  }

  private async execute(
    tx: Prisma.TransactionClient,
    ctx: RequestContext,
    text: string,
    target: ReminderTarget,
    prepared?: PreparedAction,
  ): Promise<string> {
    if (text.startsWith(HH_FORWARDED_PREFIX)) {
      const forwarded = decodeForwardedHh(text);
      if (!forwarded)
        throw new UserError(
          'INVALID_HH_FORWARD',
          'This forwarded HH bot message could not be read.',
        );
      if (!this.hhAlerts)
        throw new UserError(
          'HH_ALERTS_UNAVAILABLE',
          'HH alerts are unavailable.',
        );
      return this.hhAlerts.addForwarded(tx, ctx.ownerId, forwarded);
    }
    if (text.startsWith(FORWARDED_RESEARCH_PREFIX)) {
      const forwarded = decodeForwardedChannel(text);
      if (!forwarded)
        throw new UserError(
          'INVALID_RESEARCH',
          'This forwarded channel post could not be saved.',
        );
      if (!this.research)
        throw new UserError(
          'RESEARCH_UNAVAILABLE',
          'Research is unavailable. Please try again later.',
        );
      return renderResearchSaved(
        await this.research.addForwarded(tx, ctx, forwarded),
      );
    }
    if (
      /^\/(?:digest(?:@\w+)?\s+research|research(?:@\w+)?\s+digest)\s*$/i.test(
        text,
      )
    )
      return prepared?.kind === 'work' || prepared?.kind === 'reply'
        ? prepared.text
        : 'The research digest could not be prepared. Please try again.';
    const ytAudioCommand = parseYoutubeAudioCommand(text);
    if (ytAudioCommand) {
      if (!this.youtubeAudio)
        throw new UserError(
          'YOUTUBE_AUDIO_DISABLED',
          'YouTube audio extraction is unavailable.',
        );
      if (ytAudioCommand.kind === 'status')
        return this.youtubeAudio.status(tx, ctx.ownerId);
      if (ytAudioCommand.kind === 'extract')
        return this.youtubeAudio.enqueue(
          tx,
          ctx,
          target,
          ytAudioCommand.rawUrl,
        );
      return 'Use /ytaudio <youtube-url> or /ytaudio status.';
    }
    const xVideoCommand = parseXVideoCommand(text);
    if (xVideoCommand) {
      if (!this.xVideo)
        throw new UserError(
          'X_VIDEO_DISABLED',
          'X video download is unavailable.',
        );
      if (xVideoCommand.kind === 'status')
        return this.xVideo.status(tx, ctx.ownerId);
      if (xVideoCommand.kind === 'extract')
        return this.xVideo.enqueue(tx, ctx, target, xVideoCommand.rawUrl);
      return 'Use /xvideo <x-url> or /xvideo status.';
    }
    const researchCommand = parseResearchCommand(text);
    if (researchCommand) {
      if (!this.research)
        throw new UserError(
          'RESEARCH_UNAVAILABLE',
          'Research is unavailable. Please try again later.',
        );
      if (researchCommand.kind === 'add')
        return renderResearchSaved(
          await this.research.add(tx, ctx, {
            url: researchCommand.url,
            note: researchCommand.note,
          }),
        );
      return renderResearchResults(
        await this.research.search(tx, ctx.ownerId, {
          query: researchCommand.query,
          page: researchCommand.page,
          number: researchCommand.number,
        }),
        researchCommand,
      );
    }
    const tgCommand = parseTgCommand(text);
    if (tgCommand) {
      if (tgCommand.kind === 'usage') {
        return TG_USAGE_TEXT;
      }
      if (!this.mtprotoMessaging) {
        throw new UserError(
          'MTPROTO_UNAVAILABLE',
          'MTProto messaging is unavailable.',
        );
      }
      if (tgCommand.kind === 'proposeSend') {
        return this.mtprotoMessaging.proposeSend(
          tx,
          ctx,
          tgCommand.target,
          tgCommand.text,
        );
      }
      return prepared?.kind === 'work' || prepared?.kind === 'reply'
        ? prepared.text
        : 'MTProto request could not be completed. Please try again.';
    }
    const command = /^(\/\w+)(?:@\w+)?(?:\s+([\s\S]*))?$/.exec(text);
    if (command) {
      const args = command[2]?.trim() ?? '';
      switch (command[1]) {
        case '/plan':
          if (!this.compoundPlan)
            throw new UserError('PLAN_UNAVAILABLE', 'Plans are unavailable.');
          return this.compoundPlan.propose(tx, ctx, args);
        case '/confirmplan':
          if (!this.compoundPlan)
            throw new UserError('PLAN_UNAVAILABLE', 'Plans are unavailable.');
          return this.compoundPlan.confirm(tx, ctx, args);
        case '/jobsave': {
          if (!this.careerTracking)
            throw new UserError(
              'CAREER_UNAVAILABLE',
              'Job tracking is unavailable.',
            );
          const match = /^(\S+)(?:\s+([\s\S]*))?$/.exec(args);
          if (!match)
            throw new UserError(
              'INVALID_JOB_URL',
              'Use /jobsave <HH vacancy link> [note].',
            );
          return this.careerTracking.save(tx, ctx, match[1]!, match[2] ?? '');
        }
        case '/joblist': {
          if (!this.careerTracking)
            throw new UserError(
              'CAREER_UNAVAILABLE',
              'Job tracking is unavailable.',
            );
          const match =
            /^(?:(all|saved|reviewed|ignored|applied)(?:\s+([1-9]\d{0,4}))?|([1-9]\d{0,4}))?$/i.exec(
              args,
            );
          if (!match)
            throw new UserError(
              'INVALID_JOB_QUERY',
              'Use /joblist [saved|reviewed|ignored|applied|all] [page].',
            );
          return this.careerTracking.list(
            tx,
            ctx.ownerId,
            (match[1]?.toLowerCase() ?? 'all') as
              'all' | 'saved' | 'reviewed' | 'ignored' | 'applied',
            Number(match[2] ?? match[3] ?? 1),
          );
        }
        case '/jobstatus': {
          if (!this.careerTracking)
            throw new UserError(
              'CAREER_UNAVAILABLE',
              'Job tracking is unavailable.',
            );
          const match =
            /^([1-9]\d{0,9})\s+(saved|reviewed|ignored|applied)$/i.exec(args);
          if (!match)
            throw new UserError(
              'INVALID_JOB_STATUS',
              'Use /jobstatus <number> <saved|reviewed|ignored|applied>.',
            );
          return this.careerTracking.status(
            tx,
            ctx.ownerId,
            Number(match[1]),
            match[2]!.toLowerCase() as
              'saved' | 'reviewed' | 'ignored' | 'applied',
          );
        }
        case '/career':
          if (/^alerts(?:\s|$)/i.test(args)) {
            const alertArgs = args.replace(/^alerts\s*/i, '').trim();
            if (alertArgs.toLowerCase() === 'off') {
              if (!this.careerAlerts)
                return 'Job alerts are off. API-based HH alerts are disabled; use /hhalerts for HH Autosearch email alerts.';
              return this.careerAlerts.execute(
                tx,
                ctx.ownerId,
                target.botId,
                target.chatId,
                'off',
              );
            }
            return 'API-based job alerts are unavailable because HeadHunter closed its public job-seeker API. Use HH Autosearch email alerts with /hhalerts, /hhalerts status, or forward @hh_rabota_bot.';
          }
          if (!this.careerPreferences)
            throw new UserError(
              'CAREER_UNAVAILABLE',
              'Career preferences are unavailable. Please try again later.',
            );
          return this.careerPreferences.execute(tx, ctx.ownerId, args);
        case '/jobs':
          return 'HeadHunter closed its public job-seeker search API, so /jobs is unavailable. Set up HH Autosearch email notifications and use /hhalerts, /hhfind <text>, or forward messages from @hh_rabota_bot.';
        case '/hhalerts':
        case '/hhfind':
          return prepared?.kind === 'reply'
            ? prepared.text
            : 'The HH alert request could not be prepared. Please try again.';
        case '/budget':
          return prepared?.kind === 'reply'
            ? prepared.text
            : 'Budget status could not be prepared.';
        case '/draft':
          return prepared?.kind === 'reply'
            ? prepared.text
            : 'The draft could not be prepared. Please try again.';
        case '/xsearch':
          return prepared?.kind === 'work' || prepared?.kind === 'reply'
            ? prepared.text
            : 'X Search could not be prepared. Please try again.';
        case '/work':
        case '/briefing':
        case '/connections':
          return prepared?.kind === 'work' || prepared?.kind === 'reply'
            ? prepared.text
            : 'The work snapshot could not be prepared. Please try again.';
        case '/channels': {
          if (!this.mtproto)
            throw new UserError(
              'MTPROTO_UNAVAILABLE',
              'MTProto channel ingestion is unavailable.',
            );
          const sub = args.toLowerCase();
          if (sub === 'sync') {
            return prepared?.kind === 'work' || prepared?.kind === 'reply'
              ? prepared.text
              : 'MTProto channel sync could not be completed. Please try again.';
          }
          if (!sub || sub === 'status') {
            return this.mtproto.status(tx, ctx.ownerId);
          }
          throw new UserError(
            'INVALID_CHANNELS_COMMAND',
            'Use /channels or /channels sync.',
          );
        }
        case '/search':
        case '/ask':
          return prepared?.kind === 'reply'
            ? prepared.text
            : 'Knowledge search could not be prepared. Please try again.';
        case '/start':
        case '/help':
          return HELP;
        case '/addtask': {
          const task = await this.tasks.create(
            tx,
            ctx,
            { title: args, description: null, dueExpression: null },
            NO_DEADLINE,
          );
          return `Saved #${task.number}: ${task.title}`;
        }
        case '/tasks': {
          const match =
            /^(?:(open|done|all)(?:\s+([1-9]\d{0,3}))?|([1-9]\d{0,3}))?$/.exec(
              args,
            );
          if (!match)
            throw new UserError(
              'INVALID_PAGE',
              'Use /tasks [page], starting at 1.',
            );
          const page = Number(match[2] ?? match[3] ?? 1);
          return renderTasks(
            await this.tasks.list(tx, ctx.ownerId, page, {
              status: (match[1] ?? 'open') as 'open' | 'done' | 'all',
            }),
            page,
            `/tasks ${match[1] ?? 'open'} ${page + 1}`,
          );
        }
        case '/today':
          return renderTasks(
            await this.tasks.list(tx, ctx.ownerId, 1, {
              due: 'today',
              timezone: ctx.timezone,
            }),
            1,
          );
        case '/note':
          return this.actions.execute(
            tx,
            ctx,
            {
              name: 'createNote',
              args: {
                title: [...args.split('\n')[0]!].slice(0, 80).join(''),
                content: args,
              },
            },
            target,
          );
        case '/notes': {
          const match = /^--page ([1-9]\d{0,3})(?:\s+([\s\S]+))?$/.exec(args);
          if (args.startsWith('--page') && !match)
            throw new UserError(
              'INVALID_PAGE',
              'Use /notes --page <number> [search text].',
            );
          return this.actions.execute(
            tx,
            ctx,
            {
              name: 'searchNotes',
              args: {
                query: match ? (match[2] ?? null) : args || null,
                number: null,
                page: match ? Number(match[1]) : 1,
              },
            },
            target,
          );
        }
        case '/viewnote':
          return this.actions.execute(
            tx,
            ctx,
            {
              name: 'searchNotes',
              args: {
                query: null,
                number: numbered(args, '/viewnote'),
                page: 1,
              },
            },
            target,
          );
        case '/remind': {
          const match =
            /^(in \d{1,4} (?:minutes?|hours?|days?|weeks?)|(?:every (?:day|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|daily|today|tomorrow|(?:next )?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)|\d{4}-\d{2}-\d{2}) (?:at )?(?:\d{1,2}(?::\d{2})?\s*(?:am|pm)|\d{1,2}:\d{2}))\s+([\s\S]+)$/i.exec(
              args,
            );
          if (!match)
            throw new UserError(
              'INVALID_REMINDER',
              'Use /remind tomorrow 09:00 <message>, /remind in 30 minutes <message>, or /remind every day 09:00 <message>.',
            );
          return this.actions.execute(
            tx,
            ctx,
            {
              name: 'createReminder',
              args: { message: match[2]!, dueExpression: match[1]! },
            },
            target,
          );
        }
        case '/reminders': {
          const match =
            /^(?:(all)(?:\s+([1-9]\d{0,3}))?|([1-9]\d{0,3}))?$/.exec(args);
          if (!match)
            throw new UserError('INVALID_PAGE', 'Use /reminders [all] [page].');
          return this.actions.execute(
            tx,
            ctx,
            {
              name: 'listReminders',
              args: {
                status: match[1] ? 'all' : 'active',
                page: Number(match[2] ?? match[3] ?? 1),
              },
            },
            target,
          );
        }
        case '/cancelreminder':
          return this.actions.execute(
            tx,
            ctx,
            {
              name: 'cancelReminder',
              args: { number: numbered(args, '/cancelreminder') },
            },
            target,
          );
        case '/snoozereminder': {
          const match = /^([1-9]\d{0,9})\s+(1h|tmrw9)$/.exec(args);
          if (!match || Number(match[1]) > 2147483647)
            throw new UserError(
              'INVALID_REMINDER_ID',
              'Use /snoozereminder <number> <1h|tmrw9>.',
            );
          return this.actions.snoozeReminder(
            tx,
            ctx,
            Number(match[1]),
            match[2] as '1h' | 'tmrw9',
            target,
          );
        }
        case '/done': {
          if (!/^[1-9]\d{0,9}$/.test(args))
            throw new UserError('INVALID_ID', 'Use /done <task-number>.');
          const task = await this.tasks.complete(
            tx,
            ctx.ownerId,
            numbered(args, '/done'),
          );
          return `Completed #${task.number}: ${task.title}`;
        }
        case '/reopen': {
          const number = numbered(args, '/reopen');
          const task = await this.tasks.reopen(tx, ctx.ownerId, number);
          return `Reopened #${task.number}: ${task.title}${formatDeadline(task)}`;
        }
        case '/edittask': {
          const match = /^([1-9]\d{0,9})\s+([\s\S]+)$/.exec(args);
          if (!match || Number(match[1]) > 2147483647)
            throw new UserError(
              'INVALID_EDIT',
              'Use /edittask <number> <new title>.',
            );
          const task = await this.tasks.editTitle(
            tx,
            ctx.ownerId,
            Number(match[1]),
            match[2]!,
          );
          return `Updated #${task.number}: ${task.title}${formatDeadline(task)}`;
        }
        case '/editdue': {
          const match = /^([1-9]\d{0,9})\s+([\s\S]+)$/.exec(args);
          if (!match || Number(match[1]) > 2147483647)
            throw new UserError(
              'INVALID_EDIT',
              'Use /editdue <number> <date|none>.',
            );
          const dueArg = match[2]!.trim();
          const deadline = /^(?:none|clear)$/i.test(dueArg)
            ? NO_DEADLINE
            : resolveDeadline(dueArg, ctx.receivedAt, ctx.timezone);
          const task = await this.tasks.editDue(
            tx,
            ctx.ownerId,
            Number(match[1]),
            deadline,
          );
          return `Updated #${task.number}: ${task.title}${formatDeadline(task) || ' (no deadline)'}`;
        }
        case '/editnote': {
          const match = /^([1-9]\d{0,9})\s+([\s\S]+)$/.exec(args);
          if (!match || Number(match[1]) > 2147483647)
            throw new UserError(
              'INVALID_EDIT',
              'Use /editnote <number> <new text>.',
            );
          const note = await this.actions.editNote(
            tx,
            ctx.ownerId,
            Number(match[1]),
            match[2]!,
          );
          return `Updated note #${note.number}: ${note.title}`;
        }
        case '/appendnote': {
          const match = /^([1-9]\d{0,9})\s+([\s\S]+)$/.exec(args);
          if (!match || Number(match[1]) > 2147483647)
            throw new UserError(
              'INVALID_EDIT',
              'Use /appendnote <number> <text>.',
            );
          return this.actions.execute(
            tx,
            ctx,
            {
              name: 'appendNote',
              args: { number: Number(match[1]), content: match[2]! },
            },
            target,
          );
        }
        case '/deletetask':
          if (!this.deleteConfirm)
            throw new UserError(
              'DELETE_UNAVAILABLE',
              'Delete confirmation is unavailable.',
            );
          return this.deleteConfirm.propose(
            tx,
            ctx,
            'task',
            numbered(args, '/deletetask'),
          );
        case '/deletenote':
          if (!this.deleteConfirm)
            throw new UserError(
              'DELETE_UNAVAILABLE',
              'Delete confirmation is unavailable.',
            );
          return this.deleteConfirm.propose(
            tx,
            ctx,
            'note',
            numbered(args, '/deletenote'),
          );
        case '/confirmdelete':
          if (!this.deleteConfirm)
            throw new UserError(
              'DELETE_UNAVAILABLE',
              'Delete confirmation is unavailable.',
            );
          return this.deleteConfirm.confirm(tx, ctx, args);
        case '/cancel':
          await tx.pendingAction.deleteMany({
            where: { ownerId: ctx.ownerId },
          });
          return 'Clarification cancelled.';
        case '/unsupported':
          return 'Please send a direct text or voice message, forward a text post from a public channel with a visible username, or forward a message from @hh_rabota_bot. Other forwarded content is not processed.';
        case '/rate-limited':
          return 'Too many requests. Please wait a minute before sending more.';
        default:
          return 'Unknown command. Use /help.';
      }
    }
    if (prepared?.kind === 'work') return prepared.text;
    const pending = await tx.pendingAction.findUnique({
      where: { ownerId: ctx.ownerId },
    });
    if (pending) {
      if (pending.expiresAt.getTime() <= Date.now()) {
        await tx.pendingAction.delete({ where: { id: pending.id } });
        return 'That clarification expired. Send your task again.';
      }
      // Version ID binds the confirmation to the exact saved proposal.
      const confirmation = /^confirm ([\w-]+)(?:\s+(.+))?$/i.exec(text);
      if (
        /^confirm(?:\s|$)/i.test(text) &&
        (!confirmation || confirmation[1] !== pending.id || !confirmation[2])
      )
        return `Confirm this proposal with: confirm ${pending.id} YYYY-MM-DD [HH:mm]\nOr use /cancel.`;
      const stored = pending.proposal as Record<string, unknown>;
      const action =
        typeof stored.name === 'string'
          ? validateToolAction(stored.name, stored.args)
          : validateToolAction('createTask', stored);
      if (
        !action ||
        (action.name !== 'createTask' && action.name !== 'createReminder')
      )
        throw new UserError(
          'INVALID_CLARIFICATION',
          'Send /cancel and repeat your request.',
        );
      let expression = confirmation ? confirmation[2]!.trim() : text;
      if (
        action.name === 'createReminder' &&
        /\b(?:every|daily|weekly)\b/i.test(action.args.dueExpression ?? '') &&
        !/\b(?:every|daily|weekly)\b/i.test(expression)
      ) {
        const original = action.args.dueExpression?.trim() ?? '';
        const recurringDay =
          /^(?:every\s+(?:day|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|daily)(?:\s+at)?$/i.test(
            original,
          );
        const timeOnly =
          /^(?:at\s+)?(?:\d{1,2}(?::\d{2})?\s*(?:am|pm)|\d{1,2}:\d{2})$/i.test(
            expression,
          );
        if (recurringDay && timeOnly)
          expression = `${original.replace(/\s+at$/i, '')} ${expression}`;
        else
          return 'Please provide the full recurring schedule, such as every day at 09:00, or use /cancel.';
      }
      if (
        /^(?:at\s+)?(?:\d{1,2}(?::\d{2})?\s*(?:am|pm)|\d{1,2}:\d{2})$/i.test(
          expression,
        )
      ) {
        try {
          const reference =
            typeof stored.receivedAt === 'string'
              ? new Date(stored.receivedAt)
              : ctx.receivedAt;
          const original = resolveDeadline(
            action.args.dueExpression,
            reference,
            ctx.timezone,
          );
          if (original.dueKind === 'DATE')
            expression = `${original.dueDate.toISOString().slice(0, 10)} ${expression}`;
        } catch {
          /* An ambiguous original date still needs a complete replacement. */
        }
      }
      action.args.dueExpression = expression;
      let reply: string;
      try {
        reply = await this.actions.execute(
          tx,
          { ...ctx, sourceKey: pending.sourceKey },
          action,
          target,
          true,
        );
      } catch (error) {
        if (
          action.name !== 'createReminder' ||
          !(error instanceof UserError) ||
          error.code !== 'REMINDER_TIME_REQUIRED'
        )
          throw error;
        await tx.pendingAction.update({
          where: { id: pending.id },
          data: {
            proposal: {
              name: action.name,
              args: action.args,
              receivedAt: ctx.receivedAt.toISOString(),
            },
          },
        });
        return error.friendly;
      }
      await tx.pendingAction.delete({ where: { id: pending.id } });
      return reply;
    }
    if (
      !text.startsWith('/') &&
      this.youtubeAudio?.enabled &&
      extractBareYoutubeUrl(text)
    ) {
      return this.youtubeAudio.enqueue(tx, ctx, target, text.trim());
    }
    if (
      !text.startsWith('/') &&
      this.xVideo?.enabled &&
      extractBareXVideoUrl(text)
    ) {
      return this.xVideo.enqueue(tx, ctx, target, text.trim());
    }
    if (!prepared) return 'Please send that task again.';
    if (prepared.kind === 'reply') return prepared.text;
    if (
      prepared.kind === 'tool' &&
      prepared.action.name === 'proposeTaskAndNote'
    ) {
      if (!this.compoundPlan)
        throw new UserError('PLAN_UNAVAILABLE', 'Plans are unavailable.');
      if (prepared.action.args.task.includes('|'))
        throw new UserError(
          'INVALID_PLAN',
          'Use a task title without a pipe character.',
        );
      return this.compoundPlan.propose(
        tx,
        ctx,
        `${prepared.action.args.task} | ${prepared.action.args.note}`,
      );
    }
    if (prepared.kind === 'tool' && prepared.action.name === 'proposeDelete') {
      if (!this.deleteConfirm)
        throw new UserError(
          'DELETE_UNAVAILABLE',
          'Delete confirmation is unavailable.',
        );
      return this.deleteConfirm.propose(
        tx,
        ctx,
        prepared.action.args.entity,
        prepared.action.args.number,
      );
    }
    if (
      prepared.kind === 'tool' &&
      (prepared.action.name === 'saveResearch' ||
        prepared.action.name === 'searchResearch')
    ) {
      if (!this.research)
        throw new UserError(
          'RESEARCH_UNAVAILABLE',
          'Research is unavailable. Please try again later.',
        );
      if (prepared.action.name === 'saveResearch')
        return renderResearchSaved(
          await this.research.add(tx, ctx, prepared.action.args),
        );
      const command = { kind: 'search' as const, ...prepared.action.args };
      return renderResearchResults(
        await this.research.search(tx, ctx.ownerId, prepared.action.args),
        command,
      );
    }
    if (prepared.kind === 'tool')
      return this.actions.execute(tx, ctx, prepared.action, target);
    if (prepared.kind === 'pending' || prepared.kind === 'pendingReminder') {
      const name =
        prepared.kind === 'pending' ? 'createTask' : 'createReminder';
      const proposal = await tx.pendingAction.upsert({
        where: { ownerId: ctx.ownerId },
        create: {
          ownerId: ctx.ownerId,
          sourceKey: `${ctx.requestId}:${name}`,
          proposal: {
            name,
            args: prepared.args,
            receivedAt: ctx.receivedAt.toISOString(),
          },
          expiresAt: new Date(Date.now() + 86400000),
        },
        update: {
          proposal: {
            name,
            args: prepared.args,
            receivedAt: ctx.receivedAt.toISOString(),
          },
          sourceKey: `${ctx.requestId}:${name}`,
          expiresAt: new Date(Date.now() + 86400000),
        },
      });
      return `Proposed ${name === 'createTask' ? 'task' : 'reminder'}: ${'title' in prepared.args ? prepared.args.title : prepared.args.message}\n${prepared.question}\nReply with a date/time, or confirm ${proposal.id} YYYY-MM-DD HH:mm. Use /cancel to dismiss it.`;
    }
    const task = await this.tasks.create(
      tx,
      ctx,
      prepared.args,
      prepared.deadline,
    );
    return `Saved #${task.number}: ${task.title}${formatDeadline(task)}`;
  }

  private async finish(
    tx: Prisma.TransactionClient,
    input: TelegramUpdate,
    reply: string,
    outcome: string,
    operation?: string,
  ): Promise<void> {
    // Ten 300-character titles plus deadlines can exceed Telegram's 4096 limit.
    const chunks = splitTelegramText(reply);
    const buttons =
      outcome === 'success' ? extractReplyButtons(reply) : undefined;
    for (const [index, text] of chunks.entries()) {
      await tx.outboundMessage.create({
        data: {
          operationKey: `${input.key}:reply:${index}`,
          botId: input.botId,
          ownerId: input.ownerId,
          chatId: input.chatId,
          text,
          buttons:
            index === chunks.length - 1 && buttons
              ? (buttons as unknown as Prisma.InputJsonValue)
              : undefined,
        },
      });
    }
    await tx.telegramUpdate.update({
      where: { key: input.key },
      data: { status: 'SUCCEEDED', leaseToken: null, leaseUntil: null },
    });
    await tx.executionRecord.create({
      data: {
        requestId: input.key,
        operation:
          operation ?? (input.text?.startsWith('/') ? 'command' : 'interpret'),
        outcome,
      },
    });
  }
}
