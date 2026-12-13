import React, { useState } from 'react';
import { ArrowRight, BrainCircuit, GitMerge, Play, ShieldCheck, Webhook } from 'lucide-react';
import type { AuditOutcome, CallOutcome, OrchestratorStateSnapshot } from '../../shared/types';
import { api } from '../lib/api';

interface ConflictWebhookLabProps {
  state: OrchestratorStateSnapshot;
  onSelectLead: (leadId: string) => void;
  onRefresh: () => void;
}

function getAuditOutcomeChipClass(outcome: AuditOutcome): string {
  switch (outcome) {
    case 'CONFLICT_RESOLVED':
      return 'bg-indigo-500/15 text-indigo-700 dark:text-sky-300 border-indigo-500/25';
    case 'DLQ_MOVED':
    case 'QUARANTINED':
    case 'CANCELLED':
      return 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/25';
    case 'DEDUPLICATED':
    case 'REORDERED':
    case 'RETRY_SCHEDULED':
    case 'PAUSED':
      return 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/25';
    default:
      return 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/25';
  }
}

export const ConflictWebhookLab: React.FC<ConflictWebhookLabProps> = ({
  state,
  onSelectLead,
  onRefresh,
}) => {
  const [simResult, setSimResult] = useState<string | null>(null);
  const [oooSteps, setOooSteps] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);

  // Manual webhook tester state
  const [targetLeadId, setTargetLeadId] = useState<string>(state.leads[0]?.id || '');
  const [channel, setChannel] = useState<'VOICE_AI' | 'WHATSAPP' | 'CRM'>('WHATSAPP');
  const [eventType, setEventType] = useState('WA_INBOUND_MESSAGE');
  const [sequence, setSequence] = useState(5);
  const [idempKey, setIdempKey] = useState(`manual-${Date.now()}`);
  const [messageText, setMessageText] = useState(
    'Hey! Can you text me the pricing PDF on WhatsApp instead?'
  );
  const [callOutcome, setCallOutcome] = useState<CallOutcome>('INTERESTED');
  const [webhookStatus, setWebhookStatus] = useState<string | null>(null);

  // Gemini Outcome Analyzer state
  const [aiTranscript, setAiTranscript] = useState(
    'AI Agent: Hi Liam, following up on your enterprise automation inquiry. Customer: Actually hold on, I have to step into a board meeting right now.'
  );
  const [aiWhatsapp, setAiWhatsapp] = useState(
    'Sorry, had to mute—please send pricing tiers on WhatsApp and I will review after 3pm.'
  );
  const [aiLoading, setAiLoading] = useState(false);
  const [aiResult, setAiResult] = useState<{
    outcome: string;
    sentiment: string;
    recommendedAction: string;
    preemptVoiceCall: boolean;
    draftWhatsAppReply: string;
  } | null>(null);
  const [aiError, setAiError] = useState<string | null>(null);

  // Audit filter
  const [auditFilter, setAuditFilter] = useState<string>('ALL');

  const handleRunConflictSim = async () => {
    setBusy(true);
    setSimResult(null);
    try {
      const res = await api.simulateConflict();
      setSimResult(
        `Lead ${res.lead.name} (${res.lead.id}): AI Voice Call preempted cleanly via ${
          res.conflict?.policyApplied || 'PREEMPT_CALL_AND_PIVOT'
        } with duplicate WhatsApp suppressed.`
      );
      onRefresh();
    } finally {
      setBusy(false);
    }
  };

  const handleRunOOOSim = async () => {
    setBusy(true);
    setOooSteps(null);
    try {
      const res = await api.simulateOutOfOrder();
      setOooSteps(res.steps);
      onRefresh();
    } finally {
      setBusy(false);
    }
  };

  const handleDispatchWebhook = async (e: React.FormEvent) => {
    e.preventDefault();
    const leadId = targetLeadId || state.leads[0]?.id;
    if (!leadId) return;
    setBusy(true);
    setWebhookStatus(null);
    try {
      const res = await api.sendWebhook({
        leadId,
        channel,
        eventType,
        sequence,
        idempotencyKey: idempKey,
        messageText,
        callOutcome,
      });
      setWebhookStatus(
        `Webhook response: ${res.status}${
          res.conflict ? ` (Policy: ${res.conflict.policyApplied})` : ''
        }`
      );
      onRefresh();
    } catch (err) {
      setWebhookStatus(err instanceof Error ? err.message : 'Webhook failed');
    } finally {
      setBusy(false);
    }
  };

  const handleRunGeminiAnalyzer = async () => {
    setAiLoading(true);
    setAiError(null);
    setAiResult(null);
    try {
      const res = await api.analyzeOutcomeWithAI({
        transcript: aiTranscript,
        whatsappMessage: aiWhatsapp,
      });
      setAiResult(res);
    } catch (err) {
      setAiError(err instanceof Error ? err.message : 'AI analysis failed');
    } finally {
      setAiLoading(false);
    }
  };

  const filteredAudits = state.auditLogs.filter(
    (a) => auditFilter === 'ALL' || a.outcome === auditFilter
  );

  return (
    <div className="space-y-6">
      {/* Top Interactive Scenarios: Advanced Challenge & Out-of-Order Race */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="glass-card p-6 flex flex-col justify-between">
          <div>
            <div className="inline-flex items-center gap-2 px-2.5 py-1 rounded-full text-xs font-semibold bg-indigo-500/15 text-indigo-700 dark:text-sky-300 border border-indigo-500/20">
              <GitMerge className="w-3.5 h-3.5" />
              Advanced Challenge Simulator
            </div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-white mt-2.5">
              WhatsApp Reply During Active AI Voice Call
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-300 mt-1.5 leading-relaxed">
              Creates a live lead with an active{' '}
              <span className="font-mono px-1.5 py-0.5 rounded bg-white/50 dark:bg-white/10">
                VOICE_CALL
              </span>{' '}
              channel lock, then fires a concurrent inbound WhatsApp webhook mid-call. The
              Conflict Arbiter acquires the per-lead mutex, preempts the call, transfers the lock,
              and suppresses duplicate post-call WhatsApp messages.
            </p>
          </div>

          <div className="mt-5 space-y-3">
            <button
              type="button"
              disabled={busy}
              onClick={handleRunConflictSim}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-gradient-to-r from-indigo-600 via-violet-600 to-sky-600 hover:from-indigo-500 hover:via-violet-500 hover:to-sky-500 disabled:opacity-50 rounded-full shadow-md shadow-indigo-500/20 transition-all"
            >
              <Play className="w-3.5 h-3.5" />
              Simulate Mid-Call WhatsApp Conflict
            </button>
            {simResult && (
              <div className="p-3 text-xs text-emerald-700 dark:text-emerald-200 bg-emerald-500/15 border border-emerald-500/25 rounded-xl">
                {simResult}
              </div>
            )}
          </div>
        </div>

        <div className="glass-card p-6 flex flex-col justify-between">
          <div>
            <div className="inline-flex items-center gap-2 px-2.5 py-1 rounded-full text-xs font-semibold bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/20">
              <ShieldCheck className="w-3.5 h-3.5" />
              Idempotency &amp; Sequence Guard Simulator
            </div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-white mt-2.5">
              Out-of-Order Webhooks &amp; Duplicate Replay
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-300 mt-1.5 leading-relaxed">
              Sends{' '}
              <span className="font-mono px-1.5 py-0.5 rounded bg-white/50 dark:bg-white/10">
                CALL_COMPLETED (seq 4)
              </span>{' '}
              before{' '}
              <span className="font-mono px-1.5 py-0.5 rounded bg-white/50 dark:bg-white/10">
                CALL_RINGING (seq 2)
              </span>
              , then replays the duplicate{' '}
              <span className="font-mono px-1.5 py-0.5 rounded bg-white/50 dark:bg-white/10">
                CALL_COMPLETED
              </span>{' '}
              payload. Verifies state never regresses and duplicate actions are suppressed.
            </p>
          </div>

          <div className="mt-5 space-y-3">
            <button
              type="button"
              disabled={busy}
              onClick={handleRunOOOSim}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-slate-900 dark:bg-white/20 hover:bg-slate-800 dark:hover:bg-white/30 border border-white/20 disabled:opacity-50 rounded-full transition-all shadow-sm"
            >
              <Play className="w-3.5 h-3.5" />
              Simulate Out-of-Order + Duplicate Race
            </button>
            {oooSteps && (
              <div className="p-3 text-xs font-mono text-slate-800 dark:text-slate-200 glass-subcard space-y-1">
                {oooSteps.map((s, i) => (
                  <div key={i}>{s}</div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Custom Webhook Injector + Server-Side Gemini Outcome Analyzer */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <form onSubmit={handleDispatchWebhook} className="lg:col-span-6 glass-card p-6 space-y-4">
          <div className="flex items-center gap-2">
            <Webhook className="w-4 h-4 text-indigo-600 dark:text-sky-300" />
            <h3 className="text-base font-semibold text-slate-900 dark:text-white">
              Manual Webhook Gateway Tester
            </h3>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Target Lead
              </label>
              <select
                value={targetLeadId || state.leads[0]?.id || ''}
                onChange={(e) => setTargetLeadId(e.target.value)}
                className="w-full px-2.5 py-2 text-xs glass-select"
              >
                {state.leads.slice(0, 30).map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name} ({l.stage})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Channel
              </label>
              <select
                value={channel}
                onChange={(e) => {
                  const ch = e.target.value as 'VOICE_AI' | 'WHATSAPP' | 'CRM';
                  setChannel(ch);
                  setEventType(ch === 'VOICE_AI' ? 'CALL_COMPLETED' : 'WA_INBOUND_MESSAGE');
                }}
                className="w-full px-2.5 py-2 text-xs glass-select"
              >
                <option value="WHATSAPP">WHATSAPP</option>
                <option value="VOICE_AI">VOICE_AI</option>
                <option value="CRM">CRM</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Event Type
              </label>
              <input
                type="text"
                value={eventType}
                onChange={(e) => setEventType(e.target.value)}
                className="w-full px-2.5 py-2 text-xs font-mono glass-input"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Sequence #
              </label>
              <input
                type="number"
                min={1}
                value={sequence}
                onChange={(e) => setSequence(Number(e.target.value))}
                className="w-full px-2.5 py-2 text-xs font-mono tabular-nums glass-input"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Idempotency Key
              </label>
              <input
                type="text"
                value={idempKey}
                onChange={(e) => setIdempKey(e.target.value)}
                className="w-full px-2.5 py-2 text-xs font-mono glass-input"
              />
            </div>
          </div>

          {channel === 'VOICE_AI' ? (
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Call Outcome
              </label>
              <select
                value={callOutcome}
                onChange={(e) => setCallOutcome(e.target.value as CallOutcome)}
                className="w-full px-2.5 py-2 text-xs glass-select"
              >
                <option value="INTERESTED">INTERESTED</option>
                <option value="CALLBACK_REQUESTED">CALLBACK_REQUESTED</option>
                <option value="VOICEMAIL">VOICEMAIL</option>
                <option value="NO_ANSWER">NO_ANSWER</option>
                <option value="NOT_INTERESTED">NOT_INTERESTED</option>
              </select>
            </div>
          ) : (
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Inbound Message Text
              </label>
              <input
                type="text"
                value={messageText}
                onChange={(e) => setMessageText(e.target.value)}
                className="w-full px-3 py-2 text-xs glass-input"
              />
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
            <button
              type="button"
              onClick={() => setIdempKey(`manual-${Date.now()}`)}
              className="text-xs text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white underline"
            >
              Generate Fresh Key
            </button>
            <button
              type="submit"
              disabled={busy}
              className="px-4 py-2 text-xs font-semibold text-white bg-slate-900 dark:bg-white/20 hover:bg-slate-800 dark:hover:bg-white/30 border border-white/20 rounded-full transition-all"
            >
              Dispatch Webhook (Keep key to test dedup)
            </button>
          </div>

          {webhookStatus && (
            <div className="p-3 text-xs font-mono glass-subcard text-slate-800 dark:text-slate-200">
              {webhookStatus}
            </div>
          )}
        </form>

        {/* Server-side Gemini Call Transcript & Conflict Outcome Classifier */}
        <div className="lg:col-span-6 glass-card p-6 space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <BrainCircuit className="w-4 h-4 text-indigo-600 dark:text-sky-300" />
              <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                Call Outcome &amp; Conflict Classifier (Gemini 4 Hydrogen)
              </h3>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
              Voice Call Transcript
            </label>
            <textarea
              rows={2}
              value={aiTranscript}
              onChange={(e) => setAiTranscript(e.target.value)}
              className="w-full px-3 py-2 text-xs glass-input"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
              Concurrent WhatsApp Message (if any)
            </label>
            <input
              type="text"
              value={aiWhatsapp}
              onChange={(e) => setAiWhatsapp(e.target.value)}
              className="w-full px-3 py-2 text-xs glass-input"
            />
          </div>

          <button
            type="button"
            disabled={aiLoading}
            onClick={handleRunGeminiAnalyzer}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-gradient-to-r from-indigo-600 via-violet-600 to-sky-600 hover:from-indigo-500 hover:via-violet-500 hover:to-sky-500 disabled:opacity-50 rounded-full shadow-md shadow-indigo-500/20 transition-all"
          >
            <ArrowRight className="w-3.5 h-3.5" />
            {aiLoading ? 'Analyzing...' : 'Classify Outcome & Arbitration Action'}
          </button>

          {aiError && (
            <div className="p-3 text-xs text-rose-700 dark:text-rose-300 bg-rose-500/15 border border-rose-500/25 rounded-xl">
              {aiError}
            </div>
          )}

          {aiResult && (
            <div className="p-4 glass-subcard space-y-2 text-xs">
              <div className="flex flex-wrap gap-2 font-mono">
                <span className="px-2.5 py-0.5 rounded-full bg-indigo-500/15 text-indigo-700 dark:text-sky-300 border border-indigo-500/25">
                  Outcome: <strong>{aiResult.outcome}</strong>
                </span>
                <span className="px-2.5 py-0.5 rounded-full bg-violet-500/15 text-violet-700 dark:text-violet-300 border border-violet-500/25">
                  Sentiment: <strong>{aiResult.sentiment}</strong>
                </span>
                <span className="px-2.5 py-0.5 rounded-full bg-sky-500/15 text-sky-700 dark:text-sky-300 border border-sky-500/25">
                  Preempt Call: <strong>{aiResult.preemptVoiceCall ? 'YES' : 'NO'}</strong>
                </span>
              </div>
              <div className="text-slate-700 dark:text-slate-200">
                <strong>Recommended Action:</strong> {aiResult.recommendedAction}
              </div>
              <div className="text-slate-700 dark:text-slate-200">
                <strong>Unified WhatsApp Draft:</strong> &ldquo;{aiResult.draftWhatsAppReply}&rdquo;
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Conflict Arbitration History */}
      <div className="glass-card overflow-hidden">
        <div className="px-5 py-4 border-b border-white/30 dark:border-white/10 flex items-center justify-between">
          <h3 className="text-base font-semibold text-slate-900 dark:text-white">
            Arbitrated Channel Conflicts ({state.conflicts.length})
          </h3>
        </div>
        <div className="divide-y divide-slate-200/40 dark:divide-white/10">
          {state.conflicts.slice(0, 10).map((c) => (
            <div
              key={c.id}
              className="px-5 py-3.5 text-xs flex flex-wrap items-start justify-between gap-4 hover:bg-white/40 dark:hover:bg-white/[0.05] transition-colors"
            >
              <div className="space-y-1 max-w-3xl">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => onSelectLead(c.leadId)}
                    className="font-semibold text-slate-900 dark:text-white hover:text-indigo-600 dark:hover:text-sky-300 transition-colors"
                  >
                    {c.leadName}
                  </button>
                  <span className="text-slate-300 dark:text-slate-600">·</span>
                  <span className="font-mono text-indigo-600 dark:text-sky-300 font-medium">
                    {c.policyApplied}
                  </span>
                  <span className="text-slate-300 dark:text-slate-600">·</span>
                  <span className="font-mono text-slate-500 dark:text-slate-400">
                    {c.activeVoiceSessionId}
                  </span>
                </div>
                <div className="text-slate-700 dark:text-slate-200">
                  Inbound WA: &ldquo;{c.inboundMessage}&rdquo;
                </div>
                <div className="text-slate-500 dark:text-slate-400">
                  {c.actionsTaken.join(' · ')}
                </div>
              </div>
              <div className="text-right font-mono tabular-nums text-slate-500 dark:text-slate-400 shrink-0 space-y-1">
                <span className="inline-flex px-2.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25 font-semibold text-[11px]">
                  DUPLICATE PREVENTED
                </span>
                <div>{new Date(c.timestamp).toLocaleTimeString()}</div>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Immutable Audit Logs */}
      <div className="glass-card overflow-hidden">
        <div className="px-5 py-4 border-b border-white/30 dark:border-white/10 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-semibold text-slate-900 dark:text-white">
              Automated Action Audit Logs
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Complete accountability trail across rule evaluation, retries, conflicts, and dedup
            </p>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {[
              'ALL',
              'EXECUTED',
              'CONFLICT_RESOLVED',
              'DEDUPLICATED',
              'REORDERED',
              'DLQ_MOVED',
              'RECOVERED',
            ].map((f) => (
              <button
                key={f}
                type="button"
                onClick={() => setAuditFilter(f)}
                className={`px-3 py-1 text-xs font-medium rounded-full transition-all ${
                  auditFilter === f
                    ? 'bg-gradient-to-r from-indigo-600 to-violet-600 text-white shadow-xs'
                    : 'bg-white/50 dark:bg-white/10 text-slate-600 dark:text-slate-300 hover:bg-white/80 dark:hover:bg-white/20 border border-white/30 dark:border-white/10'
                }`}
              >
                {f}
              </button>
            ))}
          </div>
        </div>
        <div className="overflow-x-auto max-h-[420px]">
          <table className="w-full text-left border-collapse text-xs">
            <thead className="sticky top-0 bg-white/85 dark:bg-slate-900/85 backdrop-blur-md border-b border-white/30 dark:border-white/10 text-slate-500 dark:text-slate-400">
              <tr>
                <th className="py-2.5 px-4">Timestamp</th>
                <th className="py-2.5 px-4">Actor</th>
                <th className="py-2.5 px-4">Action</th>
                <th className="py-2.5 px-4">Outcome</th>
                <th className="py-2.5 px-4">Detail</th>
                <th className="py-2.5 px-4">Idempotency Key</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200/40 dark:divide-white/10">
              {filteredAudits.slice(0, 60).map((a) => (
                <tr
                  key={a.id}
                  className="hover:bg-white/40 dark:hover:bg-white/[0.05] transition-colors"
                >
                  <td className="py-2.5 px-4 font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                    {new Date(a.timestamp).toLocaleTimeString()}
                  </td>
                  <td className="py-2.5 px-4 font-mono text-slate-700 dark:text-slate-300 whitespace-nowrap">
                    {a.actor}
                  </td>
                  <td className="py-2.5 px-4 font-medium text-slate-900 dark:text-white whitespace-nowrap">
                    {a.action}
                  </td>
                  <td className="py-2.5 px-4 font-mono whitespace-nowrap">
                    <span
                      className={`inline-flex px-2.5 py-0.5 rounded-full border text-[10px] font-semibold ${getAuditOutcomeChipClass(
                        a.outcome
                      )}`}
                    >
                      {a.outcome}
                    </span>
                  </td>
                  <td
                    className="py-2.5 px-4 text-slate-600 dark:text-slate-300 max-w-md truncate"
                    title={a.detail}
                  >
                    {a.detail}
                  </td>
                  <td className="py-2.5 px-4 font-mono text-slate-400 dark:text-slate-500 max-w-[180px] truncate">
                    {a.idempotencyKey}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
