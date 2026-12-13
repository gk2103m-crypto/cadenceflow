# PROJECT CONTEXT — "GrowNest Journey Orchestrator" (Task 3)

> Upload this file (together with the original TASK 3 PDF) to Google AI Studio **before** sending any prompt.
> It is the single source of truth. Every prompt in the Master Prompts document refers back to it.

---

## 1. What we are building (one paragraph)

An **event-driven customer journey orchestration platform**. Leads arrive (from a website / API / load test).
Each lead is validated, de-duplicated, assigned to a sales rep by configurable rules, and enrolled into a
**configurable workflow** (a graph of steps: actions, IF/ELSE conditions, delays, wait-for-event, branches, retries).
The workflow drives **AI voice calls** and **WhatsApp messages** (both simulated through realistic provider
simulators that send webhooks back, including duplicates and out-of-order delivery), analyses call outcomes
(Gemini + rule-based fallback), schedules reminders, routes hot leads to sales, reactivates inactive customers,
and records **everything** in a customer timeline and an audit log. A premium glassmorphism admin dashboard
lets an admin build workflows, watch live journeys, pause/resume/cancel/retry them, run demo scenarios and a
1,000-lead load test.

## 2. Requirement → feature map (the interviewer will check every line)

| # | Requirement from TASK 3 PDF | How we satisfy it |
|---|---|---|
| 1 | Capture & validate new leads | `POST /api/leads` (+ bulk). Zod validation, phone normalised to E.164, email check, dedupe by phone/email/external_id, invalid leads stored with reason |
| 2 | Assign leads by configurable rules | `assignment_rules` table (priority, JSON condition, strategy round_robin / least_loaded / fixed rep). Editable in Settings UI |
| 3 | Trigger AI voice call | `voice.call` action → Voice Provider adapter (simulator) → webhooks `call.ringing / call.answered / call.completed` |
| 4 | Analyse call outcome | Call Analyzer: Gemini classifies transcript → `{intent, sentiment, callback_time, summary}`; deterministic keyword fallback when Gemini is unavailable or during load test |
| 5 | WhatsApp follow-up when appropriate | `whatsapp.send` action guarded by the **Communication Arbiter** (opt-out, active call lease, frequency cap, quiet hours) |
| 6 | Reminders based on response | `reminder.schedule` action → `reminders` table + delayed job; e.g. "call me tomorrow 5pm" → reminder at that time |
| 7 | Route interested leads to sales | `sales.route` action → assigns/notifies rep, creates a task, CRM update, lead status `SALES_READY` |
| 8 | Inactive customer reactivation | Inactivity scanner (scheduled job + "Run now" button) emits `lead.inactive` → Reactivation workflow |
| 9 | Track complete journey | `timeline_entries` per lead + journey graph highlighting the executed path |
| T1 | Event-driven backend + message queue | **pg-boss** (Postgres-backed job queue) with named queues; all work flows through events/jobs |
| T2 | Configurable workflow engine (IF/ELSE, delays, branching, retries) | JSON workflow DSL (section 6) + interpreter; visual builder in UI |
| T3 | Workflow state persistence | `workflow_runs` + `step_executions` tables; engine is stateless, state lives in Postgres |
| T4 | Complete interaction timeline | `timeline_entries` written for every inbound/outbound event and every step |
| T5 | Idempotency | Unique keys at 4 layers: webhook inbox (`events.event_id`), step execution (`step_executions.idempotency_key`), outbound comms (`communications.idempotency_key`), queue (`singletonKey`) |
| T6 | Concurrent events & out-of-order webhooks | Per-lead Postgres advisory lock; monotonic status ranks; `occurred_at` ordering; orphan events parked and re-processed |
| T7 | Pause / resume / cancel / failure recovery | Run statuses + API + UI buttons; retry-from-failed-step; stuck-run sweeper |
| T8 | Admin interface to monitor journeys | React dashboard (section 9) |
| T9 | Audit logs for all automated actions | `audit_logs` written in the same DB transaction as every automated action |
| ADV | WhatsApp reply while AI call in progress | Channel lease + Communication Arbiter + Intent Reconciler (section 8) |
| D | Deliverables | Engine, builder UI, backend, dashboard, Mermaid architecture + sequence diagrams (in README and an in-app "Architecture" page), 3+ demo journeys (one-click Scenario Runner), load test page + script + saved results |

## 3. Platform constraints (Google AI Studio Build mode)

