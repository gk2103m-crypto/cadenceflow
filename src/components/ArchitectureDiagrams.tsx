import React, { useState } from 'react';

type SequenceTab = 'standard' | 'conflict' | 'ooo_dlq';

export const ArchitectureDiagrams: React.FC = () => {
  const [seqTab, setSeqTab] = useState<SequenceTab>('conflict');

  return (
    <div className="space-y-6">
      {/* System Architecture Diagram */}
      <div className="glass-card p-6">
        <div className="pb-4 border-b border-white/30 dark:border-white/10">
          <h2 className="text-base font-semibold text-slate-900 dark:text-white">
            Event-Driven Customer Journey Orchestration Architecture
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Partitioned message queues, idempotency gateway, per-lead mutex, channel conflict
            arbiter, and durable workflow state persistence
          </p>
        </div>

        <div className="mt-5 overflow-x-auto rounded-xl bg-white/85 dark:bg-white/90 p-3 border border-white/40">
          <svg
            viewBox="0 0 1100 420"
            className="w-full min-w-[880px] h-auto"
            role="img"
            aria-label="System Architecture Diagram"
          >
            <defs>
              <marker id="archArrow" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
                <path d="M0,1 L7,4 L0,7 Z" fill="#4f46e5" />
              </marker>
            </defs>

            {/* Layer 1: Ingress Sources */}
            <rect x="20" y="30" width="180" height="75" rx="10" fill="#f8fafc" stroke="#cbd5e1" />
            <text x="110" y="58" textAnchor="middle" fontSize="12" fontWeight="600" fill="#0f172a">
              Website Lead Forms
            </text>
            <text x="110" y="78" textAnchor="middle" fontSize="10" fill="#64748b">
              1,000+ Concurrent Leads
            </text>

            <rect x="20" y="135" width="180" height="75" rx="10" fill="#f8fafc" stroke="#cbd5e1" />
            <text x="110" y="163" textAnchor="middle" fontSize="12" fontWeight="600" fill="#0f172a">
              Voice AI Webhooks
            </text>
            <text x="110" y="183" textAnchor="middle" fontSize="10" fill="#64748b">
              Call State + Transcripts
            </text>

            <rect x="20" y="240" width="180" height="75" rx="10" fill="#f8fafc" stroke="#cbd5e1" />
            <text x="110" y="268" textAnchor="middle" fontSize="12" fontWeight="600" fill="#0f172a">
              WhatsApp Business API
            </text>
            <text x="110" y="288" textAnchor="middle" fontSize="10" fill="#64748b">
              Inbound Replies &amp; Receipts
            </text>

            <rect x="20" y="335" width="180" height="60" rx="10" fill="#f8fafc" stroke="#cbd5e1" />
            <text x="110" y="362" textAnchor="middle" fontSize="12" fontWeight="600" fill="#0f172a">
              Inactivity Sweep
            </text>
            <text x="110" y="378" textAnchor="middle" fontSize="10" fill="#64748b">
              Dormant Lead Detector
            </text>

            {/* Arrows to Gateway */}
            <line x1="200" y1="67" x2="265" y2="165" stroke="#4f46e5" strokeWidth="1.5" markerEnd="url(#archArrow)" />
            <line x1="200" y1="172" x2="265" y2="185" stroke="#4f46e5" strokeWidth="1.5" markerEnd="url(#archArrow)" />
            <line x1="200" y1="277" x2="265" y2="215" stroke="#4f46e5" strokeWidth="1.5" markerEnd="url(#archArrow)" />
            <line x1="200" y1="365" x2="265" y2="245" stroke="#4f46e5" strokeWidth="1.5" markerEnd="url(#archArrow)" />

            {/* Layer 2: Idempotency & OOO Gateway */}
            <rect x="270" y="105" width="185" height="200" rx="10" fill="#ffffff" stroke="#4f46e5" strokeWidth="1.5" />
            <text x="362" y="135" textAnchor="middle" fontSize="12" fontWeight="600" fill="#4f46e5">
              Ingress &amp; Guard Gateway
            </text>
            <text x="362" y="165" textAnchor="middle" fontSize="10" fill="#334155">
              1. Schema Validation
            </text>
            <text x="362" y="190" textAnchor="middle" fontSize="10" fill="#334155">
              2. Idempotency Ledger
            </text>
            <text x="362" y="215" textAnchor="middle" fontSize="10" fill="#334155">
              3. Sequence Rank Check
            </text>
            <text x="362" y="240" textAnchor="middle" fontSize="10" fill="#334155">
              4. Out-of-Order Buffer
            </text>
            <text x="362" y="275" textAnchor="middle" fontSize="10" fontWeight="600" fill="#0f172a">
              hash(leadId) % 8
            </text>

            <line x1="455" y1="205" x2="515" y2="205" stroke="#4f46e5" strokeWidth="1.5" markerEnd="url(#archArrow)" />

            {/* Layer 3: Partitioned Message Queue */}
            <rect x="520" y="45" width="210" height="320" rx="10" fill="#f8fafc" stroke="#94a3b8" />
            <text x="625" y="72" textAnchor="middle" fontSize="12" fontWeight="600" fill="#0f172a">
              Partitioned Event Bus
            </text>
            {[
              { y: 90, label: 'lead.ingest (P0–P7)' },
              { y: 145, label: 'workflow.commands' },
              { y: 200, label: 'channel.webhooks' },
              { y: 255, label: 'timers.delayed' },
              { y: 310, label: 'dlq.failed (Replay)' },
            ].map((q) => (
              <g key={q.label}>
                <rect x="538" y={q.y} width="174" height="40" rx="8" fill="#ffffff" stroke="#cbd5e1" />
                <text x="625" y={q.y + 24} textAnchor="middle" fontSize="10.5" fontFamily="JetBrains Mono, monospace" fill="#1e293b">
                  {q.label}
                </text>
              </g>
            ))}

            <line x1="730" y1="165" x2="795" y2="130" stroke="#4f46e5" strokeWidth="1.5" markerEnd="url(#archArrow)" />
            <line x1="730" y1="220" x2="795" y2="220" stroke="#4f46e5" strokeWidth="1.5" markerEnd="url(#archArrow)" />
            <line x1="730" y1="275" x2="795" y2="305" stroke="#4f46e5" strokeWidth="1.5" markerEnd="url(#archArrow)" />

            {/* Layer 4: Orchestrator Core & Arbiter */}
            <rect x="800" y="35" width="270" height="145" rx="10" fill="#ffffff" stroke="#0f172a" strokeWidth="1.5" />
            <text x="935" y="62" textAnchor="middle" fontSize="12" fontWeight="600" fill="#0f172a">
              Workflow State Machine
            </text>
            <text x="935" y="86" textAnchor="middle" fontSize="10" fill="#475569">
              IF/ELSE · Branching · Delays · Retries
            </text>
            <text x="935" y="108" textAnchor="middle" fontSize="10" fill="#475569">
              Pause / Resume / Cancel / Recovery
            </text>
            <text x="935" y="130" textAnchor="middle" fontSize="10" fill="#475569">
              Priority Lead Assignment Rules
            </text>
            <text x="935" y="154" textAnchor="middle" fontSize="10" fontWeight="600" fill="#16a34a">
              Checkpoints Persisted to Disk
            </text>

            <rect x="800" y="195" width="270" height="95" rx="10" fill="#eef2ff" stroke="#4f46e5" />
            <text x="935" y="222" textAnchor="middle" fontSize="12" fontWeight="600" fill="#4f46e5">
              Channel Conflict Arbiter
            </text>
            <text x="935" y="244" textAnchor="middle" fontSize="10" fill="#312e81">
              Per-Lead Mutex + Channel Lock
            </text>
            <text x="935" y="264" textAnchor="middle" fontSize="10" fill="#312e81">
              Preempts Call / Suppresses Duplicate WA
            </text>

            <rect x="800" y="305" width="270" height="80" rx="10" fill="#f8fafc" stroke="#cbd5e1" />
            <text x="935" y="333" textAnchor="middle" fontSize="12" fontWeight="600" fill="#0f172a">
              Timeline, CRM &amp; Audit Store
            </text>
            <text x="935" y="355" textAnchor="middle" fontSize="10" fill="#475569">
              SSE Stream · Customer 360° · Immutable Audit
            </text>
          </svg>
        </div>
      </div>

      {/* Sequence Diagrams Section */}
      <div className="glass-card p-6">
        <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-white/30 dark:border-white/10">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              Interactive Execution Sequence Diagrams
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Step-by-step protocol sequences for lifecycle orchestration, conflict arbitration, and
              fault recovery
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-900/5 dark:bg-white/10 rounded-full border border-white/30 dark:border-white/10">
            {(
              [
                ['conflict', '1. Mid-Call WhatsApp Conflict'],
                ['standard', '2. End-to-End Lead Lifecycle'],
                ['ooo_dlq', '3. Out-of-Order & DLQ Recovery'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setSeqTab(key)}
                className={`px-3.5 py-1.5 text-xs font-medium rounded-full transition-all whitespace-nowrap shrink-0 ${
                  seqTab === key
                    ? 'bg-white dark:bg-white/20 text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="mt-5 overflow-x-auto rounded-xl bg-white/85 dark:bg-white/90 p-3 border border-white/40">
          {seqTab === 'conflict' && (
            <SequenceDiagramSvg
              actors={['Customer', 'Webhook Gateway', 'Per-Lead Mutex', 'Conflict Arbiter', 'Voice AI', 'WhatsApp / CRM']}
              steps={[
                { from: 3, to: 4, label: 'Acquire VOICE_CALL lock & start call_8f1a', color: '#4f46e5' },
                { from: 0, to: 1, label: 'Sends WhatsApp reply ("In a meeting, text me")', color: '#0f172a' },
                { from: 1, to: 2, label: 'Check idempotencyKey + acquire lead mutex', color: '#475569' },
                { from: 2, to: 3, label: 'Detect activeChannelLock == VOICE_CALL', color: '#d97706' },
                { from: 3, to: 4, label: 'TERMINATE_GRACEFULLY (PREEMPTED_BY_WHATSAPP)', color: '#dc2626' },
                { from: 3, to: 5, label: 'Set suppressPostCallWhatsApp = true (zero duplicate)', color: '#16a34a' },
                { from: 3, to: 5, label: 'Send single contextual WhatsApp + update CRM stage', color: '#4f46e5' },
              ]}
            />
          )}

          {seqTab === 'standard' && (
            <SequenceDiagramSvg
              actors={['Web Form', 'Ingest Queue', 'Rule Engine', 'Voice AI', 'Branch Engine', 'CRM & Rep']}
              steps={[
                { from: 0, to: 1, label: 'POST /api/leads (idempotencyKey)', color: '#0f172a' },
                { from: 1, to: 2, label: 'Validate email/E.164 phone -> evaluate priority rules', color: '#475569' },
                { from: 2, to: 3, label: 'Assign Rep + trigger AI Voice Call', color: '#4f46e5' },
                { from: 3, to: 4, label: 'CALL_COMPLETED (outcome + sentiment transcript)', color: '#4f46e5' },
                { from: 4, to: 5, label: 'IF INTERESTED -> Promote ROUTED_TO_REP & notify AE', color: '#16a34a' },
                { from: 4, to: 2, label: 'ELSE IF CALLBACK -> Schedule Reminder + 24h Delay', color: '#d97706' },
              ]}
            />
          )}

          {seqTab === 'ooo_dlq' && (
            <SequenceDiagramSvg
              actors={['Carrier Webhook', 'Sequence Guard', 'Idempotency Store', 'Workflow Engine', 'DLQ', 'Admin Console']}
              steps={[
                { from: 0, to: 1, label: 'CALL_COMPLETED (seq 4) arrives early', color: '#4f46e5' },
                { from: 1, to: 3, label: 'Commit seq 4 & advance workflow safely', color: '#16a34a' },
                { from: 0, to: 1, label: 'Delayed CALL_RINGING (seq 2) arrives late', color: '#d97706' },
                { from: 1, to: 3, label: 'seq 2 < lastSeq(4) -> Log OOO without state regression', color: '#d97706' },
                { from: 0, to: 2, label: 'Duplicate CALL_COMPLETED (seq 4) retried by carrier', color: '#475569' },
                { from: 2, to: 0, label: 'Key seen -> 200 OK DEDUPLICATED (no double action)', color: '#16a34a' },
                { from: 3, to: 4, label: 'If downstream 503 x3 -> Persist checkpoint to DLQ', color: '#dc2626' },
                { from: 5, to: 3, label: 'Operator clicks Recover DLQ -> Replay from checkpoint', color: '#4f46e5' },
              ]}
            />
          )}
        </div>
      </div>
    </div>
  );
};

interface SequenceDiagramSvgProps {
  actors: string[];
  steps: Array<{ from: number; to: number; label: string; color: string }>;
}

const SequenceDiagramSvg: React.FC<SequenceDiagramSvgProps> = ({ actors, steps }) => {
  const width = 1040;
  const colWidth = width / actors.length;
  const startY = 70;
  const rowHeight = 52;
  const height = startY + steps.length * rowHeight + 40;

  return (
    <svg viewBox={`0 0 ${width} ${height}`} className="w-full min-w-[820px] h-auto">
      <defs>
        <marker id="seqArrow" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
          <path d="M0,1 L7,4 L0,7 Z" fill="#334155" />
        </marker>
      </defs>

      {actors.map((actor, i) => {
        const x = colWidth * i + colWidth / 2;
        return (
          <g key={actor}>
            <rect
              x={x - 72}
              y={14}
              width="144"
              height="34"
              rx="8"
              fill="#f8fafc"
              stroke="#cbd5e1"
            />
            <text
              x={x}
              y={35}
              textAnchor="middle"
              fontSize="11"
              fontWeight="600"
              fill="#0f172a"
            >
              {actor}
            </text>
            <line
              x1={x}
              y1={48}
              x2={x}
              y2={height - 16}
              stroke="#e2e8f0"
              strokeDasharray="4 4"
            />
          </g>
        );
      })}

      {steps.map((step, idx) => {
        const y = startY + idx * rowHeight + 24;
        const x1 = colWidth * step.from + colWidth / 2;
        const x2 = colWidth * step.to + colWidth / 2;
        const midX = (x1 + x2) / 2;

        return (
          <g key={idx}>
            <line
              x1={x1}
              y1={y}
              x2={x2}
              y2={y}
              stroke={step.color}
              strokeWidth="1.75"
              markerEnd="url(#seqArrow)"
            />
            <rect
              x={midX - 180}
              y={y - 20}
              width="360"
              height="16"
              rx="4"
              fill="#ffffff"
              fillOpacity="0.92"
            />
            <text
              x={midX}
              y={y - 8}
              textAnchor="middle"
              fontSize="10.5"
              fontFamily="JetBrains Mono, monospace"
              fill={step.color}
            >
              {idx + 1}. {step.label}
            </text>
          </g>
        );
      })}
    </svg>
  );
};
