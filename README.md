# CadenceFlow

Event-driven customer journey orchestration engine connecting inbound lead capture, rule-based routing, AI voice calls, Gemini outcome analysis, WhatsApp messaging, durable timers, and CRM lifecycle updates at 1,000+ lead concurrency.

![Node.js](https://img.shields.io/badge/Node.js-22%2B-339933?style=flat-square&logo=nodedotjs&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-7.0-3178C6?style=flat-square&logo=typescript&logoColor=white)
![React](https://img.shields.io/badge/React-19-61DAFB?style=flat-square&logo=react&logoColor=black)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-Supabase-4169E1?style=flat-square&logo=postgresql&logoColor=white)
![pg-boss](https://img.shields.io/badge/Queue-pg--boss-6366F1?style=flat-square)
![Gemini](https://img.shields.io/badge/AI-Gemini%204%20Hydrogen-8E75B2?style=flat-square&logo=googlegemini&logoColor=white)

---

## What It Does

CadenceFlow orchestrates multi-channel customer journeys from initial capture through qualification, follow-up, and reactivation:

- **Inbound Capture & Validation (`VALIDATE`)**: Normalizes E.164 phone numbers, checks email syntax, deduplicates via idempotency keys, and quarantines malformed payloads (`QUARANTINED`) with dead-letter visibility.
- **Priority Rule Routing (`ASSIGN_RULE`)**: Evaluates territory, score, and rep capacity rules (`DIRECT_REP`, `LEAST_LOADED`, `ROUND_ROBIN`).
- **AI Voice Qualification & Gemini Outcome Analysis (`AI_VOICE_CALL` → `ANALYZE_OUTCOME`)**: Acquires a `VOICE_CALL` channel lock, runs voice qualification, and classifies transcripts with **Gemini** (with deterministic rules fallback) into `INTERESTED`, `CALLBACK_REQUESTED`, `VOICEMAIL`, `NO_ANSWER`, `NOT_INTERESTED`, or `PREEMPTED_BY_WHATSAPP`.
- **Conditional Branching, WhatsApp & Reminders**: Routes qualified leads to reps (`ROUTED_TO_REP`), sends templated WhatsApp follow-ups (`WHATSAPP_MESSAGE`), schedules durable callback reminders (`SCHEDULE_REMINDER`) and wait windows (`DELAY`), and sweeps dormant customers for reactivation (`wf-reactivation`).
- **Full Observability**: Streams real-time SSE updates to a frosted-glass React UI with per-lead 360° timelines (channel icons + AI label/confidence chips), workflow DAG editor, partitioned queue monitor, conflict lab, and immutable audit logs.

---

## Key Engineering Features

- **Event-Driven `pg-boss` Queue with 8 Partitions**: FNV-1a consistent hashing (`hash(leadId) % 8`) serializes events per customer across `lead.ingest`, `workflow.commands`, `channel.webhooks`, `timers.delayed`, and `dlq.failed` (with automatic in-process fallback when `DATABASE_URL` is unset).
- **PostgreSQL Advisory Locks**: `withLeadLock` and conflict-free batch waves (`withBatchLeadLocks` using `pg_advisory_xact_lock(hashtext(leadId))`) guarantee atomic lead/execution state transitions under concurrent webhooks.
- **Durable Timers & Restart Recovery**: `DELAY` and `SCHEDULE_REMINDER` jobs persist `delay_until` / `nextReminderAt` in Postgres and schedule `pg-boss` `sendAfter` jobs; `reconcilePendingTimersFromDb()` re-arms overdue or pending timers automatically on server restart.
- **Retries + Dead-Letter Queue (DLQ)**: Exponential backoff retries (`retryLimit`, `retryBackoff`) move exhausted failures to `FAILED_DLQ` / `dlq.failed` with one-click checkpoint replay (`POST /api/executions/:id/recover`).
- **Idempotency Ledger**: Persistent `idempotency_keys` table suppresses duplicate lead submissions and carrier webhook retries (`200 OK`, `DEDUPLICATED`).
- **Out-of-Order Webhook Reconciliation**: Channel precedence maps (`CALL_INITIATED(1) < CALL_RINGING(2) < CALL_IN_PROGRESS(3) < CALL_COMPLETED(4)`) prevent stale packets from regressing state and support future-sequence buffering (`out_of_order_buffer`).
- **Mid-Call Channel Conflict Arbitration**: Detects inbound WhatsApp replies arriving while `activeChannelLock === 'VOICE_CALL'`, preempts the active voice session, transfers the lock, applies the workflow's conflict policy (`PREEMPT_CALL_AND_PIVOT`, `INJECT_CONTEXT_SUPPRESS_DUPLICATE`, `OPT_OUT_HALT_ALL`), and suppresses duplicate post-call WhatsApp messages.
- **Versioned Workflows & Deterministic AI Fallback**: Workflow revisions are stored in `workflow_versions` (`(id, version)`) so running executions stay pinned to the version they started on; `aiClassifier.ts` seamlessly falls back to regex/rule scoring whenever `GEMINI_API_KEY` is absent, timed out, or in fast load-test mode.

---

## Architecture

```mermaid
flowchart LR
    Ingest["Web Forms / API / Carrier Webhooks"] --> Gateway["Express Ingress & Idempotency Guard"]
    Gateway -->|"hash(leadId) % 8"| Bus["pg-boss Partitioned Queues<br/>(lead.ingest, workflow.commands, channel.webhooks, timers.delayed, dlq.failed)"]
    Bus --> Workers["Batch & Timer Workers"]
    Workers -->|"pg_advisory_xact_lock"| Engine["Orchestrator State Machine & Conflict Arbiter"]
    Engine --> AI["Gemini Classifier + Rules Fallback"]
    Engine --> DB[("PostgreSQL / Supabase<br/>leads, executions, timeline, audit_logs")]
    Engine -->|"SSE /api/stream"| UI["React + Tailwind Liquid Glass UI"]
```

### Request & Execution Flow

1. `POST /api/leads` checks `idempotency_keys`, writes the initial `CAPTURED` lead, `RUNNING` execution, `QUEUED` queue message, and `LEAD_CAPTURED` timeline/audit records inside `withLeadLock`, enqueues onto `lead.ingest`, and returns `202 Accepted` immediately.
2. Partitioned `pg-boss` workers advance nodes step-by-step (`TRIGGER` → `VALIDATE` → `ASSIGN_RULE` → `AI_VOICE_CALL`), persisting checkpoints on each step.
3. Carrier and WhatsApp webhooks enter `POST /api/webhooks/channel`, check idempotency and sequence order, resolve mid-call channel locks via the Conflict Arbiter, and resume waiting executions through `ANALYZE_OUTCOME` → `BRANCH_SWITCH` → downstream CRM/WhatsApp/timer nodes.

---

## Tech Stack

| Layer | Technology |
|---|---|
| Frontend | React 19, TypeScript, Tailwind CSS v4, Lucide Icons, Motion (`motion/react`), Vite 8 |
| Backend API | Node.js 22+, Express 4, Server-Sent Events (`/api/stream`), `tsx` |
| Database | PostgreSQL (Supabase Session Pooler via `pg`) with local JSON fallback (`JsonRepository`) |
| Job Queue | `pg-boss` (`lead.ingest`, `workflow.commands`, `channel.webhooks`, `timers.delayed`, `dlq.failed`) with `InProcessQueueDriver` fallback |
| AI Classification | `@google/genai` (`gemini-4-hydrogen` alias) + deterministic rule engine fallback |

---

## Folder Structure

```text
├── server.ts                  # Express + Vite/static production entrypoint & graceful shutdown
├── server/
│   ├── loadEnv.ts             # Loads .env (and src/.env fallback) prior to engine init
│   ├── db/
│   │   ├── schema.sql         # PostgreSQL schema (leads, executions, workflows, queues, audit, etc.)
│   │   ├── repository.ts      # Repository & transaction interfaces
│   │   └── postgres.ts        # PostgresRepository, advisory locks, batch flushes
│   ├── queue/
│   │   └── queueManager.ts    # PgBossQueueDriver & InProcessQueueDriver
│   ├── engine/
│   │   ├── orchestrator.ts    # State machine, conflict arbiter, timers, load-test runner
│   │   ├── aiClassifier.ts    # Gemini outcome/intent classifier + rule fallback
│   │   ├── persistence.ts     # Local JSON store fallback
│   │   └── seed.ts            # Initial reps, assignment rules, workflows, demo journeys
│   └── routes/
│       └── api.ts             # REST + SSE endpoints
├── shared/
│   └── types.ts               # Shared TypeScript domain contracts
├── src/
│   ├── App.tsx                # Glass shell, sidebar nav, theme toggle, SSE sync
│   ├── index.css              # Inter font, gradient mesh, frosted glass surfaces
│   ├── lib/api.ts             # Frontend API client
│   └── components/            # Dashboard, Leads 360°, Workflows, Queue, Audit Lab, Load Test, Diagrams
└── scripts/qa/                # Automated end-to-end HTTP, load-test, and headless Chrome QA scripts
```

---

## Setup & Running Locally

### 1. Environment Variables

Copy `.env.example` to `.env` and fill in your values:

| Variable | Required | Description |
|---|---|---|
| `DATABASE_URL` | Optional | PostgreSQL connection string (e.g. Supabase Session Pooler). Falls back to `data/orchestrator-db.json` + in-process queue if omitted. |
| `GEMINI_API_KEY` | Optional | Google Gemini API key for live transcript & WhatsApp intent classification (falls back to deterministic rules if omitted). |
| `GEMINI_MODEL` | Optional | Model alias override (defaults to `gemini-4-hydrogen`). |
| `APP_URL` | Optional | Public app URL for self-referential deployment metadata. |

### 2. Commands

```bash
# Install dependencies (.npmrc enables legacy-peer-deps=true)
npm install

# Run development server (Express API + Vite HMR on port 3000)
npm run dev

# Build frontend bundle into dist/
npm run build

# Build frontend and start production server on process.env.PORT || 3000
npm start
```

---

## 1,000-Lead Load Test Results (Supabase PostgreSQL + `pg-boss`)

Measured from persisted run `load_1f03f50a` (`POST /api/load-test` with `count: 1000` over real HTTP ingress + background `pg-boss` workers):

| Metric | Value |
|---|---|
| Total Leads Processed | `1,000` (`959` valid, `41` quarantined) |
| Duration | `172.7s` (`172,687 ms`) |
| Sustained Throughput | `6 leads/s` · `53 events/s` |
| Latency (`p50` / `p95` / `p99` / `max`) | `11,329 ms` / `16,569 ms` / `22,297 ms` / `25,061 ms` |
| Deduplicated Events | `117` |
| Mid-Call Conflicts Resolved | `73` |
| Out-of-Order Webhooks Reconciled | `66` |
| Dead-Letter Queue (Exhausted Retries) | `15` |

---

## End-to-End QA Results

Verified against live Express + Supabase PostgreSQL + `pg-boss` + headless Chrome:

| # | Scenario | Status |
|---|---|---|
| 1 | Valid lead capture (`202`), validation, rep assignment, AI call, outcome analysis, WhatsApp dispatch & timeline | **PASS** |
| 2 | Duplicate lead submission deduplicated (`200`, `deduplicated: true`, no second AI call) | **PASS** |
| 3 | Missing required fields (`400`) & invalid phone/email quarantined (`QUARANTINED`, `Validation failed`) | **PASS** |
| 4 | Out-of-order webhooks (`CALL_COMPLETED` seq 4 before `CALL_RINGING` seq 2) reconciled without state regression | **PASS** |
| 5 | WhatsApp reply during active AI voice call preempted cleanly with zero duplicate WhatsApp messages | **PASS** |
| 6 | Short `DELAY` timer auto-fires and survives hard server restart via DB timer reconciliation | **PASS** |
| 7 | 1,000-lead HTTP load test completes and persists benchmark report to PostgreSQL | **PASS** |
| 8 | All 7 UI views (**Dashboard**, **Leads**, **Workflows**, **Queue**, **Load Test**, **Audit Log**, **Architecture**) render with `0` console/network errors | **PASS** |

---

## Demo Walkthrough

1. **Dashboard**: Open `http://localhost:3000` to view KPI tiles, 8-partition queue bars (`P0–P7`), Sales Rep routing capacity, and toggle Light/Dark liquid glass mode.
2. **Live Mid-Call Conflict**: Click **Capture Lead** → **Enterprise VIP** → keep **Keep AI Call Live** selected → **Ingest & Trigger Workflow**. Once `AI_CALLING` is active on **Leads**, send an inbound WhatsApp message (`"In a meeting, please text me pricing"`) to watch the Conflict Arbiter preempt the call and inspect the 360° timeline with channel icons and AI confidence chips.
3. **Validation & Resilience**: Click **Capture Lead** → **Invalid (Quarantine)** to verify bad payloads move to `QUARANTINED`, then open **Audit Log** and click **Simulate Out-of-Order + Duplicate Race** to inspect `REORDERED` and `DEDUPLICATED` audit entries.
4. **Workflows, Queue & Load Test**: Inspect editable DAG nodes and priority assignment rules in **Workflows**, live queue frames and DLQ recovery in **Queue**, historical benchmark metrics in **Load Test**, and sequence diagrams in **Architecture**.