- App = **Node.js server + React client** in one project, deployed with **Publish → Cloud Run**.
- Secrets go in **Settings → Secrets** and are read as environment variables on the server only.
- Cloud Run can scale to zero and can run more than one instance. Therefore:
  - **No in-memory state** for anything important. All state + queue live in Postgres.
  - Jobs survive restarts (pg-boss). A **sweeper** on boot and every minute re-enqueues stuck runs.
  - Real-time UI uses **polling** (TanStack Query, 2–3 s) — works across instances. (No WebSockets.)
- External database: **Supabase Postgres** (free). Use the **Session pooler** connection string
  (`...pooler.supabase.com:5432`), SSL on. Direct connection is IPv6-only and fails on Cloud Run.
- Secrets: `DATABASE_URL` (required), `GEMINI_API_KEY` (auto in AI Studio), `GEMINI_MODEL` (optional,
  default `gemini-flash-latest`), `ADMIN_PASSWORD` (optional simple login).

## 4. Tech stack (final)

| Layer | Choice | Why |
|---|---|---|
| Language | TypeScript everywhere | one language, types shared client/server |
| Server | Node.js + **Express** | simplest, AI Studio friendly |
| Validation | **Zod** | request + workflow-definition validation |
| DB | **PostgreSQL (Supabase)** via `pg` with raw SQL | transactions, unique constraints, advisory locks, JSONB |
| Migrations | `server/db/schema.sql` applied automatically on boot (`CREATE ... IF NOT EXISTS`) | zero tooling for a beginner |
| Queue / events | **pg-boss** | durable queue in the same Postgres: retries, backoff, delayed jobs (`startAfter`), `singletonKey` dedupe, cron schedules. Behind an `EventBus` interface so it can be swapped for Kafka / SQS / Pub/Sub later |
| Conditions | **json-logic-js** | safe IF/ELSE evaluation without `eval` |
| AI | `@google/genai` (Gemini) | call transcript analysis + optional live-call context |
| Client | **React + Vite + TypeScript** | |
| Styling | **Tailwind CSS** + custom glass tokens | glassmorphism |
| Motion | **Framer Motion** | Apple-like micro-interactions |
| Workflow canvas | **@xyflow/react (React Flow)** | visual workflow builder + journey path view |
| Charts | **Recharts** | KPIs, funnel, load-test graphs |
| Data fetching | **TanStack Query** | polling, caching |
| Icons | **lucide-react** | |
| Diagrams | **mermaid** | render architecture & sequence diagrams in-app |
| Load test | in-app runner + `scripts/loadtest.mjs` (Node fetch, concurrency pool) | |

## 5. Architecture

```mermaid
flowchart LR
  subgraph Sources
    W[Website / API / Load test] -->|POST /api/leads| API
    VS[Voice Provider Simulator] -->|webhooks| WH
    WS[WhatsApp Provider Simulator] -->|webhooks| WH
  end
  subgraph CloudRun[Node server on Cloud Run]
    API[REST API + Validation]
    WH[Webhook Inbox - dedupe by event_id]
    BUS[(EventBus - pg-boss queues)]
    ENG[Workflow Engine - interpreter]
    ARB[Communication Arbiter]
    REC[Intent Reconciler]
    ACT[Action Workers: voice, whatsapp, reminder, assign, sales, crm]
    AN[Call Analyzer - Gemini + rules]
    SCH[Schedulers: inactivity scan, sweeper]
  end
  DB[(Supabase Postgres)]
  UI[React Glass Dashboard]
  API --> BUS
  WH --> BUS
  BUS --> ENG
  ENG --> ARB --> ACT
  ACT --> VS
  ACT --> WS
  BUS --> AN --> REC --> ENG
  SCH --> BUS
  ENG <--> DB
  ACT <--> DB
  BUS <--> DB
  UI -->|poll REST| API
```

### Queues (pg-boss)

| Queue | Payload | Purpose |
|---|---|---|
| `lead.ingested` | leadId | validate → dedupe → assign → enroll in matching workflows |
| `event.process` | eventId | route an inbound event (webhook, system) to the lead's runs, under per-lead lock |
| `workflow.advance` | runId, reason | execute the current node of a run |
| `action.execute` | stepExecutionId | run an action (call, WhatsApp, reminder, etc.) with retries |
| `timer.fire` | runId, nodeId, kind (`delay`/`timeout`) | wake a run after a delay or wait timeout |
| `sim.deliver` | provider, webhook payload | simulator delivering a webhook later (jitter, duplicates, reordering) |
| `reminder.due` | reminderId | reminder fires → event `reminder.due` |
| `cron.inactivity` | — | every 5 min: find leads with no activity for N days → `lead.inactive` |
| `cron.sweeper` | — | every 1 min: re-enqueue runs stuck in RUNNING/WAITING past `wake_at` |

