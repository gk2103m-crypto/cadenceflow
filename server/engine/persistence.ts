import fs from 'fs';
import path from 'path';
import type {
  AssignmentRule,
  AuditLogEntry,
  ConflictResolutionRecord,
  CustomerTimelineEvent,
  EngineMetrics,
  Lead,
  LoadTestReport,
  OrchestratorStateSnapshot,
  QueueMessage,
  SalesRep,
  WorkflowDefinition,
  WorkflowExecution,
} from '../../shared/types.ts';
import type {
  BufferedWebhookRecord,
  EngineCountersDelta,
  EngineCountersState,
  LeadDetailResult,
  LoadTestRunProgress,
  LoadTestRunSummary,
  StateRepository,
} from '../db/repository.ts';

export interface PersistedDatabase {
  leads: Lead[];
  reps: SalesRep[];
  workflows: WorkflowDefinition[];
  workflowVersions?: WorkflowDefinition[];
  rules: AssignmentRule[];
  executions: WorkflowExecution[];
  queueMessages: QueueMessage[];
  timeline: CustomerTimelineEvent[];
  auditLogs: AuditLogEntry[];
  conflicts: ConflictResolutionRecord[];
  loadTestHistory: LoadTestReport[];
  idempotencyKeys: string[];
  channelSeqState?: Record<string, number>;
  oooBuffer?: BufferedWebhookRecord[];
  counters: {
    totalProcessedEvents: number;
    deduplicatedCount: number;
    conflictsResolvedCount: number;
    outOfOrderReconciledCount: number;
    partitionCounts?: number[];
    roundRobinCursor?: number;
  };
}

const DATA_DIR = path.resolve(process.cwd(), 'data');
const DB_FILE = path.join(DATA_DIR, 'orchestrator-db.json');
const TMP_FILE = path.join(DATA_DIR, 'orchestrator-db.json.tmp');

export function ensureDataDir(): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

