import crypto from 'crypto';
import { EventEmitter } from 'events';
import type {
  AssignmentRule,
  AuditLogEntry,
  AuditOutcome,
  CallOutcome,
  ConditionConfig,
  ConflictResolutionRecord,
  CustomerTimelineEvent,
  EngineMetrics,
  Lead,
  LeadSource,
  LeadStage,
  LoadTestProgressEvent,
  LoadTestReport,
  OrchestratorStateSnapshot,
  QueueMessage,
  QueueTopic,
  Region,
  SalesRep,
  TimelineChannel,
  WorkflowDefinition,
  WorkflowExecution,
} from '../../shared/types.ts';
import { PostgresRepository } from '../db/postgres.ts';
import type {
  BufferedWebhookRecord,
  EngineCountersDelta,
  EngineCountersState,
  LeadDetailResult,
  StateRepository,
} from '../db/repository.ts';
import {
  InProcessQueueDriver,
  PgBossQueueDriver,
  type QueueDriver,
} from '../queue/queueManager.ts';
import {
  classifyCallOutcome,
  classifyWhatsAppIntent,
} from './aiClassifier.ts';
import { JsonRepository } from './persistence.ts';
import {
  createInitialReps,
  createInitialRules,
  createInitialWorkflows,
} from './seed.ts';

const PARTITIONS = 8;

const VOICE_STAGE_PRECEDENCE: Record<string, number> = {
  CALL_INITIATED: 1,
  CALL_RINGING: 2,
  CALL_IN_PROGRESS: 3,
  CALL_COMPLETED: 4,
  CALL_FAILED: 4,
};

const WA_STAGE_PRECEDENCE: Record<string, number> = {
  WA_QUEUED: 1,
  WA_SENT: 2,
  WA_DELIVERED: 3,
  WA_READ: 4,
  WA_INBOUND_MESSAGE: 5,
};

export interface LeadCaptureInput {
  name: string;
  email: string;
  phone: string;
  company?: string;
  region?: Region;
  source?: LeadSource;
  score?: number;
  estimatedValue?: number;
  idempotencyKey?: string;
  workflowId?: string;
  autoCompleteVoiceOutcome?: CallOutcome;
  simulateFailureOnce?: boolean;
  simulatePermanentFailure?: boolean;
  fastMode?: boolean;
  loadRunId?: string;
  loadOutcomeType?: string;
}

export interface ChannelWebhookInput {
  leadId: string;
  channel: 'VOICE_AI' | 'WHATSAPP' | 'CRM';
  eventType: string;
  sequence: number;
  idempotencyKey: string;
  callSessionId?: string;
  callOutcome?: CallOutcome;
  transcript?: string;
  messageText?: string;
  executionId?: string;
  bufferIfOutOfOrder?: boolean;
}

export interface CaptureLeadResponse {
  lead: Lead;
  execution: WorkflowExecution | null;
  deduplicated: boolean;
  queued?: boolean;
  messageId?: string | null;
  jobId?: string | null;
  partition?: number;
}

export interface WebhookQueuedResponse {
  status: 'QUEUED' | 'PROCESSED' | 'DEDUPLICATED' | 'REORDERED_STALE' | 'BUFFERED_OOO' | 'CONFLICT_RESOLVED';
  queued?: boolean;
  messageId?: string | null;
  jobId?: string | null;
  partition?: number;
  conflict?: ConflictResolutionRecord;
}

interface LeadIngestJobPayload {
  messageId: string;
  leadId: string;
  executionId: string;
  partition: number;
}

interface WorkflowStepJobPayload {
  messageId: string;
  leadId: string;
  executionId: string;
  expectedNodeId: string;
  partition: number;
}

interface ChannelWebhookJobPayload {
  messageId: string;
  leadId: string;
  input: ChannelWebhookInput;
  partition: number;
}

interface DelayedTimerJobPayload {
  messageId: string;
  leadId: string;
  executionId: string;
  expectedNodeId: string;
  kind: 'DELAY' | 'REMINDER';
  partition: number;
}

interface DlqJobPayload {
  messageId?: string;
  leadId?: string;
  executionId?: string;
  sourceQueue?: string;
  error?: string;
}

interface StepExecutionOutcome {
  outcome:
    | 'ADVANCED'
    | 'WAITING'
    | 'COMPLETED'
    | 'QUARANTINED'
    | 'DELAY_SCHEDULED'
    | 'RETRY_BACKOFF'
    | 'SKIPPED';
  nextJobData?: WorkflowStepJobPayload;
  delayTimerData?: {
    payload: DelayedTimerJobPayload;
    delayMs: number;
  };
  errorMessage?: string;
}

interface LoadBatchContext {
  leads: Map<string, Lead>;
  leadsByEmail: Map<string, Lead>;
  executions: Map<string, WorkflowExecution>;
  reps: Map<string, SalesRep>;
  rules: AssignmentRule[];
  workflows: Map<string, WorkflowDefinition>;
  queueMessages: QueueMessage[];
  timeline: CustomerTimelineEvent[];
  auditLogs: AuditLogEntry[];
  conflicts: ConflictResolutionRecord[];
  idempotencyKeys: Set<string>;
  channelSeqState: Map<string, number>;
  oooBuffer: BufferedWebhookRecord[];
  counters: EngineCountersState;
}

function hashPartition(key: string): number {
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h) % PARTITIONS;
}

function normalizePhone(raw: string): { valid: boolean; normalized: string } {
  const digits = raw.replace(/[^\d+]/g, '');
  if (/^\+?[1-9]\d{7,14}$/.test(digits)) {
    return {
      valid: true,
      normalized: digits.startsWith('+') ? digits : `+1${digits}`,
    };
  }
  return { valid: false, normalized: raw };
}

function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email.trim());
}

function evaluateCondition(
  cond: ConditionConfig | undefined,
  lead: Lead,
  vars: Record<string, string | number | boolean | null>
): boolean {
  if (!cond) return true;
  const rawVal =
    cond.field in vars
      ? vars[cond.field]
      : (lead as unknown as Record<string, unknown>)[cond.field];

  if (rawVal === undefined || rawVal === null) return false;

  switch (cond.operator) {
    case 'eq':
      return String(rawVal).toLowerCase() === String(cond.value).toLowerCase();
    case 'neq':
      return String(rawVal).toLowerCase() !== String(cond.value).toLowerCase();
    case 'gte':
      return Number(rawVal) >= Number(cond.value);
    case 'lte':
      return Number(rawVal) <= Number(cond.value);
    case 'contains':
      return String(rawVal).toLowerCase().includes(String(cond.value).toLowerCase());
    default:
      return false;
  }
}

export class OrchestratorEngine extends EventEmitter {
  private repo: StateRepository;
  private queue: QueueDriver;
  private readyPromise: Promise<void> | null = null;
  private suppressBroadcast = false;
  private batchCtx: LoadBatchContext | null = null;
  private notifyTimer: NodeJS.Timeout | null = null;
  private activeLoadTestPromise: Promise<LoadTestReport> | null = null;

  constructor() {
    super();
    const databaseUrl = process.env.DATABASE_URL?.trim();
    if (databaseUrl) {
      const pgRepo = new PostgresRepository(databaseUrl);
      this.repo = pgRepo;
      this.queue = new PgBossQueueDriver(databaseUrl, pgRepo.getPool());
    } else {
      this.repo = new JsonRepository();
      this.queue = new InProcessQueueDriver();
    }
    this.registerWorkers();
  }

  public getStorageMode(): 'postgres' | 'json' {
    return this.repo.mode;
  }

  public getQueueMode(): 'pg-boss' | 'in-process' {
    return this.queue.mode;
  }

  private async withTransientRetry<T>(fn: () => Promise<T>, attempts = 3): Promise<T> {
    let lastErr: unknown;
    for (let i = 0; i < attempts; i++) {
      try {
        return await fn();
      } catch (err) {
        lastErr = err;
        if (i < attempts - 1) {
          await new Promise((r) => setTimeout(r, 150 * (i + 1)));
        }
      }
    }
    throw lastErr;
  }

  public async ensureReady(): Promise<void> {
    if (!this.readyPromise) {
      this.readyPromise = this.initialize().catch((err) => {
        this.readyPromise = null;
        throw err;
      });
    }
    await this.readyPromise;
  }

  private async initialize(): Promise<void> {
    await this.repo.init();
    const seeded = await this.repo.hasSeededData();
    if (!seeded) {
      await this.seedInitialFixtures();
      await this.seedComplexJourneys();
    }
    await this.queue.start();
    await this.reconcilePendingTimersFromDb();
  }

  private async reconcilePendingTimersFromDb(): Promise<void> {
    const pendingExecs = await this.repo.listPendingTimerExecutions();
    for (const exec of pendingExecs) {
      const partition = hashPartition(exec.leadId);

      if (exec.status === 'WAITING_DELAY' && exec.currentNodeId) {
        const singletonKey = `timer:${exec.executionId}:${exec.currentNodeId}`;
        const exists = await this.queue.hasQueuedJob('timers.delayed', singletonKey);
        if (!exists) {
          const remainingMs = exec.delayUntil
            ? new Date(exec.delayUntil).getTime() - Date.now()
            : 0;
          const msg = await this.recordQueueMessage(
            'timers.delayed',
            exec.leadId,
            'DELAY_TIMER_REARMED',
            `rearm:${exec.executionId}:${exec.currentNodeId}:${Date.now()}`,
            1,
            remainingMs <= 0
              ? `Recovered overdue DELAY timer for ${exec.executionId}`
              : `Recovered pending DELAY timer for ${exec.executionId}`,
            'QUEUED'
          );
          const payload: DelayedTimerJobPayload = {
            messageId: msg.messageId,
            leadId: exec.leadId,
            executionId: exec.executionId,
            expectedNodeId: exec.currentNodeId,
            kind: 'DELAY',
            partition,
          };
          if (remainingMs <= 0) {
            await this.queue.enqueue('timers.delayed', payload, { singletonKey });
          } else {
            await this.queue.enqueueAfter('timers.delayed', payload, remainingMs, {
              singletonKey,
            });
          }
        }
      }

      const nextReminderAt =
        typeof exec.variables?.nextReminderAt === 'string'
          ? exec.variables.nextReminderAt.trim()
          : '';
      if (nextReminderAt) {
        const remNodeId = String(exec.variables.nextReminderNodeId || 'n-schedule-rem');
        const singletonKey = `timer:${exec.executionId}:reminder:${remNodeId}`;
        const exists = await this.queue.hasQueuedJob('timers.delayed', singletonKey);
        if (!exists) {
          const remainingMs = new Date(nextReminderAt).getTime() - Date.now();
          const msg = await this.recordQueueMessage(
            'timers.delayed',
            exec.leadId,
            'REMINDER_TIMER_REARMED',
            `rearm-rem:${exec.executionId}:${remNodeId}:${Date.now()}`,
            1,
            remainingMs <= 0
              ? `Recovered overdue REMINDER timer for ${exec.executionId}`
              : `Recovered pending REMINDER timer for ${exec.executionId}`,
            'QUEUED'
          );
          const payload: DelayedTimerJobPayload = {
            messageId: msg.messageId,
            leadId: exec.leadId,
            executionId: exec.executionId,
            expectedNodeId: remNodeId,
            kind: 'REMINDER',
            partition,
          };
          if (remainingMs <= 0) {
            await this.queue.enqueue('timers.delayed', payload, { singletonKey });
          } else {
            await this.queue.enqueueAfter('timers.delayed', payload, remainingMs, {
              singletonKey,
            });
          }
        }
      }
    }
  }

  private async seedInitialFixtures(): Promise<void> {
    await this.repo.upsertReps(createInitialReps());
    await this.repo.replaceRules(createInitialRules());
    for (const wf of createInitialWorkflows()) {
      await this.repo.insertWorkflowVersion(wf);
    }
  }

  private notifyClients(): void {
    if (this.suppressBroadcast) return;
    if (this.notifyTimer) return;
    this.notifyTimer = setTimeout(() => {
      this.notifyTimer = null;
      this.emit('state_changed', { timestamp: new Date().toISOString() });
    }, 180);
  }

  private emitLoadTestProgress(evt: LoadTestProgressEvent): void {
    this.emit('load_test_progress', evt);
  }

  private async withLeadLock<T>(leadId: string, task: () => Promise<T>): Promise<T> {
    if (this.batchCtx) {
      return task();
    }
    return this.repo.withLeadLock(leadId, task);
  }

  private partitionConflictFreeWaves<T extends { data: { leadId: string } }>(jobs: T[]): T[][] {
    const waves: T[][] = [];
    for (const job of jobs) {
      let placed = false;
      for (const wave of waves) {
        if (!wave.some((w) => w.data.leadId === job.data.leadId)) {
          wave.push(job);
          placed = true;
          break;
        }
      }
      if (!placed) {
        waves.push([job]);
      }
    }
    return waves;
  }