## 6. Workflow DSL (stored as JSONB in `workflow_definitions.definition`)

```json
{
  "key": "new_lead_journey",
  "name": "New Lead → AI Call → Follow-up",
  "trigger": { "event": "lead.created", "filter": { "==": [{ "var": "lead.source" }, "website"] } },
  "start": "assign",
  "nodes": {
    "assign":      { "type": "action", "action": "lead.assign", "next": "call" },
    "call":        { "type": "action", "action": "voice.call",
                     "retry": { "max": 3, "backoffSec": 30 }, "next": "wait_call" },
    "wait_call":   { "type": "wait_event", "event": "call.analyzed", "timeoutSec": 600,
                     "next": "route", "onTimeout": "wa_followup" },
    "route":       { "type": "condition", "branches": [
                       { "if": { "==": [{ "var": "event.intent" }, "interested"] }, "next": "sales" },
                       { "if": { "==": [{ "var": "event.intent" }, "callback"] },   "next": "reminder" },
                       { "if": { "in":  [{ "var": "event.intent" }, ["no_answer","voicemail"]] }, "next": "retry_gate" }
                     ], "else": "wa_followup" },
    "retry_gate":  { "type": "condition", "branches": [
                       { "if": { "<": [{ "var": "counters.call" }, 3] }, "next": "delay_retry" }
                     ], "else": "wa_followup" },
    "delay_retry": { "type": "delay", "seconds": 60, "next": "call" },
    "reminder":    { "type": "action", "action": "reminder.schedule", "params": { "from": "event.callback_time" }, "next": "end" },
    "sales":       { "type": "action", "action": "sales.route", "next": "wa_confirm" },
    "wa_confirm":  { "type": "action", "action": "whatsapp.send", "params": { "template": "sales_intro" }, "next": "end" },
    "wa_followup": { "type": "action", "action": "whatsapp.send", "params": { "template": "followup" }, "next": "wait_wa" },
    "wait_wa":     { "type": "wait_event", "event": "whatsapp.replied", "timeoutSec": 900, "next": "route", "onTimeout": "end" },
    "end":         { "type": "end" }
  }
}
```

**Node types**

| type | fields | behaviour |
|---|---|---|
| `action` | `action`, `params`, `retry{max,backoffSec}`, `next`, `onFailure?` | creates a `step_execution` (idempotent), enqueues `action.execute`; on success → `next`; after max retries → `onFailure` or run `FAILED` |
| `condition` | `branches[{if (json-logic), next}]`, `else` | first matching branch wins (IF / ELSE IF / ELSE) |
| `delay` | `seconds` or `until` (context path) | run → `WAITING`, `wake_at` set, `timer.fire` scheduled |
| `wait_event` | `event`, `match?`, `timeoutSec`, `next`, `onTimeout` | run → `WAITING` for an event of that type for the same lead |
| `parallel` (optional) | `branches[]`, `join` | stretch goal only |
| `end` | — | run → `COMPLETED` |

**Evaluation context** available to json-logic: `lead.*`, `event.*` (the event that woke the run), `counters.*`
(per-node visit counters, e.g. `counters.call`), `vars.*` (values stored by previous steps), `now`.

**Actions catalogue**: `lead.assign`, `voice.call`, `whatsapp.send`, `reminder.schedule`, `sales.route`,
`crm.update`, `lead.tag`, `lead.set_status`, `notify.rep`.

**Validation on save**: every `next` exists, exactly one `start`, no orphan nodes, at least one `end`,
loops must pass through a `delay` or `wait_event` (prevents hot loops), retry max ≤ 10.
Saving creates a **new version**; running journeys keep their version.

## 7. Data model (Postgres)

