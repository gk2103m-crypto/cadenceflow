import React, { useEffect, useState } from 'react';
import {
  Briefcase,
  Clock,
  Cpu,
  MessageSquare,
  PhoneCall,
  Search,
  Send,
  ShieldAlert,
  Sparkles,
} from 'lucide-react';
import type {
  AuditLogEntry,
  CallOutcome,
  ConflictResolutionRecord,
  CustomerTimelineEvent,
  Lead,
  LeadStage,
  OrchestratorStateSnapshot,
  TimelineChannel,
  WorkflowExecution,
} from '../../shared/types';
import { api } from '../lib/api';

interface CustomerJourneysProps {
  state: OrchestratorStateSnapshot;
  selectedLeadId: string | null;
  onSelectLead: (leadId: string) => void;
  onRefresh: () => void;
}

function getStageChipClass(stage: LeadStage): string {
  switch (stage) {
    case 'ROUTED_TO_REP':
    case 'QUALIFIED':
      return 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/25';
    case 'AI_CALLING':
    case 'ENGAGED_WHATSAPP':
      return 'bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border-indigo-500/25';
    case 'CALLBACK_SCHEDULED':
    case 'DORMANT':
    case 'REACTIVATING':
      return 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/25';
    case 'QUARANTINED':
    case 'DISQUALIFIED':
      return 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/25';
    default:
      return 'bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/25';
  }
}

function getChannelBadge(channel: TimelineChannel): {
  icon: React.ComponentType<{ className?: string }>;
  className: string;
} {
  switch (channel) {
    case 'VOICE_AI':
      return {
        icon: PhoneCall,
        className:
          'bg-indigo-500/15 text-indigo-600 dark:text-indigo-300 border-indigo-400/30',
      };
    case 'WHATSAPP':
      return {
        icon: MessageSquare,
        className:
          'bg-emerald-500/15 text-emerald-600 dark:text-emerald-300 border-emerald-400/30',
      };
    case 'CRM':
      return {
        icon: Briefcase,
        className: 'bg-sky-500/15 text-sky-600 dark:text-sky-300 border-sky-400/30',
      };
    case 'SCHEDULER':
      return {
        icon: Clock,
        className: 'bg-amber-500/15 text-amber-600 dark:text-amber-300 border-amber-400/30',
      };
    case 'ARBITER':
      return {
        icon: ShieldAlert,
        className: 'bg-violet-500/15 text-violet-600 dark:text-violet-300 border-violet-400/30',
      };
    default:
      return {
        icon: Cpu,
        className: 'bg-slate-500/15 text-slate-600 dark:text-slate-300 border-slate-400/30',
      };
  }
}

