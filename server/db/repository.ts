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

export interface EngineCountersState {
  totalProcessedEvents: number;
  deduplicatedCount: number;
  conflictsResolvedCount: number;
  outOfOrderReconciledCount: number;
  partitionCounts: number[];
  roundRobinCursor: number;
}

export interface EngineCountersDelta {
  totalProcessedEvents?: number;
  deduplicatedCount?: number;
  conflictsResolvedCount?: number;
  outOfOrderReconciledCount?: number;
  partitionIndex?: number;
  roundRobinCursor?: number;
}

export interface LeadDetailResult {
  lead: Lead;
  executions: WorkflowExecution[];
  timeline: CustomerTimelineEvent[];
  auditLogs: AuditLogEntry[];
  conflicts: ConflictResolutionRecord[];
}

export interface BufferedWebhookRecord {
  id: string;
  seqKey: string;
  leadId: string;
  channel: string;
  sequence: number;
  payload: Record<string, unknown>;
  createdAt: string;
}

export interface LoadTestRunProgress {
  completedLeads: number;
  activeExecutions: number;
  queuedJobs: number;
  deduplicatedCount: number;
  conflictsResolved: number;
  reorderedCount: number;
  dlqCount: number;
  waitingWebhookLeads: Array<{
    leadId: string;
    executionId: string;
    activeChannelLock: string;
    loadOutcomeType: string;
  }>;
}

export interface LoadTestRunSummary {
  totalLeads: number;
  validLeads: number;
  quarantinedLeads: number;
  deduplicatedCount: number;
  conflictsResolved: number;
  reorderedCount: number;
  recoveredRetries: number;
  dlqCount: number;
  totalEventsProcessed: number;
  latenciesMs: number[];
  queueLagsMs: number[];
  stageBreakdown: Record<string, number>;
}

export interface StateRepository {
  readonly mode: 'postgres' | 'json';
  init(): Promise<void>;
  hasSeededData(): Promise<boolean>;

  // Concurrency control (Postgres advisory xact lock in postgres mode; mutex in json fallback)
  withLeadLock<T>(leadId: string, fn: () => Promise<T>): Promise<T>;
  withBatchLeadLocks<T>(
    leadIds: string[],
    executionIds: string[],
    fn: () => Promise<T>
  ): Promise<T>;

  // Reads
  getSnapshot(leadLimit: number): Promise<OrchestratorStateSnapshot>;
  getLeadDetail(leadId: string): Promise<LeadDetailResult | null>;
  getMetrics(): Promise<EngineMetrics>;
  getLead(leadId: string): Promise<Lead | null>;
  findLeadByEmail(email: string): Promise<Lead | null>;
  listAllLeads(): Promise<Lead[]>;
  listAllReps(): Promise<SalesRep[]>;
  listAllRules(): Promise<AssignmentRule[]>;
  getExecution(executionId: string): Promise<WorkflowExecution | null>;
  findActiveExecutionForLead(leadId: string, executionId?: string): Promise<WorkflowExecution | null>;
  hasActiveExecutionForLeadAndWorkflow(leadId: string, workflowId: string): Promise<boolean>;
  listPendingTimerExecutions(): Promise<WorkflowExecution[]>;
  getWorkflowVersion(workflowId: string, version: number): Promise<WorkflowDefinition | null>;
  getLatestWorkflow(workflowId: string): Promise<WorkflowDefinition | null>;
  getLatestWorkflows(): Promise<WorkflowDefinition[]>;
  getCounters(): Promise<EngineCountersState>;
  hasIdempotencyKey(key: string): Promise<boolean>;
  getChannelSeq(seqKey: string): Promise<number>;
  getLoadTestRunProgress(runId: string, leadIds: string[]): Promise<LoadTestRunProgress>;
  getLoadTestRunSummary(runId: string, leadIds: string[]): Promise<LoadTestRunSummary>;

  // Writes
  upsertLead(lead: Lead): Promise<void>;
  upsertRep(rep: SalesRep): Promise<void>;
  upsertReps(reps: SalesRep[]): Promise<void>;
  replaceRules(rules: AssignmentRule[]): Promise<void>;
  insertWorkflowVersion(wf: WorkflowDefinition): Promise<void>;
  upsertExecution(exec: WorkflowExecution): Promise<void>;
  insertQueueMessage(msg: QueueMessage): Promise<void>;
  updateQueueMessageStatus(
    messageId: string,
    patch: {
      status: QueueMessage['status'];
      attempts?: number;
      processedAt?: string | null;
      error?: string | null;
    }
  ): Promise<void>;
  updateQueueMessagesStatusBatch(
    updates: Array<{
      messageId: string;
      status: QueueMessage['status'];
      attempts?: number;
      processedAt?: string | null;
      error?: string | null;
    }>
  ): Promise<void>;
  insertTimelineEvent(evt: CustomerTimelineEvent): Promise<void>;
  insertAuditLog(entry: AuditLogEntry): Promise<void>;
  insertConflict(record: ConflictResolutionRecord): Promise<void>;
  insertLoadTestReport(report: LoadTestReport): Promise<void>;
  claimIdempotencyKey(key: string): Promise<boolean>;
  upsertChannelSeq(seqKey: string, lastSeq: number): Promise<void>;
  enqueueOooBuffer(record: BufferedWebhookRecord): Promise<void>;
  drainOooBuffer(seqKey: string, maxSequence?: number): Promise<BufferedWebhookRecord[]>;
  saveCounters(counters: EngineCountersState): Promise<void>;
  incrementCounters(delta: EngineCountersDelta): Promise<number>;
  flushPendingCounters(): Promise<void>;

  // Batch flush for high-throughput load tests
  flushLoadBatch(batch: {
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
  }): Promise<void>;

  resetOperationalData(): Promise<void>;
}