```
leads(id uuid pk, external_id text unique null, name, phone_e164, email, source, city, product_interest,
      score int, status text, assigned_rep_id fk, opted_out bool, timezone, last_activity_at, created_at,
      UNIQUE(phone_e164))
lead_rejections(id, payload jsonb, reasons text[], created_at)
reps(id, name, region, skills text[], capacity int, active_count int, is_active)
assignment_rules(id, name, priority int, condition jsonb, strategy text, rep_ids uuid[], rr_cursor int, is_active)
workflow_definitions(id, key, version int, name, trigger jsonb, definition jsonb, is_active, created_at,
      UNIQUE(key, version))
workflow_runs(id, workflow_id fk, lead_id fk, status text, current_node text, context jsonb,
      waiting_for jsonb null, wake_at timestamptz null, attempt int, error text, version int /*optimistic*/,
      started_at, updated_at, completed_at)
      -- status: RUNNING | WAITING | PAUSED | COMPLETED | CANCELLED | FAILED
step_executions(id, run_id fk, node_id, action, attempt int, status text, input jsonb, output jsonb,
      error text, idempotency_key text UNIQUE, started_at, finished_at)
events(id, event_id text UNIQUE /*provider id or generated*/, type, lead_id, source, occurred_at,
      received_at, payload jsonb, status text /*RECEIVED|PROCESSED|DUPLICATE|ORPHAN|IGNORED_STALE*/, processed_at)
communications(id, lead_id, channel /*voice|whatsapp*/, direction, provider_ref text UNIQUE,
      idempotency_key text UNIQUE, status, status_rank int, template, content, transcript,
      outcome jsonb, started_at, ended_at, last_event_at)
channel_leases(lead_id pk, channel, communication_id, acquired_at, expires_at)
pending_inbound(id, lead_id, channel, event_id, received_during text, handled bool)
reminders(id, lead_id, run_id, due_at, reason, status /*SCHEDULED|FIRED|CANCELLED*/)
timeline_entries(id, lead_id, run_id null, kind, title, detail jsonb, occurred_at, created_at)
audit_logs(id, actor /*system|admin|simulator*/, action, entity_type, entity_id, run_id null,
      lead_id null, details jsonb, created_at)
load_test_runs(id, params jsonb, started_at, finished_at, results jsonb)
```

Indexes: `workflow_runs(lead_id,status)`, `workflow_runs(status, wake_at)`, `events(lead_id, occurred_at)`,
`timeline_entries(lead_id, occurred_at)`, `audit_logs(created_at desc)`.

## 8. Correctness rules (the "senior" part — implement exactly)

### 8.1 Idempotency (4 layers)
1. **Lead ingestion**: dedupe on `external_id` or normalized phone/email; duplicate → returns existing lead, audit `lead.duplicate_ignored`.
2. **Webhook inbox**: `INSERT INTO events ... ON CONFLICT (event_id) DO NOTHING`; if no row inserted → status DUPLICATE, return 200, do nothing else.
3. **Step executions**: key = `${runId}:${nodeId}:${counters[nodeId]}:${attempt}`; unique constraint makes re-delivered jobs no-ops.
4. **Outbound communications**: key = `${runId}:${nodeId}:${counters[nodeId]}`; before calling the provider, insert the communication row; if conflict → already sent, skip.
Plus pg-boss `singletonKey` on `workflow.advance` / `timer.fire` jobs.

### 8.2 Concurrency
- All event processing and run advancement for a lead happen inside a transaction that first takes
  `SELECT pg_advisory_xact_lock(hashtext(lead_id))` → events for the same lead are serialized; different leads run in parallel.
- `workflow_runs.version` optimistic check on update (defence in depth).
- Worker concurrency configurable (`teamSize`/`batchSize`), default 10.

### 8.3 Out-of-order & late webhooks
- Each communication status has a rank: voice `queued 0 < ringing 1 < answered 2 < completed 3 | failed 3 | no_answer 3`;
  WhatsApp `queued 0 < sent 1 < delivered 2 < read 3`, `failed 3`. Only apply an update if `new_rank > status_rank`
  (or equal rank with later `occurred_at`). Lower rank arriving late → recorded in timeline as `IGNORED_STALE`, no state change.
- `call.completed` arriving before `call.answered` → apply completed; answered later is stale.
- Webhook for an unknown `provider_ref` → saved as `ORPHAN`; sweeper re-processes orphans every minute for 10 minutes.
- Timeline is always ordered by `occurred_at` (provider time), not receive time.

