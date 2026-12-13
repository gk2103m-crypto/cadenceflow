export type Region = 'NA' | 'EMEA' | 'APAC' | 'LATAM';
export type LeadSource = 'WEB_FORM' | 'API' | 'PARTNER' | 'CAMPAIGN';

export type LeadStage =
  | 'CAPTURED'
  | 'VALIDATED'
  | 'QUARANTINED'
  | 'AI_CALLING'
  | 'ENGAGED_WHATSAPP'
  | 'CALLBACK_SCHEDULED'
  | 'QUALIFIED'
  | 'ROUTED_TO_REP'
  | 'DORMANT'
  | 'REACTIVATING'
  | 'DISQUALIFIED';

export type ChannelLock = 'NONE' | 'VOICE_CALL' | 'WHATSAPP';

export type CallOutcome =
  | 'INTERESTED'
  | 'CALLBACK_REQUESTED'
  | 'VOICEMAIL'
  | 'NO_ANSWER'
  | 'NOT_INTERESTED'
  | 'PREEMPTED_BY_WHATSAPP'
  | 'FAILED';

export interface Lead {
  id: string;
  name: string;
  email: string;
  phone: string;
  company: string;
  region: Region;
  source: LeadSource;
  score: number;
  estimatedValue: number;
  stage: LeadStage;
  assignedRepId: string | null;
  assignedRepName: string | null;
  activeChannelLock: ChannelLock;
  activeCallSessionId: string | null;
  lastCallOutcome: CallOutcome | null;
  lastTranscript: string | null;
  optOut: boolean;
  tags: string[];
  lastActivityAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface SalesRep {
  id: string;
  name: string;
  role: string;
  region: Region;
  specialty: string;
  activeLoad: number;
  maxCapacity: number;
  available: boolean;
}

export type WorkflowNodeType =
  | 'TRIGGER'
  | 'VALIDATE'
  | 'ASSIGN_RULE'
  | 'AI_VOICE_CALL'
  | 'ANALYZE_OUTCOME'
  | 'IF_ELSE'
  | 'BRANCH_SWITCH'
  | 'WHATSAPP_MESSAGE'
  | 'DELAY'
  | 'SCHEDULE_REMINDER'
  | 'CRM_UPDATE'
  | 'END';

export interface RetryPolicy {
  maxRetries: number;
  backoffMs: number;
}

export interface ConditionConfig {
  field: string;
  operator: 'eq' | 'neq' | 'gte' | 'lte' | 'contains';
  value: string | number | boolean;
}

export interface WorkflowNode {
  id: string;
  type: WorkflowNodeType;
  label: string;
  description: string;
  x: number;
  y: number;
  nextNodeId?: string;
  trueNextId?: string;
  falseNextId?: string;
  branches?: Record<string, string>;
  condition?: ConditionConfig;
  delayMs?: number;
  delayLabel?: string;
  retryPolicy?: RetryPolicy;
  template?: string;
  crmStage?: LeadStage;
  reminderMinutes?: number;
  simulateFailureRate?: number;
}

export interface WorkflowDefinition {
  id: string;
  name: string;
  version: number;
  active: boolean;
  triggerEvent: 'LEAD_CAPTURED' | 'INACTIVITY_DETECTED' | 'VIP_FAST_TRACK';
  description: string;
  conflictPolicy: 'PREEMPT_CALL_AND_PIVOT' | 'INJECT_CONTEXT_SUPPRESS_DUPLICATE' | 'OPT_OUT_HALT_ALL';
  nodes: WorkflowNode[];
  updatedAt: string;
}

export interface AssignmentRule {
  id: string;
  name: string;
  priority: number;
  enabled: boolean;
  conditionField: 'region' | 'score' | 'source' | 'estimatedValue';
  conditionOp: 'eq' | 'gte' | 'lte';
  conditionValue: string | number;
  strategy: 'ROUND_ROBIN' | 'LEAST_LOADED' | 'DIRECT_REP';
  targetRegion?: Region;
  targetRepId?: string;
}

export type ExecutionStatus =
  | 'RUNNING'
  | 'WAITING_WEBHOOK'
  | 'WAITING_DELAY'
  | 'PAUSED'
  | 'COMPLETED'
  | 'CANCELLED'
  | 'FAILED_DLQ';

export interface ExecutionCheckpoint {
  nodeId: string;
  nodeLabel: string;
  nodeType: WorkflowNodeType;
  enteredAt: string;
  exitedAt: string | null;
  status: 'OK' | 'WAITING' | 'RETRYING' | 'FAILED' | 'SKIPPED' | 'PREEMPTED';
  attempt: number;
  note?: string;
}

export interface WorkflowExecution {
  executionId: string;
  workflowId: string;
  workflowName: string;
  workflowVersion: number;
  leadId: string;
  leadName: string;
  currentNodeId: string;
  status: ExecutionStatus;
  variables: Record<string, string | number | boolean | null>;
  retryCount: number;
  maxRetries: number;
  nextRetryAt: string | null;
  delayUntil: string | null;
  lockOwner: string | null;
  version: number;
  startedAt: string;
  updatedAt: string;
  completedAt: string | null;
  lastError: string | null;
  checkpoints: ExecutionCheckpoint[];
}

export type QueueTopic =
  | 'lead.ingest'
  | 'workflow.commands'
  | 'channel.webhooks'
  | 'timers.delayed'
  | 'dlq.failed';

export interface QueueMessage {
  messageId: string;
  topic: QueueTopic;
  partitionKey: string;
  partition: number;
  eventType: string;
  idempotencyKey: string;
  sequence: number;
  enqueuedAt: string;
  processedAt: string | null;
  attempts: number;
  maxAttempts: number;
  status: 'QUEUED' | 'PROCESSING' | 'ACKED' | 'BUFFERED_OOO' | 'DEAD_LETTER';
  error?: string;
  summary: string;
}

export type TimelineChannel = 'SYSTEM' | 'VOICE_AI' | 'WHATSAPP' | 'CRM' | 'SCHEDULER' | 'ARBITER';

export interface CustomerTimelineEvent {
  id: string;
  leadId: string;
  executionId: string | null;
  timestamp: string;
  channel: TimelineChannel;
  eventType: string;
  title: string;
  summary: string;
  sequence: number;
  outOfOrderResolved: boolean;
  idempotencyKey: string;
  sentiment?: 'POSITIVE' | 'NEUTRAL' | 'NEGATIVE';
  metadata?: Record<string, string | number | boolean | null>;
}

export type AuditOutcome =
  | 'EXECUTED'
  | 'DEDUPLICATED'
  | 'CONFLICT_RESOLVED'
  | 'REORDERED'
  | 'RETRY_SCHEDULED'
  | 'DLQ_MOVED'
  | 'RECOVERED'
  | 'PAUSED'
  | 'RESUMED'
  | 'CANCELLED'
  | 'QUARANTINED';

export interface AuditLogEntry {
  id: string;
  timestamp: string;
  actor: 'SYSTEM_ENGINE' | 'RULE_ENGINE' | 'CONFLICT_ARBITER' | 'WEBHOOK_GATEWAY' | 'TIMER_SCHEDULER' | 'ADMIN_OPERATOR';
  action: string;
  leadId: string;
  executionId: string | null;
  idempotencyKey: string;
  outcome: AuditOutcome;
  detail: string;
}

export interface ConflictResolutionRecord {
  id: string;
  timestamp: string;
  leadId: string;
  leadName: string;
  executionId: string;
  activeVoiceSessionId: string;
  competingChannel: 'WHATSAPP';
  inboundMessage: string;
  detectedIntent: 'DEFER_TO_TEXT' | 'HIGH_INTENT_BUY' | 'OPT_OUT' | 'GENERAL_QUESTION';
  policyApplied: 'PREEMPT_CALL_AND_PIVOT' | 'INJECT_CONTEXT_SUPPRESS_DUPLICATE' | 'OPT_OUT_HALT_ALL';
  actionsTaken: string[];
  duplicatePrevented: boolean;
}

export interface LoadTestReport {
  runId: string;
  startedAt: string;
  completedAt: string;
  totalLeads: number;
  validLeads: number;
  quarantinedLeads: number;
  duplicateEventsSent: number;
  deduplicatedCount: number;
  concurrentConflictsInjected: number;
  conflictsResolved: number;
  outOfOrderWebhooks: number;
  reorderedCount: number;
  transientFailuresInjected: number;
  recoveredRetries: number;
  totalEventsProcessed: number;
  durationMs: number;
  leadsPerSecond: number;
  eventsPerSecond: number;
  latencyMs: {
    p50: number;
    p95: number;
    p99: number;
    max: number;
  };
  queueLagMs?: {
    avg: number;
    p95: number;
    max: number;
  };
  dlqCount?: number;
  stageBreakdown: Record<string, number>;
}

export interface LoadTestProgressEvent {
  runId: string;
  phase: 'INGESTING' | 'WAITING_WORKERS' | 'FINALIZING' | 'COMPLETED' | 'FAILED';
  totalLeads: number;
  sentLeads: number;
  completedLeads: number;
  activeExecutions: number;
  queuedJobs: number;
  deduplicatedCount: number;
  conflictsResolved: number;
  reorderedCount: number;
  dlqCount: number;
  elapsedMs: number;
  leadsPerSecond: number;
  error?: string;
}

export interface EngineMetrics {
  queueDepth: number;
  dlqDepth: number;
  waitingDelays: number;
  activeVoiceCalls: number;
  totalProcessedEvents: number;
  deduplicatedCount: number;
  conflictsResolvedCount: number;
  outOfOrderReconciledCount: number;
  partitionCounts: number[];
}

export interface OrchestratorStateSnapshot {
  leads: Lead[];
  reps: SalesRep[];
  workflows: WorkflowDefinition[];
  rules: AssignmentRule[];
  executions: WorkflowExecution[];
  recentQueueMessages: QueueMessage[];
  timeline: CustomerTimelineEvent[];
  auditLogs: AuditLogEntry[];
  conflicts: ConflictResolutionRecord[];
  loadTestHistory: LoadTestReport[];
  metrics: EngineMetrics;
}