  private registerWorkers(): void {
    this.queue.registerBatchWorker<LeadIngestJobPayload>('lead.ingest', 2, 40, async (jobs) => {
      await this.repo.updateQueueMessagesStatusBatch(
        jobs.map((job) => ({
          messageId: job.data.messageId,
          status: 'PROCESSING' as const,
          attempts: job.retryCount + 1,
          processedAt: null,
          error: null,
        }))
      );
      this.notifyClients();

      const outcomes: Array<{ id: string; status: 'completed' | 'failed'; error?: string }> = [];
      const waves = this.partitionConflictFreeWaves(jobs);

      for (const wave of waves) {
        const nextJobsToEnqueue: WorkflowStepJobPayload[] = [];
        const statusUpdates: Array<{
          messageId: string;
          status: QueueMessage['status'];
          attempts: number;
          processedAt: string | null;
          error: string | null;
        }> = [];

        try {
          await this.repo.withBatchLeadLocks(
            wave.map((j) => j.data.leadId),
            wave.map((j) => j.data.executionId),
            async () => {
              const now = new Date().toISOString();
              for (const job of wave) {
                const attempt = job.retryCount + 1;
                const res = await this.executeSingleWorkflowStep(job.data.executionId, attempt, false);
                if (res.nextJobData) {
                  nextJobsToEnqueue.push(res.nextJobData);
                }
                statusUpdates.push({
                  messageId: job.data.messageId,
                  status: 'ACKED',
                  attempts: attempt,
                  processedAt: now,
                  error: null,
                });
              }
            }
          );

          await this.withTransientRetry(() =>
            this.repo.updateQueueMessagesStatusBatch(statusUpdates)
          );
          if (nextJobsToEnqueue.length > 0) {
            await this.withTransientRetry(() =>
              this.queue.enqueueBatch(
                'workflow.commands',
                nextJobsToEnqueue.map((data) => ({
                  data,
                  options: {
                    singletonKey: `step:${data.executionId}:${data.expectedNodeId}:${data.messageId}`,
                  },
                }))
              )
            );
          }
          for (const job of wave) {
            outcomes.push({ id: job.id, status: 'completed' });
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const now = new Date().toISOString();
          await this.repo.updateQueueMessagesStatusBatch(
            wave.map((job) => {
              const attempt = job.retryCount + 1;
              return {
                messageId: job.data.messageId,
                status: attempt >= 4 ? ('DEAD_LETTER' as const) : ('QUEUED' as const),
                attempts: attempt,
                processedAt: attempt >= 4 ? now : null,
                error: msg,
              };
            })
          );
          for (const job of wave) {
            outcomes.push({ id: job.id, status: 'failed', error: msg });
          }
        }
      }

      this.notifyClients();
      return outcomes;
    });

    this.queue.registerBatchWorker<WorkflowStepJobPayload>('workflow.commands', 3, 50, async (jobs) => {
      await this.repo.updateQueueMessagesStatusBatch(
        jobs.map((job) => ({
          messageId: job.data.messageId,
          status: 'PROCESSING' as const,
          attempts: job.retryCount + 1,
          processedAt: null,
          error: null,
        }))
      );
      this.notifyClients();

      const outcomes: Array<{ id: string; status: 'completed' | 'failed'; error?: string }> = [];
      const waves = this.partitionConflictFreeWaves(jobs);

      for (const wave of waves) {
        const nextJobsToEnqueue: WorkflowStepJobPayload[] = [];
        const timersToEnqueue: Array<{ payload: DelayedTimerJobPayload; delayMs: number }> = [];
        const statusUpdates: Array<{
          messageId: string;
          status: QueueMessage['status'];
          attempts: number;
          processedAt: string | null;
          error: string | null;
        }> = [];
        const waveOutcomes: Array<{ id: string; status: 'completed' | 'failed'; error?: string }> = [];

        try {
          await this.repo.withBatchLeadLocks(
            wave.map((j) => j.data.leadId),
            wave.map((j) => j.data.executionId),
            async () => {
              const now = new Date().toISOString();
              for (const job of wave) {
                const attempt = job.retryCount + 1;
                const stepOutcome = await this.executeSingleWorkflowStep(
                  job.data.executionId,
                  attempt,
                  false
                );

                if (stepOutcome.outcome === 'RETRY_BACKOFF') {
                  const errText =
                    stepOutcome.errorMessage || 'Transient error — scheduled exponential backoff retry';
                  statusUpdates.push({
                    messageId: job.data.messageId,
                    status: attempt >= 4 ? 'DEAD_LETTER' : 'QUEUED',
                    attempts: attempt,
                    processedAt: attempt >= 4 ? now : null,
                    error: errText,
                  });
                  waveOutcomes.push({
                    id: job.id,
                    status: 'failed',
                    error: errText,
                  });
                } else if (stepOutcome.outcome === 'QUARANTINED') {
                  statusUpdates.push({
                    messageId: job.data.messageId,
                    status: 'DEAD_LETTER',
                    attempts: attempt,
                    processedAt: now,
                    error: stepOutcome.errorMessage || 'Validation failed',
                  });
                  waveOutcomes.push({ id: job.id, status: 'completed' });
                } else {
                  statusUpdates.push({
                    messageId: job.data.messageId,
                    status: 'ACKED',
                    attempts: attempt,
                    processedAt: now,
                    error: null,
                  });
                  if (stepOutcome.nextJobData) {
                    nextJobsToEnqueue.push(stepOutcome.nextJobData);
                  }
                  if (stepOutcome.delayTimerData) {
                    timersToEnqueue.push(stepOutcome.delayTimerData);
                  }
                  waveOutcomes.push({ id: job.id, status: 'completed' });
                }
              }
            }
          );

          await this.withTransientRetry(() =>
            this.repo.updateQueueMessagesStatusBatch(statusUpdates)
          );

          if (nextJobsToEnqueue.length > 0) {
            await this.withTransientRetry(() =>
              this.queue.enqueueBatch(
                'workflow.commands',
                nextJobsToEnqueue.map((data) => ({
                  data,
                  options: {
                    singletonKey: `step:${data.executionId}:${data.expectedNodeId}:${data.messageId}`,
                  },
                }))
              )
            );
          }

          for (const dt of timersToEnqueue) {
            const { payload, delayMs } = dt;
            const singletonKey =
              payload.kind === 'REMINDER'
                ? `timer:${payload.executionId}:reminder:${payload.expectedNodeId}`
                : `timer:${payload.executionId}:${payload.expectedNodeId}`;
            await this.withTransientRetry(() =>
              this.queue.enqueueAfter('timers.delayed', payload, delayMs, {
                singletonKey,
              })
            );
          }

          outcomes.push(...waveOutcomes);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const now = new Date().toISOString();
          await this.repo.updateQueueMessagesStatusBatch(
            wave.map((job) => {
              const attempt = job.retryCount + 1;
              return {
                messageId: job.data.messageId,
                status: attempt >= 4 ? ('DEAD_LETTER' as const) : ('QUEUED' as const),
                attempts: attempt,
                processedAt: attempt >= 4 ? now : null,
                error: msg,
              };
            })
          );
          for (const job of wave) {
            outcomes.push({ id: job.id, status: 'failed', error: msg });
          }
        }
      }

      this.notifyClients();
      return outcomes;
    });

    this.queue.registerBatchWorker<ChannelWebhookJobPayload>('channel.webhooks', 2, 30, async (jobs) => {
      await this.repo.updateQueueMessagesStatusBatch(
        jobs.map((job) => ({
          messageId: job.data.messageId,
          status: 'PROCESSING' as const,
          attempts: job.retryCount + 1,
          processedAt: null,
          error: null,
        }))
      );
      this.notifyClients();

      const outcomes: Array<{ id: string; status: 'completed' | 'failed'; error?: string }> = [];
      const waves = this.partitionConflictFreeWaves(jobs);

      for (const wave of waves) {
        const nextJobsToEnqueue: WorkflowStepJobPayload[] = [];
        const timersToEnqueue: Array<{ payload: DelayedTimerJobPayload; delayMs: number }> = [];
        const statusUpdates: Array<{
          messageId: string;
          status: QueueMessage['status'];
          attempts: number;
          processedAt: string | null;
          error: string | null;
        }> = [];

        try {
          await this.repo.withBatchLeadLocks(
            wave.map((j) => j.data.leadId),
            wave.map((j) => j.data.input.executionId || '').filter(Boolean),
            async () => {
              const now = new Date().toISOString();
              for (const job of wave) {
                const attempt = job.retryCount + 1;
                const result = await this.processWebhookUnderLock(job.data.input, {
                  skipIdempotencyClaim: true,
                  asyncStepDispatch: true,
                  queueMessageId: job.data.messageId,
                });
                statusUpdates.push({
                  messageId: job.data.messageId,
                  status: result.status === 'BUFFERED_OOO' ? 'BUFFERED_OOO' : 'ACKED',
                  attempts: attempt,
                  processedAt: result.status === 'BUFFERED_OOO' ? null : now,
                  error: null,
                });
                if (result.nextStepJobs) {
                  nextJobsToEnqueue.push(...result.nextStepJobs);
                }
                if (result.delayTimers) {
                  timersToEnqueue.push(...result.delayTimers);
                }
              }
            }
          );

          await this.withTransientRetry(() =>
            this.repo.updateQueueMessagesStatusBatch(statusUpdates)
          );

          if (nextJobsToEnqueue.length > 0) {
            await this.withTransientRetry(() =>
              this.queue.enqueueBatch(
                'workflow.commands',
                nextJobsToEnqueue.map((data) => ({
                  data,
                  options: {
                    singletonKey: `step:${data.executionId}:${data.expectedNodeId}:${data.messageId}`,
                  },
                }))
              )
            );
          }

          for (const dt of timersToEnqueue) {
            await this.withTransientRetry(() =>
              this.queue.enqueueAfter('timers.delayed', dt.payload, dt.delayMs, {
                singletonKey: `timer:${dt.payload.executionId}:${dt.payload.expectedNodeId}`,
              })
            );
          }

          for (const job of wave) {
            outcomes.push({ id: job.id, status: 'completed' });
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const now = new Date().toISOString();
          await this.repo.updateQueueMessagesStatusBatch(
            wave.map((job) => {
              const attempt = job.retryCount + 1;
              return {
                messageId: job.data.messageId,
                status: attempt >= 4 ? ('DEAD_LETTER' as const) : ('QUEUED' as const),
                attempts: attempt,
                processedAt: attempt >= 4 ? now : null,
                error: msg,
              };
            })
          );
          for (const job of wave) {
            outcomes.push({ id: job.id, status: 'failed', error: msg });
          }
        }
      }

      this.notifyClients();
      return outcomes;
    });

    this.queue.registerWorker<DelayedTimerJobPayload>('timers.delayed', 4, async (job) => {
      const { messageId, leadId, executionId, expectedNodeId, kind } = job.data;
      const attempt = job.retryCount + 1;
      await this.repo.updateQueueMessageStatus(messageId, {
        status: 'PROCESSING',
        attempts: attempt,
        processedAt: null,
        error: null,
      });
      this.notifyClients();

      try {
        if (kind === 'REMINDER') {
          await this.withLeadLock(leadId, async () => {
            const lead = await this.getLead(leadId);
            const exec = await this.getExecution(executionId);
            const now = new Date().toISOString();
            const reminderKey = `reminder:${executionId}:${expectedNodeId}:${messageId}`;

            if (
              !lead ||
              lead.optOut ||
              lead.stage === 'DISQUALIFIED' ||
              lead.stage === 'ROUTED_TO_REP' ||
              exec?.status === 'CANCELLED'
            ) {
              if (exec) {
                exec.variables.nextReminderAt = null;
                exec.variables.nextReminderNodeId = null;
                exec.updatedAt = now;
                await this.saveExecution(exec);
              }
              await this.addAuditLog(
                'TIMER_SCHEDULER',
                'REMINDER_SKIPPED',
                leadId,
                executionId,
                reminderKey,
                'EXECUTED',
                `Skipped callback reminder because lead is already ${lead?.stage || 'closed'}`
              );
              return;
            }

            lead.lastActivityAt = now;
            lead.updatedAt = now;
            await this.saveLead(lead);

            if (exec) {
              exec.variables.nextReminderAt = null;
              exec.variables.nextReminderNodeId = null;
              exec.updatedAt = now;
              await this.saveExecution(exec);
            }

            await this.addTimelineEvent(
              leadId,
              executionId,
              'SCHEDULER',
              'REMINDER_FIRED',
              'Callback Reminder Fired via pg-boss',
              `Triggered scheduled callback reminder for ${lead.assignedRepName || 'AI Caller'} (${lead.name}).`,
              reminderKey
            );
            await this.addAuditLog(
              'TIMER_SCHEDULER',
              'REMINDER_FIRED',
              leadId,
              executionId,
              reminderKey,
              'EXECUTED',
              `Fired scheduled callback reminder for ${lead.name}`
            );
          });

          await this.repo.updateQueueMessageStatus(messageId, {
            status: 'ACKED',
            attempts: attempt,
            processedAt: new Date().toISOString(),
            error: null,
          });
          this.notifyClients();
          return;
        }

        const nextStepData = await this.withLeadLock(leadId, async () => {
          const exec = await this.getExecution(executionId);
          if (!exec || exec.status !== 'WAITING_DELAY' || exec.currentNodeId !== expectedNodeId) {
            return undefined;
          }
          const wf = await this.getWorkflowPinned(exec.workflowId, exec.workflowVersion);
          const node = wf?.nodes.find((n) => n.id === exec.currentNodeId);
          const now = new Date().toISOString();
          const lastCp = exec.checkpoints[exec.checkpoints.length - 1];
          if (lastCp && lastCp.status === 'WAITING') {
            lastCp.status = 'OK';
            lastCp.exitedAt = now;
            lastCp.note = 'pg-boss delay timer fired';
          }
          exec.delayUntil = null;
          exec.status = 'RUNNING';
          exec.currentNodeId = node?.nextNodeId || '';
          exec.updatedAt = now;
          await this.saveExecution(exec);
          await this.addTimelineEvent(
            leadId,
            executionId,
            'SCHEDULER',
            'DELAY_TIMER_FIRED',
            'Delay Timer Fired via pg-boss',
            `Resuming execution at node ${exec.currentNodeId || 'END'}.`,
            `timer:${executionId}:${expectedNodeId}`
          );
          if (!exec.currentNodeId) {
            exec.status = 'COMPLETED';
            exec.completedAt = now;
            await this.saveExecution(exec);
            return undefined;
          }
          const nextNode = wf?.nodes.find((n) => n.id === exec.currentNodeId);
          return this.createWorkflowStepMessage(
            leadId,
            executionId,
            exec.currentNodeId,
            nextNode?.type || 'STEP'
          );
        });

        await this.repo.updateQueueMessageStatus(messageId, {
          status: 'ACKED',
          attempts: attempt,
          processedAt: new Date().toISOString(),
          error: null,
        });

        if (nextStepData) {
          await this.queue.enqueue('workflow.commands', nextStepData, {
            singletonKey: `step:${nextStepData.executionId}:${nextStepData.expectedNodeId}:${nextStepData.messageId}`,
          });
        }
        this.notifyClients();
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        await this.repo.updateQueueMessageStatus(messageId, {
          status: attempt >= 4 ? 'DEAD_LETTER' : 'QUEUED',
          attempts: attempt,
          processedAt: attempt >= 4 ? new Date().toISOString() : null,
          error: msg,
        });
        this.notifyClients();
        throw err;
      }
    });

    this.queue.registerWorker<DlqJobPayload>('dlq.failed', 2, async (job) => {
      const { messageId, leadId, executionId, error } = job.data;
      const now = new Date().toISOString();
      if (messageId) {
        await this.repo.updateQueueMessageStatus(messageId, {
          status: 'DEAD_LETTER',
          processedAt: now,
          error: error || 'Retries exhausted — moved to DLQ',
        });
      }
      if (leadId && executionId) {
        await this.withLeadLock(leadId, async () => {
          const exec = await this.getExecution(executionId);
          if (exec && exec.status !== 'COMPLETED' && exec.status !== 'CANCELLED') {
            exec.status = 'FAILED_DLQ';
            exec.lastError = error || 'Background worker retries exhausted';
            exec.updatedAt = now;
            await this.saveExecution(exec);
            const dlqKey = `dlq:${executionId}:${Date.now()}`;
            await this.addTimelineEvent(
              leadId,
              executionId,
              'SYSTEM',
              'DLQ_MOVED',
              'Moved to Dead-Letter Queue (DLQ)',
              exec.lastError,
              dlqKey,
              { sentiment: 'NEGATIVE' }
            );
            await this.addAuditLog(
              'SYSTEM_ENGINE',
              'FAILURE_DLQ',
              leadId,
              executionId,
              dlqKey,
              'DLQ_MOVED',
              exec.lastError
            );
          }
        });
      }
      this.notifyClients();
    });
  }

  // Repository abstraction helpers that respect active load-test batch context
  private async getLead(leadId: string): Promise<Lead | null> {
    if (this.batchCtx) {
      return this.batchCtx.leads.get(leadId) || (await this.repo.getLead(leadId));
    }
    return this.repo.getLead(leadId);
  }

  private async findLeadByEmail(email: string): Promise<Lead | null> {
    if (this.batchCtx) {
      const hit = this.batchCtx.leadsByEmail.get(email.toLowerCase().trim());
      if (hit) return hit;
    }
    return this.repo.findLeadByEmail(email);
  }

  private async saveLead(lead: Lead): Promise<void> {
    if (this.batchCtx) {
      this.batchCtx.leads.set(lead.id, lead);
      this.batchCtx.leadsByEmail.set(lead.email.toLowerCase().trim(), lead);
      return;
    }
    await this.repo.upsertLead(lead);
  }

  private async saveExecution(exec: WorkflowExecution): Promise<void> {
    if (this.batchCtx) {
      this.batchCtx.executions.set(exec.executionId, exec);
      return;
    }
    await this.repo.upsertExecution(exec);
  }

  private async getExecution(executionId: string): Promise<WorkflowExecution | null> {
    if (this.batchCtx) {
      return this.batchCtx.executions.get(executionId) || (await this.repo.getExecution(executionId));
    }
    return this.repo.getExecution(executionId);
  }

  private async findActiveExecution(
    leadId: string,
    executionId?: string
  ): Promise<WorkflowExecution | null> {
    if (this.batchCtx) {
      for (const e of this.batchCtx.executions.values()) {
        if (
          e.leadId === leadId &&
          (executionId ? e.executionId === executionId : true) &&
          (e.status === 'WAITING_WEBHOOK' || e.status === 'WAITING_DELAY' || e.status === 'RUNNING')
        ) {
          return e;
        }
      }
    }
    return this.repo.findActiveExecutionForLead(leadId, executionId);
  }

  private async getWorkflowPinned(
    workflowId: string,
    version?: number
  ): Promise<WorkflowDefinition | null> {
    if (this.batchCtx) {
      const key = `${workflowId}::v${version ?? 'latest'}`;
      const cached = this.batchCtx.workflows.get(key);
      if (cached) return cached;
      const wf =
        version !== undefined
          ? (await this.repo.getWorkflowVersion(workflowId, version)) ||
            (await this.repo.getLatestWorkflow(workflowId))
          : await this.repo.getLatestWorkflow(workflowId);
      if (wf) this.batchCtx.workflows.set(key, wf);
      return wf;
    }
    if (version !== undefined) {
      const pinned = await this.repo.getWorkflowVersion(workflowId, version);
      if (pinned) return pinned;
    }
    return this.repo.getLatestWorkflow(workflowId);
  }

  private async claimIdempotencyKey(key: string): Promise<boolean> {
    if (this.batchCtx) {
      if (this.batchCtx.idempotencyKeys.has(key)) return false;
      this.batchCtx.idempotencyKeys.add(key);
      return true;
    }
    return this.repo.claimIdempotencyKey(key);
  }

  private async getChannelSeq(seqKey: string): Promise<number> {
    if (this.batchCtx) {
      return this.batchCtx.channelSeqState.get(seqKey) || 0;
    }
    return this.repo.getChannelSeq(seqKey);
  }

  private async setChannelSeq(seqKey: string, rank: number): Promise<void> {
    if (this.batchCtx) {
      const prev = this.batchCtx.channelSeqState.get(seqKey) || 0;
      this.batchCtx.channelSeqState.set(seqKey, Math.max(prev, rank));
      return;
    }
    await this.repo.upsertChannelSeq(seqKey, rank);
  }

  private async enqueueOooBufferRecord(record: BufferedWebhookRecord): Promise<void> {
    if (this.batchCtx) {
      this.batchCtx.oooBuffer.push(record);
      return;
    }
    await this.repo.enqueueOooBuffer(record);
  }

  private async drainOooBufferRecords(
    seqKey: string,
    maxSequence?: number
  ): Promise<BufferedWebhookRecord[]> {
    if (this.batchCtx) {
      const drained: BufferedWebhookRecord[] = [];
      const remaining: BufferedWebhookRecord[] = [];
      for (const item of this.batchCtx.oooBuffer) {
        if (item.seqKey === seqKey && (maxSequence === undefined || item.sequence <= maxSequence)) {
          drained.push(item);
        } else {
          remaining.push(item);
        }
      }
      this.batchCtx.oooBuffer = remaining;
      return drained.sort((a, b) => a.sequence - b.sequence);
    }
    return this.repo.drainOooBuffer(seqKey, maxSequence);
  }

  private async applyCounterDelta(delta: EngineCountersDelta): Promise<number> {
    if (this.batchCtx) {
      const c = this.batchCtx.counters;
      if (delta.totalProcessedEvents) c.totalProcessedEvents += delta.totalProcessedEvents;
      if (delta.deduplicatedCount) c.deduplicatedCount += delta.deduplicatedCount;
      if (delta.conflictsResolvedCount) c.conflictsResolvedCount += delta.conflictsResolvedCount;
      if (delta.outOfOrderReconciledCount) {
        c.outOfOrderReconciledCount += delta.outOfOrderReconciledCount;
      }
      if (delta.partitionIndex !== undefined && delta.partitionIndex >= 0 && delta.partitionIndex < 8) {
        c.partitionCounts[delta.partitionIndex] = (c.partitionCounts[delta.partitionIndex] || 0) + 1;
      }
      const prev = c.roundRobinCursor;
      if (delta.roundRobinCursor) c.roundRobinCursor += delta.roundRobinCursor;
      return prev;
    }
    return this.repo.incrementCounters(delta);
  }

  private async recordQueueMessage(
    topic: QueueTopic,
    partitionKey: string,
    eventType: string,
    idempotencyKey: string,
    sequence: number,
    summary: string,
    status: QueueMessage['status'] = 'ACKED',
    error?: string
  ): Promise<QueueMessage> {
    const partition = hashPartition(partitionKey);
    await this.applyCounterDelta({
      totalProcessedEvents: 1,
      partitionIndex: partition,
    });

    const msg: QueueMessage = {
      messageId: `msg_${crypto.randomBytes(5).toString('hex')}`,
      topic,
      partitionKey,
      partition,
      eventType,
      idempotencyKey,
      sequence,
      enqueuedAt: new Date().toISOString(),
      processedAt:
        status === 'ACKED' || status === 'DEAD_LETTER' ? new Date().toISOString() : null,
      attempts: status === 'QUEUED' ? 0 : 1,
      maxAttempts: 3,
      status,
      error,
      summary,
    };

    if (this.batchCtx) {
      this.batchCtx.queueMessages.push(msg);
    } else {
      await this.repo.insertQueueMessage(msg);
    }
    return msg;
  }

  private async createWorkflowStepMessage(
    leadId: string,
    executionId: string,
    nodeId: string,
    nodeType: string
  ): Promise<WorkflowStepJobPayload> {
    const msg = await this.recordQueueMessage(
      'workflow.commands',
      leadId,
      `STEP_${nodeType}`,
      `step:${executionId}:${nodeId}:${crypto.randomBytes(3).toString('hex')}`,
      1,
      `Queued workflow node ${nodeId} (${nodeType}) for ${executionId}`,
      'QUEUED'
    );
    return {
      messageId: msg.messageId,
      leadId,
      executionId,
      expectedNodeId: nodeId,
      partition: msg.partition,
    };
  }

  private async addTimelineEvent(
    leadId: string,
    executionId: string | null,
    channel: TimelineChannel,
    eventType: string,
    title: string,
    summary: string,
    idempotencyKey: string,
    options?: {
      sequence?: number;
      outOfOrderResolved?: boolean;
      sentiment?: 'POSITIVE' | 'NEUTRAL' | 'NEGATIVE';
      metadata?: Record<string, string | number | boolean | null>;
    }
  ): Promise<CustomerTimelineEvent> {
    const evt: CustomerTimelineEvent = {
      id: `tl_${crypto.randomBytes(5).toString('hex')}`,
      leadId,
      executionId,
      timestamp: new Date().toISOString(),
      channel,
      eventType,
      title,
      summary,
      sequence: options?.sequence ?? 1,
      outOfOrderResolved: options?.outOfOrderResolved ?? false,
      idempotencyKey,
      sentiment: options?.sentiment,
      metadata: options?.metadata,
    };
    if (this.batchCtx) {
      this.batchCtx.timeline.push(evt);
    } else {
      await this.repo.insertTimelineEvent(evt);
    }
    return evt;
  }

  private async addAuditLog(
    actor: AuditLogEntry['actor'],
    action: string,
    leadId: string,
    executionId: string | null,
    idempotencyKey: string,
    outcome: AuditOutcome,
    detail: string
  ): Promise<AuditLogEntry> {
    const entry: AuditLogEntry = {
      id: `aud_${crypto.randomBytes(5).toString('hex')}`,
      timestamp: new Date().toISOString(),
      actor,
      action,
      leadId,
      executionId,
      idempotencyKey,
      outcome,
      detail,
    };
    if (this.batchCtx) {
      this.batchCtx.auditLogs.push(entry);
    } else {
      await this.repo.insertAuditLog(entry);
    }
    return entry;
  }

  private async checkIdempotency(
    key: string,
    leadId: string,
    executionId: string | null,
    action: string
  ): Promise<boolean> {
    const claimed = await this.claimIdempotencyKey(key);
    if (!claimed) {
      await this.applyCounterDelta({ deduplicatedCount: 1 });
      await this.addAuditLog(
        'WEBHOOK_GATEWAY',
        action,
        leadId,
        executionId,
        key,
        'DEDUPLICATED',
        `Suppressed duplicate event with idempotency key ${key}`
      );
      return false;
    }
    return true;
  }

  /**
   * Async event-driven lead capture: validates, checks idempotency, saves initial lead/execution,
   * enqueues a partitioned job onto pg-boss (`lead.ingest`), and returns 202 immediately.
   */
  public async captureLead(input: LeadCaptureInput): Promise<CaptureLeadResponse> {
    await this.ensureReady();
    if (!input.name || !input.email) {
      throw new Error('name and email are required');
    }

    const idempKey =
      input.idempotencyKey ||
      `lead:${input.email.toLowerCase().trim()}:${input.source || 'WEB_FORM'}`;

    const claimed = await this.claimIdempotencyKey(idempKey);
    if (!claimed) {
      const existing = await this.findLeadByEmail(input.email);
      if (existing) {
        await this.applyCounterDelta({ deduplicatedCount: 1 });
        await this.addAuditLog(
          'WEBHOOK_GATEWAY',
          'LEAD_CAPTURE',
          existing.id,
          null,
          idempKey,
          'DEDUPLICATED',
          `Duplicate lead submission ignored for ${existing.email}`
        );
        this.notifyClients();
        const detail = await this.repo.getLeadDetail(existing.id);
        return {
          lead: existing,
          execution: detail?.executions[0] || null,
          deduplicated: true,
          queued: false,
          messageId: null,
          jobId: null,
          partition: hashPartition(existing.id),
        };
      }
    }

    const leadId = `lead_${crypto.randomBytes(4).toString('hex')}`;
    const partition = hashPartition(leadId);

    const committed = await this.withLeadLock(leadId, async () => {
      const now = new Date().toISOString();
      const phoneCheck = normalizePhone(input.phone || '');
      const lead: Lead = {
        id: leadId,
        name: (input.name || 'Unnamed Lead').trim(),
        email: (input.email || '').trim(),
        phone: phoneCheck.normalized,
        company: (input.company || 'Independent').trim(),
        region: input.region || 'NA',
        source: input.source || 'WEB_FORM',
        score: Math.max(0, Math.min(100, Number(input.score ?? 72))),
        estimatedValue: Number(input.estimatedValue ?? 18000),
        stage: 'CAPTURED',
        assignedRepId: null,
        assignedRepName: null,
        activeChannelLock: 'NONE',
        activeCallSessionId: null,
        lastCallOutcome: null,
        lastTranscript: null,
        optOut: false,
        tags: [],
        lastActivityAt: now,
        createdAt: now,
        updatedAt: now,
      };

      await this.saveLead(lead);

      const wfId =
        input.workflowId ||
        (lead.estimatedValue >= 50000 ? 'wf-vip-fasttrack' : 'wf-lead-lifecycle');

      let wf = await this.getWorkflowPinned(wfId);
      if (!wf) {
        const all = await this.repo.getLatestWorkflows();
        wf = all[0] || null;
      }

      let execution: WorkflowExecution | null = null;
      if (wf) {
        const triggerNode = wf.nodes.find((n) => n.type === 'TRIGGER') || wf.nodes[0];
        if (triggerNode) {
          const execId = `exec_${crypto.randomBytes(4).toString('hex')}`;
          execution = {
            executionId: execId,
            workflowId: wf.id,
            workflowName: wf.name,
            workflowVersion: wf.version,
            leadId: lead.id,
            leadName: lead.name,
            currentNodeId: triggerNode.id,
            status: 'RUNNING',
            variables: {
              score: lead.score,
              region: lead.region,
              estimatedValue: lead.estimatedValue,
              source: lead.source,
              autoCompleteVoiceOutcome: input.autoCompleteVoiceOutcome || null,
              simulateFailureOnce: input.simulateFailureOnce || false,
              simulatePermanentFailure: input.simulatePermanentFailure || false,
              ...(input.fastMode ? { fastMode: true } : {}),
              ...(input.loadRunId ? { loadRunId: input.loadRunId } : {}),
              ...(input.loadOutcomeType ? { loadOutcomeType: input.loadOutcomeType } : {}),
            },
            retryCount: 0,
            maxRetries: 3,
            nextRetryAt: null,
            delayUntil: null,
            lockOwner: `worker-p${partition}`,
            version: 1,
            startedAt: now,
            updatedAt: now,
            completedAt: null,
            lastError: null,
            checkpoints: [],
          };
          await this.saveExecution(execution);
        }
      }

      const msg = await this.recordQueueMessage(
        'lead.ingest',
        leadId,
        'LEAD_CAPTURED',
        idempKey,
        1,
        `Enqueued ${lead.name} (${lead.company}) via ${lead.source} [P${partition}]`,
        'QUEUED'
      );

      await this.addTimelineEvent(
        leadId,
        execution?.executionId || null,
        'SYSTEM',
        'LEAD_CAPTURED',
        'Lead Captured via Inbound Hook',
        `${lead.name} (${lead.email}) queued on partition P${partition} with intent score ${lead.score}.`,
        idempKey,
        { sequence: 1 }
      );
      await this.addAuditLog(
        'SYSTEM_ENGINE',
        'LEAD_CAPTURED',
        leadId,
        execution?.executionId || null,
        idempKey,
        'EXECUTED',
        `Captured lead ${lead.name} and enqueued onto partition ${partition}`
      );

      return { lead, execution, msg };
    });

    let jobId: string | null = null;
    if (committed.execution) {
      jobId = await this.queue.enqueue<LeadIngestJobPayload>(
        'lead.ingest',
        {
          messageId: committed.msg.messageId,
          leadId,
          executionId: committed.execution.executionId,
          partition,
        },
        {
          singletonKey: `ingest:${leadId}:${committed.msg.messageId}`,
        }
      );
    }

    this.notifyClients();
    return {
      lead: committed.lead,
      execution: committed.execution,
      deduplicated: false,
      queued: true,
      messageId: committed.msg.messageId,
      jobId,
      partition,
    };
  }

  /**
   * Synchronous/in-batch lead capture used for deterministic startup demo seeding,
   * conflict/OOO lab simulators, and the 1,000-lead load benchmark.
   */
  private async captureLeadSyncInternal(input: LeadCaptureInput): Promise<{
    lead: Lead;
    execution: WorkflowExecution | null;
    deduplicated: boolean;
  }> {
    const idempKey =
      input.idempotencyKey ||
      `lead:${input.email.toLowerCase().trim()}:${input.source || 'WEB_FORM'}`;

    const claimed = await this.claimIdempotencyKey(idempKey);
    if (!claimed) {
      const existing = await this.findLeadByEmail(input.email);
      if (existing) {
        await this.applyCounterDelta({ deduplicatedCount: 1 });
        await this.addAuditLog(
          'WEBHOOK_GATEWAY',
          'LEAD_CAPTURE',
          existing.id,
          null,
          idempKey,
          'DEDUPLICATED',
          `Duplicate lead submission ignored for ${existing.email}`
        );
        this.notifyClients();
        let latestExec: WorkflowExecution | null = null;
        if (this.batchCtx) {
          for (const e of this.batchCtx.executions.values()) {
            if (e.leadId === existing.id) {
              latestExec = e;
              break;
            }
          }
        } else {
          const detail = await this.repo.getLeadDetail(existing.id);
          latestExec = detail?.executions[0] || null;
        }
        return {
          lead: existing,
          execution: latestExec,
          deduplicated: true,
        };
      }
    }

    const leadId = `lead_${crypto.randomBytes(4).toString('hex')}`;
    return this.withLeadLock(leadId, async () => {
      const now = new Date().toISOString();
      const phoneCheck = normalizePhone(input.phone || '');
      const lead: Lead = {
        id: leadId,
        name: (input.name || 'Unnamed Lead').trim(),
        email: (input.email || '').trim(),
        phone: phoneCheck.normalized,
        company: (input.company || 'Independent').trim(),
        region: input.region || 'NA',
        source: input.source || 'WEB_FORM',
        score: Math.max(0, Math.min(100, Number(input.score ?? 72))),
        estimatedValue: Number(input.estimatedValue ?? 18000),
        stage: 'CAPTURED',
        assignedRepId: null,
        assignedRepName: null,
        activeChannelLock: 'NONE',
        activeCallSessionId: null,
        lastCallOutcome: null,
        lastTranscript: null,
        optOut: false,
        tags: [],
        lastActivityAt: now,
        createdAt: now,
        updatedAt: now,
      };

      await this.saveLead(lead);
      await this.recordQueueMessage(
        'lead.ingest',
        leadId,
        'LEAD_CAPTURED',
        idempKey,
        1,
        `Ingested ${lead.name} (${lead.company}) via ${lead.source}`
      );
      await this.addTimelineEvent(
        leadId,
        null,
        'SYSTEM',
        'LEAD_CAPTURED',
        'Lead Captured via Inbound Hook',
        `${lead.name} (${lead.email}) entered pipeline with intent score ${lead.score}.`,
        idempKey,
        { sequence: 1 }
      );
      await this.addAuditLog(
        'SYSTEM_ENGINE',
        'LEAD_CAPTURED',
        leadId,
        null,
        idempKey,
        'EXECUTED',
        `Captured lead ${lead.name} in partition ${hashPartition(leadId)}`
      );

      const wfId =
        input.workflowId ||
        (lead.estimatedValue >= 50000 ? 'wf-vip-fasttrack' : 'wf-lead-lifecycle');

      const execution = await this.startWorkflowForLeadSync(leadId, wfId, {
        autoCompleteVoiceOutcome: input.autoCompleteVoiceOutcome,
        simulateFailureOnce: input.simulateFailureOnce,
      });

      this.notifyClients();
      return {
        lead: (await this.getLead(leadId))!,
        execution,
        deduplicated: false,
      };
    });
  }

  private async startWorkflowForLeadSync(
    leadId: string,
    workflowId: string,
    opts?: {
      autoCompleteVoiceOutcome?: CallOutcome;
      simulateFailureOnce?: boolean;
    }
  ): Promise<WorkflowExecution | null> {
    let wf = await this.getWorkflowPinned(workflowId);
    if (!wf) {
      const all = await this.repo.getLatestWorkflows();
      wf = all[0] || null;
    }
    const lead = await this.getLead(leadId);
    if (!wf || !lead) return null;

    const triggerNode = wf.nodes.find((n) => n.type === 'TRIGGER') || wf.nodes[0];
    if (!triggerNode) return null;

    const now = new Date().toISOString();
    const execId = `exec_${crypto.randomBytes(4).toString('hex')}`;
    const execution: WorkflowExecution = {
      executionId: execId,
      workflowId: wf.id,
      workflowName: wf.name,
      workflowVersion: wf.version,
      leadId: lead.id,
      leadName: lead.name,
      currentNodeId: triggerNode.id,
      status: 'RUNNING',
      variables: {
        score: lead.score,
        region: lead.region,
        estimatedValue: lead.estimatedValue,
        source: lead.source,
        autoCompleteVoiceOutcome: opts?.autoCompleteVoiceOutcome || null,
        simulateFailureOnce: opts?.simulateFailureOnce || false,
      },
      retryCount: 0,
      maxRetries: 3,
      nextRetryAt: null,
      delayUntil: null,
      lockOwner: `worker-p${hashPartition(lead.id)}`,
      version: 1,
      startedAt: now,
      updatedAt: now,
      completedAt: null,
      lastError: null,
      checkpoints: [],
    };

    await this.saveExecution(execution);
    await this.advanceExecutionLoopSync(execId);
    return this.getExecution(execId);
  }

  private async evaluateAssignmentRule(lead: Lead): Promise<SalesRep | null> {
    const rules = this.batchCtx
      ? this.batchCtx.rules
      : await this.repo.listAllRules();
    const repsList = this.batchCtx
      ? Array.from(this.batchCtx.reps.values())
      : await this.repo.listAllReps();

    const sorted = [...rules]
      .filter((r) => r.enabled)
      .sort((a, b) => a.priority - b.priority);

    const allReps = repsList.filter((r) => r.available);
    if (allReps.length === 0) return null;

    for (const rule of sorted) {
      const val = (lead as unknown as Record<string, unknown>)[rule.conditionField];
      let matched = false;
      if (rule.conditionOp === 'eq') {
        matched = String(val).toLowerCase() === String(rule.conditionValue).toLowerCase();
      } else if (rule.conditionOp === 'gte') {
        matched = Number(val) >= Number(rule.conditionValue);
      } else if (rule.conditionOp === 'lte') {
        matched = Number(val) <= Number(rule.conditionValue);
      }

      if (!matched) continue;

      if (rule.strategy === 'DIRECT_REP' && rule.targetRepId) {
        const direct = allReps.find((r) => r.id === rule.targetRepId);
        if (direct) return direct;
      }

      const pool = rule.targetRegion
        ? allReps.filter((r) => r.region === rule.targetRegion)
        : allReps;
      const candidates = pool.length > 0 ? pool : allReps;

      if (rule.strategy === 'ROUND_ROBIN') {
        const cursorVal = await this.applyCounterDelta({ roundRobinCursor: 1 });
        const chosenIdx = cursorVal % candidates.length;
        return candidates[chosenIdx];
      }

      return [...candidates].sort((a, b) => a.activeLoad - b.activeLoad)[0];
    }

    return [...allReps].sort((a, b) => a.activeLoad - b.activeLoad)[0];
  }

  private interpolateTemplate(template: string, lead: Lead): string {
    return template
      .replace(/\{\{name\}\}/g, lead.name)
      .replace(/\{\{company\}\}/g, lead.company)
      .replace(/\{\{repName\}\}/g, lead.assignedRepName || 'our specialist team')
      .replace(/\{\{region\}\}/g, lead.region);
  }

  private async advanceExecutionLoopSync(executionId: string): Promise<void> {
    let safetyCounter = 0;
    while (safetyCounter < 25) {
      safetyCounter += 1;
      const res = await this.executeSingleWorkflowStep(executionId, 1, true);
      if (res.outcome !== 'ADVANCED') break;
    }
  }

  /**
   * Executes ONE workflow node for `executionId` inside the active lead lock.
   * When `inlineSyncMode` is false (worker pool), it schedules the next step or delayed timer via queue.
   */
  private async executeSingleWorkflowStep(
    executionId: string,
    attempt: number,
    inlineSyncMode: boolean
  ): Promise<StepExecutionOutcome> {
    const exec = await this.getExecution(executionId);
    if (!exec || exec.status !== 'RUNNING') {
      return { outcome: 'SKIPPED' };
    }

    const wf = await this.getWorkflowPinned(exec.workflowId, exec.workflowVersion);
    const lead = await this.getLead(exec.leadId);
    if (!wf || !lead) {
      exec.status = 'FAILED_DLQ';
      exec.lastError = 'Missing workflow definition or lead record';
      await this.saveExecution(exec);
      return { outcome: 'COMPLETED' };
    }

    const node = wf.nodes.find((n) => n.id === exec.currentNodeId);
    if (!node) {
      exec.status = 'COMPLETED';
      exec.completedAt = new Date().toISOString();
      await this.saveExecution(exec);
      return { outcome: 'COMPLETED' };
    }

    const now = new Date().toISOString();
    exec.version += 1;
    exec.updatedAt = now;

    const stepKey = `exec:${exec.executionId}:node:${node.id}:v${exec.checkpoints.length}`;
    const checkpoint = {
      nodeId: node.id,
      nodeLabel: node.label,
      nodeType: node.type,
      enteredAt: now,
      exitedAt: now as string | null,
      status: 'OK' as const,
      attempt,
      note: undefined as string | undefined,
    };

    const advanceToNext = async (nextNodeId: string): Promise<StepExecutionOutcome> => {
      exec.currentNodeId = nextNodeId;
      await this.saveExecution(exec);
      if (inlineSyncMode) {
        return { outcome: 'ADVANCED' };
      }
      if (!nextNodeId) {
        exec.status = 'COMPLETED';
        exec.completedAt = now;
        await this.saveExecution(exec);
        return { outcome: 'COMPLETED' };
      }
      const nextNode = wf.nodes.find((n) => n.id === nextNodeId);
      const nextJobData = await this.createWorkflowStepMessage(
        lead.id,
        exec.executionId,
        nextNodeId,
        nextNode?.type || 'STEP'
      );
      return { outcome: 'ADVANCED', nextJobData };
    };

    if (node.type === 'TRIGGER') {
      exec.checkpoints.push(checkpoint);
      return advanceToNext(node.nextNodeId || '');
    }

    if (node.type === 'VALIDATE') {
      const emailOk = isValidEmail(lead.email);
      const phoneCheck = normalizePhone(lead.phone);
      if (!emailOk || !phoneCheck.valid || lead.name.length < 2) {
        const reasons: string[] = [];
        if (!emailOk) reasons.push('invalid email');
        if (!phoneCheck.valid) reasons.push('invalid phone');
        if (lead.name.length < 2) reasons.push('name too short');
        lead.stage = 'QUARANTINED';
        lead.updatedAt = now;
        exec.status = 'CANCELLED';
        exec.completedAt = now;
        exec.lastError = `Validation failed (${reasons.join(' & ')})`;
        exec.checkpoints.push({
          ...checkpoint,
          status: 'FAILED',
          note: exec.lastError,
        });
        await this.saveLead(lead);
        await this.saveExecution(exec);
        await this.recordQueueMessage(
          'dlq.failed',
          lead.id,
          'VALIDATION_FAILED',
          stepKey,
          1,
          `Quarantined ${lead.name}: ${exec.lastError}`,
          'DEAD_LETTER',
          exec.lastError
        );
        await this.addTimelineEvent(
          lead.id,
          exec.executionId,
          'SYSTEM',
          'VALIDATION_QUARANTINED',
          'Lead Failed Validation & Quarantined',
          exec.lastError,
          stepKey,
          { sentiment: 'NEGATIVE' }
        );
        await this.addAuditLog(
          'SYSTEM_ENGINE',
          'VALIDATE_LEAD',
          lead.id,
          exec.executionId,
          stepKey,
          'QUARANTINED',
          exec.lastError
        );
        return { outcome: 'QUARANTINED', errorMessage: exec.lastError };
      }
      lead.stage = 'VALIDATED';
      lead.phone = phoneCheck.normalized;
      lead.updatedAt = now;
      exec.checkpoints.push(checkpoint);
      await this.saveLead(lead);
      await this.addTimelineEvent(
        lead.id,
        exec.executionId,
        'SYSTEM',
        'LEAD_VALIDATED',
        'Lead Schema Validated',
        `Normalized phone ${lead.phone} and verified email ${lead.email}.`,
        stepKey
      );
      return advanceToNext(node.nextNodeId || '');
    }

    if (node.type === 'ASSIGN_RULE') {
      const rep = await this.evaluateAssignmentRule(lead);
      if (rep) {
        lead.assignedRepId = rep.id;
        lead.assignedRepName = rep.name;
        rep.activeLoad += 1;
        exec.variables.assignedRepName = rep.name;
        if (this.batchCtx) {
          this.batchCtx.reps.set(rep.id, rep);
        } else {
          await this.repo.upsertRep(rep);
        }
      }
      lead.updatedAt = now;
      exec.checkpoints.push({
        ...checkpoint,
        note: rep ? `Assigned to ${rep.name}` : 'Unassigned',
      });
      await this.saveLead(lead);
      await this.addTimelineEvent(
        lead.id,
        exec.executionId,
        'CRM',
        'LEAD_ASSIGNED',
        `Assigned to ${rep ? rep.name : 'Pool'}`,
        `Rule engine routed ${lead.region} lead (score ${lead.score}) to ${rep ? `${rep.name} (${rep.role})` : 'queue'}.`,
        stepKey
      );
      await this.addAuditLog(
        'RULE_ENGINE',
        'ASSIGN_RULE',
        lead.id,
        exec.executionId,
        stepKey,
        'EXECUTED',
        `Assigned rep ${rep?.name || 'none'} via priority rules`
      );
      return advanceToNext(node.nextNodeId || '');
    }

    if (node.type === 'AI_VOICE_CALL') {
      if (lead.optOut) {
        exec.checkpoints.push({
          ...checkpoint,
          status: 'SKIPPED',
          note: 'Skipped: customer opted out',
        });
        return advanceToNext(node.nextNodeId || '');
      }

      if (exec.variables.simulatePermanentFailure === true) {
        const maxR = node.retryPolicy?.maxRetries ?? 3;
        exec.retryCount += 1;
        exec.checkpoints.push({
          ...checkpoint,
          status: attempt >= maxR + 1 ? 'FAILED' : 'RETRYING',
          note: `Voice SIP trunk 503 outage — backoff attempt ${attempt}/${maxR + 1}`,
        });
        await this.saveExecution(exec);
        await this.addAuditLog(
          'SYSTEM_ENGINE',
          'VOICE_CALL_RETRY',
          lead.id,
          exec.executionId,
          `${stepKey}:permfail${attempt}`,
          attempt >= maxR + 1 ? 'DLQ_MOVED' : 'RETRY_SCHEDULED',
          `Permanent Voice API 503 failure (attempt ${attempt}/${maxR + 1})`
        );
        return {
          outcome: 'RETRY_BACKOFF',
          errorMessage: `Voice SIP 503 outage (attempt ${attempt}/${maxR + 1})`,
        };
      }

      if (exec.variables.simulateFailureOnce === true) {
        exec.variables.simulateFailureOnce = false;
        const maxR = node.retryPolicy?.maxRetries ?? 3;
        exec.retryCount += 1;
        if (exec.retryCount <= maxR) {
          exec.checkpoints.push({
            ...checkpoint,
            status: 'RETRYING',
            note: `Voice gateway 503 timeout — pg-boss exponential backoff retry ${exec.retryCount}/${maxR}`,
          });
          await this.saveExecution(exec);
          await this.addAuditLog(
            'SYSTEM_ENGINE',
            'VOICE_CALL_RETRY',
            lead.id,
            exec.executionId,
            `${stepKey}:retry${exec.retryCount}`,
            'RETRY_SCHEDULED',
            `Transient Voice API 503 handled via retry attempt ${exec.retryCount}`
          );
          await this.addTimelineEvent(
            lead.id,
            exec.executionId,
            'VOICE_AI',
            'VOICE_RETRY',
            `Voice Gateway Retry #${exec.retryCount}`,
            'Recovered from transient 503 carrier error using exponential backoff.',
            `${stepKey}:retry${exec.retryCount}`
          );
          if (inlineSyncMode) {
            return { outcome: 'ADVANCED' };
          }
          return {
            outcome: 'RETRY_BACKOFF',
            errorMessage: `Voice Gateway 503 Timeout (attempt ${exec.retryCount}/${maxR})`,
          };
        }
      }

      const sessionId = `call_${crypto.randomBytes(4).toString('hex')}`;
      lead.activeChannelLock = 'VOICE_CALL';
      lead.activeCallSessionId = sessionId;
      lead.stage = 'AI_CALLING';
      lead.lastActivityAt = now;
      lead.updatedAt = now;
      exec.variables.activeCallSessionId = sessionId;

      await this.saveLead(lead);
      if (inlineSyncMode) {
        await this.recordQueueMessage(
          'workflow.commands',
          lead.id,
          'TRIGGER_AI_VOICE_CALL',
          stepKey,
          1,
          `Triggered AI Voice Call (${sessionId}) for ${lead.name}`
        );
      }
      await this.addTimelineEvent(
        lead.id,
        exec.executionId,
        'VOICE_AI',
        'CALL_INITIATED',
        'AI Voice Call Initiated',
        `Acquired VOICE_CALL lock (${sessionId}). Dialing ${lead.phone}...`,
        stepKey,
        { sequence: 1, metadata: { sessionId } }
      );
      await this.addAuditLog(
        'SYSTEM_ENGINE',
        'AI_VOICE_CALL_START',
        lead.id,
        exec.executionId,
        stepKey,
        'EXECUTED',
        `Started AI Voice Call session ${sessionId}`
      );

      const autoOutcome = exec.variables.autoCompleteVoiceOutcome as CallOutcome | null;
      if (autoOutcome) {
        const transcriptMap: Record<CallOutcome, string> = {
          INTERESTED:
            'Customer confirmed budget approval for Q1 rollout and asked to speak directly with an account executive.',
          CALLBACK_REQUESTED:
            'Customer is interested in platform automation but asked for a callback in 30 minutes after team standup.',
          VOICEMAIL: 'Reached automated carrier voicemail after 4 rings; left brief introduction.',
          NO_ANSWER: 'Call rang for 25 seconds with no pickup.',
          NOT_INTERESTED: 'Customer stated they already renewed a multi-year vendor contract.',
          PREEMPTED_BY_WHATSAPP: 'Call preempted mid-session when customer replied on WhatsApp.',
          FAILED: 'Carrier SIP trunk timeout.',
        };
        lead.activeChannelLock = 'NONE';
        lead.activeCallSessionId = null;
        lead.lastCallOutcome = autoOutcome;
        lead.lastTranscript = transcriptMap[autoOutcome];
        exec.variables.callOutcome = autoOutcome;
        exec.checkpoints.push({
          ...checkpoint,
          note: `Completed: ${autoOutcome}`,
        });
        await this.saveLead(lead);
        await this.addTimelineEvent(
          lead.id,
          exec.executionId,
          'VOICE_AI',
          'CALL_COMPLETED',
          `AI Voice Call Outcome: ${autoOutcome}`,
          transcriptMap[autoOutcome],
          `${stepKey}:done`,
          {
            sequence: 4,
            sentiment:
              autoOutcome === 'INTERESTED'
                ? 'POSITIVE'
                : autoOutcome === 'NOT_INTERESTED'
                ? 'NEGATIVE'
                : 'NEUTRAL',
          }
        );
        return advanceToNext(node.nextNodeId || '');
      }

      exec.status = 'WAITING_WEBHOOK';
      exec.checkpoints.push({
        ...checkpoint,
        exitedAt: null,
        status: 'WAITING',
        note: `Active call session ${sessionId} awaiting completion or conflict event`,
      });
      await this.saveExecution(exec);
      return { outcome: 'WAITING' };
    }

    if (node.type === 'ANALYZE_OUTCOME') {
      const fallbackOutcome =
        (exec.variables.callOutcome as CallOutcome) || lead.lastCallOutcome || 'VOICEMAIL';
      const isLoadFastMode = exec.variables.fastMode === true || Boolean(this.batchCtx);
      const transcript =
        lead.lastTranscript ||
        (typeof exec.variables.lastTranscript === 'string' ? exec.variables.lastTranscript : null);

      const classification = await classifyCallOutcome({
        transcript,
        fallbackOutcome,
        leadName: lead.name,
        company: lead.company,
        loadTestMode: isLoadFastMode,
      });

      const outcome = classification.label;
      exec.variables.callOutcome = outcome;
      exec.variables.interested = outcome === 'INTERESTED';
      exec.variables.outcomeSource = classification.source;
      exec.variables.outcomeConfidence = classification.confidence;
      if (lead.lastCallOutcome !== outcome) {
        lead.lastCallOutcome = outcome;
        lead.updatedAt = now;
        await this.saveLead(lead);
      }

      exec.checkpoints.push({
        ...checkpoint,
        note: `Classified outcome: ${outcome} (${Math.round(classification.confidence * 100)}% via ${classification.source})`,
      });

      await this.addTimelineEvent(
        lead.id,
        exec.executionId,
        'VOICE_AI',
        'OUTCOME_ANALYZED',
        `Call Outcome Classified: ${outcome}`,
        `${classification.reasoning} (Confidence: ${Math.round(classification.confidence * 100)}%, Source: ${classification.source})`,
        `${stepKey}:analyze`,
        {
          sentiment:
            outcome === 'INTERESTED'
              ? 'POSITIVE'
              : outcome === 'NOT_INTERESTED' || outcome === 'FAILED'
              ? 'NEGATIVE'
              : 'NEUTRAL',
          metadata: {
            label: classification.label,
            confidence: classification.confidence,
            reasoning: classification.reasoning,
            source: classification.source,
            ...(classification.model ? { model: classification.model } : {}),
          },
        }
      );

      await this.addAuditLog(
        'SYSTEM_ENGINE',
        'ANALYZE_CALL_OUTCOME',
        lead.id,
        exec.executionId,
        stepKey,
        'EXECUTED',
        `Classified call outcome as ${outcome} (confidence ${classification.confidence}, source: ${classification.source})`
      );
      return advanceToNext(node.nextNodeId || '');
    }

    if (node.type === 'BRANCH_SWITCH') {
      const outcome = String(exec.variables.callOutcome || 'VOICEMAIL');
      const nextId = node.branches?.[outcome] || node.nextNodeId || '';
      exec.checkpoints.push({
        ...checkpoint,
        note: `Branched on ${outcome} -> ${nextId}`,
      });
      return advanceToNext(nextId);
    }

    if (node.type === 'IF_ELSE') {
      const matched = evaluateCondition(node.condition, lead, exec.variables);
      const nextId = matched ? node.trueNextId : node.falseNextId;
      exec.checkpoints.push({
        ...checkpoint,
        note: `Condition evaluated to ${matched ? 'TRUE' : 'FALSE'}`,
      });
      return advanceToNext(nextId || node.nextNodeId || '');
    }

    if (node.type === 'WHATSAPP_MESSAGE') {
      if (lead.optOut) {
        exec.checkpoints.push({
          ...checkpoint,
          status: 'SKIPPED',
          note: 'Suppressed: lead opted out',
        });
        return advanceToNext(node.nextNodeId || '');
      }
      if (exec.variables.suppressPostCallWhatsApp === true) {
        exec.checkpoints.push({
          ...checkpoint,
          status: 'SKIPPED',
          note: 'Duplicate WhatsApp follow-up suppressed by Conflict Arbiter',
        });
        await this.addAuditLog(
          'CONFLICT_ARBITER',
          'SUPPRESS_DUPLICATE_WHATSAPP',
          lead.id,
          exec.executionId,
          stepKey,
          'CONFLICT_RESOLVED',
          'Prevented duplicate post-call WhatsApp message because Conflict Arbiter already responded in-context.'
        );
        return advanceToNext(node.nextNodeId || '');
      }

      const text = this.interpolateTemplate(
        node.template || 'Hi {{name}}, following up from {{company}}.',
        lead
      );
      lead.stage = lead.stage === 'ROUTED_TO_REP' ? 'ROUTED_TO_REP' : 'ENGAGED_WHATSAPP';
      lead.lastActivityAt = now;
      lead.updatedAt = now;
      exec.checkpoints.push({
        ...checkpoint,
        note: 'Sent WhatsApp template message',
      });
      await this.saveLead(lead);
      if (inlineSyncMode) {
        await this.recordQueueMessage(
          'workflow.commands',
          lead.id,
          'SEND_WHATSAPP_TEMPLATE',
          stepKey,
          1,
          `Dispatched WhatsApp message to ${lead.name}`
        );
      }
      await this.addTimelineEvent(
        lead.id,
        exec.executionId,
        'WHATSAPP',
        'WA_OUTBOUND_SENT',
        'WhatsApp Follow-Up Sent',
        text,
        stepKey,
        { sequence: 2 }
      );
      await this.addAuditLog(
        'SYSTEM_ENGINE',
        'SEND_WHATSAPP',
        lead.id,
        exec.executionId,
        stepKey,
        'EXECUTED',
        `Sent WhatsApp follow-up to ${lead.phone}`
      );
      return advanceToNext(node.nextNodeId || '');
    }

    if (node.type === 'SCHEDULE_REMINDER') {
      const mins = node.reminderMinutes ?? 30;
      const delayMs = Math.max(250, Math.round(mins * 60000));
      const fireAt = new Date(Date.now() + delayMs).toISOString();
      const isLoadFastMode = exec.variables.fastMode === true || Boolean(this.batchCtx);

      lead.stage = 'CALLBACK_SCHEDULED';
      lead.lastActivityAt = now;
      lead.updatedAt = now;
      if (!inlineSyncMode && !isLoadFastMode) {
        exec.variables.nextReminderAt = fireAt;
        exec.variables.nextReminderNodeId = node.id;
      }
      exec.checkpoints.push({
        ...checkpoint,
        note: `Reminder scheduled (+${mins}m)`,
      });
      await this.saveLead(lead);
      const timerMsg = await this.recordQueueMessage(
        'timers.delayed',
        lead.id,
        'REMINDER_SCHEDULED',
        stepKey,
        1,
        `Scheduled ${mins}m callback reminder for ${lead.assignedRepName || 'AI Caller'}`,
        inlineSyncMode || isLoadFastMode ? 'ACKED' : 'QUEUED'
      );
      await this.addTimelineEvent(
        lead.id,
        exec.executionId,
        'SCHEDULER',
        'REMINDER_SCHEDULED',
        `Callback Reminder Scheduled (+${mins}m)`,
        `Timer queued for ${lead.assignedRepName || 'assigned agent'} to reconnect (fires at ${fireAt}).`,
        stepKey,
        {
          metadata: {
            fireAt,
            reminderMinutes: mins,
          },
        }
      );
      await this.addAuditLog(
        'TIMER_SCHEDULER',
        'SCHEDULE_REMINDER',
        lead.id,
        exec.executionId,
        stepKey,
        'EXECUTED',
        `Scheduled callback reminder in ${mins} minutes (fires at ${fireAt})`
      );
      const nextOutcome = await advanceToNext(node.nextNodeId || '');
      if (!inlineSyncMode && !isLoadFastMode) {
        nextOutcome.delayTimerData = {
          delayMs,
          payload: {
            messageId: timerMsg.messageId,
            leadId: lead.id,
            executionId: exec.executionId,
            expectedNodeId: node.id,
            kind: 'REMINDER',
            partition: timerMsg.partition,
          },
        };
      }
      return nextOutcome;
    }

    if (node.type === 'DELAY') {
      const isLoadFastMode = exec.variables.fastMode === true;
      if (isLoadFastMode) {
        exec.checkpoints.push({
          ...checkpoint,
          note: `Simulated delay (${node.delayLabel || '24h'})`,
        });
        return advanceToNext(node.nextNodeId || '');
      }
      const delayMs = node.delayMs ?? 3600000;
      exec.delayUntil = new Date(Date.now() + delayMs).toISOString();
      exec.status = 'WAITING_DELAY';
      exec.checkpoints.push({
        ...checkpoint,
        exitedAt: null,
        status: 'WAITING',
        note: `Waiting ${node.delayLabel || `${Math.round(delayMs / 60000)}m`}`,
      });
      await this.saveExecution(exec);
      const timerMsg = await this.recordQueueMessage(
        'timers.delayed',
        lead.id,
        'DELAY_TIMER_ENQUEUED',
        stepKey,
        1,
        `Execution paused for durable delay (${node.delayLabel || `${delayMs}ms`})`,
        inlineSyncMode ? 'ACKED' : 'QUEUED'
      );
      await this.addTimelineEvent(
        lead.id,
        exec.executionId,
        'SCHEDULER',
        'DELAY_STARTED',
        `Entered Durable Delay (${node.delayLabel || 'Wait'})`,
        'State persisted; workflow will resume automatically when timer fires or customer replies.',
        stepKey
      );
      if (inlineSyncMode) {
        return { outcome: 'WAITING' };
      }
      return {
        outcome: 'DELAY_SCHEDULED',
        delayTimerData: {
          delayMs,
          payload: {
            messageId: timerMsg.messageId,
            leadId: lead.id,
            executionId: exec.executionId,
            expectedNodeId: node.id,
            kind: 'DELAY',
            partition: timerMsg.partition,
          },
        },
      };
    }

    if (node.type === 'CRM_UPDATE') {
      const targetStage: LeadStage = node.crmStage || 'QUALIFIED';
      lead.stage = targetStage;
      lead.lastActivityAt = now;
      lead.updatedAt = now;
      exec.checkpoints.push({
        ...checkpoint,
        note: `CRM stage -> ${targetStage}`,
      });
      await this.saveLead(lead);
      await this.addTimelineEvent(
        lead.id,
        exec.executionId,
        'CRM',
        'CRM_STAGE_UPDATED',
        `CRM Lifecycle Updated: ${targetStage}`,
        `${lead.name} moved to ${targetStage}${lead.assignedRepName ? ` (Owner: ${lead.assignedRepName})` : ''}.`,
        stepKey,
        { sentiment: targetStage === 'ROUTED_TO_REP' || targetStage === 'QUALIFIED' ? 'POSITIVE' : 'NEUTRAL' }
      );
      await this.addAuditLog(
        'SYSTEM_ENGINE',
        'CRM_UPDATE',
        lead.id,
        exec.executionId,
        stepKey,
        'EXECUTED',
        `Updated CRM stage to ${targetStage}`
      );
      return advanceToNext(node.nextNodeId || '');
    }

    if (node.type === 'END') {
      exec.status = 'COMPLETED';
      exec.completedAt = now;
      exec.checkpoints.push(checkpoint);
      await this.saveExecution(exec);
      await this.addAuditLog(
        'SYSTEM_ENGINE',
        'WORKFLOW_COMPLETED',
        lead.id,
        exec.executionId,
        stepKey,
        'EXECUTED',
        `Completed workflow ${wf.name} v${wf.version}`
      );
      return { outcome: 'COMPLETED' };
    }

    return advanceToNext(node.nextNodeId || '');
  }

  /**
   * Async event-driven webhook ingestion: validates, checks idempotency, saves `QUEUED`
   * queue message, enqueues partitioned job onto `channel.webhooks`, and returns 202 immediately.
   */
  public async handleChannelWebhook(input: ChannelWebhookInput): Promise<WebhookQueuedResponse> {
    await this.ensureReady();
    const lead = await this.repo.getLead(input.leadId);
    if (!lead) {
      throw new Error(`Lead ${input.leadId} not found`);
    }

    const claimed = await this.claimIdempotencyKey(input.idempotencyKey);
    if (!claimed) {
      await this.applyCounterDelta({ deduplicatedCount: 1 });
      const activeExec = await this.repo.findActiveExecutionForLead(lead.id, input.executionId);
      await this.addAuditLog(
        'WEBHOOK_GATEWAY',
        input.eventType,
        lead.id,
        activeExec?.executionId || input.executionId || null,
        input.idempotencyKey,
        'DEDUPLICATED',
        `Suppressed duplicate event with idempotency key ${input.idempotencyKey}`
      );
      this.notifyClients();
      return {
        status: 'DEDUPLICATED',
        queued: false,
        messageId: null,
        jobId: null,
        partition: hashPartition(lead.id),
      };
    }

    const partition = hashPartition(lead.id);
    const msg = await this.recordQueueMessage(
      'channel.webhooks',
      lead.id,
      input.eventType,
      input.idempotencyKey,
      input.sequence,
      `Enqueued ${input.channel} webhook ${input.eventType} (seq ${input.sequence}) [P${partition}]`,
      'QUEUED'
    );

    const jobId = await this.queue.enqueue<ChannelWebhookJobPayload>(
      'channel.webhooks',
      {
        messageId: msg.messageId,
        leadId: lead.id,
        input,
        partition,
      },
      {
        singletonKey: `wh:${input.idempotencyKey}`,
      }
    );

    this.notifyClients();
    return {
      status: 'QUEUED',
      queued: true,
      messageId: msg.messageId,
      jobId,
      partition,
    };
  }

  private async processWebhookUnderLock(
    input: ChannelWebhookInput,
    options: {
      skipIdempotencyClaim?: boolean;
      asyncStepDispatch?: boolean;
      queueMessageId?: string;
    }
  ): Promise<{
    status: 'PROCESSED' | 'DEDUPLICATED' | 'REORDERED_STALE' | 'BUFFERED_OOO' | 'CONFLICT_RESOLVED';
    conflict?: ConflictResolutionRecord;
    nextStepJobs?: WorkflowStepJobPayload[];
    delayTimers?: Array<{ payload: DelayedTimerJobPayload; delayMs: number }>;
  }> {
    const lead = await this.getLead(input.leadId);
    if (!lead) {
      throw new Error(`Lead ${input.leadId} not found`);
    }

    const activeExec = await this.findActiveExecution(lead.id, input.executionId);
    const execId = activeExec?.executionId || input.executionId || null;

    if (!options.skipIdempotencyClaim) {
      if (!(await this.checkIdempotency(input.idempotencyKey, lead.id, execId, input.eventType))) {
        return { status: 'DEDUPLICATED' };
      }
    }

    const seqKey = `${lead.id}:${input.channel}`;
    const lastSeq = await this.getChannelSeq(seqKey);
    const precedenceMap =
      input.channel === 'VOICE_AI' ? VOICE_STAGE_PRECEDENCE : WA_STAGE_PRECEDENCE;
    const incomingRank = precedenceMap[input.eventType] ?? input.sequence;

    if (incomingRank < lastSeq) {
      await this.applyCounterDelta({ outOfOrderReconciledCount: 1 });
      if (!options.queueMessageId) {
        await this.recordQueueMessage(
          'channel.webhooks',
          lead.id,
          input.eventType,
          input.idempotencyKey,
          input.sequence,
          `Reconciled stale out-of-order webhook ${input.eventType} (seq ${incomingRank} < ${lastSeq})`
        );
      }
      await this.addTimelineEvent(
        lead.id,
        execId,
        input.channel,
        input.eventType,
        `Out-of-Order Webhook Reconciled (${input.eventType})`,
        `Packet seq ${incomingRank} arrived after seq ${lastSeq}. Logged safely without regressing workflow state.`,
        input.idempotencyKey,
        { sequence: incomingRank, outOfOrderResolved: true }
      );
      await this.addAuditLog(
        'WEBHOOK_GATEWAY',
        'OUT_OF_ORDER_RECONCILED',
        lead.id,
        execId,
        input.idempotencyKey,
        'REORDERED',
        `Ignored state regression from ${input.eventType} (seq ${incomingRank}) because seq ${lastSeq} already committed.`
      );
      return { status: 'REORDERED_STALE' };
    }

    if (input.bufferIfOutOfOrder && incomingRank > lastSeq + 1) {
      await this.enqueueOooBufferRecord({
        id: `ooo_${crypto.randomBytes(5).toString('hex')}`,
        seqKey,
        leadId: lead.id,
        channel: input.channel,
        sequence: incomingRank,
        payload: input as unknown as Record<string, unknown>,
        createdAt: new Date().toISOString(),
      });
      if (!options.queueMessageId) {
        await this.recordQueueMessage(
          'channel.webhooks',
          lead.id,
          input.eventType,
          input.idempotencyKey,
          input.sequence,
          `Buffered future webhook ${input.eventType} (seq ${incomingRank}) awaiting seq ${lastSeq + 1}`,
          'BUFFERED_OOO'
        );
      }
      await this.addAuditLog(
        'WEBHOOK_GATEWAY',
        'BUFFERED_OUT_OF_ORDER',
        lead.id,
        execId,
        input.idempotencyKey,
        'REORDERED',
        `Persisted future webhook ${input.eventType} (seq ${incomingRank}) in out_of_order_buffer awaiting seq ${lastSeq + 1}.`
      );
      return { status: 'BUFFERED_OOO' };
    }

    const committedSeq = Math.max(lastSeq, incomingRank);
    await this.setChannelSeq(seqKey, committedSeq);
    const now = new Date().toISOString();
    const nextStepJobs: WorkflowStepJobPayload[] = [];
    const delayTimers: Array<{ payload: DelayedTimerJobPayload; delayMs: number }> = [];

    if (
      input.channel === 'WHATSAPP' &&
      input.eventType === 'WA_INBOUND_MESSAGE' &&
      lead.activeChannelLock === 'VOICE_CALL'
    ) {
      const conflictRes = await this.resolveChannelConflict(
        lead,
        activeExec,
        input.messageText || 'Hey, I am in a meeting, please send details on WhatsApp.',
        input.idempotencyKey,
        Boolean(options.asyncStepDispatch),
        Boolean(options.queueMessageId)
      );
      if (conflictRes.nextStepJob) nextStepJobs.push(conflictRes.nextStepJob);
      return {
        status: 'CONFLICT_RESOLVED',
        conflict: conflictRes.record,
        nextStepJobs,
        delayTimers,
      };
    }

    if (input.channel === 'VOICE_AI' && input.eventType === 'CALL_COMPLETED') {
      const outcome: CallOutcome = input.callOutcome || 'INTERESTED';
      lead.activeChannelLock = 'NONE';
      lead.activeCallSessionId = null;
      lead.lastCallOutcome = outcome;
      lead.lastTranscript =
        input.transcript || `AI call concluded with outcome ${outcome}.`;
      lead.lastActivityAt = now;
      lead.updatedAt = now;

      await this.saveLead(lead);
      if (!options.queueMessageId) {
        await this.recordQueueMessage(
          'channel.webhooks',
          lead.id,
          'CALL_COMPLETED',
          input.idempotencyKey,
          incomingRank,
          `Voice webhook CALL_COMPLETED (${outcome}) for ${lead.name}`
        );
      }
      await this.addTimelineEvent(
        lead.id,
        execId,
        'VOICE_AI',
        'CALL_COMPLETED',
        `AI Voice Call Completed: ${outcome}`,
        lead.lastTranscript,
        input.idempotencyKey,
        {
          sequence: incomingRank,
          sentiment:
            outcome === 'INTERESTED'
              ? 'POSITIVE'
              : outcome === 'NOT_INTERESTED'
              ? 'NEGATIVE'
              : 'NEUTRAL',
        }
      );

      if (activeExec) {
        const wf = await this.getWorkflowPinned(activeExec.workflowId, activeExec.workflowVersion);
        const currentNode = wf?.nodes.find((n) => n.id === activeExec.currentNodeId);
        const lastCp = activeExec.checkpoints[activeExec.checkpoints.length - 1];
        if (lastCp && lastCp.status === 'WAITING') {
          lastCp.status = 'OK';
          lastCp.exitedAt = now;
          lastCp.note = `Outcome: ${outcome}`;
        }
        activeExec.variables.callOutcome = outcome;
        activeExec.status = 'RUNNING';
        activeExec.currentNodeId = currentNode?.nextNodeId || '';
        await this.saveExecution(activeExec);

        if (options.asyncStepDispatch) {
          if (activeExec.currentNodeId) {
            const nextNode = wf?.nodes.find((n) => n.id === activeExec.currentNodeId);
            nextStepJobs.push(
              await this.createWorkflowStepMessage(
                lead.id,
                activeExec.executionId,
                activeExec.currentNodeId,
                nextNode?.type || 'STEP'
              )
            );
          } else {
            activeExec.status = 'COMPLETED';
            activeExec.completedAt = now;
            await this.saveExecution(activeExec);
          }
        } else {
          await this.advanceExecutionLoopSync(activeExec.executionId);
        }
      }

      // Clear/drain any persisted buffered events up to committedSeq
      await this.drainOooBufferRecords(seqKey, committedSeq);
      return { status: 'PROCESSED', nextStepJobs, delayTimers };
    }

    if (input.channel === 'WHATSAPP' && input.eventType === 'WA_INBOUND_MESSAGE') {
      const msg = input.messageText || 'Yes, please send the demo link!';
      const isLoadFastMode = Boolean(this.batchCtx) || activeExec?.variables.fastMode === true;
      const intentResult = await classifyWhatsAppIntent({
        message: msg,
        inChannelConflict: false,
        leadName: lead.name,
        loadTestMode: isLoadFastMode,
      });

      lead.lastActivityAt = now;
      lead.updatedAt = now;
      if (intentResult.label === 'OPT_OUT') {
        lead.optOut = true;
        lead.stage = 'DISQUALIFIED';
      } else {
        lead.stage = 'ENGAGED_WHATSAPP';
      }

      await this.saveLead(lead);
      if (!options.queueMessageId) {
        await this.recordQueueMessage(
          'channel.webhooks',
          lead.id,
          'WA_INBOUND_MESSAGE',
          input.idempotencyKey,
          incomingRank,
          `Inbound WhatsApp reply from ${lead.name}`
        );
      }
      await this.addTimelineEvent(
        lead.id,
        execId,
        'WHATSAPP',
        'WA_INBOUND_MESSAGE',
        'Customer Replied on WhatsApp',
        `"${msg}" — Intent: ${intentResult.label} (${Math.round(intentResult.confidence * 100)}% via ${intentResult.source}): ${intentResult.reasoning}`,
        input.idempotencyKey,
        {
          sequence: incomingRank,
          sentiment: intentResult.label === 'OPT_OUT' ? 'NEGATIVE' : 'POSITIVE',
          metadata: {
            label: intentResult.label,
            confidence: intentResult.confidence,
            reasoning: intentResult.reasoning,
            source: intentResult.source,
            ...(intentResult.model ? { model: intentResult.model } : {}),
          },
        }
      );

      if (activeExec && intentResult.label === 'OPT_OUT') {
        activeExec.status = 'CANCELLED';
        activeExec.completedAt = now;
        activeExec.delayUntil = null;
        activeExec.variables.nextReminderAt = null;
        const lastCp = activeExec.checkpoints[activeExec.checkpoints.length - 1];
        if (lastCp && lastCp.status === 'WAITING') {
          lastCp.status = 'PREEMPTED';
          lastCp.exitedAt = now;
          lastCp.note = 'Halted due to WhatsApp opt-out';
        }
        await this.saveExecution(activeExec);
      } else if (activeExec && activeExec.status === 'WAITING_DELAY') {
        const wf = await this.getWorkflowPinned(activeExec.workflowId, activeExec.workflowVersion);
        const currentNode = wf?.nodes.find((n) => n.id === activeExec.currentNodeId);
        const lastCp = activeExec.checkpoints[activeExec.checkpoints.length - 1];
        if (lastCp && lastCp.status === 'WAITING') {
          lastCp.status = 'OK';
          lastCp.exitedAt = now;
          lastCp.note = 'Interrupted delay: customer replied on WhatsApp';
        }
        activeExec.delayUntil = null;
        activeExec.variables.nextReminderAt = null;
        activeExec.variables.customerReplied = true;
        activeExec.status = 'RUNNING';
        const routeNode = wf?.nodes.find((n) => n.id === 'n-crm-route');
        activeExec.currentNodeId = routeNode ? routeNode.id : currentNode?.nextNodeId || '';
        await this.saveExecution(activeExec);

        if (options.asyncStepDispatch) {
          if (activeExec.currentNodeId) {
            const nextNode = wf?.nodes.find((n) => n.id === activeExec.currentNodeId);
            nextStepJobs.push(
              await this.createWorkflowStepMessage(
                lead.id,
                activeExec.executionId,
                activeExec.currentNodeId,
                nextNode?.type || 'STEP'
              )
            );
          }
        } else {
          await this.advanceExecutionLoopSync(activeExec.executionId);
        }
      }

      return { status: 'PROCESSED', nextStepJobs, delayTimers };
    }

    if (!options.queueMessageId) {
      await this.recordQueueMessage(
        'channel.webhooks',
        lead.id,
        input.eventType,
        input.idempotencyKey,
        incomingRank,
        `Processed ${input.channel} event ${input.eventType}`
      );
    }
    await this.addTimelineEvent(
      lead.id,
      execId,
      input.channel,
      input.eventType,
      `${input.channel} Event: ${input.eventType}`,
      `Webhook sequence ${incomingRank} committed.`,
      input.idempotencyKey,
      { sequence: incomingRank }
    );

    // Drain any buffered events that are now contiguous (sequence <= committedSeq + 1)
    const drained = await this.drainOooBufferRecords(seqKey, committedSeq + 1);
    for (const item of drained) {
      const payload = item.payload as unknown as ChannelWebhookInput;
      const subRes = await this.processWebhookUnderLock(payload, {
        skipIdempotencyClaim: true,
        asyncStepDispatch: options.asyncStepDispatch,
      });
      if (subRes.nextStepJobs) nextStepJobs.push(...subRes.nextStepJobs);
      if (subRes.delayTimers) delayTimers.push(...subRes.delayTimers);
    }

    return { status: 'PROCESSED', nextStepJobs, delayTimers };
  }

  private async resolveChannelConflict(
    lead: Lead,
    activeExec: WorkflowExecution | null,
    inboundMessage: string,
    idempotencyKey: string,
    asyncStepDispatch = false,
    skipQueueRecord = false
  ): Promise<{
    record: ConflictResolutionRecord;
    nextStepJob?: WorkflowStepJobPayload;
  }> {
    const now = new Date().toISOString();
    const callSessionId = lead.activeCallSessionId || 'call_active';
    const wf = activeExec
      ? await this.getWorkflowPinned(activeExec.workflowId, activeExec.workflowVersion)
      : null;
    const isLoadFastMode = Boolean(this.batchCtx) || activeExec?.variables.fastMode === true;

    const intentResult = await classifyWhatsAppIntent({
      message: inboundMessage,
      inChannelConflict: true,
      activeCallSessionId: callSessionId,
      conflictPolicyHint: wf?.conflictPolicy,
      leadName: lead.name,
      loadTestMode: isLoadFastMode,
    });
    const intent = intentResult.label;

    const policyApplied: ConflictResolutionRecord['policyApplied'] =
      intent === 'OPT_OUT'
        ? 'OPT_OUT_HALT_ALL'
        : wf?.conflictPolicy || intentResult.recommendedPolicy || 'PREEMPT_CALL_AND_PIVOT';

    const classificationMeta: Record<string, string | number | boolean | null> = {
      label: intentResult.label,
      confidence: intentResult.confidence,
      reasoning: intentResult.reasoning,
      source: intentResult.source,
      policyApplied,
      ...(intentResult.model ? { model: intentResult.model } : {}),
    };

    const actionsTaken: string[] = [];
    let nextStepJob: WorkflowStepJobPayload | undefined;

    await this.addTimelineEvent(
      lead.id,
      activeExec?.executionId || null,
      'WHATSAPP',
      'WA_INBOUND_DURING_CALL',
      'Competing WhatsApp Reply Received Mid-Call',
      `"${inboundMessage}" arrived while AI Voice Call ${callSessionId} was active.`,
      `${idempotencyKey}:inbound`,
      { sequence: 5, metadata: classificationMeta }
    );

    if (policyApplied === 'OPT_OUT_HALT_ALL') {
      lead.optOut = true;
      lead.activeChannelLock = 'NONE';
      lead.activeCallSessionId = null;
      lead.lastCallOutcome = 'PREEMPTED_BY_WHATSAPP';
      lead.stage = 'DISQUALIFIED';
      actionsTaken.push(`Terminated active AI Voice Call (${callSessionId}) immediately`);
      actionsTaken.push('Marked optOut=true and suppressed all pending WhatsApp & reminder steps');
      actionsTaken.push('Transitioned CRM stage to DISQUALIFIED');

      await this.addTimelineEvent(
        lead.id,
        activeExec?.executionId || null,
        'ARBITER',
        'CONFLICT_RESOLVED',
        'Conflict Arbiter: Opt-Out Halted All Channels',
        `Detected ${intent} (${Math.round(intentResult.confidence * 100)}% via ${intentResult.source}): ${intentResult.reasoning}`,
        `${idempotencyKey}:arbiter`,
        { sentiment: 'NEGATIVE', metadata: classificationMeta }
      );

      if (activeExec) {
        activeExec.status = 'CANCELLED';
        activeExec.completedAt = now;
        const lastCp = activeExec.checkpoints[activeExec.checkpoints.length - 1];
        if (lastCp && lastCp.status === 'WAITING') {
          lastCp.status = 'PREEMPTED';
          lastCp.exitedAt = now;
          lastCp.note = 'Halted due to WhatsApp opt-out';
        }
        await this.saveExecution(activeExec);
      }
      await this.saveLead(lead);
    } else if (policyApplied === 'PREEMPT_CALL_AND_PIVOT') {
      lead.activeChannelLock = 'WHATSAPP';
      lead.activeCallSessionId = null;
      lead.lastCallOutcome = 'PREEMPTED_BY_WHATSAPP';
      lead.lastTranscript = `Call gracefully concluded mid-session after customer pivoted to WhatsApp ("${inboundMessage}").`;
      lead.stage = 'ENGAGED_WHATSAPP';

      actionsTaken.push(`Sent graceful hangup signal to active AI Voice Call (${callSessionId})`);
      actionsTaken.push('Transferred channel lock: VOICE_CALL -> WHATSAPP');
      actionsTaken.push('Flagged suppressPostCallWhatsApp=true to prevent duplicate follow-up');
      actionsTaken.push('Dispatched single unified WhatsApp reply acknowledging customer context');

      await this.saveLead(lead);
      await this.addTimelineEvent(
        lead.id,
        activeExec?.executionId || null,
        'ARBITER',
        'CONFLICT_RESOLVED',
        'Conflict Arbiter: Preempted Voice Call & Pivoted to WhatsApp',
        `Detected ${intent} (${Math.round(intentResult.confidence * 100)}% via ${intentResult.source}): ${intentResult.reasoning}`,
        `${idempotencyKey}:arbiter`,
        { sentiment: 'POSITIVE', metadata: classificationMeta }
      );

      await this.addTimelineEvent(
        lead.id,
        activeExec?.executionId || null,
        'WHATSAPP',
        'WA_CONTEXTUAL_REPLY',
        'Unified WhatsApp Reply Sent',
        `Hi ${lead.name}, totally understand you're tied up on a call/meeting—sharing our pricing & quick booking link right here so we don't interrupt you again.`,
        `${idempotencyKey}:wa-reply`,
        { sequence: 6, sentiment: 'POSITIVE' }
      );

      if (activeExec) {
        activeExec.variables.callOutcome = 'PREEMPTED_BY_WHATSAPP';
        activeExec.variables.suppressPostCallWhatsApp = true;
        const lastCp = activeExec.checkpoints[activeExec.checkpoints.length - 1];
        if (lastCp && lastCp.status === 'WAITING') {
          lastCp.status = 'PREEMPTED';
          lastCp.exitedAt = now;
          lastCp.note = 'Preempted by WhatsApp reply';
        }
        const currentNode = wf?.nodes.find((n) => n.id === activeExec.currentNodeId);
        activeExec.status = 'RUNNING';
        activeExec.currentNodeId = currentNode?.nextNodeId || '';
        await this.saveExecution(activeExec);
        if (asyncStepDispatch) {
          if (activeExec.currentNodeId) {
            const nextNode = wf?.nodes.find((n) => n.id === activeExec.currentNodeId);
            nextStepJob = await this.createWorkflowStepMessage(
              lead.id,
              activeExec.executionId,
              activeExec.currentNodeId,
              nextNode?.type || 'STEP'
            );
          }
        } else {
          await this.advanceExecutionLoopSync(activeExec.executionId);
        }
      }
    } else {
      actionsTaken.push(`Kept AI Voice Call (${callSessionId}) active under VOICE_CALL lock`);
      actionsTaken.push(`Injected WhatsApp message into live AI Voice Agent prompt context`);
      actionsTaken.push('Suppressed duplicate automated WhatsApp reply during active voice session');

      await this.addTimelineEvent(
        lead.id,
        activeExec?.executionId || null,
        'ARBITER',
        'CONFLICT_RESOLVED',
        'Conflict Arbiter: Injected Context into Active Voice Call',
        `Detected ${intent} (${Math.round(intentResult.confidence * 100)}% via ${intentResult.source}): ${intentResult.reasoning}`,
        `${idempotencyKey}:arbiter`,
        { metadata: classificationMeta }
      );
    }

    lead.lastActivityAt = now;
    lead.updatedAt = now;
    await this.saveLead(lead);

    const record: ConflictResolutionRecord = {
      id: `conf_${crypto.randomBytes(4).toString('hex')}`,
      timestamp: now,
      leadId: lead.id,
      leadName: lead.name,
      executionId: activeExec?.executionId || 'none',
      activeVoiceSessionId: callSessionId,
      competingChannel: 'WHATSAPP',
      inboundMessage,
      detectedIntent: intent,
      policyApplied,
      actionsTaken,
      duplicatePrevented: true,
    };

    if (this.batchCtx) {
      this.batchCtx.conflicts.push(record);
    } else {
      await this.repo.insertConflict(record);
    }

    await this.applyCounterDelta({ conflictsResolvedCount: 1 });
    if (!skipQueueRecord) {
      await this.recordQueueMessage(
        'channel.webhooks',
        lead.id,
        'CONFLICT_ARBITRATED',
        idempotencyKey,
        5,
        `Resolved WhatsApp vs Voice (${callSessionId}) conflict via ${policyApplied}`
      );
    }
    await this.addAuditLog(
      'CONFLICT_ARBITER',
      'RESOLVE_CHANNEL_CONFLICT',
      lead.id,
      activeExec?.executionId || null,
      idempotencyKey,
      'CONFLICT_RESOLVED',
      `${policyApplied}: ${actionsTaken.join(' | ')}`
    );

    return { record, nextStepJob };
  }

  public async pauseExecution(executionId: string): Promise<WorkflowExecution> {
    await this.ensureReady();
    const exec = await this.getExecution(executionId);
    if (!exec) throw new Error('Execution not found');
    const updated = await this.withLeadLock(exec.leadId, async () => {
      const current = await this.getExecution(executionId);
      if (!current) throw new Error('Execution not found');
      if (current.status === 'COMPLETED' || current.status === 'CANCELLED') {
        throw new Error(`Cannot pause execution in ${current.status} state`);
      }
      current.variables.statusBeforePause = current.status;
      current.status = 'PAUSED';
      current.updatedAt = new Date().toISOString();
      await this.saveExecution(current);
      await this.addTimelineEvent(
        current.leadId,
        current.executionId,
        'SYSTEM',
        'WORKFLOW_PAUSED',
        'Workflow Paused by Operator',
        `Paused at node ${current.currentNodeId}. State checkpoint persisted.`,
        `pause:${current.executionId}:${Date.now()}`
      );
      await this.addAuditLog(
        'ADMIN_OPERATOR',
        'PAUSE_WORKFLOW',
        current.leadId,
        current.executionId,
        `pause:${current.executionId}:${Date.now()}`,
        'PAUSED',
        `Paused workflow at node ${current.currentNodeId}`
      );
      return current;
    });
    this.notifyClients();
    return updated;
  }

  public async resumeExecution(executionId: string): Promise<WorkflowExecution> {
    await this.ensureReady();
    const exec = await this.getExecution(executionId);
    if (!exec) throw new Error('Execution not found');
    const { current, nextJob } = await this.withLeadLock(exec.leadId, async () => {
      const cur = await this.getExecution(executionId);
      if (!cur) throw new Error('Execution not found');
      if (cur.status !== 'PAUSED') {
        throw new Error(`Execution is ${cur.status}, not PAUSED`);
      }
      const prev = cur.variables.statusBeforePause as WorkflowExecution['status'] | null;
      cur.status = prev === 'WAITING_WEBHOOK' || prev === 'WAITING_DELAY' ? prev : 'RUNNING';
      cur.updatedAt = new Date().toISOString();
      await this.saveExecution(cur);
      await this.addTimelineEvent(
        cur.leadId,
        cur.executionId,
        'SYSTEM',
        'WORKFLOW_RESUMED',
        'Workflow Resumed from Checkpoint',
        `Restored state to ${cur.status} at node ${cur.currentNodeId}.`,
        `resume:${cur.executionId}:${Date.now()}`
      );
      await this.addAuditLog(
        'ADMIN_OPERATOR',
        'RESUME_WORKFLOW',
        cur.leadId,
        cur.executionId,
        `resume:${cur.executionId}:${Date.now()}`,
        'RESUMED',
        `Resumed workflow from checkpoint ${cur.currentNodeId}`
      );
      let stepJob: WorkflowStepJobPayload | undefined;
      if (cur.status === 'RUNNING' && cur.currentNodeId) {
        const wf = await this.getWorkflowPinned(cur.workflowId, cur.workflowVersion);
        const node = wf?.nodes.find((n) => n.id === cur.currentNodeId);
        stepJob = await this.createWorkflowStepMessage(
          cur.leadId,
          cur.executionId,
          cur.currentNodeId,
          node?.type || 'STEP'
        );
      }
      return { current: cur, nextJob: stepJob };
    });

    if (nextJob) {
      await this.queue.enqueue('workflow.commands', nextJob, {
        singletonKey: `step:${nextJob.executionId}:${nextJob.expectedNodeId}:${nextJob.messageId}`,
      });
    }
    this.notifyClients();
    return (await this.getExecution(executionId)) || current;
  }

  public async cancelExecution(executionId: string): Promise<WorkflowExecution> {
    await this.ensureReady();
    const exec = await this.getExecution(executionId);
    if (!exec) throw new Error('Execution not found');
    const updated = await this.withLeadLock(exec.leadId, async () => {
      const current = await this.getExecution(executionId);
      if (!current) throw new Error('Execution not found');
      const lead = await this.getLead(current.leadId);
      if (lead && lead.activeChannelLock === 'VOICE_CALL') {
        lead.activeChannelLock = 'NONE';
        lead.activeCallSessionId = null;
        await this.saveLead(lead);
      }
      current.status = 'CANCELLED';
      current.completedAt = new Date().toISOString();
      current.updatedAt = current.completedAt;
      await this.saveExecution(current);
      await this.addTimelineEvent(
        current.leadId,
        current.executionId,
        'SYSTEM',
        'WORKFLOW_CANCELLED',
        'Workflow Cancelled',
        'Cancelled execution and released any active channel locks.',
        `cancel:${current.executionId}:${Date.now()}`
      );
      await this.addAuditLog(
        'ADMIN_OPERATOR',
        'CANCEL_WORKFLOW',
        current.leadId,
        current.executionId,
        `cancel:${current.executionId}:${Date.now()}`,
        'CANCELLED',
        'Cancelled active execution and released locks'
      );
      return current;
    });
    this.notifyClients();
    return updated;
  }

  public async injectFailureToDLQ(
    executionId: string,
    reason = 'Downstream CRM/Voice Gateway 503 Exhausted'
  ): Promise<WorkflowExecution> {
    await this.ensureReady();
    const updated = await this.injectFailureToDLQInternal(executionId, reason);
    this.notifyClients();
    return updated;
  }

  private async injectFailureToDLQInternal(
    executionId: string,
    reason = 'Downstream CRM/Voice Gateway 503 Exhausted'
  ): Promise<WorkflowExecution> {
    const exec = await this.getExecution(executionId);
    if (!exec) throw new Error('Execution not found');
    return this.withLeadLock(exec.leadId, async () => {
      const current = await this.getExecution(executionId);
      if (!current) throw new Error('Execution not found');
      const now = new Date().toISOString();
      current.status = 'FAILED_DLQ';
      current.retryCount = current.maxRetries;
      current.lastError = reason;
      current.updatedAt = now;
      await this.saveExecution(current);
      const key = `dlq:${current.executionId}:${Date.now()}`;
      await this.recordQueueMessage(
        'dlq.failed',
        current.leadId,
        'EXECUTION_DLQ',
        key,
        1,
        reason,
        'DEAD_LETTER',
        reason
      );
      await this.addTimelineEvent(
        current.leadId,
        current.executionId,
        'SYSTEM',
        'DLQ_MOVED',
        'Moved to Dead-Letter Queue (DLQ)',
        `Retries exhausted (${current.retryCount}/${current.maxRetries}): ${reason}`,
        key,
        { sentiment: 'NEGATIVE' }
      );
      await this.addAuditLog(
        'SYSTEM_ENGINE',
        'FAILURE_DLQ',
        current.leadId,
        current.executionId,
        key,
        'DLQ_MOVED',
        reason
      );
      return current;
    });
  }

  public async recoverFromDLQ(executionId: string): Promise<WorkflowExecution> {
    await this.ensureReady();
    const exec = await this.getExecution(executionId);
    if (!exec) throw new Error('Execution not found');
    const { current, nextJob } = await this.withLeadLock(exec.leadId, async () => {
      const cur = await this.getExecution(executionId);
      if (!cur) throw new Error('Execution not found');
      if (cur.status !== 'FAILED_DLQ') {
        throw new Error('Execution is not in FAILED_DLQ state');
      }
      const now = new Date().toISOString();
      cur.status = 'RUNNING';
      cur.retryCount = 0;
      cur.lastError = null;
      cur.updatedAt = now;
      await this.saveExecution(cur);
      const key = `recover:${cur.executionId}:${Date.now()}`;
      await this.addTimelineEvent(
        cur.leadId,
        cur.executionId,
        'SYSTEM',
        'DLQ_RECOVERED',
        'Recovered from DLQ & Replayed',
        `Replaying execution from checkpoint node ${cur.currentNodeId}.`,
        key,
        { sentiment: 'POSITIVE' }
      );
      await this.addAuditLog(
        'ADMIN_OPERATOR',
        'RECOVER_DLQ',
        cur.leadId,
        cur.executionId,
        key,
        'RECOVERED',
        `Replayed execution from DLQ at node ${cur.currentNodeId}`
      );

      let stepJob: WorkflowStepJobPayload | undefined;
      if (cur.currentNodeId) {
        const wf = await this.getWorkflowPinned(cur.workflowId, cur.workflowVersion);
        const node = wf?.nodes.find((n) => n.id === cur.currentNodeId);
        stepJob = await this.createWorkflowStepMessage(
          cur.leadId,
          cur.executionId,
          cur.currentNodeId,
          node?.type || 'STEP'
        );
      }
      return { current: cur, nextJob: stepJob };
    });

    if (nextJob) {
      await this.queue.enqueue('workflow.commands', nextJob, {
        singletonKey: `step:${nextJob.executionId}:${nextJob.expectedNodeId}:${nextJob.messageId}`,
      });
    }
    this.notifyClients();
    return (await this.getExecution(executionId)) || current;
  }

  public async advanceWaitingExecution(
    executionId: string,
    simulatedCallOutcome?: CallOutcome
  ): Promise<WorkflowExecution> {
    await this.ensureReady();
    const exec = await this.getExecution(executionId);
    if (!exec) throw new Error('Execution not found');

    if (exec.status === 'WAITING_WEBHOOK') {
      const nextStepJobs = await this.withLeadLock(exec.leadId, async () => {
        const res = await this.processWebhookUnderLock(
          {
            leadId: exec.leadId,
            executionId: exec.executionId,
            channel: 'VOICE_AI',
            eventType: 'CALL_COMPLETED',
            sequence: 4,
            idempotencyKey: `adv:${exec.executionId}:${Date.now()}`,
            callOutcome: simulatedCallOutcome || 'INTERESTED',
            transcript: 'Customer confirmed interest and requested immediate sales rep follow-up.',
          },
          { asyncStepDispatch: true }
        );
        return res.nextStepJobs || [];
      });
      for (const job of nextStepJobs) {
        await this.queue.enqueue('workflow.commands', job, {
          singletonKey: `step:${job.executionId}:${job.expectedNodeId}:${job.messageId}`,
        });
      }
      this.notifyClients();
      return (await this.getExecution(executionId))!;
    }

    const { current, nextJob } = await this.withLeadLock(exec.leadId, async () => {
      const cur = await this.getExecution(executionId);
      if (!cur) throw new Error('Execution not found');
      let stepJob: WorkflowStepJobPayload | undefined;
      if (cur.status === 'WAITING_DELAY') {
        const wf = await this.getWorkflowPinned(cur.workflowId, cur.workflowVersion);
        const node = wf?.nodes.find((n) => n.id === cur.currentNodeId);
        const lastCp = cur.checkpoints[cur.checkpoints.length - 1];
        if (lastCp && lastCp.status === 'WAITING') {
          lastCp.status = 'OK';
          lastCp.exitedAt = new Date().toISOString();
          lastCp.note = 'Timer fast-forwarded';
        }
        cur.delayUntil = null;
        cur.status = 'RUNNING';
        cur.currentNodeId = node?.nextNodeId || '';
        await this.saveExecution(cur);
        if (cur.currentNodeId) {
          const nextNode = wf?.nodes.find((n) => n.id === cur.currentNodeId);
          stepJob = await this.createWorkflowStepMessage(
            cur.leadId,
            cur.executionId,
            cur.currentNodeId,
            nextNode?.type || 'STEP'
          );
        } else {
          cur.status = 'COMPLETED';
          cur.completedAt = new Date().toISOString();
          await this.saveExecution(cur);
        }
      }
      return { current: cur, nextJob: stepJob };
    });

    if (nextJob) {
      await this.queue.enqueue('workflow.commands', nextJob, {
        singletonKey: `step:${nextJob.executionId}:${nextJob.expectedNodeId}:${nextJob.messageId}`,
      });
    }
    this.notifyClients();
    return (await this.getExecution(executionId)) || current;
  }

  public async scanInactiveLeads(inactivityDays = 7): Promise<{
    scanned: number;
    triggered: number;
    leadIds: string[];
  }> {
    await this.ensureReady();
    const allLeads = await this.repo.listAllLeads();
    const cutoff = Date.now() - inactivityDays * 86400000;
    const triggeredIds: string[] = [];
    const jobsToEnqueue: WorkflowStepJobPayload[] = [];

    for (const lead of allLeads) {
      const lastTime = new Date(lead.lastActivityAt).getTime();
      const eligibleStage =
        lead.stage === 'DORMANT' ||
        lead.stage === 'ENGAGED_WHATSAPP' ||
        lead.stage === 'CALLBACK_SCHEDULED';
      if (eligibleStage && !lead.optOut && (lastTime < cutoff || lead.stage === 'DORMANT')) {
        const alreadyActive = await this.repo.hasActiveExecutionForLeadAndWorkflow(
          lead.id,
          'wf-reactivation'
        );
        if (alreadyActive) continue;

        const stepJob = await this.withLeadLock(lead.id, async () => {
          lead.stage = 'REACTIVATING';
          lead.updatedAt = new Date().toISOString();
          await this.saveLead(lead);
          const key = `reactivate:${lead.id}:${Date.now()}`;
          await this.addTimelineEvent(
            lead.id,
            null,
            'SCHEDULER',
            'INACTIVITY_DETECTED',
            'Inactivity Threshold Reached — Reactivation Triggered',
            `Lead inactive; initiating Inactive Customer Reactivation Flow.`,
            key
          );
          await this.addAuditLog(
            'TIMER_SCHEDULER',
            'TRIGGER_REACTIVATION',
            lead.id,
            null,
            key,
            'EXECUTED',
            `Detected dormant lead ${lead.name} and started wf-reactivation`
          );

          const wf = await this.getWorkflowPinned('wf-reactivation');
          if (!wf) return undefined;
          const triggerNode = wf.nodes.find((n) => n.type === 'TRIGGER') || wf.nodes[0];
          if (!triggerNode) return undefined;
          const now = new Date().toISOString();
          const execId = `exec_${crypto.randomBytes(4).toString('hex')}`;
          const exec: WorkflowExecution = {
            executionId: execId,
            workflowId: wf.id,
            workflowName: wf.name,
            workflowVersion: wf.version,
            leadId: lead.id,
            leadName: lead.name,
            currentNodeId: triggerNode.id,
            status: 'RUNNING',
            variables: {
              score: lead.score,
              region: lead.region,
              estimatedValue: lead.estimatedValue,
              source: lead.source,
              autoCompleteVoiceOutcome: 'INTERESTED',
              simulateFailureOnce: false,
            },
            retryCount: 0,
            maxRetries: 3,
            nextRetryAt: null,
            delayUntil: null,
            lockOwner: `worker-p${hashPartition(lead.id)}`,
            version: 1,
            startedAt: now,
            updatedAt: now,
            completedAt: null,
            lastError: null,
            checkpoints: [],
          };
          await this.saveExecution(exec);
          triggeredIds.push(lead.id);
          return this.createWorkflowStepMessage(lead.id, execId, triggerNode.id, triggerNode.type);
        });

        if (stepJob) jobsToEnqueue.push(stepJob);
      }
    }

    for (const j of jobsToEnqueue) {
      await this.queue.enqueue('workflow.commands', j, {
        singletonKey: `step:${j.executionId}:${j.expectedNodeId}:${j.messageId}`,
      });
    }

    this.notifyClients();
    return {
      scanned: allLeads.length,
      triggered: triggeredIds.length,
      leadIds: triggeredIds,
    };
  }

  public async updateWorkflow(
    workflowId: string,
    patch: Partial<WorkflowDefinition>
  ): Promise<WorkflowDefinition> {
    await this.ensureReady();
    const existing = await this.repo.getLatestWorkflow(workflowId);
    if (!existing) throw new Error('Workflow not found');
    const updated: WorkflowDefinition = {
      ...existing,
      ...patch,
      id: existing.id,
      version: existing.version + 1,
      updatedAt: new Date().toISOString(),
    };
    await this.repo.insertWorkflowVersion(updated);
    await this.addAuditLog(
      'ADMIN_OPERATOR',
      'UPDATE_WORKFLOW',
      'SYSTEM',
      null,
      `wf:${workflowId}:v${updated.version}`,
      'EXECUTED',
      `Published ${updated.name} v${updated.version} (${updated.nodes.length} nodes)`
    );
    this.notifyClients();
    return updated;
  }

  public async updateRules(rules: AssignmentRule[]): Promise<AssignmentRule[]> {
    await this.ensureReady();
    await this.repo.replaceRules(rules);
    await this.addAuditLog(
      'ADMIN_OPERATOR',
      'UPDATE_ASSIGNMENT_RULES',
      'SYSTEM',
      null,
      `rules:${Date.now()}`,
      'EXECUTED',
      `Updated ${rules.length} lead assignment rules`
    );
    this.notifyClients();
    return this.repo.listAllRules();
  }

  public async seedComplexJourneys(): Promise<void> {
    // Journey 1: Full End-to-End Enterprise Qualification & Sales Rep Routing
    await this.captureLeadSyncInternal({
      name: 'Sophia Chen',
      email: 'sophia.chen@meridiancloud.io',
      phone: '+14158904321',
      company: 'Meridian Cloud Systems',
      region: 'NA',
      source: 'WEB_FORM',
      score: 91,
      estimatedValue: 64000,
      idempotencyKey: 'demo-j1-sophia',
      autoCompleteVoiceOutcome: 'INTERESTED',
    });

    // Journey 2 (ADVANCED CHALLENGE): AI Voice Call Active + Mid-Call WhatsApp Reply Conflict Resolution
    const j2 = await this.captureLeadSyncInternal({
      name: 'Liam O’Connor',
      email: 'liam.oconnor@nordicpay.eu',
      phone: '+447700900412',
      company: 'NordicPay Group',
      region: 'EMEA',
      source: 'PARTNER',
      score: 82,
      estimatedValue: 42000,
      idempotencyKey: 'demo-j2-liam',
    });
    await this.withLeadLock(j2.lead.id, () =>
      this.processWebhookUnderLock(
        {
          leadId: j2.lead.id,
          channel: 'WHATSAPP',
          eventType: 'WA_INBOUND_MESSAGE',
          sequence: 5,
          idempotencyKey: 'demo-j2-liam-wa-conflict',
          messageText:
            "Hey, I'm stepping into a board meeting right now—can you just send the pricing sheet on WhatsApp?",
        },
        { asyncStepDispatch: false }
      )
    );

    // Journey 3: Transient Voice 503 Recovery + Out-of-Order Webhook + Duplicate Idempotency
    const j3 = await this.captureLeadSyncInternal({
      name: 'Aarav Patel',
      email: 'aarav@veloxlogistics.in',
      phone: '+919820112233',
      company: 'Velox Logistics',
      region: 'APAC',
      source: 'CAMPAIGN',
      score: 74,
      estimatedValue: 28000,
      idempotencyKey: 'demo-j3-aarav',
      simulateFailureOnce: true,
    });
    await this.withLeadLock(j3.lead.id, async () => {
      await this.processWebhookUnderLock(
        {
          leadId: j3.lead.id,
          channel: 'VOICE_AI',
          eventType: 'CALL_COMPLETED',
          sequence: 4,
          idempotencyKey: 'demo-j3-aarav-call-done',
          callOutcome: 'CALLBACK_REQUESTED',
          transcript: 'Customer asked for a callback in 30 minutes with regional pricing options.',
        },
        { asyncStepDispatch: false }
      );
      await this.processWebhookUnderLock(
        {
          leadId: j3.lead.id,
          channel: 'VOICE_AI',
          eventType: 'CALL_RINGING',
          sequence: 2,
          idempotencyKey: 'demo-j3-aarav-late-ringing',
        },
        { asyncStepDispatch: false }
      );
      await this.processWebhookUnderLock(
        {
          leadId: j3.lead.id,
          channel: 'VOICE_AI',
          eventType: 'CALL_COMPLETED',
          sequence: 4,
          idempotencyKey: 'demo-j3-aarav-call-done',
          callOutcome: 'CALLBACK_REQUESTED',
        },
        { asyncStepDispatch: false }
      );
    });

    // Journey 4: Dormant Customer ready for Inactivity Reactivation
    const j4 = await this.captureLeadSyncInternal({
      name: 'Camila Morales',
      email: 'camila@solarisretail.lat',
      phone: '+5511987654321',
      company: 'Solaris Retail',
      region: 'LATAM',
      source: 'WEB_FORM',
      score: 68,
      estimatedValue: 22000,
      idempotencyKey: 'demo-j4-camila',
      autoCompleteVoiceOutcome: 'VOICEMAIL',
    });
    const camilaLead = await this.getLead(j4.lead.id);
    if (camilaLead) {
      camilaLead.stage = 'DORMANT';
      camilaLead.lastActivityAt = new Date(Date.now() - 10 * 86400000).toISOString();
      await this.saveLead(camilaLead);
    }

    // Journey 5: Active DLQ failure inspection sample
    const j5 = await this.captureLeadSyncInternal({
      name: 'Marcus Sterling',
      email: 'm.sterling@vanguardbio.com',
      phone: '+12125550199',
      company: 'Vanguard Bio',
      region: 'NA',
      source: 'API',
      score: 79,
      estimatedValue: 35000,
      idempotencyKey: 'demo-j5-marcus',
    });
    if (j5.execution) {
      await this.injectFailureToDLQInternal(
        j5.execution.executionId,
        'Voice Carrier SIP 503: Max retry attempts exhausted (ready for manual replay)'
      );
    }
  }

  public async simulateLiveConflict(): Promise<{
    lead: Lead;
    conflict: ConflictResolutionRecord | undefined;
  }> {
    await this.ensureReady();
    const suffix = crypto.randomBytes(2).toString('hex');
    const created = await this.captureLeadSyncInternal({
      name: `Demo Lead ${suffix.toUpperCase()}`,
      email: `conflict.${suffix}@acme-corp.io`,
      phone: `+1415555${Math.floor(1000 + Math.random() * 8999)}`,
      company: 'Acme Enterprise',
      region: 'NA',
      source: 'WEB_FORM',
      score: 84,
      estimatedValue: 38000,
      idempotencyKey: `sim-conf-${suffix}`,
    });

    const result = await this.withLeadLock(created.lead.id, () =>
      this.processWebhookUnderLock(
        {
          leadId: created.lead.id,
          channel: 'WHATSAPP',
          eventType: 'WA_INBOUND_MESSAGE',
          sequence: 5,
          idempotencyKey: `sim-conf-wa-${suffix}`,
          messageText:
            'Hi! In a client meeting right now—could you message me the pricing tiers on WhatsApp instead?',
        },
        { asyncStepDispatch: false }
      )
    );

    this.notifyClients();
    return { lead: (await this.getLead(created.lead.id))!, conflict: result.conflict };
  }

  public async simulateOutOfOrderSequence(): Promise<{
    lead: Lead;
    steps: string[];
  }> {
    await this.ensureReady();
    const suffix = crypto.randomBytes(2).toString('hex');
    const created = await this.captureLeadSyncInternal({
      name: `Webhook Race ${suffix.toUpperCase()}`,
      email: `ooo.${suffix}@quantalabs.io`,
      phone: `+447911${Math.floor(100000 + Math.random() * 899999)}`,
      company: 'Quanta Labs',
      region: 'EMEA',
      source: 'API',
      score: 77,
      estimatedValue: 29000,
      idempotencyKey: `sim-ooo-${suffix}`,
    });

    const steps = await this.withLeadLock(created.lead.id, async () => {
      const out: string[] = [];
      const r1 = await this.processWebhookUnderLock(
        {
          leadId: created.lead.id,
          channel: 'VOICE_AI',
          eventType: 'CALL_COMPLETED',
          sequence: 4,
          idempotencyKey: `sim-ooo-done-${suffix}`,
          callOutcome: 'INTERESTED',
          transcript: 'Out-of-order test: CALL_COMPLETED (seq 4) arrived before CALL_RINGING (seq 2).',
        },
        { asyncStepDispatch: false }
      );
      out.push(`1. Sent CALL_COMPLETED (seq 4) -> ${r1.status}`);

      const r2 = await this.processWebhookUnderLock(
        {
          leadId: created.lead.id,
          channel: 'VOICE_AI',
          eventType: 'CALL_RINGING',
          sequence: 2,
          idempotencyKey: `sim-ooo-ring-${suffix}`,
        },
        { asyncStepDispatch: false }
      );
      out.push(`2. Sent delayed CALL_RINGING (seq 2) -> ${r2.status}`);

      const r3 = await this.processWebhookUnderLock(
        {
          leadId: created.lead.id,
          channel: 'VOICE_AI',
          eventType: 'CALL_COMPLETED',
          sequence: 4,
          idempotencyKey: `sim-ooo-done-${suffix}`,
          callOutcome: 'INTERESTED',
        },
        { asyncStepDispatch: false }
      );
      out.push(`3. Replayed duplicate CALL_COMPLETED (seq 4) -> ${r3.status}`);
      return out;
    });

    this.notifyClients();
    return { lead: (await this.getLead(created.lead.id))!, steps };
  }

  public async runLoadTest(count = 1000): Promise<LoadTestReport> {
    if (this.activeLoadTestPromise) {
      return this.activeLoadTestPromise;
    }
    this.activeLoadTestPromise = this.executeHttpLoadTest(count).finally(() => {
      this.activeLoadTestPromise = null;
    });
    return this.activeLoadTestPromise;
  }

  private pickWeightedOutcome(): CallOutcome {
    const r = Math.random();
    if (r < 0.35) return 'INTERESTED';
    if (r < 0.57) return 'CALLBACK_REQUESTED';
    if (r < 0.73) return 'NO_ANSWER';
    if (r < 0.88) return 'VOICEMAIL';
    return 'NOT_INTERESTED';
  }

  private async postJsonWithRetry<T>(
    url: string,
    payload: unknown,
    attempts = 3
  ): Promise<T> {
    let lastErr: unknown;
    for (let i = 0; i < attempts; i++) {
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        if (!res.ok) {
          const text = await res.text().catch(() => '');
          throw new Error(`HTTP ${res.status}: ${text || res.statusText}`);
        }
        return (await res.json()) as T;
      } catch (err) {
        lastErr = err;
        if (i < attempts - 1) {
          await new Promise((r) => setTimeout(r, 150 * (i + 1)));
        }
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
  }

  private async executeHttpLoadTest(count = 1000): Promise<LoadTestReport> {
    await this.ensureReady();
    const startedAt = new Date().toISOString();
    const t0 = performance.now();
    const runId = `load_${crypto.randomBytes(4).toString('hex')}`;
    const port = Number(process.env.PORT || 3000);
    const baseUrl = `http://127.0.0.1:${port}`;

    const regions: Region[] = ['NA', 'EMEA', 'APAC', 'LATAM'];
    const sources: LeadSource[] = ['WEB_FORM', 'API', 'PARTNER', 'CAMPAIGN'];

    interface LeadSpec {
      index: number;
      name: string;
      email: string;
      phone: string;
      company: string;
      region: Region;
      source: LeadSource;
      score: number;
      estimatedValue: number;
      idempotencyKey: string;
      isInvalid: boolean;
      outcomeType: 'NORMAL' | 'CONFLICT' | 'OOO';
      voiceOutcome?: CallOutcome;
      isDupLead: boolean;
      isDupWebhook: boolean;
      isTransientFail: boolean;
      isPermanentFail: boolean;
    }

    let duplicateEventsSent = 0;
    let concurrentConflictsInjected = 0;
    let outOfOrderWebhooks = 0;
    let transientFailuresInjected = 0;

    const specs: LeadSpec[] = [];
    for (let i = 0; i < count; i++) {
      const isInvalid = Math.random() < 0.04;
      const rScenario = Math.random();
      const outcomeType: LeadSpec['outcomeType'] = isInvalid
        ? 'NORMAL'
        : rScenario < 0.07
        ? 'CONFLICT'
        : rScenario < 0.13
        ? 'OOO'
        : 'NORMAL';

      const isDupLead = !isInvalid && Math.random() < 0.08;
      const isDupWebhook = !isInvalid && outcomeType !== 'NORMAL' && Math.random() < 0.25;
      const isTransientFail = !isInvalid && Math.random() < 0.03;
      const isPermanentFail =
        !isInvalid &&
        outcomeType === 'NORMAL' &&
        !isTransientFail &&
        count >= 50 &&
        Math.random() < 0.01;

      if (outcomeType === 'CONFLICT') concurrentConflictsInjected += 1;
      if (outcomeType === 'OOO') outOfOrderWebhooks += 1;
      if (isDupLead) duplicateEventsSent += 1;
      if (isDupWebhook) duplicateEventsSent += 1;
      if (isTransientFail) transientFailuresInjected += 1;

      specs.push({
        index: i,
        name: `SimLead ${String(i + 1).padStart(4, '0')}`,
        email: isInvalid
          ? `bad-email-${i}-${runId}`
          : `lead.${i}.${runId}@enterprise-sim.io`,
        phone: isInvalid ? '123' : `+1415${String(1000000 + i).slice(-7)}`,
        company: `SimCorp ${i % 120}`,
        region: regions[Math.floor(Math.random() * regions.length)],
        source: sources[Math.floor(Math.random() * sources.length)],
        score: 45 + Math.floor(Math.random() * 55),
        estimatedValue: 12000 + Math.floor(Math.random() * 60000),
        idempotencyKey: `${runId}:lead:${i}`,
        isInvalid,
        outcomeType,
        voiceOutcome: outcomeType === 'NORMAL' ? this.pickWeightedOutcome() : undefined,
        isDupLead,
        isDupWebhook,
        isTransientFail,
        isPermanentFail,
      });
    }

    const leadIds: string[] = [];
    const leadSpecById = new Map<string, LeadSpec>();
    const dispatchedWebhookExecIds = new Set<string>();
    const pendingWebhookPromises: Promise<void>[] = [];
    let ingestionDone = false;
    let ingestedCount = 0;
    let pollingBusy = false;

    const dispatchWaitingWebhooks = (
      waiting: Array<{
        leadId: string;
        executionId: string;
        activeChannelLock: string;
        loadOutcomeType: string;
      }>
    ) => {
      for (const item of waiting) {
        if (dispatchedWebhookExecIds.has(item.executionId)) continue;
        dispatchedWebhookExecIds.add(item.executionId);
        const spec = leadSpecById.get(item.leadId);
        if (!spec) continue;

        const p = (async () => {
          if (item.loadOutcomeType === 'CONFLICT') {
            const whPayload = {
              leadId: item.leadId,
              executionId: item.executionId,
              channel: 'WHATSAPP' as const,
              eventType: 'WA_INBOUND_MESSAGE',
              sequence: 5,
              idempotencyKey: `${runId}:wa-conf:${spec.index}`,
              messageText: 'In a meeting, please text me on WhatsApp.',
            };
            await this.postJsonWithRetry(`${baseUrl}/api/webhooks/channel`, whPayload);
            if (spec.isDupWebhook) {
              await this.postJsonWithRetry(`${baseUrl}/api/webhooks/channel`, whPayload);
            }
          } else if (item.loadOutcomeType === 'OOO') {
            const donePayload = {
              leadId: item.leadId,
              executionId: item.executionId,
              channel: 'VOICE_AI' as const,
              eventType: 'CALL_COMPLETED',
              sequence: 4,
              idempotencyKey: `${runId}:ooo-done:${spec.index}`,
              callOutcome: this.pickWeightedOutcome(),
            };
            await this.postJsonWithRetry(`${baseUrl}/api/webhooks/channel`, donePayload);
            const ringPayload = {
              leadId: item.leadId,
              executionId: item.executionId,
              channel: 'VOICE_AI' as const,
              eventType: 'CALL_RINGING',
              sequence: 2,
              idempotencyKey: `${runId}:ooo-ring:${spec.index}`,
            };
            await this.postJsonWithRetry(`${baseUrl}/api/webhooks/channel`, ringPayload);
            if (spec.isDupWebhook) {
              await this.postJsonWithRetry(`${baseUrl}/api/webhooks/channel`, donePayload);
            }
          }
        })().catch((err) => {
          console.error('[load-test] webhook dispatch error:', err);
        });

        pendingWebhookPromises.push(p);
      }
    };

    const pollProgress = async () => {
      if (pollingBusy) return null;
      pollingBusy = true;
      try {
        const snapshotIds = [...leadIds];
        const progress = await this.repo.getLoadTestRunProgress(runId, snapshotIds);
        if (progress.waitingWebhookLeads.length > 0) {
          dispatchWaitingWebhooks(progress.waitingWebhookLeads);
        }
        const elapsedMs = Math.max(1, Math.round(performance.now() - t0));
        this.emitLoadTestProgress({
          runId,
          phase: ingestionDone ? 'WAITING_WORKERS' : 'INGESTING',
          totalLeads: count,
          sentLeads: ingestedCount,
          completedLeads: progress.completedLeads,
          activeExecutions: progress.activeExecutions,
          queuedJobs: progress.queuedJobs,
          deduplicatedCount: progress.deduplicatedCount,
          conflictsResolved: progress.conflictsResolved,
          reorderedCount: progress.reorderedCount,
          dlqCount: progress.dlqCount,
          elapsedMs,
          leadsPerSecond: Math.round((progress.completedLeads / elapsedMs) * 1000),
        });
        return progress;
      } catch (err) {
        console.error('[load-test] pollProgress transient error:', err);
        return null;
      } finally {
        pollingBusy = false;
      }
    };

    this.emitLoadTestProgress({
      runId,
      phase: 'INGESTING',
      totalLeads: count,
      sentLeads: 0,
      completedLeads: 0,
      activeExecutions: 0,
      queuedJobs: 0,
      deduplicatedCount: 0,
      conflictsResolved: 0,
      reorderedCount: 0,
      dlqCount: 0,
      elapsedMs: 0,
      leadsPerSecond: 0,
    });

    const pollInterval = setInterval(() => {
      void pollProgress();
    }, 700);

    try {
      const httpConcurrency = this.repo.mode === 'postgres' ? 8 : 24;
      let cursor = 0;

      const workerLoop = async () => {
        while (cursor < specs.length) {
          const idx = cursor;
          cursor += 1;
          const spec = specs[idx];

          const resp = await this.postJsonWithRetry<CaptureLeadResponse>(`${baseUrl}/api/leads`, {
            name: spec.name,
            email: spec.email,
            phone: spec.phone,
            company: spec.company,
            region: spec.region,
            source: spec.source,
            score: spec.score,
            estimatedValue: spec.estimatedValue,
            idempotencyKey: spec.idempotencyKey,
            workflowId: 'wf-lead-lifecycle',
            autoCompleteVoiceOutcome: spec.voiceOutcome,
            simulateFailureOnce: spec.isTransientFail,
            simulatePermanentFailure: spec.isPermanentFail,
            fastMode: true,
            loadRunId: runId,
            loadOutcomeType: spec.outcomeType,
          });

          if (resp.lead?.id) {
            leadIds.push(resp.lead.id);
            leadSpecById.set(resp.lead.id, spec);
          }
          ingestedCount += 1;

          if (spec.isDupLead) {
            await this.postJsonWithRetry<CaptureLeadResponse>(`${baseUrl}/api/leads`, {
              name: spec.name,
              email: spec.email,
              phone: spec.phone,
              idempotencyKey: spec.idempotencyKey,
            });
          }
        }
      };

      await Promise.all(
        Array.from({ length: Math.min(httpConcurrency, specs.length) }, () => workerLoop())
      );
      ingestionDone = true;

      // Wait for all workers & dispatched webhooks to drain completely
      const deadline = Date.now() + 240_000;
      while (Date.now() < deadline) {
        if (pendingWebhookPromises.length > 0) {
          await Promise.allSettled(pendingWebhookPromises.splice(0, pendingWebhookPromises.length));
        }
        const progress = await pollProgress();
        if (
          progress &&
          pendingWebhookPromises.length === 0 &&
          progress.completedLeads >= leadIds.length &&
          progress.activeExecutions === 0 &&
          progress.queuedJobs === 0 &&
          progress.waitingWebhookLeads.length === 0
        ) {
          break;
        }
        await new Promise((r) => setTimeout(r, 250));
      }
    } finally {
      clearInterval(pollInterval);
    }

    await this.repo.flushPendingCounters();
    const summary = await this.repo.getLoadTestRunSummary(runId, leadIds);
    const durationMs = Math.max(1, Math.round(performance.now() - t0));

    this.emitLoadTestProgress({
      runId,
      phase: 'FINALIZING',
      totalLeads: count,
      sentLeads: ingestedCount,
      completedLeads: summary.totalLeads,
      activeExecutions: 0,
      queuedJobs: 0,
      deduplicatedCount: summary.deduplicatedCount,
      conflictsResolved: summary.conflictsResolved,
      reorderedCount: summary.reorderedCount,
      dlqCount: summary.dlqCount,
      elapsedMs: durationMs,
      leadsPerSecond: Math.round((count / durationMs) * 1000),
    });

    const latencies = [...summary.latenciesMs].sort((a, b) => a - b);
    const pctLatency = (p: number) =>
      Number(
        (latencies[Math.min(Math.max(0, latencies.length - 1), Math.floor(latencies.length * p))] || 0).toFixed(2)
      );

    const queueLags = [...summary.queueLagsMs].sort((a, b) => a - b);
    const avgQueueLag =
      queueLags.length > 0
        ? Number((queueLags.reduce((acc, v) => acc + v, 0) / queueLags.length).toFixed(2))
        : 0;
    const p95QueueLag =
      queueLags.length > 0
        ? Number(
            (queueLags[Math.min(queueLags.length - 1, Math.floor(queueLags.length * 0.95))] || 0).toFixed(2)
          )
        : 0;
    const maxQueueLag =
      queueLags.length > 0 ? Number((queueLags[queueLags.length - 1] || 0).toFixed(2)) : 0;

    const report: LoadTestReport = {
      runId,
      startedAt,
      completedAt: new Date().toISOString(),
      totalLeads: count,
      validLeads: summary.validLeads,
      quarantinedLeads: summary.quarantinedLeads,
      duplicateEventsSent,
      deduplicatedCount: summary.deduplicatedCount,
      concurrentConflictsInjected,
      conflictsResolved: summary.conflictsResolved,
      outOfOrderWebhooks,
      reorderedCount: summary.reorderedCount,
      transientFailuresInjected,
      recoveredRetries: summary.recoveredRetries,
      dlqCount: summary.dlqCount,
      totalEventsProcessed: summary.totalEventsProcessed,
      durationMs,
      leadsPerSecond: Math.round((count / durationMs) * 1000),
      eventsPerSecond: Math.round((summary.totalEventsProcessed / durationMs) * 1000),
      latencyMs: {
        p50: pctLatency(0.5),
        p95: pctLatency(0.95),
        p99: pctLatency(0.99),
        max: Number((latencies[latencies.length - 1] || 0).toFixed(2)),
      },
      queueLagMs: {
        avg: avgQueueLag,
        p95: p95QueueLag,
        max: maxQueueLag,
      },
      stageBreakdown: summary.stageBreakdown,
    };

    await this.repo.insertLoadTestReport(report);

    this.emitLoadTestProgress({
      runId,
      phase: 'COMPLETED',
      totalLeads: count,
      sentLeads: count,
      completedLeads: summary.totalLeads,
      activeExecutions: 0,
      queuedJobs: 0,
      deduplicatedCount: report.deduplicatedCount,
      conflictsResolved: report.conflictsResolved,
      reorderedCount: report.reorderedCount,
      dlqCount: report.dlqCount ?? 0,
      elapsedMs: durationMs,
      leadsPerSecond: report.leadsPerSecond,
    });
    this.emit('load_test_completed', report);
    this.notifyClients();
    return report;
  }

  public async resetToDemoState(): Promise<void> {
    await this.ensureReady();
    await this.queue.purgeAll();
    await this.repo.resetOperationalData();
    await this.seedInitialFixtures();
    await this.seedComplexJourneys();
    this.notifyClients();
  }

  public async getMetrics(): Promise<EngineMetrics> {
    await this.ensureReady();
    return this.repo.getMetrics();
  }

  public async getSnapshot(leadLimit = 120): Promise<OrchestratorStateSnapshot> {
    await this.ensureReady();
    return this.repo.getSnapshot(leadLimit);
  }

  public async getLeadDetail(leadId: string): Promise<LeadDetailResult | null> {
    await this.ensureReady();
    return this.repo.getLeadDetail(leadId);
  }

  public async shutdown(): Promise<void> {
    await this.queue.stop().catch(() => undefined);
    if (this.repo instanceof PostgresRepository) {
      await this.repo.getPool().end().catch(() => undefined);
    }
  }
}

export const orchestrator = new OrchestratorEngine();
