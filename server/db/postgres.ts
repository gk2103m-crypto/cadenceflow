import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'fs';
import path from 'path';
import { Pool, type PoolClient } from 'pg';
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
import type { PersistedDatabase } from '../engine/persistence.ts';
import type {
  BufferedWebhookRecord,
  EngineCountersDelta,
  EngineCountersState,
  LeadDetailResult,
  LoadTestRunProgress,
  LoadTestRunSummary,
  StateRepository,
} from './repository.ts';

function toIso(val: unknown): string {
  if (val instanceof Date) return val.toISOString();
  if (typeof val === 'string') return new Date(val).toISOString();
  return new Date().toISOString();
}

function toIsoOrNull(val: unknown): string | null {
  if (val === null || val === undefined) return null;
  return toIso(val);
}

function mapLeadRow(row: Record<string, unknown>): Lead {
  return {
    id: String(row.id),
    name: String(row.name),
    email: String(row.email),
    phone: String(row.phone),
    company: String(row.company),
    region: row.region as Lead['region'],
    source: row.source as Lead['source'],
    score: Number(row.score),
    estimatedValue: Number(row.estimated_value),
    stage: row.stage as Lead['stage'],
    assignedRepId: row.assigned_rep_id ? String(row.assigned_rep_id) : null,
    assignedRepName: row.assigned_rep_name ? String(row.assigned_rep_name) : null,
    activeChannelLock: row.active_channel_lock as Lead['activeChannelLock'],
    activeCallSessionId: row.active_call_session_id ? String(row.active_call_session_id) : null,
    lastCallOutcome: (row.last_call_outcome as Lead['lastCallOutcome']) ?? null,
    lastTranscript: row.last_transcript ? String(row.last_transcript) : null,
    optOut: Boolean(row.opt_out),
    tags: Array.isArray(row.tags) ? (row.tags as string[]) : [],
    lastActivityAt: toIso(row.last_activity_at),
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

function mapRepRow(row: Record<string, unknown>): SalesRep {
  return {
    id: String(row.id),
    name: String(row.name),
    role: String(row.role),
    region: row.region as SalesRep['region'],
    specialty: String(row.specialty),
    activeLoad: Number(row.active_load),
    maxCapacity: Number(row.max_capacity),
    available: Boolean(row.available),
  };
}

function mapRuleRow(row: Record<string, unknown>): AssignmentRule {
  return {
    id: String(row.id),
    name: String(row.name),
    priority: Number(row.priority),
    enabled: Boolean(row.enabled),
    conditionField: row.condition_field as AssignmentRule['conditionField'],
    conditionOp: row.condition_op as AssignmentRule['conditionOp'],
    conditionValue: row.condition_value as string | number,
    strategy: row.strategy as AssignmentRule['strategy'],
    targetRegion: row.target_region ? (row.target_region as AssignmentRule['targetRegion']) : undefined,
    targetRepId: row.target_rep_id ? String(row.target_rep_id) : undefined,
  };
}

function mapWorkflowRow(row: Record<string, unknown>): WorkflowDefinition {
  return {
    id: String(row.id),
    version: Number(row.version),
    name: String(row.name),
    active: Boolean(row.active),
    triggerEvent: row.trigger_event as WorkflowDefinition['triggerEvent'],
    description: String(row.description),
    conflictPolicy: row.conflict_policy as WorkflowDefinition['conflictPolicy'],
    nodes: (row.nodes as WorkflowDefinition['nodes']) || [],
    updatedAt: toIso(row.updated_at),
  };
}

function mapExecutionRow(row: Record<string, unknown>): WorkflowExecution {
  return {
    executionId: String(row.execution_id),
    workflowId: String(row.workflow_id),
    workflowName: String(row.workflow_name),
    workflowVersion: Number(row.workflow_version),
    leadId: String(row.lead_id),
    leadName: String(row.lead_name),
    currentNodeId: String(row.current_node_id),
    status: row.status as WorkflowExecution['status'],
    variables: (row.variables as WorkflowExecution['variables']) || {},
    retryCount: Number(row.retry_count),
    maxRetries: Number(row.max_retries),
    nextRetryAt: toIsoOrNull(row.next_retry_at),
    delayUntil: toIsoOrNull(row.delay_until),
    lockOwner: row.lock_owner ? String(row.lock_owner) : null,
    version: Number(row.version),
    startedAt: toIso(row.started_at),
    updatedAt: toIso(row.updated_at),
    completedAt: toIsoOrNull(row.completed_at),
    lastError: row.last_error ? String(row.last_error) : null,
    checkpoints: (row.checkpoints as WorkflowExecution['checkpoints']) || [],
  };
}

function mapQueueMessageRow(row: Record<string, unknown>): QueueMessage {
  return {
    messageId: String(row.message_id),
    topic: row.topic as QueueMessage['topic'],
    partitionKey: String(row.partition_key),
    partition: Number(row.partition),
    eventType: String(row.event_type),
    idempotencyKey: String(row.idempotency_key),
    sequence: Number(row.sequence),
    enqueuedAt: toIso(row.enqueued_at),
    processedAt: toIsoOrNull(row.processed_at),
    attempts: Number(row.attempts),
    maxAttempts: Number(row.max_attempts),
    status: row.status as QueueMessage['status'],
    error: row.error ? String(row.error) : undefined,
    summary: String(row.summary),
  };
}

function mapTimelineRow(row: Record<string, unknown>): CustomerTimelineEvent {
  return {
    id: String(row.id),
    leadId: String(row.lead_id),
    executionId: row.execution_id ? String(row.execution_id) : null,
    timestamp: toIso(row.timestamp),
    channel: row.channel as CustomerTimelineEvent['channel'],
    eventType: String(row.event_type),
    title: String(row.title),
    summary: String(row.summary),
    sequence: Number(row.sequence),
    outOfOrderResolved: Boolean(row.out_of_order_resolved),
    idempotencyKey: String(row.idempotency_key),
    sentiment: row.sentiment ? (row.sentiment as CustomerTimelineEvent['sentiment']) : undefined,
    metadata: (row.metadata as CustomerTimelineEvent['metadata']) ?? undefined,
  };
}

function mapAuditRow(row: Record<string, unknown>): AuditLogEntry {
  return {
    id: String(row.id),
    timestamp: toIso(row.timestamp),
    actor: row.actor as AuditLogEntry['actor'],
    action: String(row.action),
    leadId: String(row.lead_id),
    executionId: row.execution_id ? String(row.execution_id) : null,
    idempotencyKey: String(row.idempotency_key),
    outcome: row.outcome as AuditLogEntry['outcome'],
    detail: String(row.detail),
  };
}

function mapConflictRow(row: Record<string, unknown>): ConflictResolutionRecord {
  return {
    id: String(row.id),
    timestamp: toIso(row.timestamp),
    leadId: String(row.lead_id),
    leadName: String(row.lead_name),
    executionId: String(row.execution_id),
    activeVoiceSessionId: String(row.active_voice_session_id),
    competingChannel: row.competing_channel as 'WHATSAPP',
    inboundMessage: String(row.inbound_message),
    detectedIntent: row.detected_intent as ConflictResolutionRecord['detectedIntent'],
    policyApplied: row.policy_applied as ConflictResolutionRecord['policyApplied'],
    actionsTaken: (row.actions_taken as string[]) || [],
    duplicatePrevented: Boolean(row.duplicate_prevented),
  };
}

interface TxUnitStore {
  client: PoolClient;
  leadIds: Set<string>;
  leadCache: Map<string, Lead>;
  execCache: Map<string, WorkflowExecution>;
  repCache: Map<string, SalesRep>;
  repsLoaded: boolean;
  pendingLeads: Map<string, Lead>;
  pendingExecs: Map<string, WorkflowExecution>;
  pendingReps: Map<string, SalesRep>;
  pendingQueueMsgs: QueueMessage[];
  pendingTimeline: CustomerTimelineEvent[];
  pendingAuditLogs: AuditLogEntry[];
  pendingConflicts: ConflictResolutionRecord[];
  pendingSeqs: Map<string, number>;
}

export class PostgresRepository implements StateRepository {
  public readonly mode = 'postgres' as const;
  private pool: Pool;
  private txStorage = new AsyncLocalStorage<TxUnitStore>();

  private workflowVersionCache = new Map<string, WorkflowDefinition>();
  private latestWorkflowCache = new Map<string, WorkflowDefinition>();
  private rulesCache: AssignmentRule[] | null = null;
  private roundRobinLocalCursor = 0;
  private roundRobinInitialized = false;

  private pendingCounterDelta: EngineCountersState = {
    totalProcessedEvents: 0,
    deduplicatedCount: 0,
    conflictsResolvedCount: 0,
    outOfOrderReconciledCount: 0,
    partitionCounts: [0, 0, 0, 0, 0, 0, 0, 0],
    roundRobinCursor: 0,
  };
  private counterFlushTimer: NodeJS.Timeout | null = null;
  private activeCounterFlush: Promise<void> | null = null;

  constructor(databaseUrl: string) {
    const isLocal =
      databaseUrl.includes('localhost') ||
      databaseUrl.includes('127.0.0.1');
    this.pool = new Pool({
      connectionString: databaseUrl,
      ssl: isLocal ? false : { rejectUnauthorized: false },
      max: isLocal ? 12 : 8,
      idleTimeoutMillis: 5000,
      connectionTimeoutMillis: 25000,
      keepAlive: true,
      keepAliveInitialDelayMillis: 10000,
    });
    this.pool.on('error', (err) => {
      console.error('[postgres] pool background error:', err.message);
    });
  }

  private async acquireClient(): Promise<{ client: PoolClient; release: (hadError?: boolean) => void }> {
    const client = await this.pool.connect();
    const onError = (err: Error) => {
      console.error('[postgres] checked-out client error:', err.message);
    };
    client.on('error', onError);
    return {
      client,
      release: (hadError = false) => {
        client.off('error', onError);
        client.release(hadError);
      },
    };
  }

  public getPool(): Pool {
    return this.pool;
  }

  private getClient(): Pool | PoolClient {
    return this.txStorage.getStore()?.client ?? this.pool;
  }

  private createTxStore(client: PoolClient, leadIds: string[]): TxUnitStore {
    return {
      client,
      leadIds: new Set(leadIds),
      leadCache: new Map(),
      execCache: new Map(),
      repCache: new Map(),
      repsLoaded: false,
      pendingLeads: new Map(),
      pendingExecs: new Map(),
      pendingReps: new Map(),
      pendingQueueMsgs: [],
      pendingTimeline: [],
      pendingAuditLogs: [],
      pendingConflicts: [],
      pendingSeqs: new Map(),
    };
  }

  private async flushTxStore(store: TxUnitStore): Promise<void> {
    const ctes: string[] = [];
    const params: unknown[] = [];

    if (store.pendingLeads.size > 0) {
      const rows = Array.from(store.pendingLeads.values()).map((l) => ({
        id: l.id,
        name: l.name,
        email: l.email,
        phone: l.phone,
        company: l.company,
        region: l.region,
        source: l.source,
        score: l.score,
        estimated_value: l.estimatedValue,
        stage: l.stage,
        assigned_rep_id: l.assignedRepId ?? null,
        assigned_rep_name: l.assignedRepName ?? null,
        active_channel_lock: l.activeChannelLock,
        active_call_session_id: l.activeCallSessionId ?? null,
        last_call_outcome: l.lastCallOutcome ?? null,
        last_transcript: l.lastTranscript ?? null,
        opt_out: l.optOut,
        tags: l.tags || [],
        last_activity_at: l.lastActivityAt,
        created_at: l.createdAt,
        updated_at: l.updatedAt,
      }));
      params.push(JSON.stringify(rows));
      const p = `$${params.length}`;
      ctes.push(`
        u_leads AS (
          INSERT INTO leads (
            id, name, email, phone, company, region, source, score, estimated_value, stage,
            assigned_rep_id, assigned_rep_name, active_channel_lock, active_call_session_id,
            last_call_outcome, last_transcript, opt_out, tags, last_activity_at, created_at, updated_at
          )
          SELECT
            id, name, email, phone, company, region, source, score, estimated_value, stage,
            assigned_rep_id, assigned_rep_name, active_channel_lock, active_call_session_id,
            last_call_outcome, last_transcript, opt_out, tags, last_activity_at, created_at, updated_at
          FROM jsonb_to_recordset(${p}::jsonb) AS x(
            id text, name text, email text, phone text, company text, region text, source text,
            score integer, estimated_value double precision, stage text,
            assigned_rep_id text, assigned_rep_name text, active_channel_lock text,
            active_call_session_id text, last_call_outcome text, last_transcript text,
            opt_out boolean, tags jsonb, last_activity_at timestamptz,
            created_at timestamptz, updated_at timestamptz
          )
          ON CONFLICT (id) DO UPDATE SET
            name = EXCLUDED.name,
            email = EXCLUDED.email,
            phone = EXCLUDED.phone,
            company = EXCLUDED.company,
            region = EXCLUDED.region,
            source = EXCLUDED.source,
            score = EXCLUDED.score,
            estimated_value = EXCLUDED.estimated_value,
            stage = EXCLUDED.stage,
            assigned_rep_id = EXCLUDED.assigned_rep_id,
            assigned_rep_name = EXCLUDED.assigned_rep_name,
            active_channel_lock = EXCLUDED.active_channel_lock,
            active_call_session_id = EXCLUDED.active_call_session_id,
            last_call_outcome = EXCLUDED.last_call_outcome,
            last_transcript = EXCLUDED.last_transcript,
            opt_out = EXCLUDED.opt_out,
            tags = EXCLUDED.tags,
            last_activity_at = EXCLUDED.last_activity_at,
            updated_at = EXCLUDED.updated_at
        )`);
    }

    if (store.pendingExecs.size > 0) {
      const rows = Array.from(store.pendingExecs.values()).map((e) => ({
        execution_id: e.executionId,
        workflow_id: e.workflowId,
        workflow_name: e.workflowName,
        workflow_version: e.workflowVersion,
        lead_id: e.leadId,
        lead_name: e.leadName,
        current_node_id: e.currentNodeId,
        status: e.status,
        variables: e.variables || {},
        retry_count: e.retryCount,
        max_retries: e.maxRetries,
        next_retry_at: e.nextRetryAt ?? null,
        delay_until: e.delayUntil ?? null,
        lock_owner: e.lockOwner ?? null,
        version: e.version,
        started_at: e.startedAt,
        updated_at: e.updatedAt,
        completed_at: e.completedAt ?? null,
        last_error: e.lastError ?? null,
        checkpoints: e.checkpoints || [],
      }));
      params.push(JSON.stringify(rows));
      const p = `$${params.length}`;
      ctes.push(`
        u_execs AS (
          INSERT INTO executions (
            execution_id, workflow_id, workflow_name, workflow_version, lead_id, lead_name,
            current_node_id, status, variables, retry_count, max_retries, next_retry_at,
            delay_until, lock_owner, version, started_at, updated_at, completed_at,
            last_error, checkpoints
          )
          SELECT
            execution_id, workflow_id, workflow_name, workflow_version, lead_id, lead_name,
            current_node_id, status, variables, retry_count, max_retries, next_retry_at,
            delay_until, lock_owner, version, started_at, updated_at, completed_at,
            last_error, checkpoints
          FROM jsonb_to_recordset(${p}::jsonb) AS x(
            execution_id text, workflow_id text, workflow_name text, workflow_version integer,
            lead_id text, lead_name text, current_node_id text, status text, variables jsonb,
            retry_count integer, max_retries integer, next_retry_at timestamptz,
            delay_until timestamptz, lock_owner text, version integer,
            started_at timestamptz, updated_at timestamptz, completed_at timestamptz,
            last_error text, checkpoints jsonb
          )
          ON CONFLICT (execution_id) DO UPDATE SET
            current_node_id = EXCLUDED.current_node_id,
            status = EXCLUDED.status,
            variables = EXCLUDED.variables,
            retry_count = EXCLUDED.retry_count,
            max_retries = EXCLUDED.max_retries,
            next_retry_at = EXCLUDED.next_retry_at,
            delay_until = EXCLUDED.delay_until,
            lock_owner = EXCLUDED.lock_owner,
            version = EXCLUDED.version,
            updated_at = EXCLUDED.updated_at,
            completed_at = EXCLUDED.completed_at,
            last_error = EXCLUDED.last_error,
            checkpoints = EXCLUDED.checkpoints
        )`);
    }

    if (store.pendingReps.size > 0) {
      const rows = Array.from(store.pendingReps.values()).map((r) => ({
        id: r.id,
        name: r.name,
        role: r.role,
        region: r.region,
        specialty: r.specialty,
        active_load: r.activeLoad,
        max_capacity: r.maxCapacity,
        available: r.available,
      }));
      params.push(JSON.stringify(rows));
      const p = `$${params.length}`;
      ctes.push(`
        u_reps AS (
          INSERT INTO reps (id, name, role, region, specialty, active_load, max_capacity, available)
          SELECT id, name, role, region, specialty, active_load, max_capacity, available
          FROM jsonb_to_recordset(${p}::jsonb) AS x(
            id text, name text, role text, region text, specialty text,
            active_load integer, max_capacity integer, available boolean
          )
          ON CONFLICT (id) DO UPDATE SET
            name = EXCLUDED.name,
            role = EXCLUDED.role,
            region = EXCLUDED.region,
            specialty = EXCLUDED.specialty,
            active_load = EXCLUDED.active_load,
            max_capacity = EXCLUDED.max_capacity,
            available = EXCLUDED.available
        )`);
    }

    if (store.pendingQueueMsgs.length > 0) {
      const rows = store.pendingQueueMsgs.map((m) => ({
        message_id: m.messageId,
        topic: m.topic,
        partition_key: m.partitionKey,
        partition: m.partition,
        event_type: m.eventType,
        idempotency_key: m.idempotencyKey,
        sequence: m.sequence,
        enqueued_at: m.enqueuedAt,
        processed_at: m.processedAt ?? null,
        attempts: m.attempts,
        max_attempts: m.maxAttempts,
        status: m.status,
        error: m.error ?? null,
        summary: m.summary,
      }));
      params.push(JSON.stringify(rows));
      const p = `$${params.length}`;
      ctes.push(`
        u_qmsgs AS (
          INSERT INTO queue_messages (
            message_id, topic, partition_key, partition, event_type, idempotency_key,
            sequence, enqueued_at, processed_at, attempts, max_attempts, status, error, summary
          )
          SELECT
            message_id, topic, partition_key, partition, event_type, idempotency_key,
            sequence, enqueued_at, processed_at, attempts, max_attempts, status, error, summary
          FROM jsonb_to_recordset(${p}::jsonb) AS x(
            message_id text, topic text, partition_key text, partition integer,
            event_type text, idempotency_key text, sequence integer,
            enqueued_at timestamptz, processed_at timestamptz, attempts integer,
            max_attempts integer, status text, error text, summary text
          )
          ON CONFLICT (message_id) DO NOTHING
        )`);
    }

    if (store.pendingTimeline.length > 0) {
      const rows = store.pendingTimeline.map((t) => ({
        id: t.id,
        lead_id: t.leadId,
        execution_id: t.executionId ?? null,
        timestamp: t.timestamp,
        channel: t.channel,
        event_type: t.eventType,
        title: t.title,
        summary: t.summary,
        sequence: t.sequence,
        out_of_order_resolved: t.outOfOrderResolved,
        idempotency_key: t.idempotencyKey,
        sentiment: t.sentiment ?? null,
        metadata: t.metadata ?? null,
      }));
      params.push(JSON.stringify(rows));
      const p = `$${params.length}`;
      ctes.push(`
        u_timeline AS (
          INSERT INTO timeline_events (
            id, lead_id, execution_id, timestamp, channel, event_type, title, summary,
            sequence, out_of_order_resolved, idempotency_key, sentiment, metadata
          )
          SELECT
            id, lead_id, execution_id, timestamp, channel, event_type, title, summary,
            sequence, out_of_order_resolved, idempotency_key, sentiment, metadata
          FROM jsonb_to_recordset(${p}::jsonb) AS x(
            id text, lead_id text, execution_id text, timestamp timestamptz,
            channel text, event_type text, title text, summary text,
            sequence integer, out_of_order_resolved boolean, idempotency_key text,
            sentiment text, metadata jsonb
          )
          ON CONFLICT (id) DO NOTHING
        )`);
    }

    if (store.pendingAuditLogs.length > 0) {
      const rows = store.pendingAuditLogs.map((a) => ({
        id: a.id,
        timestamp: a.timestamp,
        actor: a.actor,
        action: a.action,
        lead_id: a.leadId,
        execution_id: a.executionId ?? null,
        idempotency_key: a.idempotencyKey,
        outcome: a.outcome,
        detail: a.detail,
      }));
      params.push(JSON.stringify(rows));
      const p = `$${params.length}`;
      ctes.push(`
        u_audit AS (
          INSERT INTO audit_logs (
            id, timestamp, actor, action, lead_id, execution_id, idempotency_key, outcome, detail
          )
          SELECT
            id, timestamp, actor, action, lead_id, execution_id, idempotency_key, outcome, detail
          FROM jsonb_to_recordset(${p}::jsonb) AS x(
            id text, timestamp timestamptz, actor text, action text, lead_id text,
            execution_id text, idempotency_key text, outcome text, detail text
          )
          ON CONFLICT (id) DO NOTHING
        )`);
    }

    if (store.pendingConflicts.length > 0) {
      const rows = store.pendingConflicts.map((c) => ({
        id: c.id,
        timestamp: c.timestamp,
        lead_id: c.leadId,
        lead_name: c.leadName,
        execution_id: c.executionId,
        active_voice_session_id: c.activeVoiceSessionId,
        competing_channel: c.competingChannel,
        inbound_message: c.inboundMessage,
        detected_intent: c.detectedIntent,
        policy_applied: c.policyApplied,
        actions_taken: c.actionsTaken || [],
        duplicate_prevented: c.duplicatePrevented,
      }));
      params.push(JSON.stringify(rows));
      const p = `$${params.length}`;
      ctes.push(`
        u_conflicts AS (
          INSERT INTO conflicts (
            id, timestamp, lead_id, lead_name, execution_id, active_voice_session_id,
            competing_channel, inbound_message, detected_intent, policy_applied,
            actions_taken, duplicate_prevented
          )
          SELECT
            id, timestamp, lead_id, lead_name, execution_id, active_voice_session_id,
            competing_channel, inbound_message, detected_intent, policy_applied,
            actions_taken, duplicate_prevented
          FROM jsonb_to_recordset(${p}::jsonb) AS x(
            id text, timestamp timestamptz, lead_id text, lead_name text, execution_id text,
            active_voice_session_id text, competing_channel text, inbound_message text,
            detected_intent text, policy_applied text, actions_taken jsonb, duplicate_prevented boolean
          )
          ON CONFLICT (id) DO NOTHING
        )`);
    }

    if (store.pendingSeqs.size > 0) {
      const rows = Array.from(store.pendingSeqs.entries()).map(([seq_key, last_seq]) => ({
        seq_key,
        last_seq,
      }));
      params.push(JSON.stringify(rows));
      const p = `$${params.length}`;
      ctes.push(`
        u_seqs AS (
          INSERT INTO channel_seq_state (seq_key, last_seq)
          SELECT seq_key, last_seq
          FROM jsonb_to_recordset(${p}::jsonb) AS x(seq_key text, last_seq integer)
          ON CONFLICT (seq_key) DO UPDATE SET last_seq = GREATEST(channel_seq_state.last_seq, EXCLUDED.last_seq)
        )`);
    }

    if (ctes.length === 0) return;
    const sql = `WITH ${ctes.join(',\n')} SELECT 1`;
    await store.client.query(sql, params);
  }

  public async withLeadLock<T>(leadId: string, fn: () => Promise<T>): Promise<T> {
    const existing = this.txStorage.getStore();
    if (existing && existing.leadIds.has(leadId)) {
      return fn();
    }
    const { client, release } = await this.acquireClient();
    let hadError = false;
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [leadId]);
      const store = this.createTxStore(client, [leadId]);
      const result = await this.txStorage.run(store, fn);
      await this.flushTxStore(store);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      hadError = true;
      try {
        await client.query('ROLLBACK');
      } catch {
        // ignore rollback error
      }
      throw err;
    } finally {
      release(hadError);
    }
  }

  public async withBatchLeadLocks<T>(
    leadIds: string[],
    executionIds: string[],
    fn: () => Promise<T>
  ): Promise<T> {
    const distinctLeads = Array.from(new Set(leadIds));
    if (distinctLeads.length === 0) {
      return fn();
    }
    if (distinctLeads.length === 1) {
      return this.withLeadLock(distinctLeads[0], fn);
    }

    const { client, release } = await this.acquireClient();
    let hadError = false;
    try {
      await client.query('BEGIN');
      await client.query(
        `SELECT pg_advisory_xact_lock(h)
         FROM (
           SELECT DISTINCT hashtext(k) AS h
           FROM unnest($1::text[]) AS k
           ORDER BY h ASC
         ) sub`,
        [distinctLeads]
      );

      const store = this.createTxStore(client, distinctLeads);
      const distinctExecs = Array.from(new Set(executionIds.filter(Boolean)));

      const leadsRes = await client.query(`SELECT * FROM leads WHERE id = ANY($1::text[])`, [distinctLeads]);
      const execsRes =
        distinctExecs.length > 0
          ? await client.query(`SELECT * FROM executions WHERE execution_id = ANY($1::text[])`, [
              distinctExecs,
            ])
          : { rows: [] };
      const repsRes = await client.query(`SELECT * FROM reps ORDER BY id ASC`);

      for (const row of leadsRes.rows) {
        const l = mapLeadRow(row);
        store.leadCache.set(l.id, l);
      }
      for (const row of execsRes.rows) {
        const e = mapExecutionRow(row);
        store.execCache.set(e.executionId, e);
      }
      for (const row of repsRes.rows) {
        const r = mapRepRow(row);
        store.repCache.set(r.id, r);
      }
      store.repsLoaded = true;

      const result = await this.txStorage.run(store, fn);
      await this.flushTxStore(store);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      hadError = true;
      try {
        await client.query('ROLLBACK');
      } catch {
        // ignore rollback error
      }
      throw err;
    } finally {
      release(hadError);
    }
  }

  public async init(): Promise<void> {
    const schemaPath = path.resolve(process.cwd(), 'server/db/schema.sql');
    const schemaSql = fs.readFileSync(schemaPath, 'utf-8');
    await this.pool.query(schemaSql);
    await this.pool.query(
      `INSERT INTO engine_counters (id) VALUES ('default') ON CONFLICT (id) DO NOTHING`
    );

    const hasData = await this.hasSeededData();
    if (!hasData) {
      await this.migrateFromJsonIfPresent();
    }

    const counterRes = await this.pool.query<{ round_robin_cursor: number }>(
      `SELECT round_robin_cursor FROM engine_counters WHERE id = 'default'`
    );
    this.roundRobinLocalCursor = Number(counterRes.rows[0]?.round_robin_cursor ?? 0);
    this.roundRobinInitialized = true;
  }

  public async hasSeededData(): Promise<boolean> {
    const res = await this.pool.query<{ cnt: number }>(
      `SELECT COUNT(*)::int AS cnt FROM workflow_versions`
    );
    return (res.rows[0]?.cnt ?? 0) > 0;
  }

  private async migrateFromJsonIfPresent(): Promise<void> {
    const jsonPath = path.resolve(process.cwd(), 'data/orchestrator-db.json');
    if (!fs.existsSync(jsonPath)) return;

    let parsed: PersistedDatabase;
    try {
      const raw = fs.readFileSync(jsonPath, 'utf-8');
      parsed = JSON.parse(raw) as PersistedDatabase;
      if (!parsed || !Array.isArray(parsed.workflows)) return;
    } catch {
      return;
    }

    const { client, release } = await this.acquireClient();
    let hadError = false;
    try {
      await client.query('BEGIN');

      if (Array.isArray(parsed.reps)) {
        for (const r of parsed.reps) await this.upsertRepWithClient(client, r);
      }
      if (Array.isArray(parsed.rules)) {
        await this.replaceRulesWithClient(client, parsed.rules);
      }

      const allVersions: WorkflowDefinition[] = [];
      if (Array.isArray(parsed.workflowVersions)) {
        allVersions.push(...parsed.workflowVersions);
      }
      if (Array.isArray(parsed.workflows)) {
        for (const wf of parsed.workflows) {
          if (!allVersions.some((v) => v.id === wf.id && v.version === wf.version)) {
            allVersions.push(wf);
          }
        }
      }
      for (const wf of allVersions) {
        await this.insertWorkflowVersionWithClient(client, wf);
      }

      if (Array.isArray(parsed.leads) && parsed.leads.length > 0) {
        await this.insertLeadsBatchWithClient(client, parsed.leads);
      }
      if (Array.isArray(parsed.executions) && parsed.executions.length > 0) {
        await this.insertExecutionsBatchWithClient(client, parsed.executions);
      }
      if (Array.isArray(parsed.queueMessages) && parsed.queueMessages.length > 0) {
        await this.insertQueueMessagesBatchWithClient(client, parsed.queueMessages);
      }
      if (Array.isArray(parsed.timeline) && parsed.timeline.length > 0) {
        await this.insertTimelineBatchWithClient(client, parsed.timeline);
      }
      if (Array.isArray(parsed.auditLogs) && parsed.auditLogs.length > 0) {
        await this.insertAuditLogsBatchWithClient(client, parsed.auditLogs);
      }
      if (Array.isArray(parsed.conflicts) && parsed.conflicts.length > 0) {
        await this.insertConflictsBatchWithClient(client, parsed.conflicts);
      }
      if (Array.isArray(parsed.loadTestHistory)) {
        for (const r of parsed.loadTestHistory) {
          await client.query(
            `INSERT INTO load_test_reports (run_id, started_at, completed_at, report)
             VALUES ($1, $2, $3, $4::jsonb) ON CONFLICT (run_id) DO NOTHING`,
            [r.runId, r.startedAt, r.completedAt, JSON.stringify(r)]
          );
        }
      }
      if (Array.isArray(parsed.idempotencyKeys) && parsed.idempotencyKeys.length > 0) {
        await this.insertIdempotencyKeysBatchWithClient(client, parsed.idempotencyKeys);
      }
      if (parsed.channelSeqState) {
        for (const [seqKey, lastSeq] of Object.entries(parsed.channelSeqState)) {
          await client.query(
            `INSERT INTO channel_seq_state (seq_key, last_seq)
             VALUES ($1, $2) ON CONFLICT (seq_key) DO UPDATE SET last_seq = GREATEST(channel_seq_state.last_seq, EXCLUDED.last_seq)`,
            [seqKey, Number(lastSeq)]
          );
        }
      }
      if (parsed.counters) {
        await client.query(
          `INSERT INTO engine_counters (
             id, total_processed_events, deduplicated_count, conflicts_resolved_count,
             out_of_order_reconciled_count, partition_counts, round_robin_cursor
           ) VALUES ('default', $1, $2, $3, $4, $5::jsonb, $6)
           ON CONFLICT (id) DO UPDATE SET
             total_processed_events = EXCLUDED.total_processed_events,
             deduplicated_count = EXCLUDED.deduplicated_count,
             conflicts_resolved_count = EXCLUDED.conflicts_resolved_count,
             out_of_order_reconciled_count = EXCLUDED.out_of_order_reconciled_count,
             partition_counts = EXCLUDED.partition_counts,
             round_robin_cursor = EXCLUDED.round_robin_cursor`,
          [
            parsed.counters.totalProcessedEvents || 0,
            parsed.counters.deduplicatedCount || 0,
            parsed.counters.conflictsResolvedCount || 0,
            parsed.counters.outOfOrderReconciledCount || 0,
            JSON.stringify(parsed.counters.partitionCounts || [0, 0, 0, 0, 0, 0, 0, 0]),
            parsed.counters.roundRobinCursor || 0,
          ]
        );
      }

      await client.query('COMMIT');
      console.log(`Migrated existing JSON database (${parsed.leads?.length || 0} leads) to PostgreSQL.`);
    } catch (err) {
      hadError = true;
      try {
        await client.query('ROLLBACK');
      } catch {
        // ignore
      }
      throw err;
    } finally {
      release(hadError);
    }
  }

  public async incrementCounters(delta: EngineCountersDelta): Promise<number> {
    if (delta.totalProcessedEvents) {
      this.pendingCounterDelta.totalProcessedEvents += delta.totalProcessedEvents;
    }
    if (delta.deduplicatedCount) {
      this.pendingCounterDelta.deduplicatedCount += delta.deduplicatedCount;
    }
    if (delta.conflictsResolvedCount) {
      this.pendingCounterDelta.conflictsResolvedCount += delta.conflictsResolvedCount;
    }
    if (delta.outOfOrderReconciledCount) {
      this.pendingCounterDelta.outOfOrderReconciledCount += delta.outOfOrderReconciledCount;
    }
    if (delta.partitionIndex !== undefined && delta.partitionIndex >= 0 && delta.partitionIndex < 8) {
      this.pendingCounterDelta.partitionCounts[delta.partitionIndex] += 1;
    }
    let rrVal = this.roundRobinLocalCursor;
    if (delta.roundRobinCursor) {
      this.pendingCounterDelta.roundRobinCursor += delta.roundRobinCursor;
      if (!this.roundRobinInitialized) {
        this.roundRobinInitialized = true;
      }
      rrVal = this.roundRobinLocalCursor;
      this.roundRobinLocalCursor += delta.roundRobinCursor;
    }

    if (!this.counterFlushTimer) {
      this.counterFlushTimer = setTimeout(() => {
        this.counterFlushTimer = null;
        void this.flushPendingCounters();
      }, 200);
    }

    return rrVal;
  }

  public async flushPendingCounters(): Promise<void> {
    if (this.counterFlushTimer) {
      clearTimeout(this.counterFlushTimer);
      this.counterFlushTimer = null;
    }
    if (this.activeCounterFlush) {
      await this.activeCounterFlush;
    }
    const d = this.pendingCounterDelta;
    const hasDelta =
      d.totalProcessedEvents !== 0 ||
      d.deduplicatedCount !== 0 ||
      d.conflictsResolvedCount !== 0 ||
      d.outOfOrderReconciledCount !== 0 ||
      d.roundRobinCursor !== 0 ||
      d.partitionCounts.some((n) => n !== 0);

    if (!hasDelta) return;

    this.pendingCounterDelta = {
      totalProcessedEvents: 0,
      deduplicatedCount: 0,
      conflictsResolvedCount: 0,
      outOfOrderReconciledCount: 0,
      partitionCounts: [0, 0, 0, 0, 0, 0, 0, 0],
      roundRobinCursor: 0,
    };

    const run = async () => {
      try {
        await this.pool.query(
          `UPDATE engine_counters SET
             total_processed_events = total_processed_events + $1,
             deduplicated_count = deduplicated_count + $2,
             conflicts_resolved_count = conflicts_resolved_count + $3,
             out_of_order_reconciled_count = out_of_order_reconciled_count + $4,
             round_robin_cursor = round_robin_cursor + $5,
             partition_counts = (
               SELECT jsonb_agg(COALESCE((partition_counts->>i)::int, 0) + ($6::jsonb->>i)::int ORDER BY i)
               FROM generate_series(0, 7) AS i
             )
           WHERE id = 'default'`,
          [
            d.totalProcessedEvents,
            d.deduplicatedCount,
            d.conflictsResolvedCount,
            d.outOfOrderReconciledCount,
            d.roundRobinCursor,
            JSON.stringify(d.partitionCounts),
          ]
        );
      } catch (err) {
        // Restore deltas on transient error so increments aren't lost
        this.pendingCounterDelta.totalProcessedEvents += d.totalProcessedEvents;
        this.pendingCounterDelta.deduplicatedCount += d.deduplicatedCount;
        this.pendingCounterDelta.conflictsResolvedCount += d.conflictsResolvedCount;
        this.pendingCounterDelta.outOfOrderReconciledCount += d.outOfOrderReconciledCount;
        this.pendingCounterDelta.roundRobinCursor += d.roundRobinCursor;
        for (let i = 0; i < 8; i++) {
          this.pendingCounterDelta.partitionCounts[i] += d.partitionCounts[i];
        }
        console.error('[postgres] counter flush error:', err);
      }
    };

    this.activeCounterFlush = run().finally(() => {
      this.activeCounterFlush = null;
    });
    await this.activeCounterFlush;
  }

  public async getCounters(): Promise<EngineCountersState> {
    await this.flushPendingCounters();
    const res = await this.getClient().query(
      `SELECT total_processed_events, deduplicated_count, conflicts_resolved_count,
              out_of_order_reconciled_count, partition_counts, round_robin_cursor
       FROM engine_counters WHERE id = 'default'`
    );
    const row = res.rows[0];
    if (!row) {
      return {
        totalProcessedEvents: 0,
        deduplicatedCount: 0,
        conflictsResolvedCount: 0,
        outOfOrderReconciledCount: 0,
        partitionCounts: [0, 0, 0, 0, 0, 0, 0, 0],
        roundRobinCursor: 0,
      };
    }
    return {
      totalProcessedEvents: Number(row.total_processed_events),
      deduplicatedCount: Number(row.deduplicated_count),
      conflictsResolvedCount: Number(row.conflicts_resolved_count),
      outOfOrderReconciledCount: Number(row.out_of_order_reconciled_count),
      partitionCounts: Array.isArray(row.partition_counts)
        ? (row.partition_counts as number[])
        : [0, 0, 0, 0, 0, 0, 0, 0],
      roundRobinCursor: Number(row.round_robin_cursor),
    };
  }

  public async saveCounters(c: EngineCountersState): Promise<void> {
    await this.flushPendingCounters();
    this.roundRobinLocalCursor = c.roundRobinCursor;
    await this.getClient().query(
      `INSERT INTO engine_counters (
         id, total_processed_events, deduplicated_count, conflicts_resolved_count,
         out_of_order_reconciled_count, partition_counts, round_robin_cursor
       ) VALUES ('default', $1, $2, $3, $4, $5::jsonb, $6)
       ON CONFLICT (id) DO UPDATE SET
         total_processed_events = EXCLUDED.total_processed_events,
         deduplicated_count = EXCLUDED.deduplicated_count,
         conflicts_resolved_count = EXCLUDED.conflicts_resolved_count,
         out_of_order_reconciled_count = EXCLUDED.out_of_order_reconciled_count,
         partition_counts = EXCLUDED.partition_counts,
         round_robin_cursor = EXCLUDED.round_robin_cursor`,
      [
        c.totalProcessedEvents,
        c.deduplicatedCount,
        c.conflictsResolvedCount,
        c.outOfOrderReconciledCount,
        JSON.stringify(c.partitionCounts),
        c.roundRobinCursor,
      ]
    );
  }

  public async getMetrics(): Promise<EngineMetrics> {
    await this.flushPendingCounters();
    const [qRes, dlqRes, delayRes, voiceRes, counters] = await Promise.all([
      this.pool.query<{ cnt: number }>(
        `SELECT COUNT(*)::int AS cnt FROM queue_messages WHERE status IN ('QUEUED', 'PROCESSING', 'BUFFERED_OOO')`
      ),
      this.pool.query<{ cnt: number }>(
        `SELECT COUNT(*)::int AS cnt FROM executions WHERE status = 'FAILED_DLQ'`
      ),
      this.pool.query<{ cnt: number }>(
        `SELECT COUNT(*)::int AS cnt FROM executions WHERE status = 'WAITING_DELAY'`
      ),
      this.pool.query<{ cnt: number }>(
        `SELECT COUNT(*)::int AS cnt FROM leads WHERE active_channel_lock = 'VOICE_CALL'`
      ),
      this.pool.query(
        `SELECT total_processed_events, deduplicated_count, conflicts_resolved_count,
                out_of_order_reconciled_count, partition_counts, round_robin_cursor
         FROM engine_counters WHERE id = 'default'`
      ),
    ]);

    const cRow = counters.rows[0];
    return {
      queueDepth: qRes.rows[0]?.cnt ?? 0,
      dlqDepth: dlqRes.rows[0]?.cnt ?? 0,
      waitingDelays: delayRes.rows[0]?.cnt ?? 0,
      activeVoiceCalls: voiceRes.rows[0]?.cnt ?? 0,
      totalProcessedEvents: Number(cRow?.total_processed_events ?? 0),
      deduplicatedCount: Number(cRow?.deduplicated_count ?? 0),
      conflictsResolvedCount: Number(cRow?.conflicts_resolved_count ?? 0),
      outOfOrderReconciledCount: Number(cRow?.out_of_order_reconciled_count ?? 0),
      partitionCounts: Array.isArray(cRow?.partition_counts)
        ? (cRow.partition_counts as number[])
        : [0, 0, 0, 0, 0, 0, 0, 0],
    };
  }

  public async getSnapshot(leadLimit: number): Promise<OrchestratorStateSnapshot> {
    await this.flushPendingCounters();
    const [
      leadsRes,
      repsRes,
      workflows,
      rulesRes,
      execsRes,
      queueRes,
      timelineRes,
      auditRes,
      conflictsRes,
      loadRes,
      metrics,
    ] = await Promise.all([
      this.pool.query(`SELECT * FROM leads ORDER BY updated_at DESC LIMIT $1`, [leadLimit]),
      this.pool.query(`SELECT * FROM reps ORDER BY id ASC`),
      this.getLatestWorkflows(),
      this.pool.query(`SELECT * FROM assignment_rules ORDER BY priority ASC`),
      this.pool.query(`SELECT * FROM executions ORDER BY updated_at DESC LIMIT $1`, [leadLimit]),
      this.pool.query(`SELECT * FROM queue_messages ORDER BY enqueued_at DESC LIMIT 80`),
      this.pool.query(`SELECT * FROM timeline_events ORDER BY timestamp DESC LIMIT 250`),
      this.pool.query(`SELECT * FROM audit_logs ORDER BY timestamp DESC LIMIT 200`),
      this.pool.query(`SELECT * FROM conflicts ORDER BY timestamp DESC LIMIT 50`),
      this.pool.query(`SELECT report FROM load_test_reports ORDER BY completed_at DESC LIMIT 10`),
      this.getMetrics(),
    ]);

    return {
      leads: leadsRes.rows.map(mapLeadRow),
      reps: repsRes.rows.map(mapRepRow),
      workflows,
      rules: rulesRes.rows.map(mapRuleRow),
      executions: execsRes.rows.map(mapExecutionRow),
      recentQueueMessages: queueRes.rows.map(mapQueueMessageRow),
      timeline: timelineRes.rows.map(mapTimelineRow),
      auditLogs: auditRes.rows.map(mapAuditRow),
      conflicts: conflictsRes.rows.map(mapConflictRow),
      loadTestHistory: loadRes.rows.map((r) => r.report as LoadTestReport),
      metrics,
    };
  }

  public async getLeadDetail(leadId: string): Promise<LeadDetailResult | null> {
    const leadRes = await this.pool.query(`SELECT * FROM leads WHERE id = $1`, [leadId]);
    if (leadRes.rows.length === 0) return null;

    const [execsRes, timelineRes, auditRes, conflictsRes] = await Promise.all([
      this.pool.query(
        `SELECT * FROM executions WHERE lead_id = $1 ORDER BY started_at DESC`,
        [leadId]
      ),
      this.pool.query(
        `SELECT * FROM timeline_events WHERE lead_id = $1 ORDER BY timestamp ASC`,
        [leadId]
      ),
      this.pool.query(
        `SELECT * FROM audit_logs WHERE lead_id = $1 ORDER BY timestamp DESC`,
        [leadId]
      ),
      this.pool.query(
        `SELECT * FROM conflicts WHERE lead_id = $1 ORDER BY timestamp DESC`,
        [leadId]
      ),
    ]);

    return {
      lead: mapLeadRow(leadRes.rows[0]),
      executions: execsRes.rows.map(mapExecutionRow),
      timeline: timelineRes.rows.map(mapTimelineRow),
      auditLogs: auditRes.rows.map(mapAuditRow),
      conflicts: conflictsRes.rows.map(mapConflictRow),
    };
  }

  public async getLead(leadId: string): Promise<Lead | null> {
    const store = this.txStorage.getStore();
    if (store) {
      const cached = store.leadCache.get(leadId);
      if (cached) return cached;
      const res = await store.client.query(`SELECT * FROM leads WHERE id = $1`, [leadId]);
      if (res.rows[0]) {
        const mapped = mapLeadRow(res.rows[0]);
        store.leadCache.set(leadId, mapped);
        return mapped;
      }
      return null;
    }
    const res = await this.pool.query(`SELECT * FROM leads WHERE id = $1`, [leadId]);
    return res.rows[0] ? mapLeadRow(res.rows[0]) : null;
  }

  public async findLeadByEmail(email: string): Promise<Lead | null> {
    const res = await this.getClient().query(
      `SELECT * FROM leads WHERE LOWER(email) = LOWER($1) LIMIT 1`,
      [email.trim()]
    );
    return res.rows[0] ? mapLeadRow(res.rows[0]) : null;
  }

  public async listAllLeads(): Promise<Lead[]> {
    const res = await this.getClient().query(`SELECT * FROM leads ORDER BY updated_at DESC`);
    return res.rows.map(mapLeadRow);
  }

  public async listAllReps(): Promise<SalesRep[]> {
    const store = this.txStorage.getStore();
    if (store && store.repsLoaded) {
      return Array.from(store.repCache.values());
    }
    const res = await this.getClient().query(`SELECT * FROM reps ORDER BY id ASC`);
    const mapped = res.rows.map(mapRepRow);
    if (store) {
      for (const r of mapped) store.repCache.set(r.id, r);
      store.repsLoaded = true;
    }
    return mapped;
  }

  public async listAllRules(): Promise<AssignmentRule[]> {
    if (this.rulesCache) return this.rulesCache;
    const res = await this.getClient().query(`SELECT * FROM assignment_rules ORDER BY priority ASC`);
    this.rulesCache = res.rows.map(mapRuleRow);
    return this.rulesCache;
  }

  public async getExecution(executionId: string): Promise<WorkflowExecution | null> {
    const store = this.txStorage.getStore();
    if (store) {
      const cached = store.execCache.get(executionId);
      if (cached) return cached;
      const res = await store.client.query(`SELECT * FROM executions WHERE execution_id = $1`, [
        executionId,
      ]);
      if (res.rows[0]) {
        const mapped = mapExecutionRow(res.rows[0]);
        store.execCache.set(executionId, mapped);
        return mapped;
      }
      return null;
    }
    const res = await this.pool.query(`SELECT * FROM executions WHERE execution_id = $1`, [
      executionId,
    ]);
    return res.rows[0] ? mapExecutionRow(res.rows[0]) : null;
  }

  public async findActiveExecutionForLead(
    leadId: string,
    executionId?: string
  ): Promise<WorkflowExecution | null> {
    const store = this.txStorage.getStore();
    if (store) {
      for (const e of store.execCache.values()) {
        if (
          e.leadId === leadId &&
          (executionId ? e.executionId === executionId : true) &&
          (e.status === 'WAITING_WEBHOOK' || e.status === 'WAITING_DELAY' || e.status === 'RUNNING')
        ) {
          return e;
        }
      }
    }
    if (executionId) {
      const res = await this.getClient().query(
        `SELECT * FROM executions
         WHERE lead_id = $1 AND execution_id = $2
           AND status IN ('WAITING_WEBHOOK', 'WAITING_DELAY', 'RUNNING')
         LIMIT 1`,
        [leadId, executionId]
      );
      if (res.rows[0]) {
        const mapped = mapExecutionRow(res.rows[0]);
        store?.execCache.set(mapped.executionId, mapped);
        return mapped;
      }
      return null;
    }
    const res = await this.getClient().query(
      `SELECT * FROM executions
       WHERE lead_id = $1
         AND status IN ('WAITING_WEBHOOK', 'WAITING_DELAY', 'RUNNING')
       ORDER BY started_at DESC
       LIMIT 1`,
      [leadId]
    );
    if (res.rows[0]) {
      const mapped = mapExecutionRow(res.rows[0]);
      store?.execCache.set(mapped.executionId, mapped);
      return mapped;
    }
    return null;
  }

  public async hasActiveExecutionForLeadAndWorkflow(
    leadId: string,
    workflowId: string
  ): Promise<boolean> {
    const res = await this.getClient().query(
      `SELECT 1 FROM executions
       WHERE lead_id = $1 AND workflow_id = $2
         AND status IN ('RUNNING', 'WAITING_WEBHOOK', 'WAITING_DELAY')
       LIMIT 1`,
      [leadId, workflowId]
    );
    return res.rows.length > 0;
  }

  public async listPendingTimerExecutions(): Promise<WorkflowExecution[]> {
    const res = await this.getClient().query(
      `SELECT * FROM executions
       WHERE status = 'WAITING_DELAY'
          OR (status IN ('RUNNING', 'WAITING_WEBHOOK', 'WAITING_DELAY', 'COMPLETED')
              AND variables->>'nextReminderAt' IS NOT NULL
              AND variables->>'nextReminderAt' <> '')`
    );
    return res.rows.map(mapExecutionRow);
  }

  public async getWorkflowVersion(
    workflowId: string,
    version: number
  ): Promise<WorkflowDefinition | null> {
    const key = `${workflowId}::v${version}`;
    const cached = this.workflowVersionCache.get(key);
    if (cached) return cached;
    const res = await this.getClient().query(
      `SELECT * FROM workflow_versions WHERE id = $1 AND version = $2 LIMIT 1`,
      [workflowId, version]
    );
    if (res.rows[0]) {
      const mapped = mapWorkflowRow(res.rows[0]);
      this.workflowVersionCache.set(key, mapped);
      return mapped;
    }
    return null;
  }

  public async getLatestWorkflow(workflowId: string): Promise<WorkflowDefinition | null> {
    const cached = this.latestWorkflowCache.get(workflowId);
    if (cached) return cached;
    const res = await this.getClient().query(
      `SELECT * FROM workflow_versions WHERE id = $1 ORDER BY version DESC LIMIT 1`,
      [workflowId]
    );
    if (res.rows[0]) {
      const mapped = mapWorkflowRow(res.rows[0]);
      this.latestWorkflowCache.set(workflowId, mapped);
      this.workflowVersionCache.set(`${mapped.id}::v${mapped.version}`, mapped);
      return mapped;
    }
    return null;
  }

  public async getLatestWorkflows(): Promise<WorkflowDefinition[]> {
    const res = await this.getClient().query(
      `SELECT DISTINCT ON (id) * FROM workflow_versions ORDER BY id ASC, version DESC`
    );
    const list = res.rows.map(mapWorkflowRow);
    for (const wf of list) {
      this.latestWorkflowCache.set(wf.id, wf);
      this.workflowVersionCache.set(`${wf.id}::v${wf.version}`, wf);
    }
    return list;
  }

  public async hasIdempotencyKey(key: string): Promise<boolean> {
    const res = await this.getClient().query(`SELECT 1 FROM idempotency_keys WHERE key = $1 LIMIT 1`, [
      key,
    ]);
    return res.rows.length > 0;
  }

  public async claimIdempotencyKey(key: string): Promise<boolean> {
    const res = await this.getClient().query(
      `INSERT INTO idempotency_keys (key) VALUES ($1) ON CONFLICT (key) DO NOTHING RETURNING key`,
      [key]
    );
    return res.rows.length > 0;
  }

  public async getChannelSeq(seqKey: string): Promise<number> {
    const store = this.txStorage.getStore();
    if (store && store.pendingSeqs.has(seqKey)) {
      return store.pendingSeqs.get(seqKey)!;
    }
    const res = await this.getClient().query(
      `SELECT last_seq FROM channel_seq_state WHERE seq_key = $1 LIMIT 1`,
      [seqKey]
    );
    return res.rows[0] ? Number(res.rows[0].last_seq) : 0;
  }

  public async upsertChannelSeq(seqKey: string, lastSeq: number): Promise<void> {
    const store = this.txStorage.getStore();
    if (store) {
      const prev = store.pendingSeqs.get(seqKey) ?? 0;
      store.pendingSeqs.set(seqKey, Math.max(prev, lastSeq));
      return;
    }
    await this.pool.query(
      `INSERT INTO channel_seq_state (seq_key, last_seq)
       VALUES ($1, $2)
       ON CONFLICT (seq_key) DO UPDATE SET last_seq = GREATEST(channel_seq_state.last_seq, EXCLUDED.last_seq)`,
      [seqKey, lastSeq]
    );
  }

  public async enqueueOooBuffer(record: BufferedWebhookRecord): Promise<void> {
    await this.getClient().query(
      `INSERT INTO out_of_order_buffer (id, seq_key, lead_id, channel, sequence, payload, created_at)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)
       ON CONFLICT (id) DO NOTHING`,
      [
        record.id,
        record.seqKey,
        record.leadId,
        record.channel,
        record.sequence,
        JSON.stringify(record.payload),
        record.createdAt,
      ]
    );
  }

  public async drainOooBuffer(
    seqKey: string,
    maxSequence?: number
  ): Promise<BufferedWebhookRecord[]> {
    const client = this.getClient();
    const res =
      maxSequence !== undefined
        ? await client.query(
            `DELETE FROM out_of_order_buffer
             WHERE seq_key = $1 AND sequence <= $2
             RETURNING id, seq_key, lead_id, channel, sequence, payload, created_at`,
            [seqKey, maxSequence]
          )
        : await client.query(
            `DELETE FROM out_of_order_buffer
             WHERE seq_key = $1
             RETURNING id, seq_key, lead_id, channel, sequence, payload, created_at`,
            [seqKey]
          );

    return res.rows
      .map((row) => ({
        id: String(row.id),
        seqKey: String(row.seq_key),
        leadId: String(row.lead_id),
        channel: String(row.channel),
        sequence: Number(row.sequence),
        payload: (row.payload as Record<string, unknown>) || {},
        createdAt: toIso(row.created_at),
      }))
      .sort((a, b) => a.sequence - b.sequence);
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

    const [execStatsRes, waitingRes, queueStatsRes, auditRes, conflictRes] = await Promise.all([
      this.pool.query<{
        completed_leads: number;
        active_execs: number;
        failed_dlq_execs: number;
      }>(
        `SELECT
           COUNT(*) FILTER (WHERE status IN ('COMPLETED', 'CANCELLED', 'FAILED_DLQ'))::int AS completed_leads,
           COUNT(*) FILTER (WHERE status IN ('RUNNING', 'WAITING_WEBHOOK', 'WAITING_DELAY'))::int AS active_execs,
           COUNT(*) FILTER (WHERE status = 'FAILED_DLQ')::int AS failed_dlq_execs
         FROM executions
         WHERE variables->>'loadRunId' = $1`,
        [runId]
      ),
      this.pool.query<{
        lead_id: string;
        execution_id: string;
        active_channel_lock: string;
        load_outcome_type: string;
      }>(
        `SELECT
           e.lead_id,
           e.execution_id,
           l.active_channel_lock,
           COALESCE(e.variables->>'loadOutcomeType', '') AS load_outcome_type
         FROM executions e
         JOIN leads l ON l.id = e.lead_id
         WHERE e.variables->>'loadRunId' = $1
           AND e.status = 'WAITING_WEBHOOK'
           AND COALESCE(e.variables->>'loadOutcomeType', '') IN ('CONFLICT', 'OOO')`,
        [runId]
      ),
      this.pool.query<{ queued_jobs: number; dlq_msgs: number }>(
        `SELECT
           COUNT(*) FILTER (WHERE status IN ('QUEUED', 'PROCESSING', 'BUFFERED_OOO'))::int AS queued_jobs,
           COUNT(*) FILTER (WHERE status = 'DEAD_LETTER')::int AS dlq_msgs
         FROM queue_messages
         WHERE partition_key = ANY($1::text[])`,
        [leadIds]
      ),
      this.pool.query<{ dedup_cnt: number; reordered_cnt: number }>(
        `SELECT
           COUNT(*) FILTER (WHERE outcome = 'DEDUPLICATED')::int AS dedup_cnt,
           COUNT(*) FILTER (WHERE outcome = 'REORDERED')::int AS reordered_cnt
         FROM audit_logs
         WHERE lead_id = ANY($1::text[])`,
        [leadIds]
      ),
      this.pool.query<{ cnt: number }>(
        `SELECT COUNT(*)::int AS cnt FROM conflicts WHERE lead_id = ANY($1::text[])`,
        [leadIds]
      ),
    ]);

    const eRow = execStatsRes.rows[0];
    const qRow = queueStatsRes.rows[0];
    const aRow = auditRes.rows[0];

    return {
      completedLeads: Number(eRow?.completed_leads ?? 0),
      activeExecutions: Number(eRow?.active_execs ?? 0),
      queuedJobs: Number(qRow?.queued_jobs ?? 0),
      deduplicatedCount: Number(aRow?.dedup_cnt ?? 0),
      conflictsResolved: Number(conflictRes.rows[0]?.cnt ?? 0),
      reorderedCount: Number(aRow?.reordered_cnt ?? 0),
      dlqCount: Number(eRow?.failed_dlq_execs ?? 0),
      waitingWebhookLeads: waitingRes.rows.map((r) => ({
        leadId: String(r.lead_id),
        executionId: String(r.execution_id),
        activeChannelLock: String(r.active_channel_lock),
        loadOutcomeType: String(r.load_outcome_type),
      })),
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

    const [leadsExecsRes, queueRes, auditRes, conflictRes] = await Promise.all([
      this.pool.query<{
        stage: string;
        exec_status: string;
        retry_count: number;
        started_at: Date;
        completed_at: Date | null;
        updated_at: Date;
      }>(
        `SELECT
           l.stage,
           e.status AS exec_status,
           COALESCE(e.retry_count, 0)::int AS retry_count,
           e.started_at,
           e.completed_at,
           e.updated_at
         FROM leads l
         LEFT JOIN executions e ON e.lead_id = l.id AND e.variables->>'loadRunId' = $1
         WHERE l.id = ANY($2::text[])`,
        [runId, leadIds]
      ),
      this.pool.query<{
        status: string;
        enqueued_at: Date;
        processed_at: Date | null;
      }>(
        `SELECT status, enqueued_at, processed_at
         FROM queue_messages
         WHERE partition_key = ANY($1::text[])`,
        [leadIds]
      ),
      this.pool.query<{ dedup_cnt: number; reordered_cnt: number }>(
        `SELECT
           COUNT(*) FILTER (WHERE outcome = 'DEDUPLICATED')::int AS dedup_cnt,
           COUNT(*) FILTER (WHERE outcome = 'REORDERED')::int AS reordered_cnt
         FROM audit_logs
         WHERE lead_id = ANY($1::text[])`,
        [leadIds]
      ),
      this.pool.query<{ cnt: number }>(
        `SELECT COUNT(*)::int AS cnt FROM conflicts WHERE lead_id = ANY($1::text[])`,
        [leadIds]
      ),
    ]);

    const stageBreakdown: Record<string, number> = {};
    const latenciesMs: number[] = [];
    let validLeads = 0;
    let quarantinedLeads = 0;
    let failedDlqExecs = 0;
    let recoveredRetries = 0;

    for (const row of leadsExecsRes.rows) {
      const stage = String(row.stage);
      stageBreakdown[stage] = (stageBreakdown[stage] || 0) + 1;
      if (stage === 'QUARANTINED') quarantinedLeads += 1;
      else validLeads += 1;
      if (row.exec_status === 'FAILED_DLQ') {
        failedDlqExecs += 1;
      } else if (row.exec_status === 'COMPLETED' && Number(row.retry_count) > 0) {
        recoveredRetries += 1;
      }
      if (row.started_at) {
        const end = row.completed_at ? new Date(row.completed_at) : new Date(row.updated_at);
        const start = new Date(row.started_at);
        latenciesMs.push(Math.max(1, end.getTime() - start.getTime()));
      }
    }

    const queueLagsMs: number[] = [];
    for (const q of queueRes.rows) {
      if (q.processed_at && q.enqueued_at) {
        const lag = new Date(q.processed_at).getTime() - new Date(q.enqueued_at).getTime();
        queueLagsMs.push(Math.max(0, lag));
      }
    }

    const aRow = auditRes.rows[0];
    return {
      totalLeads: leadsExecsRes.rows.length,
      validLeads,
      quarantinedLeads,
      deduplicatedCount: Number(aRow?.dedup_cnt ?? 0),
      conflictsResolved: Number(conflictRes.rows[0]?.cnt ?? 0),
      reorderedCount: Number(aRow?.reordered_cnt ?? 0),
      recoveredRetries,
      dlqCount: failedDlqExecs,
      totalEventsProcessed: queueRes.rows.length,
      latenciesMs,
      queueLagsMs,
      stageBreakdown,
    };
  }

  public async upsertLead(lead: Lead): Promise<void> {
    const store = this.txStorage.getStore();
    if (store) {
      store.leadCache.set(lead.id, lead);
      store.pendingLeads.set(lead.id, lead);
      return;
    }
    await this.insertLeadsBatchWithClient(this.pool, [lead]);
  }

  private async upsertRepWithClient(client: PoolClient | Pool, rep: SalesRep): Promise<void> {
    await client.query(
      `INSERT INTO reps (id, name, role, region, specialty, active_load, max_capacity, available)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (id) DO UPDATE SET
         name = EXCLUDED.name,
         role = EXCLUDED.role,
         region = EXCLUDED.region,
         specialty = EXCLUDED.specialty,
         active_load = EXCLUDED.active_load,
         max_capacity = EXCLUDED.max_capacity,
         available = EXCLUDED.available`,
      [
        rep.id,
        rep.name,
        rep.role,
        rep.region,
        rep.specialty,
        rep.activeLoad,
        rep.maxCapacity,
        rep.available,
      ]
    );
  }

  public async upsertRep(rep: SalesRep): Promise<void> {
    const store = this.txStorage.getStore();
    if (store) {
      store.repCache.set(rep.id, rep);
      store.pendingReps.set(rep.id, rep);
      return;
    }
    await this.upsertRepWithClient(this.pool, rep);
  }

  public async upsertReps(reps: SalesRep[]): Promise<void> {
    const { client, release } = await this.acquireClient();
    let hadError = false;
    try {
      await client.query('BEGIN');
      for (const r of reps) await this.upsertRepWithClient(client, r);
      await client.query('COMMIT');
    } catch (err) {
      hadError = true;
      try {
        await client.query('ROLLBACK');
      } catch {
        // ignore
      }
      throw err;
    } finally {
      release(hadError);
    }
  }

  private async replaceRulesWithClient(
    client: PoolClient | Pool,
    rules: AssignmentRule[]
  ): Promise<void> {
    await client.query(`DELETE FROM assignment_rules`);
    for (const r of rules) {
      await client.query(
        `INSERT INTO assignment_rules (
           id, name, priority, enabled, condition_field, condition_op,
           condition_value, strategy, target_region, target_rep_id
         ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10)`,
        [
          r.id,
          r.name,
          r.priority,
          r.enabled,
          r.conditionField,
          r.conditionOp,
          JSON.stringify(r.conditionValue),
          r.strategy,
          r.targetRegion ?? null,
          r.targetRepId ?? null,
        ]
      );
    }
  }

  public async replaceRules(rules: AssignmentRule[]): Promise<void> {
    const { client, release } = await this.acquireClient();
    let hadError = false;
    try {
      await client.query('BEGIN');
      await this.replaceRulesWithClient(client, rules);
      await client.query('COMMIT');
      this.rulesCache = [...rules].sort((a, b) => a.priority - b.priority);
    } catch (err) {
      hadError = true;
      try {
        await client.query('ROLLBACK');
      } catch {
        // ignore
      }
      throw err;
    } finally {
      release(hadError);
    }
  }

  private async insertWorkflowVersionWithClient(
    client: PoolClient | Pool,
    wf: WorkflowDefinition
  ): Promise<void> {
    await client.query(
      `INSERT INTO workflow_versions (
         id, version, name, active, trigger_event, description, conflict_policy, nodes, updated_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9)
       ON CONFLICT (id, version) DO NOTHING`,
      [
        wf.id,
        wf.version,
        wf.name,
        wf.active,
        wf.triggerEvent,
        wf.description,
        wf.conflictPolicy,
        JSON.stringify(wf.nodes),
        wf.updatedAt,
      ]
    );
  }

  public async insertWorkflowVersion(wf: WorkflowDefinition): Promise<void> {
    await this.insertWorkflowVersionWithClient(this.pool, wf);
    this.workflowVersionCache.set(`${wf.id}::v${wf.version}`, wf);
    this.latestWorkflowCache.set(wf.id, wf);
  }

  public async upsertExecution(exec: WorkflowExecution): Promise<void> {
    const store = this.txStorage.getStore();
    if (store) {
      store.execCache.set(exec.executionId, exec);
      store.pendingExecs.set(exec.executionId, exec);
      return;
    }
    await this.insertExecutionsBatchWithClient(this.pool, [exec]);
  }

  public async insertQueueMessage(msg: QueueMessage): Promise<void> {
    const store = this.txStorage.getStore();
    if (store) {
      store.pendingQueueMsgs.push(msg);
      return;
    }
    await this.insertQueueMessagesBatchWithClient(this.pool, [msg]);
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
    await this.getClient().query(
      `UPDATE queue_messages
       SET status = $2,
           attempts = COALESCE($3, attempts),
           processed_at = $4,
           error = $5
       WHERE message_id = $1`,
      [
        messageId,
        patch.status,
        patch.attempts ?? null,
        patch.processedAt ?? null,
        patch.error ?? null,
      ]
    );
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
    if (updates.length === 1) {
      const u = updates[0];
      await this.updateQueueMessageStatus(u.messageId, u);
      return;
    }
    const payload = updates.map((u) => ({
      message_id: u.messageId,
      status: u.status,
      attempts: u.attempts ?? null,
      processed_at: u.processedAt ?? null,
      error: u.error ?? null,
    }));
    await this.pool.query(
      `UPDATE queue_messages q
       SET status = x.status,
           attempts = COALESCE(x.attempts, q.attempts),
           processed_at = x.processed_at,
           error = x.error
       FROM jsonb_to_recordset($1::jsonb) AS x(
         message_id text,
         status text,
         attempts integer,
         processed_at timestamptz,
         error text
       )
       WHERE q.message_id = x.message_id`,
      [JSON.stringify(payload)]
    );
  }

  public async insertTimelineEvent(evt: CustomerTimelineEvent): Promise<void> {
    const store = this.txStorage.getStore();
    if (store) {
      store.pendingTimeline.push(evt);
      return;
    }
    await this.insertTimelineBatchWithClient(this.pool, [evt]);
  }

  public async insertAuditLog(entry: AuditLogEntry): Promise<void> {
    const store = this.txStorage.getStore();
    if (store) {
      store.pendingAuditLogs.push(entry);
      return;
    }
    await this.insertAuditLogsBatchWithClient(this.pool, [entry]);
  }

  public async insertConflict(record: ConflictResolutionRecord): Promise<void> {
    const store = this.txStorage.getStore();
    if (store) {
      store.pendingConflicts.push(record);
      return;
    }
    await this.insertConflictsBatchWithClient(this.pool, [record]);
  }

  public async insertLoadTestReport(report: LoadTestReport): Promise<void> {
    await this.pool.query(
      `INSERT INTO load_test_reports (run_id, started_at, completed_at, report)
       VALUES ($1, $2, $3, $4::jsonb)
       ON CONFLICT (run_id) DO UPDATE SET report = EXCLUDED.report, completed_at = EXCLUDED.completed_at`,
      [report.runId, report.startedAt, report.completedAt, JSON.stringify(report)]
    );
  }

  private async insertLeadsBatchWithClient(
    client: PoolClient | Pool,
    leads: Lead[]
  ): Promise<void> {
    const chunkSize = 200;
    for (let i = 0; i < leads.length; i += chunkSize) {
      const chunk = leads.slice(i, i + chunkSize);
      const values: unknown[] = [];
      const placeholders: string[] = [];
      chunk.forEach((l, idx) => {
        const b = idx * 21;
        placeholders.push(
          `($${b + 1}, $${b + 2}, $${b + 3}, $${b + 4}, $${b + 5}, $${b + 6}, $${b + 7}, $${b + 8}, $${b + 9}, $${b + 10}, $${b + 11}, $${b + 12}, $${b + 13}, $${b + 14}, $${b + 15}, $${b + 16}, $${b + 17}, $${b + 18}::jsonb, $${b + 19}, $${b + 20}, $${b + 21})`
        );
        values.push(
          l.id,
          l.name,
          l.email,
          l.phone,
          l.company,
          l.region,
          l.source,
          l.score,
          l.estimatedValue,
          l.stage,
          l.assignedRepId,
          l.assignedRepName,
          l.activeChannelLock,
          l.activeCallSessionId,
          l.lastCallOutcome,
          l.lastTranscript,
          l.optOut,
          JSON.stringify(l.tags || []),
          l.lastActivityAt,
          l.createdAt,
          l.updatedAt
        );
      });
      await client.query(
        `INSERT INTO leads (
           id, name, email, phone, company, region, source, score, estimated_value, stage,
           assigned_rep_id, assigned_rep_name, active_channel_lock, active_call_session_id,
           last_call_outcome, last_transcript, opt_out, tags, last_activity_at, created_at, updated_at
         ) VALUES ${placeholders.join(', ')}
         ON CONFLICT (id) DO UPDATE SET
           name = EXCLUDED.name,
           email = EXCLUDED.email,
           phone = EXCLUDED.phone,
           company = EXCLUDED.company,
           region = EXCLUDED.region,
           source = EXCLUDED.source,
           score = EXCLUDED.score,
           estimated_value = EXCLUDED.estimated_value,
           stage = EXCLUDED.stage,
           assigned_rep_id = EXCLUDED.assigned_rep_id,
           assigned_rep_name = EXCLUDED.assigned_rep_name,
           active_channel_lock = EXCLUDED.active_channel_lock,
           active_call_session_id = EXCLUDED.active_call_session_id,
           last_call_outcome = EXCLUDED.last_call_outcome,
           last_transcript = EXCLUDED.last_transcript,
           opt_out = EXCLUDED.opt_out,
           tags = EXCLUDED.tags,
           last_activity_at = EXCLUDED.last_activity_at,
           updated_at = EXCLUDED.updated_at`,
        values
      );
    }
  }

  private async insertExecutionsBatchWithClient(
    client: PoolClient | Pool,
    execs: WorkflowExecution[]
  ): Promise<void> {
    const chunkSize = 200;
    for (let i = 0; i < execs.length; i += chunkSize) {
      const chunk = execs.slice(i, i + chunkSize);
      const values: unknown[] = [];
      const placeholders: string[] = [];
      chunk.forEach((e, idx) => {
        const b = idx * 20;
        placeholders.push(
          `($${b + 1}, $${b + 2}, $${b + 3}, $${b + 4}, $${b + 5}, $${b + 6}, $${b + 7}, $${b + 8}, $${b + 9}::jsonb, $${b + 10}, $${b + 11}, $${b + 12}, $${b + 13}, $${b + 14}, $${b + 15}, $${b + 16}, $${b + 17}, $${b + 18}, $${b + 19}, $${b + 20}::jsonb)`
        );
        values.push(
          e.executionId,
          e.workflowId,
          e.workflowName,
          e.workflowVersion,
          e.leadId,
          e.leadName,
          e.currentNodeId,
          e.status,
          JSON.stringify(e.variables || {}),
          e.retryCount,
          e.maxRetries,
          e.nextRetryAt,
          e.delayUntil,
          e.lockOwner,
          e.version,
          e.startedAt,
          e.updatedAt,
          e.completedAt,
          e.lastError,
          JSON.stringify(e.checkpoints || [])
        );
      });
      await client.query(
        `INSERT INTO executions (
           execution_id, workflow_id, workflow_name, workflow_version, lead_id, lead_name,
           current_node_id, status, variables, retry_count, max_retries, next_retry_at,
           delay_until, lock_owner, version, started_at, updated_at, completed_at,
           last_error, checkpoints
         ) VALUES ${placeholders.join(', ')}
         ON CONFLICT (execution_id) DO UPDATE SET
           current_node_id = EXCLUDED.current_node_id,
           status = EXCLUDED.status,
           variables = EXCLUDED.variables,
           retry_count = EXCLUDED.retry_count,
           max_retries = EXCLUDED.max_retries,
           next_retry_at = EXCLUDED.next_retry_at,
           delay_until = EXCLUDED.delay_until,
           lock_owner = EXCLUDED.lock_owner,
           version = EXCLUDED.version,
           updated_at = EXCLUDED.updated_at,
           completed_at = EXCLUDED.completed_at,
           last_error = EXCLUDED.last_error,
           checkpoints = EXCLUDED.checkpoints`,
        values
      );
    }
  }

  private async insertQueueMessagesBatchWithClient(
    client: PoolClient | Pool,
    msgs: QueueMessage[]
  ): Promise<void> {
    const chunkSize = 250;
    for (let i = 0; i < msgs.length; i += chunkSize) {
      const chunk = msgs.slice(i, i + chunkSize);
      const values: unknown[] = [];
      const placeholders: string[] = [];
      chunk.forEach((m, idx) => {
        const b = idx * 14;
        placeholders.push(
          `($${b + 1}, $${b + 2}, $${b + 3}, $${b + 4}, $${b + 5}, $${b + 6}, $${b + 7}, $${b + 8}, $${b + 9}, $${b + 10}, $${b + 11}, $${b + 12}, $${b + 13}, $${b + 14})`
        );
        values.push(
          m.messageId,
          m.topic,
          m.partitionKey,
          m.partition,
          m.eventType,
          m.idempotencyKey,
          m.sequence,
          m.enqueuedAt,
          m.processedAt,
          m.attempts,
          m.maxAttempts,
          m.status,
          m.error ?? null,
          m.summary
        );
      });
      await client.query(
        `INSERT INTO queue_messages (
           message_id, topic, partition_key, partition, event_type, idempotency_key,
           sequence, enqueued_at, processed_at, attempts, max_attempts, status, error, summary
         ) VALUES ${placeholders.join(', ')}
         ON CONFLICT (message_id) DO NOTHING`,
        values
      );
    }
  }

  private async insertTimelineBatchWithClient(
    client: PoolClient | Pool,
    events: CustomerTimelineEvent[]
  ): Promise<void> {
    const chunkSize = 250;
    for (let i = 0; i < events.length; i += chunkSize) {
      const chunk = events.slice(i, i + chunkSize);
      const values: unknown[] = [];
      const placeholders: string[] = [];
      chunk.forEach((t, idx) => {
        const b = idx * 13;
        placeholders.push(
          `($${b + 1}, $${b + 2}, $${b + 3}, $${b + 4}, $${b + 5}, $${b + 6}, $${b + 7}, $${b + 8}, $${b + 9}, $${b + 10}, $${b + 11}, $${b + 12}, $${b + 13}::jsonb)`
        );
        values.push(
          t.id,
          t.leadId,
          t.executionId,
          t.timestamp,
          t.channel,
          t.eventType,
          t.title,
          t.summary,
          t.sequence,
          t.outOfOrderResolved,
          t.idempotencyKey,
          t.sentiment ?? null,
          t.metadata ? JSON.stringify(t.metadata) : null
        );
      });
      await client.query(
        `INSERT INTO timeline_events (
           id, lead_id, execution_id, timestamp, channel, event_type, title, summary,
           sequence, out_of_order_resolved, idempotency_key, sentiment, metadata
         ) VALUES ${placeholders.join(', ')}
         ON CONFLICT (id) DO NOTHING`,
        values
      );
    }
  }

  private async insertAuditLogsBatchWithClient(
    client: PoolClient | Pool,
    logs: AuditLogEntry[]
  ): Promise<void> {
    const chunkSize = 250;
    for (let i = 0; i < logs.length; i += chunkSize) {
      const chunk = logs.slice(i, i + chunkSize);
      const values: unknown[] = [];
      const placeholders: string[] = [];
      chunk.forEach((a, idx) => {
        const b = idx * 9;
        placeholders.push(
          `($${b + 1}, $${b + 2}, $${b + 3}, $${b + 4}, $${b + 5}, $${b + 6}, $${b + 7}, $${b + 8}, $${b + 9})`
        );
        values.push(
          a.id,
          a.timestamp,
          a.actor,
          a.action,
          a.leadId,
          a.executionId,
          a.idempotencyKey,
          a.outcome,
          a.detail
        );
      });
      await client.query(
        `INSERT INTO audit_logs (
           id, timestamp, actor, action, lead_id, execution_id, idempotency_key, outcome, detail
         ) VALUES ${placeholders.join(', ')}
         ON CONFLICT (id) DO NOTHING`,
        values
      );
    }
  }

  private async insertConflictsBatchWithClient(
    client: PoolClient | Pool,
    conflicts: ConflictResolutionRecord[]
  ): Promise<void> {
    const chunkSize = 200;
    for (let i = 0; i < conflicts.length; i += chunkSize) {
      const chunk = conflicts.slice(i, i + chunkSize);
      const values: unknown[] = [];
      const placeholders: string[] = [];
      chunk.forEach((c, idx) => {
        const b = idx * 12;
        placeholders.push(
          `($${b + 1}, $${b + 2}, $${b + 3}, $${b + 4}, $${b + 5}, $${b + 6}, $${b + 7}, $${b + 8}, $${b + 9}, $${b + 10}, $${b + 11}::jsonb, $${b + 12})`
        );
        values.push(
          c.id,
          c.timestamp,
          c.leadId,
          c.leadName,
          c.executionId,
          c.activeVoiceSessionId,
          c.competingChannel,
          c.inboundMessage,
          c.detectedIntent,
          c.policyApplied,
          JSON.stringify(c.actionsTaken || []),
          c.duplicatePrevented
        );
      });
      await client.query(
        `INSERT INTO conflicts (
           id, timestamp, lead_id, lead_name, execution_id, active_voice_session_id,
           competing_channel, inbound_message, detected_intent, policy_applied,
           actions_taken, duplicate_prevented
         ) VALUES ${placeholders.join(', ')}
         ON CONFLICT (id) DO NOTHING`,
        values
      );
    }
  }

  private async insertIdempotencyKeysBatchWithClient(
    client: PoolClient | Pool,
    keys: string[]
  ): Promise<void> {
    const chunkSize = 500;
    for (let i = 0; i < keys.length; i += chunkSize) {
      const chunk = keys.slice(i, i + chunkSize);
      const placeholders = chunk.map((_, idx) => `($${idx + 1})`).join(', ');
      await client.query(
        `INSERT INTO idempotency_keys (key) VALUES ${placeholders} ON CONFLICT (key) DO NOTHING`,
        chunk
      );
    }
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
    const { client, release } = await this.acquireClient();
    let hadError = false;
    try {
      await client.query('BEGIN');
      if (batch.leads.length > 0) await this.insertLeadsBatchWithClient(client, batch.leads);
      if (batch.executions.length > 0) {
        await this.insertExecutionsBatchWithClient(client, batch.executions);
      }
      if (batch.queueMessages.length > 0) {
        await this.insertQueueMessagesBatchWithClient(client, batch.queueMessages);
      }
      if (batch.timeline.length > 0) await this.insertTimelineBatchWithClient(client, batch.timeline);
      if (batch.auditLogs.length > 0) await this.insertAuditLogsBatchWithClient(client, batch.auditLogs);
      if (batch.conflicts.length > 0) await this.insertConflictsBatchWithClient(client, batch.conflicts);
      if (batch.idempotencyKeys.length > 0) {
        await this.insertIdempotencyKeysBatchWithClient(client, batch.idempotencyKeys);
      }
      for (const s of batch.channelSeqs) {
        await client.query(
          `INSERT INTO channel_seq_state (seq_key, last_seq)
           VALUES ($1, $2)
           ON CONFLICT (seq_key) DO UPDATE SET last_seq = GREATEST(channel_seq_state.last_seq, EXCLUDED.last_seq)`,
          [s.seqKey, s.lastSeq]
        );
      }
      for (const r of batch.reps) {
        await this.upsertRepWithClient(client, r);
      }
      await client.query(
        `INSERT INTO engine_counters (
           id, total_processed_events, deduplicated_count, conflicts_resolved_count,
           out_of_order_reconciled_count, partition_counts, round_robin_cursor
         ) VALUES ('default', $1, $2, $3, $4, $5::jsonb, $6)
         ON CONFLICT (id) DO UPDATE SET
           total_processed_events = EXCLUDED.total_processed_events,
           deduplicated_count = EXCLUDED.deduplicated_count,
           conflicts_resolved_count = EXCLUDED.conflicts_resolved_count,
           out_of_order_reconciled_count = EXCLUDED.out_of_order_reconciled_count,
           partition_counts = EXCLUDED.partition_counts,
           round_robin_cursor = EXCLUDED.round_robin_cursor`,
        [
          batch.counters.totalProcessedEvents,
          batch.counters.deduplicatedCount,
          batch.counters.conflictsResolvedCount,
          batch.counters.outOfOrderReconciledCount,
          JSON.stringify(batch.counters.partitionCounts),
          batch.counters.roundRobinCursor,
        ]
      );
      await client.query('COMMIT');
    } catch (err) {
      hadError = true;
      try {
        await client.query('ROLLBACK');
      } catch {
        // ignore
      }
      throw err;
    } finally {
      release(hadError);
    }
  }

  public async resetOperationalData(): Promise<void> {
    await this.flushPendingCounters();
    this.workflowVersionCache.clear();
    this.latestWorkflowCache.clear();
    this.rulesCache = null;
    this.roundRobinLocalCursor = 0;

    const { client, release } = await this.acquireClient();
    let hadError = false;
    try {
      await client.query('BEGIN');
      await client.query(`
        TRUNCATE TABLE
          leads,
          reps,
          assignment_rules,
          workflow_versions,
          executions,
          queue_messages,
          timeline_events,
          audit_logs,
          conflicts,
          idempotency_keys,
          channel_seq_state,
          out_of_order_buffer
      `);
      await client.query(
        `UPDATE engine_counters SET
           total_processed_events = 0,
           deduplicated_count = 0,
           conflicts_resolved_count = 0,
           out_of_order_reconciled_count = 0,
           partition_counts = '[0,0,0,0,0,0,0,0]'::jsonb,
           round_robin_cursor = 0
         WHERE id = 'default'`
      );
      await client.query('COMMIT');
    } catch (err) {
      hadError = true;
      try {
        await client.query('ROLLBACK');
      } catch {
        // ignore
      }
      throw err;
    } finally {
      release(hadError);
    }
  }
}