### 8.4 Pause / resume / cancel / recovery
- `PAUSED`: workers that pick up jobs for a paused run log `skipped_paused` and stop. Resume → status back to RUNNING/WAITING and re-enqueue current node (or re-schedule remaining delay).
- `CANCELLED`: cancel pending reminders, release channel lease, ignore further events for that run.
- `FAILED`: shows error + failing node; "Retry step" re-enqueues that node with attempt+1.
- Sweeper: runs in RUNNING with `updated_at` older than 2 min, or WAITING with `wake_at < now()` → re-enqueue `workflow.advance` (idempotency makes this safe). Runs on boot and every minute.
- Every admin action is audited with `actor = admin`.

### 8.5 Advanced challenge — WhatsApp reply during an active AI call
1. When `voice.call` starts, acquire `channel_leases(lead_id, channel='voice', expires_at = now + 10 min)`.
2. **Communication Arbiter** is called before every outbound send. It denies (and audits `comm.suppressed` with reason) if:
   lead opted out · another channel lease is active · an outbound message was sent to this lead < 120 s ago ·
   quiet hours in lead timezone (21:00–09:00) for non-urgent templates · an unhandled inbound message exists that makes the template obsolete.
   Denied actions are **deferred** (re-scheduled after lease expiry) instead of dropped, unless obsolete.
3. Inbound `whatsapp.replied` while voice lease is active:
   - store event + timeline entry "WhatsApp reply received during live call";
   - insert `pending_inbound(received_during='voice_call')`;
   - push the text to the live call context (simulator appends "Agent: I see you just messaged us on WhatsApp…" to the transcript) — shows the agent is aware;
   - if the message is an opt-out (STOP / "don't call") → end the call politely, set `opted_out`, cancel all runs' outbound steps.
   - do **not** advance the workflow from this event yet.
4. When the call completes, the **Intent Reconciler** merges the call outcome and pending inbound messages:
   precedence `opt_out > latest explicit intent (by occurred_at) > call outcome`.
   It emits ONE event `call.analyzed` with the merged intent and `sources:[voice, whatsapp]`,
   marks pending inbound handled, releases the lease. The planned post-call WhatsApp follow-up is skipped as obsolete
   if the customer already engaged on WhatsApp → **no duplicate or conflicting communication.**
5. UI: the lead's timeline shows the conflict, the decision, and the reason; the audit log shows `conflict.resolved`.

### 8.6 Call analysis
- Gemini prompt returns strict JSON: `{intent: interested|not_interested|callback|no_answer|voicemail|opt_out, sentiment: -1..1, callback_time: ISO|null, summary}`. Use response schema / JSON mode.
- Fallback rules (keywords) used if Gemini fails, times out (5 s), or `analysisMode = rules` (default for load tests to avoid rate limits).

## 9. Admin dashboard (glassmorphism, Apple/Google quality)

**Design language**
- Background: dark deep gradient (`#0B1020 → #1B1440`) with 3 large blurred animated colour blobs (indigo, cyan, pink, 20–30% opacity).
- Glass cards: `bg-white/5–10`, `backdrop-blur-xl`, `border border-white/10`, `rounded-2xl/3xl`, soft shadow, subtle inner highlight on top edge.
- Typography: **Inter** (or SF-like system stack), tight tracking for headings, numbers with `tabular-nums`.
- Accent: indigo→violet→cyan gradient; status colours: green (completed), blue (running), amber (waiting), slate (paused), red (failed), zinc (cancelled).
- Motion: Framer Motion fade/slide-in on mount, spring on hover (scale 1.01), animated number counters, live "pulse" dot on active items; respect `prefers-reduced-motion`.
- Layout: left glass sidebar (collapsible), top bar with search (⌘K command palette), light/dark toggle optional. Fully responsive. Skeleton loaders, empty states, toasts.
- Accessibility: contrast ≥ 4.5:1 for text on glass, focus rings, keyboard navigable.

