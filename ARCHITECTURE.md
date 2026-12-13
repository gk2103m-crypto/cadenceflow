# CadenceFlow — Intelligent Customer Journey Orchestration Platform

## 1. Architecture Overview

CadenceFlow is an event-driven customer journey orchestration platform unifying inbound lead capture, rule-based routing, AI voice calls, WhatsApp messaging, scheduled reminders, CRM updates, and dormant lead reactivation into one durable lifecycle engine.

### Core Components

- **Ingress & Guard Gateway (`/server/routes/api.ts`)**:
  - Validates inbound lead payloads (email syntax, E.164 phone normalization) and webhook signatures.
  - Enforces **Idempotency** via a persistent `idempotencyKeys` ledger so duplicate lead submissions or carrier webhook retries return `200 OK` (`DEDUPLICATED`) without triggering duplicate calls, messages, or CRM mutations.
  - Enforces **Out-of-Order Webhook Reconciliation** using channel-specific sequence precedence (`CALL_INITIATED(1) < CALL_RINGING(2) < CALL_IN_PROGRESS(3) < CALL_COMPLETED(4)`), logging delayed packets without regressing committed workflow state.
- **Partitioned Message Queue (`/server/engine/orchestrator.ts`)**:
  - Consistent FNV-1a hashing (`hash(leadId) % 8`) routes all events for a customer into one of 8 serialized partitions (`lead.ingest`, `workflow.commands`, `channel.webhooks`, `timers.delayed`, `dlq.failed`).
  - Per-lead asynchronous mutex (`withLeadLock`) guarantees atomic state transitions when concurrent events arrive simultaneously.
- **Configurable Workflow State Machine (`/server/engine/seed.ts`, `/server/engine/orchestrator.ts`)**:
  - Supports `TRIGGER`, `VALIDATE`, `ASSIGN_RULE`, `AI_VOICE_CALL`, `ANALYZE_OUTCOME`, `IF_ELSE`, `BRANCH_SWITCH`, `WHATSAPP_MESSAGE`, `DELAY`, `SCHEDULE_REMINDER`, `CRM_UPDATE`, and `END` nodes.
  - Supports durable checkpoints, `PAUSE`, `RESUME`, `CANCEL`, exponential retry policies, Dead-Letter Queue (`FAILED_DLQ`) capture, and one-click `RECOVER` replay.
- **Channel Conflict Arbiter (Advanced Challenge)**:
  - Tracks `activeChannelLock` (`NONE | VOICE_CALL | WHATSAPP`) and `activeCallSessionId` per lead.
  - When an inbound WhatsApp message arrives while `activeChannelLock === 'VOICE_CALL'`, the arbiter acquires the per-lead mutex, classifies customer intent (`OPT_OUT`, `DEFER_TO_TEXT`, `HIGH_INTENT_BUY`, `GENERAL_QUESTION`), and executes the active conflict policy (`PREEMPT_CALL_AND_PIVOT`, `INJECT_CONTEXT_SUPPRESS_DUPLICATE`, or `OPT_OUT_HALT_ALL`), preventing duplicate post-call WhatsApp messages.
- **Durable Persistence (`/server/engine/persistence.ts`)**:
  - Atomically persists leads, executions, checkpoints, queues, timelines, audit logs, conflict records, and idempotency keys to `data/orchestrator-db.json`.

## 2. Demonstrated Complex Journeys

1. **Enterprise Lead Lifecycle**: Capture -> Schema Validation -> VIP Rule Assignment -> AI Voice Call -> Outcome Analysis (`INTERESTED`) -> CRM Promotion (`ROUTED_TO_REP`).
2. **Concurrent Channel Conflict (Advanced Challenge)**: Active AI Voice Call (`VOICE_CALL` lock) interrupted by inbound WhatsApp reply -> Conflict Arbiter gracefully preempts voice session, transfers lock to `WHATSAPP`, suppresses redundant post-call WhatsApp follow-up, and sends one unified contextual reply.
3. **Out-of-Order Webhooks, Idempotency & Fault Recovery**: Transient 503 voice retry recovery -> `CALL_COMPLETED (seq 4)` arrives before `CALL_RINGING (seq 2)` -> Duplicate `CALL_COMPLETED` suppressed -> DLQ failure injection & checkpoint recovery.
4. **Dormant Customer Reactivation**: Inactivity sweep scans `lastActivityAt` -> Triggers `wf-reactivation` branching by lead score.

## 3. Load Testing (1,000 Simulated Leads)

Run `POST /api/load-test` (or use the **1,000-Lead Load Test** tab in the UI) to execute 1,000 concurrent simulated leads across all 8 hash partitions, including 4% invalid payloads, 8% duplicate events, 6% mid-call WhatsApp collisions, 5% out-of-order webhooks, and 3% transient failures.
