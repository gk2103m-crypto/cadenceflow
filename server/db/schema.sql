CREATE TABLE IF NOT EXISTS leads (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  phone TEXT NOT NULL,
  company TEXT NOT NULL,
  region TEXT NOT NULL,
  source TEXT NOT NULL,
  score INTEGER NOT NULL,
  estimated_value DOUBLE PRECISION NOT NULL,
  stage TEXT NOT NULL,
  assigned_rep_id TEXT,
  assigned_rep_name TEXT,
  active_channel_lock TEXT NOT NULL DEFAULT 'NONE',
  active_call_session_id TEXT,
  last_call_outcome TEXT,
  last_transcript TEXT,
  opt_out BOOLEAN NOT NULL DEFAULT FALSE,
  tags JSONB NOT NULL DEFAULT '[]'::jsonb,
  last_activity_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_leads_updated_at ON leads (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_leads_stage ON leads (stage);

CREATE TABLE IF NOT EXISTS reps (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  role TEXT NOT NULL,
  region TEXT NOT NULL,
  specialty TEXT NOT NULL,
  active_load INTEGER NOT NULL DEFAULT 0,
  max_capacity INTEGER NOT NULL DEFAULT 25,
  available BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS assignment_rules (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  priority INTEGER NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  condition_field TEXT NOT NULL,
  condition_op TEXT NOT NULL,
  condition_value JSONB NOT NULL,
  strategy TEXT NOT NULL,
  target_region TEXT,
  target_rep_id TEXT
);

CREATE INDEX IF NOT EXISTS idx_assignment_rules_priority ON assignment_rules (priority ASC);

CREATE TABLE IF NOT EXISTS workflow_versions (
  id TEXT NOT NULL,
  version INTEGER NOT NULL,
  name TEXT NOT NULL,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  trigger_event TEXT NOT NULL,
  description TEXT NOT NULL,
  conflict_policy TEXT NOT NULL,
  nodes JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (id, version)
);

CREATE INDEX IF NOT EXISTS idx_workflow_versions_latest ON workflow_versions (id, version DESC);

CREATE TABLE IF NOT EXISTS executions (
  execution_id TEXT PRIMARY KEY,
  workflow_id TEXT NOT NULL,
  workflow_name TEXT NOT NULL,
  workflow_version INTEGER NOT NULL,
  lead_id TEXT NOT NULL,
  lead_name TEXT NOT NULL,
  current_node_id TEXT NOT NULL,
  status TEXT NOT NULL,
  variables JSONB NOT NULL DEFAULT '{}'::jsonb,
  retry_count INTEGER NOT NULL DEFAULT 0,
  max_retries INTEGER NOT NULL DEFAULT 3,
  next_retry_at TIMESTAMPTZ,
  delay_until TIMESTAMPTZ,
  lock_owner TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  started_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL,
  completed_at TIMESTAMPTZ,
  last_error TEXT,
  checkpoints JSONB NOT NULL DEFAULT '[]'::jsonb
);

CREATE INDEX IF NOT EXISTS idx_executions_lead_id ON executions (lead_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_executions_updated_at ON executions (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_executions_status_delay ON executions (status, delay_until);
CREATE INDEX IF NOT EXISTS idx_executions_load_run ON executions ((variables->>'loadRunId'));

CREATE TABLE IF NOT EXISTS queue_messages (
  message_id TEXT PRIMARY KEY,
  topic TEXT NOT NULL,
  partition_key TEXT NOT NULL,
  partition INTEGER NOT NULL,
  event_type TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  sequence INTEGER NOT NULL,
  enqueued_at TIMESTAMPTZ NOT NULL,
  processed_at TIMESTAMPTZ,
  attempts INTEGER NOT NULL DEFAULT 1,
  max_attempts INTEGER NOT NULL DEFAULT 3,
  status TEXT NOT NULL,
  error TEXT,
  summary TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_queue_messages_enqueued ON queue_messages (enqueued_at DESC);
CREATE INDEX IF NOT EXISTS idx_queue_messages_partition_key ON queue_messages (partition_key);

CREATE TABLE IF NOT EXISTS timeline_events (
  id TEXT PRIMARY KEY,
  lead_id TEXT NOT NULL,
  execution_id TEXT,
  timestamp TIMESTAMPTZ NOT NULL,
  channel TEXT NOT NULL,
  event_type TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  sequence INTEGER NOT NULL,
  out_of_order_resolved BOOLEAN NOT NULL DEFAULT FALSE,
  idempotency_key TEXT NOT NULL,
  sentiment TEXT,
  metadata JSONB
);

CREATE INDEX IF NOT EXISTS idx_timeline_lead_ts ON timeline_events (lead_id, timestamp ASC);
CREATE INDEX IF NOT EXISTS idx_timeline_ts ON timeline_events (timestamp DESC);

CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY,
  timestamp TIMESTAMPTZ NOT NULL,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  lead_id TEXT NOT NULL,
  execution_id TEXT,
  idempotency_key TEXT NOT NULL,
  outcome TEXT NOT NULL,
  detail TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_audit_lead_ts ON audit_logs (lead_id, timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_audit_ts ON audit_logs (timestamp DESC);

CREATE TABLE IF NOT EXISTS conflicts (
  id TEXT PRIMARY KEY,
  timestamp TIMESTAMPTZ NOT NULL,
  lead_id TEXT NOT NULL,
  lead_name TEXT NOT NULL,
  execution_id TEXT NOT NULL,
  active_voice_session_id TEXT NOT NULL,
  competing_channel TEXT NOT NULL,
  inbound_message TEXT NOT NULL,
  detected_intent TEXT NOT NULL,
  policy_applied TEXT NOT NULL,
  actions_taken JSONB NOT NULL DEFAULT '[]'::jsonb,
  duplicate_prevented BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE INDEX IF NOT EXISTS idx_conflicts_lead_id ON conflicts (lead_id);
CREATE INDEX IF NOT EXISTS idx_conflicts_ts ON conflicts (timestamp DESC);

CREATE TABLE IF NOT EXISTS load_test_reports (
  run_id TEXT PRIMARY KEY,
  started_at TIMESTAMPTZ NOT NULL,
  completed_at TIMESTAMPTZ NOT NULL,
  report JSONB NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_load_test_reports_completed ON load_test_reports (completed_at DESC);

CREATE TABLE IF NOT EXISTS idempotency_keys (
  key TEXT PRIMARY KEY,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS channel_seq_state (
  seq_key TEXT PRIMARY KEY,
  last_seq INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS out_of_order_buffer (
  id TEXT PRIMARY KEY,
  seq_key TEXT NOT NULL,
  lead_id TEXT NOT NULL,
  channel TEXT NOT NULL,
  sequence INTEGER NOT NULL,
  payload JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ooo_buffer_seq_key ON out_of_order_buffer (seq_key, sequence ASC);

CREATE TABLE IF NOT EXISTS engine_counters (
  id TEXT PRIMARY KEY,
  total_processed_events INTEGER NOT NULL DEFAULT 0,
  deduplicated_count INTEGER NOT NULL DEFAULT 0,
  conflicts_resolved_count INTEGER NOT NULL DEFAULT 0,
  out_of_order_reconciled_count INTEGER NOT NULL DEFAULT 0,
  partition_counts JSONB NOT NULL DEFAULT '[0,0,0,0,0,0,0,0]'::jsonb,
  round_robin_cursor INTEGER NOT NULL DEFAULT 0
);