export const CustomerJourneys: React.FC<CustomerJourneysProps> = ({
  state,
  selectedLeadId,
  onSelectLead,
  onRefresh,
}) => {
  const [search, setSearch] = useState('');
  const [stageFilter, setStageFilter] = useState<string>('ALL');
  const [detail, setDetail] = useState<{
    lead: Lead;
    executions: WorkflowExecution[];
    timeline: CustomerTimelineEvent[];
    auditLogs: AuditLogEntry[];
    conflicts: ConflictResolutionRecord[];
  } | null>(null);
  const [waDraft, setWaDraft] = useState('');
  const [busyAction, setBusyAction] = useState(false);

  const activeLeadId = selectedLeadId || state.leads[0]?.id || null;

  useEffect(() => {
    if (!activeLeadId) {
      setDetail(null);
      return;
    }
    let cancelled = false;
    api
      .getLeadDetail(activeLeadId)
      .then((res) => {
        if (!cancelled) setDetail(res);
      })
      .catch(() => {
        if (!cancelled) setDetail(null);
      });
    return () => {
      cancelled = true;
    };
  }, [activeLeadId, state]);

  const filteredLeads = state.leads.filter((lead) => {
    const matchesStage = stageFilter === 'ALL' || lead.stage === stageFilter;
    const q = search.trim().toLowerCase();
    const matchesSearch =
      !q ||
      lead.name.toLowerCase().includes(q) ||
      lead.company.toLowerCase().includes(q) ||
      lead.email.toLowerCase().includes(q);
    return matchesStage && matchesSearch;
  });

  const handleSendWhatsAppWebhook = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detail || !waDraft.trim()) return;
    setBusyAction(true);
    try {
      await api.sendWebhook({
        leadId: detail.lead.id,
        channel: 'WHATSAPP',
        eventType: 'WA_INBOUND_MESSAGE',
        sequence: 5,
        idempotencyKey: `ui-wa:${detail.lead.id}:${Date.now()}`,
        messageText: waDraft.trim(),
      });
      setWaDraft('');
      onRefresh();
    } finally {
      setBusyAction(false);
    }
  };

  const handleCompleteCall = async (outcome: CallOutcome) => {
    if (!detail) return;
    setBusyAction(true);
    try {
      await api.sendWebhook({
        leadId: detail.lead.id,
        channel: 'VOICE_AI',
        eventType: 'CALL_COMPLETED',
        sequence: 4,
        idempotencyKey: `ui-call:${detail.lead.id}:${Date.now()}`,
        callOutcome: outcome,
        transcript: `Manual simulation call outcome: ${outcome}`,
      });
      onRefresh();
    } finally {
      setBusyAction(false);
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      {/* Left Directory Table */}
      <div className="lg:col-span-5 glass-card overflow-hidden">
        <div className="p-4 border-b border-white/30 dark:border-white/10 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              Customer Directory
            </h2>
            <span className="text-xs font-mono tabular-nums px-2.5 py-0.5 rounded-full bg-white/50 dark:bg-white/10 text-slate-600 dark:text-slate-300 border border-white/30 dark:border-white/15">
              {filteredLeads.length} shown
            </span>
          </div>

          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search lead, company, or email..."
              className="w-full pl-9 pr-3 py-2 text-xs glass-input"
            />
          </div>

          <div className="flex flex-wrap gap-1.5">
            {(
              [
                ['ALL', 'All'],
                ['ROUTED_TO_REP', 'Routed'],
                ['AI_CALLING', 'Voice Active'],
                ['ENGAGED_WHATSAPP', 'WhatsApp'],
                ['CALLBACK_SCHEDULED', 'Callback'],
                ['DORMANT', 'Dormant'],
                ['QUARANTINED', 'Quarantined'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setStageFilter(key)}
                className={`px-2.5 py-1 text-xs font-medium rounded-full transition-all ${
                  stageFilter === key
                    ? 'bg-gradient-to-r from-indigo-600 to-violet-600 text-white shadow-xs'
                    : 'bg-white/50 dark:bg-white/10 text-slate-600 dark:text-slate-300 hover:bg-white/80 dark:hover:bg-white/20 border border-white/30 dark:border-white/10'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="divide-y divide-slate-200/40 dark:divide-white/10 max-h-[680px] overflow-y-auto">
          {filteredLeads.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500 dark:text-slate-400">
              No customer leads match the current search or stage filter.
            </div>
          ) : (
            filteredLeads.map((lead) => {
              const isSelected = detail?.lead.id === lead.id;
              return (
                <button
                  key={lead.id}
                  type="button"
                  onClick={() => onSelectLead(lead.id)}
                  className={`w-full text-left px-4 py-3.5 transition-all flex items-center justify-between gap-3 ${
                    isSelected
                      ? 'bg-indigo-500/15 dark:bg-indigo-400/20 border-l-2 border-l-indigo-500'
                      : 'hover:bg-white/40 dark:hover:bg-white/[0.06]'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                      {lead.name}
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5">
                      {lead.company} · {lead.region} · Score{' '}
                      <span className="font-mono tabular-nums font-medium text-slate-700 dark:text-slate-200">
                        {lead.score}
                      </span>
                    </div>
                  </div>
                  <div className="text-right shrink-0 space-y-1">
                    <div
                      className={`inline-flex px-2 py-0.5 rounded-full border text-[10px] font-semibold ${getStageChipClass(
                        lead.stage
                      )}`}
                    >
                      {lead.stage}
                    </div>
                    <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                      {lead.activeChannelLock !== 'NONE'
                        ? `Lock: ${lead.activeChannelLock}`
                        : lead.assignedRepName || 'Unassigned'}
                    </div>
                  </div>
                </button>
              );
            })
          )}
        </div>
      </div>

      {/* Right Customer 360 Timeline & Controls */}
      <div className="lg:col-span-7 space-y-6">
        {!detail ? (
          <div className="glass-card p-12 text-center text-sm text-slate-500 dark:text-slate-400">
            Select a customer from the directory to inspect their end-to-end journey timeline.
          </div>
        ) : (
          <>
            {/* Customer Summary Card */}
            <div className="glass-card p-6">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <h2 className="text-lg font-bold text-slate-900 dark:text-white">
                    {detail.lead.name}
                  </h2>
                  <div className="text-xs text-slate-600 dark:text-slate-300 mt-1">
                    {detail.lead.company} · {detail.lead.email} ·{' '}
                    <span className="font-mono">{detail.lead.phone}</span>
                  </div>
                </div>
                <div className="text-right space-y-1">
                  <span
                    className={`inline-flex px-3 py-1 rounded-full border text-xs font-semibold ${getStageChipClass(
                      detail.lead.stage
                    )}`}
                  >
                    {detail.lead.stage}
                  </span>
                  <div className="text-xs text-slate-500 dark:text-slate-400">
                    Owner: {detail.lead.assignedRepName || 'Pending Rule Match'}
                  </div>
                </div>
              </div>

              <div className="mt-5 pt-4 border-t border-white/30 dark:border-white/10 grid grid-cols-2 sm:grid-cols-5 gap-4 text-xs">
                <div className="glass-subcard p-3">
                  <div className="text-slate-500 dark:text-slate-400">Lead Score</div>
                  <div className="font-mono tabular-nums font-semibold text-slate-900 dark:text-white mt-1">
                    {detail.lead.score} / 100
                  </div>
                </div>
                <div className="glass-subcard p-3">
                  <div className="text-slate-500 dark:text-slate-400">Pipeline Value</div>
                  <div className="font-mono tabular-nums font-semibold text-slate-900 dark:text-white mt-1">
                    ${detail.lead.estimatedValue.toLocaleString()}
                  </div>
                </div>
                <div className="glass-subcard p-3">
                  <div className="text-slate-500 dark:text-slate-400">Channel Lock</div>
                  <div className="font-mono font-semibold text-slate-900 dark:text-white mt-1">
                    {detail.lead.activeChannelLock}
                  </div>
                </div>
                <div className="glass-subcard p-3">
                  <div className="text-slate-500 dark:text-slate-400">Last Voice Outcome</div>
                  <div className="font-mono font-semibold text-slate-900 dark:text-white mt-1 truncate">
                    {detail.lead.lastCallOutcome || 'Pending'}
                  </div>
                </div>
                <div className="glass-subcard p-3">
                  <div className="text-slate-500 dark:text-slate-400">Next Timer</div>
                  {(() => {
                    const candidates: Array<{ at: string; ms: number; label: string }> = [];
                    for (const ex of detail.executions) {
                      if (ex.status === 'CANCELLED' || ex.status === 'FAILED_DLQ') continue;
                      if (ex.status === 'WAITING_DELAY' && ex.delayUntil) {
                        const ms = new Date(ex.delayUntil).getTime();
                        if (Number.isFinite(ms)) {
                          candidates.push({ at: ex.delayUntil, ms, label: 'Delay' });
                        }
                      }
                      const remAt =
                        typeof ex.variables?.nextReminderAt === 'string'
                          ? ex.variables.nextReminderAt
                          : null;
                      if (remAt) {
                        const ms = new Date(remAt).getTime();
                        if (Number.isFinite(ms)) {
                          candidates.push({ at: remAt, ms, label: 'Reminder' });
                        }
                      }
                    }
                    candidates.sort((a, b) => a.ms - b.ms);
                    const nextTimer = candidates[0] || null;
                    return nextTimer ? (
                      <div className="font-mono tabular-nums font-semibold text-amber-700 dark:text-amber-300 mt-1 text-[11px]">
                        {new Date(nextTimer.at).toLocaleTimeString()} ({nextTimer.label})
                      </div>
                    ) : (
                      <div className="font-mono font-semibold text-slate-400 mt-1">
                        None
                      </div>
                    );
                  })()}
                </div>
              </div>

              {/* Interactive Channel Actions on Selected Lead */}
              <div className="mt-5 pt-4 border-t border-white/30 dark:border-white/10 space-y-3">
                <form onSubmit={handleSendWhatsAppWebhook} className="flex flex-wrap sm:flex-nowrap gap-2">
                  <div className="relative flex-1 min-w-[200px]">
                    <MessageSquare className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
                    <input
                      type="text"
                      value={waDraft}
                      onChange={(e) => setWaDraft(e.target.value)}
                      placeholder="Simulate inbound WhatsApp reply from this customer..."
                      className="w-full pl-9 pr-3 py-2 text-xs glass-input"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={busyAction || !waDraft.trim()}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-gradient-to-r from-indigo-600 to-sky-600 hover:from-indigo-500 hover:to-sky-500 disabled:opacity-50 rounded-full transition-all shadow-sm whitespace-nowrap shrink-0"
                  >
                    <Send className="w-3.5 h-3.5" />
                    Send WhatsApp Webhook
                  </button>
                </form>

                {detail.lead.activeChannelLock === 'VOICE_CALL' && (
                  <div className="flex flex-wrap items-center gap-2 p-3.5 bg-indigo-500/10 border border-indigo-400/30 rounded-xl">
                    <PhoneCall className="w-4 h-4 text-indigo-600 dark:text-sky-300 shrink-0" />
                    <span className="text-xs font-medium text-indigo-900 dark:text-indigo-200">
                      AI Voice Call active ({detail.lead.activeCallSessionId}) — complete call with outcome:
                    </span>
                    <div className="flex flex-wrap gap-1.5 ml-auto">
                      {(
                        [
                          'INTERESTED',
                          'CALLBACK_REQUESTED',
                          'VOICEMAIL',
                          'NOT_INTERESTED',
                        ] as CallOutcome[]
                      ).map((out) => (
                        <button
                          key={out}
                          type="button"
                          disabled={busyAction}
                          onClick={() => handleCompleteCall(out)}
                          className="px-2.5 py-1 text-xs font-medium bg-white/80 dark:bg-white/15 border border-indigo-300/40 dark:border-white/20 text-indigo-800 dark:text-white hover:bg-white dark:hover:bg-white/25 rounded-full transition-all"
                        >
                          {out}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Conflict Arbiter Decisions if present */}
            {detail.conflicts.length > 0 && (
              <div className="glass-card p-5">
                <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-white">
                  <ShieldAlert className="w-4 h-4 text-indigo-600 dark:text-sky-300" />
                  Channel Conflict Arbitration Decisions
                </div>
                <div className="mt-3 divide-y divide-slate-200/40 dark:divide-white/10">
                  {detail.conflicts.map((conf) => (
                    <div key={conf.id} className="py-3 first:pt-0 last:pb-0 text-xs space-y-1.5">
                      <div className="flex items-center justify-between text-slate-500 dark:text-slate-400">
                        <span className="font-mono font-semibold text-indigo-600 dark:text-sky-300">
                          {conf.policyApplied} · Intent: {conf.detectedIntent}
                        </span>
                        <span className="font-mono tabular-nums">
                          {new Date(conf.timestamp).toLocaleTimeString()}
                        </span>
                      </div>
                      <div className="text-slate-800 dark:text-slate-200">
                        Inbound WhatsApp during call{' '}
                        <span className="font-mono">{conf.activeVoiceSessionId}</span>: &ldquo;
                        {conf.inboundMessage}&rdquo;
                      </div>
                      <ul className="space-y-0.5 text-slate-600 dark:text-slate-300 list-disc list-inside">
                        {conf.actionsTaken.map((act, idx) => (
                          <li key={idx}>{act}</li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Complete Customer Interaction Timeline */}
            <div className="glass-card p-6">
              <div className="flex items-center justify-between pb-4 border-b border-white/30 dark:border-white/10">
                <div>
                  <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                    Complete Customer Interaction Timeline
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Immutable chronological log of voice calls, WhatsApp events, conflict resolutions, and CRM transitions
                  </p>
                </div>
                <span className="text-xs font-mono tabular-nums px-2.5 py-1 rounded-full bg-white/50 dark:bg-white/10 text-slate-600 dark:text-slate-300 border border-white/30 dark:border-white/15">
                  {detail.timeline.length} events
                </span>
              </div>

              <div className="mt-5 space-y-4">
                {detail.timeline.map((evt) => {
                  const badge = getChannelBadge(evt.channel);
                  const ChannelIcon = badge.icon;
                  const confidencePct =
                    evt.metadata && typeof evt.metadata.confidence === 'number'
                      ? Math.round(evt.metadata.confidence * 100)
                      : null;

                  return (
                    <div key={evt.id} className="flex gap-3.5 items-start group">
                      <div className="flex flex-col items-center shrink-0 pt-0.5">
                        <div
                          className={`w-9 h-9 rounded-xl border flex items-center justify-center shadow-xs ${badge.className}`}
                          title={evt.channel}
                        >
                          <ChannelIcon className="w-4 h-4" />
                        </div>
                        <span className="text-[10px] font-mono text-slate-500 dark:text-slate-400 mt-1">
                          {new Date(evt.timestamp).toLocaleTimeString([], {
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </span>
                      </div>

                      <div className="flex-1 glass-subcard p-3.5 group-hover:bg-white/70 dark:group-hover:bg-white/[0.09]">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-semibold text-slate-900 dark:text-white">
                              {evt.title}
                            </span>
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-mono font-medium bg-white/60 dark:bg-white/10 text-slate-600 dark:text-slate-300 border border-white/40 dark:border-white/15">
                              {evt.channel}
                            </span>
                          </div>
                          <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                            seq {evt.sequence}
                            {evt.outOfOrderResolved && (
                              <span className="ml-1.5 px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/25">
                                OOO Reconciled
                              </span>
                            )}
                          </span>
                        </div>

                        <p className="text-xs text-slate-600 dark:text-slate-300 mt-1.5 leading-relaxed">
                          {evt.summary}
                        </p>

                        {evt.metadata && typeof evt.metadata.label === 'string' && (
                          <div className="mt-2.5 flex flex-wrap items-center gap-2">
                            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-violet-500/15 text-violet-700 dark:text-violet-300 border border-violet-500/25">
                              <Sparkles className="w-3 h-3" />
                              AI: {evt.metadata.label}
                            </span>
                            {confidencePct !== null && (
                              <span
                                className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-mono font-semibold border ${
                                  confidencePct >= 80
                                    ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/25'
                                    : confidencePct >= 55
                                    ? 'bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/25'
                                    : 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/25'
                                }`}
                              >
                                {confidencePct}% confidence
                              </span>
                            )}
                            {typeof evt.metadata.source === 'string' && (
                              <span className="px-2 py-0.5 rounded-full text-[11px] font-mono bg-white/50 dark:bg-white/10 text-slate-600 dark:text-slate-300 border border-white/30 dark:border-white/10">
                                {evt.metadata.source}
                              </span>
                            )}
                            {typeof evt.metadata.reasoning === 'string' && (
                              <span className="text-[11px] text-slate-500 dark:text-slate-400 italic">
                                {evt.metadata.reasoning}
                              </span>
                            )}
                          </div>
                        )}

                        <div className="text-[11px] font-mono text-slate-400 dark:text-slate-500 mt-2">
                          idempotencyKey: {evt.idempotencyKey}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
};