**Pages**
1. **Overview** — KPI cards (leads today, active journeys, calls in progress, WhatsApp sent, sales-ready, conflicts resolved, duplicates prevented); funnel chart (captured → called → interested → sales); live event feed; queue health (jobs waiting/active/failed per queue).
2. **Journeys** — table of runs (lead, workflow, current node, status chip, started, last update) with filters; row actions Pause / Resume / Cancel / Retry; bulk actions.
3. **Lead / Journey detail** — header (lead info, assigned rep, status); **journey graph** (React Flow, executed path glowing, current node pulsing); **timeline** (vertical, icons per channel, inbound vs outbound, stale/duplicate events greyed with badge); communications tab with transcripts & AI analysis; audit tab.
4. **Workflows** — list with versions/active toggle; **Builder**: React Flow canvas, node palette (Action, Condition, Delay, Wait for event, End), right-side inspector form for the selected node (json-logic condition builder with simple dropdowns + raw JSON), validate, save as new version, activate. JSON tab for raw edit.
5. **Scenarios (Demo)** — one-click buttons that create a lead and force simulator outcomes:
   A) Happy path → interested → sales routed; B) No answer ×2 → WhatsApp → "call me tomorrow 5pm" → reminder → call → interested;
   C) **Race**: WhatsApp reply during live call → reconciled; D) Inactive customer → reactivation;
   E) Chaos: duplicates + out-of-order webhooks. Each shows a live mini-timeline and links to the detail page.
6. **Load Test** — form (count 1000, concurrency 50, duplicate %, invalid %, analysis mode); live progress; results: throughput (leads/s), p50/p95/p99 ingestion latency, time to all journeys started, duplicates prevented, invalid rejected, **invariant checks** (0 duplicate communications per idempotency key, 0 leads with 2 simultaneous calls, 0 orphan runs); history of runs; export JSON/Markdown.
7. **Audit Log** — searchable, filterable table, JSON detail drawer.
8. **Settings** — reps, assignment rules (priority drag order, condition, strategy), simulator probabilities, quiet hours, frequency cap, inactivity days, analysis mode.
9. **Architecture** — renders the Mermaid diagrams from this document (architecture, 3 sequence diagrams, state machine).

## 10. REST API (server)

```
POST   /api/leads                 create lead (validates, dedupes)        GET /api/leads?search=&status=
POST   /api/leads/bulk            up to 1000
GET    /api/leads/:id             lead + runs + timeline + comms + audit
POST   /api/webhooks/voice        provider webhook (event_id required)
POST   /api/webhooks/whatsapp     provider webhook (event_id required)
POST   /api/simulate/whatsapp-reply  { leadId, text }   (manual inbound for demos)
GET    /api/runs?status=&workflow=   POST /api/runs/:id/{pause|resume|cancel|retry}
GET    /api/workflows  POST /api/workflows  (new version)  POST /api/workflows/:key/activate  POST /api/workflows/validate
GET    /api/assignment-rules  PUT /api/assignment-rules   GET/PUT /api/reps   GET/PUT /api/settings
POST   /api/scenarios/:name/run
POST   /api/loadtest   GET /api/loadtest/:id   GET /api/loadtest
GET    /api/metrics/overview   GET /api/metrics/queues   GET /api/events/feed?since=
GET    /api/audit?search=&action=&page=
POST   /api/admin/inactivity-scan   POST /api/admin/reset-demo-data
GET    /api/health
```

## 11. Sequence diagrams (put these in README + Architecture page)

### 11.1 New lead happy path
```mermaid
sequenceDiagram
  participant Web as Website
  participant API
  participant Q as pg-boss
  participant Eng as Workflow Engine
  participant Arb as Arbiter
  participant V as Voice Sim
  participant AI as Call Analyzer
  participant WA as WhatsApp Sim
  Web->>API: POST /api/leads
  API->>API: validate, dedupe, insert lead (+audit, timeline)
  API->>Q: lead.ingested
  Q->>Eng: assign rep (rules) → enroll workflow
  Eng->>Arb: can call?
  Arb-->>Eng: yes (lease acquired)
  Eng->>V: start call (idempotency key)
  V-->>API: webhook call.ringing / answered / completed (jitter, dupes)
  API->>Q: event.process
  Q->>AI: analyze transcript
  AI-->>Eng: call.analyzed {intent: interested}
  Eng->>Eng: condition → sales.route
  Eng->>Arb: can WhatsApp?
  Arb-->>Eng: yes
  Eng->>WA: send sales_intro
```

### 11.2 Race: WhatsApp reply during live call
```mermaid
sequenceDiagram
  participant V as Voice Sim
  participant WA as WhatsApp Sim
  participant API
  participant Arb as Arbiter
  participant Rec as Intent Reconciler
  participant Eng as Engine
  Note over Arb: voice lease active for lead L
  WA-->>API: whatsapp.replied "Can you send the price on WhatsApp?"
  API->>Arb: inbound during voice lease
  Arb->>Arb: park in pending_inbound, timeline + audit
  Arb->>V: inject context into live call
  V-->>API: call.completed (intent: callback)
  API->>Rec: merge call outcome + pending inbound
  Rec->>Rec: latest explicit intent wins → "send_info"
  Rec->>Eng: ONE call.analyzed {intent, sources:[voice, whatsapp]}
  Eng->>Arb: whatsapp.send(price info)
  Arb-->>Eng: allowed (lease released), generic follow-up skipped as obsolete
```