export function loadDatabaseFromDisk(): PersistedDatabase | null {
  try {
    ensureDataDir();
    if (!fs.existsSync(DB_FILE)) {
      return null;
    }
    const raw = fs.readFileSync(DB_FILE, 'utf-8');
    const parsed = JSON.parse(raw) as PersistedDatabase;
    if (!parsed || !Array.isArray(parsed.workflows) || !Array.isArray(parsed.leads)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function saveDatabaseToDisk(db: PersistedDatabase): void {
  ensureDataDir();
  const payload = JSON.stringify(db);
  fs.writeFileSync(TMP_FILE, payload, 'utf-8');
  fs.renameSync(TMP_FILE, DB_FILE);
}

export class JsonRepository implements StateRepository {
  public readonly mode = 'json' as const;

  private leads = new Map<string, Lead>();
  private reps = new Map<string, SalesRep>();
  private workflowVersions = new Map<string, WorkflowDefinition>();
  private rules: AssignmentRule[] = [];
  private executions = new Map<string, WorkflowExecution>();
  private queueMessages: QueueMessage[] = [];
  private timeline: CustomerTimelineEvent[] = [];
  private auditLogs: AuditLogEntry[] = [];
  private conflicts: ConflictResolutionRecord[] = [];
  private loadTestHistory: LoadTestReport[] = [];
  private idempotencyKeys = new Set<string>();
  private channelSeqState = new Map<string, number>();
  private oooBuffer: BufferedWebhookRecord[] = [];
  private leadLocks = new Map<string, Promise<void>>();
  private counters: EngineCountersState = {
    totalProcessedEvents: 0,
    deduplicatedCount: 0,
    conflictsResolvedCount: 0,
    outOfOrderReconciledCount: 0,
    partitionCounts: [0, 0, 0, 0, 0, 0, 0, 0],
    roundRobinCursor: 0,
  };
  private persistTimer: NodeJS.Timeout | null = null;
  private batchDepth = 0;

  public async withLeadLock<T>(leadId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.leadLocks.get(leadId) || Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((res) => {
      release = res;
    });
    this.leadLocks.set(leadId, prev.then(() => next));
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  public async withBatchLeadLocks<T>(
    leadIds: string[],
    _executionIds: string[],
    fn: () => Promise<T>
  ): Promise<T> {
    const sorted = Array.from(new Set(leadIds)).sort();
    const acquireNext = (idx: number): Promise<T> => {
      if (idx >= sorted.length) return fn();
      return this.withLeadLock(sorted[idx], () => acquireNext(idx + 1));
    };
    return acquireNext(0);
  }

  private wfKey(id: string, version: number): string {
    return `${id}::v${version}`;
  }

  public async init(): Promise<void> {
    const saved = loadDatabaseFromDisk();
    if (!saved) return;

    for (const r of saved.reps) this.reps.set(r.id, r);
    for (const w of saved.workflowVersions || []) {
      this.workflowVersions.set(this.wfKey(w.id, w.version), w);
    }
    for (const w of saved.workflows || []) {
      const key = this.wfKey(w.id, w.version);
      if (!this.workflowVersions.has(key)) {
        this.workflowVersions.set(key, w);
      }
    }
    this.rules = saved.rules || [];
    for (const l of saved.leads || []) this.leads.set(l.id, l);
    for (const e of saved.executions || []) this.executions.set(e.executionId, e);
    this.queueMessages = saved.queueMessages || [];
    this.timeline = saved.timeline || [];
    this.auditLogs = saved.auditLogs || [];
    this.conflicts = saved.conflicts || [];
    this.loadTestHistory = saved.loadTestHistory || [];
    this.idempotencyKeys = new Set(saved.idempotencyKeys || []);
    if (saved.channelSeqState) {
      for (const [k, v] of Object.entries(saved.channelSeqState)) {
        this.channelSeqState.set(k, Number(v));
      }
    }
    this.oooBuffer = Array.isArray(saved.oooBuffer) ? saved.oooBuffer : [];
    this.counters = {
      totalProcessedEvents: saved.counters?.totalProcessedEvents || 0,
      deduplicatedCount: saved.counters?.deduplicatedCount || 0,
      conflictsResolvedCount: saved.counters?.conflictsResolvedCount || 0,
      outOfOrderReconciledCount: saved.counters?.outOfOrderReconciledCount || 0,
      partitionCounts: saved.counters?.partitionCounts || [0, 0, 0, 0, 0, 0, 0, 0],
      roundRobinCursor: saved.counters?.roundRobinCursor || 0,
    };
  }

  public async hasSeededData(): Promise<boolean> {
    return this.workflowVersions.size > 0;
  }

  private schedulePersist(): void {
    if (this.batchDepth > 0) return;
    if (this.persistTimer) return;
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      this.flushNow();
    }, 150);
  }

  private flushNow(): void {
    const channelSeqObj: Record<string, number> = {};
    for (const [k, v] of this.channelSeqState.entries()) {
      channelSeqObj[k] = v;
    }
    const db: PersistedDatabase = {
      leads: Array.from(this.leads.values()),
      reps: Array.from(this.reps.values()),
      workflows: this.computeLatestWorkflows(),
      workflowVersions: Array.from(this.workflowVersions.values()),
      rules: this.rules,
      executions: Array.from(this.executions.values()),
      queueMessages: this.queueMessages,
      timeline: this.timeline,
      auditLogs: this.auditLogs,
      conflicts: this.conflicts,
      loadTestHistory: this.loadTestHistory,
      idempotencyKeys: Array.from(this.idempotencyKeys),
      channelSeqState: channelSeqObj,
      oooBuffer: this.oooBuffer,
      counters: { ...this.counters },
    };
    saveDatabaseToDisk(db);
  }

  private computeLatestWorkflows(): WorkflowDefinition[] {
    const latest = new Map<string, WorkflowDefinition>();
    for (const wf of this.workflowVersions.values()) {
      const existing = latest.get(wf.id);
      if (!existing || wf.version > existing.version) {
        latest.set(wf.id, wf);
      }
    }
    return Array.from(latest.values()).sort((a, b) => a.id.localeCompare(b.id));
  }

  public async getCounters(): Promise<EngineCountersState> {
    return {
      ...this.counters,
      partitionCounts: [...this.counters.partitionCounts],
    };
  }

  public async saveCounters(counters: EngineCountersState): Promise<void> {
    this.counters = {
      ...counters,
      partitionCounts: [...counters.partitionCounts],
    };
    this.schedulePersist();
  }

  public async incrementCounters(delta: EngineCountersDelta): Promise<number> {
    if (delta.totalProcessedEvents) {
      this.counters.totalProcessedEvents += delta.totalProcessedEvents;
    }
    if (delta.deduplicatedCount) {
      this.counters.deduplicatedCount += delta.deduplicatedCount;
    }
    if (delta.conflictsResolvedCount) {
      this.counters.conflictsResolvedCount += delta.conflictsResolvedCount;
    }
    if (delta.outOfOrderReconciledCount) {
      this.counters.outOfOrderReconciledCount += delta.outOfOrderReconciledCount;
    }
    if (delta.partitionIndex !== undefined && delta.partitionIndex >= 0 && delta.partitionIndex < 8) {
      this.counters.partitionCounts[delta.partitionIndex] =
        (this.counters.partitionCounts[delta.partitionIndex] || 0) + 1;
    }
    const prevRr = this.counters.roundRobinCursor;
    if (delta.roundRobinCursor) {
      this.counters.roundRobinCursor += delta.roundRobinCursor;
    }
    this.schedulePersist();
    return prevRr;
  }

  public async flushPendingCounters(): Promise<void> {
    // Counters are already applied synchronously in-memory in JsonRepository.
  }

  public async getMetrics(): Promise<EngineMetrics> {
    let queueDepth = 0;
    for (const m of this.queueMessages) {
      if (m.status === 'QUEUED' || m.status === 'PROCESSING' || m.status === 'BUFFERED_OOO') {
        queueDepth += 1;
      }
    }
    let dlqDepth = 0;
    let waitingDelays = 0;
    for (const e of this.executions.values()) {
      if (e.status === 'FAILED_DLQ') dlqDepth += 1;
      else if (e.status === 'WAITING_DELAY') waitingDelays += 1;
    }
    let activeVoiceCalls = 0;
    for (const l of this.leads.values()) {
      if (l.activeChannelLock === 'VOICE_CALL') activeVoiceCalls += 1;
    }

    return {
      queueDepth,
      dlqDepth,
      waitingDelays,
      activeVoiceCalls,
      totalProcessedEvents: this.counters.totalProcessedEvents,
      deduplicatedCount: this.counters.deduplicatedCount,
      conflictsResolvedCount: this.counters.conflictsResolvedCount,
      outOfOrderReconciledCount: this.counters.outOfOrderReconciledCount,
      partitionCounts: [...this.counters.partitionCounts],
    };
  }

  public async getSnapshot(leadLimit: number): Promise<OrchestratorStateSnapshot> {
    const allLeads = Array.from(this.leads.values()).sort(
      (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
    );
    const allExecs = Array.from(this.executions.values()).sort(
      (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
    );

    return {
      leads: allLeads.slice(0, leadLimit),
      reps: Array.from(this.reps.values()),
      workflows: this.computeLatestWorkflows(),
      rules: [...this.rules].sort((a, b) => a.priority - b.priority),
      executions: allExecs.slice(0, leadLimit),
      recentQueueMessages: [...this.queueMessages].slice(-80).reverse(),
      timeline: [...this.timeline].slice(-250).reverse(),
      auditLogs: [...this.auditLogs].slice(-200).reverse(),
      conflicts: [...this.conflicts].slice(-50).reverse(),
      loadTestHistory: [...this.loadTestHistory].slice(-10).reverse(),
      metrics: await this.getMetrics(),
    };
  }

  public async getLeadDetail(leadId: string): Promise<LeadDetailResult | null> {
    const lead = this.leads.get(leadId);
    if (!lead) return null;
    return {
      lead,
      executions: Array.from(this.executions.values())
        .filter((e) => e.leadId === leadId)
        .sort((a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime()),
      timeline: this.timeline
        .filter((t) => t.leadId === leadId)
        .sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime()),
      auditLogs: this.auditLogs
        .filter((a) => a.leadId === leadId)
        .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()),
      conflicts: this.conflicts
        .filter((c) => c.leadId === leadId)
        .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()),
    };
  }

  public async getLead(leadId: string): Promise<Lead | null> {
    return this.leads.get(leadId) || null;
  }

  public async findLeadByEmail(email: string): Promise<Lead | null> {
    const target = email.toLowerCase().trim();
    for (const l of this.leads.values()) {
      if (l.email.toLowerCase() === target) return l;
    }
    return null;
  }

  public async listAllLeads(): Promise<Lead[]> {
    return Array.from(this.leads.values());
  }

  public async listAllReps(): Promise<SalesRep[]> {
    return Array.from(this.reps.values());
  }

  public async listAllRules(): Promise<AssignmentRule[]> {
    return [...this.rules].sort((a, b) => a.priority - b.priority);
  }

  public async getExecution(executionId: string): Promise<WorkflowExecution | null> {
    return this.executions.get(executionId) || null;
  }

  public async findActiveExecutionForLead(
    leadId: string,
    executionId?: string
  ): Promise<WorkflowExecution | null> {
    for (const e of this.executions.values()) {
      if (
        e.leadId === leadId &&
        (executionId ? e.executionId === executionId : true) &&
        (e.status === 'WAITING_WEBHOOK' || e.status === 'WAITING_DELAY' || e.status === 'RUNNING')
      ) {
        return e;
      }
    }
    return null;
  }

  public async hasActiveExecutionForLeadAndWorkflow(
    leadId: string,
    workflowId: string
  ): Promise<boolean> {
    for (const e of this.executions.values()) {
      if (
        e.leadId === leadId &&
        e.workflowId === workflowId &&
        (e.status === 'RUNNING' || e.status === 'WAITING_WEBHOOK' || e.status === 'WAITING_DELAY')
      ) {
        return true;
      }
    }
    return false;
  }

  public async getWorkflowVersion(
    workflowId: string,
    version: number
  ): Promise<WorkflowDefinition | null> {
    return this.workflowVersions.get(this.wfKey(workflowId, version)) || null;
  }

  public async getLatestWorkflow(workflowId: string): Promise<WorkflowDefinition | null> {
    let best: WorkflowDefinition | null = null;
    for (const wf of this.workflowVersions.values()) {
      if (wf.id === workflowId && (!best || wf.version > best.version)) {
        best = wf;
      }
    }
    return best;
  }

  public async getLatestWorkflows(): Promise<WorkflowDefinition[]> {
    return this.computeLatestWorkflows();
  }

  public async hasIdempotencyKey(key: string): Promise<boolean> {
    return this.idempotencyKeys.has(key);
  }

  public async claimIdempotencyKey(key: string): Promise<boolean> {
    if (this.idempotencyKeys.has(key)) return false;
    this.idempotencyKeys.add(key);
    this.schedulePersist();
    return true;
  }

  public async getChannelSeq(seqKey: string): Promise<number> {
    return this.channelSeqState.get(seqKey) || 0;
  }

  public async upsertChannelSeq(seqKey: string, lastSeq: number): Promise<void> {
    const prev = this.channelSeqState.get(seqKey) || 0;
    this.channelSeqState.set(seqKey, Math.max(prev, lastSeq));
    this.schedulePersist();
  }

  public async enqueueOooBuffer(record: BufferedWebhookRecord): Promise<void> {
    if (!this.oooBuffer.some((b) => b.id === record.id)) {
      this.oooBuffer.push(record);
      this.schedulePersist();
    }
  }

  public async drainOooBuffer(
    seqKey: string,
    maxSequence?: number
  ): Promise<BufferedWebhookRecord[]> {
    const drained: BufferedWebhookRecord[] = [];
    const remaining: BufferedWebhookRecord[] = [];
    for (const item of this.oooBuffer) {
      if (
        item.seqKey === seqKey &&
        (maxSequence === undefined || item.sequence <= maxSequence)
      ) {
        drained.push(item);
      } else {
        remaining.push(item);
      }
    }
    if (drained.length > 0) {
      this.oooBuffer = remaining;
      this.schedulePersist();
    }
    return drained.sort((a, b) => a.sequence - b.sequence);
  }

  public async upsertLead(lead: Lead): Promise<void> {
    this.leads.set(lead.id, lead);
    this.schedulePersist();
  }

  public async upsertRep(rep: SalesRep): Promise<void> {
    this.reps.set(rep.id, rep);
    this.schedulePersist();
  }

  public async upsertReps(reps: SalesRep[]): Promise<void> {
    for (const r of reps) this.reps.set(r.id, r);
    this.schedulePersist();
  }

  public async replaceRules(rules: AssignmentRule[]): Promise<void> {
    this.rules = [...rules];
    this.schedulePersist();
  }

  public async insertWorkflowVersion(wf: WorkflowDefinition): Promise<void> {
    const key = this.wfKey(wf.id, wf.version);
    if (!this.workflowVersions.has(key)) {
      this.workflowVersions.set(key, wf);
      this.schedulePersist();
    }
  }

  public async upsertExecution(exec: WorkflowExecution): Promise<void> {
    this.executions.set(exec.executionId, exec);
    this.schedulePersist();
  }

  public async insertQueueMessage(msg: QueueMessage): Promise<void> {
    this.queueMessages.push(msg);
    this.schedulePersist();
  }

  public async updateQueueMessageStatus(
    messageId: string,
    patch: {
      status: QueueMessage['status'];
      attempts?: number;
      processedAt?: string | null;
      error?: string | null;
    }
  ): Promise<void> {
    const msg = this.queueMessages.find((m) => m.messageId === messageId);
    if (!msg) return;
    msg.status = patch.status;
    if (patch.attempts !== undefined) msg.attempts = patch.attempts;
    if (patch.processedAt !== undefined) msg.processedAt = patch.processedAt;
    if (patch.error !== undefined) msg.error = patch.error ?? undefined;
    this.schedulePersist();
  }

  public async updateQueueMessagesStatusBatch(
    updates: Array<{
      messageId: string;
      status: QueueMessage['status'];
      attempts?: number;
      processedAt?: string | null;
      error?: string | null;
    }>
  ): Promise<void> {
    if (updates.length === 0) return;
    const byId = new Map(updates.map((u) => [u.messageId, u]));
    for (const msg of this.queueMessages) {
      const patch = byId.get(msg.messageId);
      if (!patch) continue;
      msg.status = patch.status;
      if (patch.attempts !== undefined) msg.attempts = patch.attempts;
      if (patch.processedAt !== undefined) msg.processedAt = patch.processedAt;
      if (patch.error !== undefined) msg.error = patch.error ?? undefined;
    }
    this.schedulePersist();
  }

  public async getLoadTestRunProgress(
    runId: string,
    leadIds: string[]
  ): Promise<LoadTestRunProgress> {
    if (leadIds.length === 0) {
      return {
        completedLeads: 0,
        activeExecutions: 0,
        queuedJobs: 0,
        deduplicatedCount: 0,
        conflictsResolved: 0,
        reorderedCount: 0,
        dlqCount: 0,
        waitingWebhookLeads: [],
      };
    }

    const leadSet = new Set(leadIds);
    let completedLeads = 0;
    let activeExecutions = 0;
    let failedDlqExecs = 0;
    const waitingWebhookLeads: LoadTestRunProgress['waitingWebhookLeads'] = [];

    for (const e of this.executions.values()) {
      if (e.variables?.loadRunId !== runId) continue;
      if (e.status === 'COMPLETED' || e.status === 'CANCELLED' || e.status === 'FAILED_DLQ') {
        completedLeads += 1;
        if (e.status === 'FAILED_DLQ') failedDlqExecs += 1;
      } else {
        activeExecutions += 1;
        const outcomeType = String(e.variables?.loadOutcomeType || '');
        if (e.status === 'WAITING_WEBHOOK' && (outcomeType === 'CONFLICT' || outcomeType === 'OOO')) {
          const lead = this.leads.get(e.leadId);
          waitingWebhookLeads.push({
            leadId: e.leadId,
            executionId: e.executionId,
            activeChannelLock: lead?.activeChannelLock || 'NONE',
            loadOutcomeType: outcomeType,
          });
        }
      }
    }

    let queuedJobs = 0;
    for (const q of this.queueMessages) {
      if (!leadSet.has(q.partitionKey)) continue;
      if (q.status === 'QUEUED' || q.status === 'PROCESSING' || q.status === 'BUFFERED_OOO') {
        queuedJobs += 1;
      }
    }

    let deduplicatedCount = 0;
    let reorderedCount = 0;
    for (const a of this.auditLogs) {
      if (!leadSet.has(a.leadId)) continue;
      if (a.outcome === 'DEDUPLICATED') deduplicatedCount += 1;
      else if (a.outcome === 'REORDERED') reorderedCount += 1;
    }

    let conflictsResolved = 0;
    for (const c of this.conflicts) {
      if (leadSet.has(c.leadId)) conflictsResolved += 1;
    }

    return {
      completedLeads,
      activeExecutions,
      queuedJobs,
      deduplicatedCount,
      conflictsResolved,
      reorderedCount,
      dlqCount: failedDlqExecs,
      waitingWebhookLeads,
    };
  }

  public async getLoadTestRunSummary(
    runId: string,
    leadIds: string[]
  ): Promise<LoadTestRunSummary> {
    if (leadIds.length === 0) {
      return {
        totalLeads: 0,
        validLeads: 0,
        quarantinedLeads: 0,
        deduplicatedCount: 0,
        conflictsResolved: 0,
        reorderedCount: 0,
        recoveredRetries: 0,
        dlqCount: 0,
        totalEventsProcessed: 0,
        latenciesMs: [],
        queueLagsMs: [],
        stageBreakdown: {},
      };
    }

    const leadSet = new Set(leadIds);
    const execByLead = new Map<string, WorkflowExecution>();
    for (const e of this.executions.values()) {
      if (e.variables?.loadRunId === runId) {
        execByLead.set(e.leadId, e);
      }
    }

    const stageBreakdown: Record<string, number> = {};
    const latenciesMs: number[] = [];
    let validLeads = 0;
    let quarantinedLeads = 0;
    let failedDlqExecs = 0;
    let recoveredRetries = 0;

    for (const id of leadIds) {
      const lead = this.leads.get(id);
      if (!lead) continue;
      stageBreakdown[lead.stage] = (stageBreakdown[lead.stage] || 0) + 1;
      if (lead.stage === 'QUARANTINED') quarantinedLeads += 1;
      else validLeads += 1;

      const exec = execByLead.get(id);
      if (exec) {
        if (exec.status === 'FAILED_DLQ') {
          failedDlqExecs += 1;
        } else if (exec.status === 'COMPLETED' && exec.retryCount > 0) {
          recoveredRetries += 1;
        }
        const end = new Date(exec.completedAt || exec.updatedAt).getTime();
        const start = new Date(exec.startedAt).getTime();
        latenciesMs.push(Math.max(1, end - start));
      }
    }

    const queueLagsMs: number[] = [];
    let totalEventsProcessed = 0;
    for (const q of this.queueMessages) {
      if (!leadSet.has(q.partitionKey)) continue;
      totalEventsProcessed += 1;
      if (q.processedAt && q.enqueuedAt) {
        const lag = new Date(q.processedAt).getTime() - new Date(q.enqueuedAt).getTime();
        queueLagsMs.push(Math.max(0, lag));
      }
    }

    let deduplicatedCount = 0;
    let reorderedCount = 0;
    for (const a of this.auditLogs) {
      if (!leadSet.has(a.leadId)) continue;
      if (a.outcome === 'DEDUPLICATED') deduplicatedCount += 1;
      else if (a.outcome === 'REORDERED') reorderedCount += 1;
    }

    let conflictsResolved = 0;
    for (const c of this.conflicts) {
      if (leadSet.has(c.leadId)) conflictsResolved += 1;
    }

    return {
      totalLeads: leadIds.length,
      validLeads,
      quarantinedLeads,
      deduplicatedCount,
      conflictsResolved,
      reorderedCount,
      recoveredRetries,
      dlqCount: failedDlqExecs,
      totalEventsProcessed,
      latenciesMs,
      queueLagsMs,
      stageBreakdown,
    };
  }

  public async insertTimelineEvent(evt: CustomerTimelineEvent): Promise<void> {
    this.timeline.push(evt);
    this.schedulePersist();
  }

  public async insertAuditLog(entry: AuditLogEntry): Promise<void> {
    this.auditLogs.push(entry);
    this.schedulePersist();
  }

  public async insertConflict(record: ConflictResolutionRecord): Promise<void> {
    this.conflicts.push(record);
    this.schedulePersist();
  }

  public async insertLoadTestReport(report: LoadTestReport): Promise<void> {
    this.loadTestHistory.push(report);
    this.flushNow();
  }

  public async flushLoadBatch(batch: {
    leads: Lead[];
    executions: WorkflowExecution[];
    queueMessages: QueueMessage[];
    timeline: CustomerTimelineEvent[];
    auditLogs: AuditLogEntry[];
    conflicts: ConflictResolutionRecord[];
    idempotencyKeys: string[];
    channelSeqs: Array<{ seqKey: string; lastSeq: number }>;
    reps: SalesRep[];
    counters: EngineCountersState;
  }): Promise<void> {
    this.batchDepth += 1;
    try {
      for (const l of batch.leads) this.leads.set(l.id, l);
      for (const e of batch.executions) this.executions.set(e.executionId, e);
      this.queueMessages.push(...batch.queueMessages);
      this.timeline.push(...batch.timeline);
      this.auditLogs.push(...batch.auditLogs);
      this.conflicts.push(...batch.conflicts);
      for (const k of batch.idempotencyKeys) this.idempotencyKeys.add(k);
      for (const s of batch.channelSeqs) {
        const prev = this.channelSeqState.get(s.seqKey) || 0;
        this.channelSeqState.set(s.seqKey, Math.max(prev, s.lastSeq));
      }
      for (const r of batch.reps) this.reps.set(r.id, r);
      this.counters = {
        ...batch.counters,
        partitionCounts: [...batch.counters.partitionCounts],
      };
    } finally {
      this.batchDepth -= 1;
      this.flushNow();
    }
  }

  public async listPendingTimerExecutions(): Promise<WorkflowExecution[]> {
    return Array.from(this.executions.values()).filter(
      (e) =>
        e.status === 'WAITING_DELAY' ||
        ((e.status === 'RUNNING' ||
          e.status === 'WAITING_WEBHOOK' ||
          e.status === 'COMPLETED') &&
          typeof e.variables?.nextReminderAt === 'string' &&
          e.variables.nextReminderAt.length > 0)
    );
  }

  public async resetOperationalData(): Promise<void> {
    this.leads.clear();
    this.reps.clear();
    this.workflowVersions.clear();
    this.rules = [];
    this.executions.clear();
    this.queueMessages = [];
    this.timeline = [];
    this.auditLogs = [];
    this.conflicts = [];
    this.idempotencyKeys.clear();
    this.channelSeqState.clear();
    this.oooBuffer = [];
    this.counters = {
      totalProcessedEvents: 0,
      deduplicatedCount: 0,
      conflictsResolvedCount: 0,
      outOfOrderReconciledCount: 0,
      partitionCounts: [0, 0, 0, 0, 0, 0, 0, 0],
      roundRobinCursor: 0,
    };
    this.flushNow();
  }
}