### 11.3 Out-of-order + duplicate webhooks
```mermaid
sequenceDiagram
  participant V as Voice Sim
  participant API
  participant DB
  V-->>API: call.completed (evt-3)
  API->>DB: insert event evt-3, rank 3 > 0 → apply
  V-->>API: call.answered (evt-2, late)
  API->>DB: insert evt-2, rank 2 < 3 → IGNORED_STALE
  V-->>API: call.completed (evt-3 again)
  API->>DB: ON CONFLICT(event_id) → DUPLICATE, no-op
```

### 11.4 Run state machine
```mermaid
stateDiagram-v2
  [*] --> RUNNING
  RUNNING --> WAITING: delay / wait_event
  WAITING --> RUNNING: timer / matching event
  RUNNING --> PAUSED: admin pause
  WAITING --> PAUSED: admin pause
  PAUSED --> RUNNING: resume
  RUNNING --> FAILED: retries exhausted
  FAILED --> RUNNING: retry step
  RUNNING --> COMPLETED: end node
  RUNNING --> CANCELLED: admin cancel / opt-out
  WAITING --> CANCELLED
  PAUSED --> CANCELLED
```

## 12. Seed data (on first boot / "Reset demo data")
- 6 reps (Chennai, Bangalore, Mumbai, Delhi, Hyderabad, Remote) with capacity.
- Assignment rules: (1) `product_interest = enterprise` → senior reps, least_loaded; (2) city in South → South team, round_robin; (3) default → all reps, round_robin.
- Workflows: `new_lead_journey` (section 6), `callback_reminder_journey`, `reactivation_journey`
  (lead.inactive → WhatsApp "we miss you" offer → wait reply 24h (demo: 2 min) → if interested call → else tag dormant), `sales_handoff_journey`.
- Settings: inactivity days = 30 (demo override: 2 minutes), frequency cap 120 s, quiet hours off in demo mode.
- Demo mode: all delays divided by a `timeScale` setting (default 60 → 1 hour becomes 1 minute) so journeys can be shown live.

## 13. Simulators (must feel real)
- **Voice**: after `voice.call`, schedule webhooks via `sim.deliver` with jitter (1–6 s): ringing → answered → completed (or no_answer/failed). Outcome distribution configurable (default interested 30 %, callback 20 %, not_interested 20 %, no_answer 25 %, voicemail 5 %). Generates a short realistic transcript (Indian English names/cities). Chaos knobs: duplicate rate 10 %, out-of-order rate 10 %, drop rate 0 %.
- **WhatsApp**: sent → delivered → read with jitter; reply probability 40 % with intents (interested / callback with time / not interested / STOP).
- Scenario runner can force outcomes per lead.
- Webhook payloads always include `event_id`, `provider_ref`, `type`, `occurred_at`.

## 14. Load test definition of done
- 1,000 leads ingested via `POST /api/leads/bulk` in batches (or concurrent single POSTs), 5 % duplicates, 3 % invalid.
- Report: total time, leads/s, latency p50/p95/p99, journeys started, calls placed, WhatsApp sent, duplicates prevented, rejected invalid, failed jobs, and invariants all green.
- Results saved in `load_test_runs`, shown on Load Test page, exportable to Markdown (`LOADTEST_RESULTS.md`).

## 15. Non-goals (keep scope tight for one day)
- No real Twilio/Meta integration (adapters exist with the same interface; simulator is the default).
- No multi-tenant auth; optional single admin password.
- `parallel` node is optional.

## 16. Coding rules for the AI agent
- TypeScript strict, small files, clear folders: `server/{db,queue,engine,actions,providers,simulator,arbiter,api,scenarios,loadtest}`, `src/{pages,components,ui,lib}`.
- Every automated action: DB change + timeline entry + audit log **in the same transaction**.
- Never use `eval`; conditions only via json-logic.
- All IDs uuid; all times `timestamptz` UTC; UI shows local time.
- Errors: never crash the server; log and mark step failed.
- Keep a `README.md` with setup, architecture diagrams, how to run demo scenarios and load test.
