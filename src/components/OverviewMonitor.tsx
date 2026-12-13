import React, { useState } from 'react';
import {
  Activity,
  AlertTriangle,
  FastForward,
  GitMerge,
  Pause,
  PhoneCall,
  Play,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import type { OrchestratorStateSnapshot, QueueMessage, WorkflowExecution } from '../../shared/types';
import { api } from '../lib/api';

interface OverviewMonitorProps {
  state: OrchestratorStateSnapshot;
  onSelectLead: (leadId: string) => void;
  onRefresh: () => void;
  focusQueue?: boolean;
}

function getExecutionChipClass(status: WorkflowExecution['status']): string {
  switch (status) {
    case 'COMPLETED':
      return 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/25';
    case 'RUNNING':
    case 'WAITING_WEBHOOK':
      return 'bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border-indigo-500/25';
    case 'WAITING_DELAY':
    case 'PAUSED':
      return 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/25';
    case 'FAILED_DLQ':
    case 'CANCELLED':
      return 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/25';
    default:
      return 'bg-slate-500/15 text-slate-700 dark:text-slate-300 border-slate-500/25';
  }
}

function getQueueStatusChipClass(status: QueueMessage['status']): string {
  switch (status) {
    case 'QUEUED':
      return 'bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/25';
    case 'PROCESSING':
      return 'bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border-indigo-500/25';
    case 'ACKED':
      return 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/25';
    case 'DEAD_LETTER':
      return 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/25';
    case 'BUFFERED_OOO':
      return 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/25';
    default:
      return 'bg-slate-500/15 text-slate-700 dark:text-slate-300 border-slate-500/25';
  }
}

export const OverviewMonitor: React.FC<OverviewMonitorProps> = ({
  state,
  onSelectLead,
  onRefresh,
  focusQueue = false,
}) => {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [scanNotice, setScanNotice] = useState<string | null>(null);
  const [execFilter, setExecFilter] = useState<'ALL' | 'ACTIVE' | 'WAITING' | 'DLQ'>('ALL');

  const { metrics, executions, reps, recentQueueMessages } = state;

  const filteredExecutions = executions.filter((ex) => {
    if (execFilter === 'ACTIVE') return ex.status === 'RUNNING' || ex.status === 'WAITING_WEBHOOK';
    if (execFilter === 'WAITING') return ex.status === 'WAITING_DELAY' || ex.status === 'PAUSED';
    if (execFilter === 'DLQ') return ex.status === 'FAILED_DLQ';
    return true;
  });

  const maxPartition = Math.max(1, ...metrics.partitionCounts);

  const runAction = async (id: string, fn: () => Promise<unknown>) => {
    setBusyId(id);
    try {
      await fn();
      onRefresh();
    } finally {
      setBusyId(null);
    }
  };

  const handleScanInactive = async () => {
    setBusyId('scan');
    try {
      const res = await api.scanInactive(7);
      setScanNotice(
        `Scanned ${res.scanned} customers · Triggered reactivation workflow for ${res.triggered} dormant lead(s).`
      );
      onRefresh();
    } finally {
      setBusyId(null);
    }
  };

  const kpiCards = (
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
      <div className="glass-card p-5 hover:-translate-y-0.5">
        <div className="flex items-center justify-between">
          <span className="text-xs font-medium text-slate-600 dark:text-slate-300">
            Processed Queue Events
          </span>
          <span className="w-8 h-8 rounded-xl bg-sky-500/15 border border-sky-500/20 flex items-center justify-center text-sky-600 dark:text-sky-300">
            <Activity className="w-4 h-4" />
          </span>
        </div>
        <div className="mt-2 text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
          {metrics.totalProcessedEvents.toLocaleString()}
        </div>
        <div className="mt-1.5 text-xs text-slate-500 dark:text-slate-400">
          8 consistent-hash partitions · {state.leads.length} leads
        </div>
      </div>

      <div className="glass-card p-5 hover:-translate-y-0.5">
        <div className="flex items-center justify-between">
          <span className="text-xs font-medium text-slate-600 dark:text-slate-300">
            Active Channel Locks
          </span>
          <span className="w-8 h-8 rounded-xl bg-indigo-500/15 border border-indigo-500/20 flex items-center justify-center text-indigo-600 dark:text-indigo-300">
            <PhoneCall className="w-4 h-4" />
          </span>
        </div>
        <div className="mt-2 text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
          {metrics.activeVoiceCalls}
        </div>
        <div className="mt-1.5 text-xs text-slate-500 dark:text-slate-400">
          Live AI voice calls · {metrics.waitingDelays} durable timers
        </div>
      </div>

      <div className="glass-card p-5 hover:-translate-y-0.5">
        <div className="flex items-center justify-between">
          <span className="text-xs font-medium text-slate-600 dark:text-slate-300">
            Conflicts Arbitrated
          </span>
          <span className="w-8 h-8 rounded-xl bg-violet-500/15 border border-violet-500/20 flex items-center justify-center text-violet-600 dark:text-violet-300">
            <GitMerge className="w-4 h-4" />
          </span>
        </div>
        <div className="mt-2 text-2xl font-bold font-mono tabular-nums text-indigo-600 dark:text-sky-300">
          {metrics.conflictsResolvedCount}
        </div>
        <div className="mt-1.5 text-xs text-slate-500 dark:text-slate-400">
          WhatsApp vs Voice races resolved cleanly
        </div>
      </div>

      <div className="glass-card p-5 hover:-translate-y-0.5">
        <div className="flex items-center justify-between">
          <span className="text-xs font-medium text-slate-600 dark:text-slate-300">
            Idempotency &amp; OOO Guards
          </span>
          <span className="w-8 h-8 rounded-xl bg-emerald-500/15 border border-emerald-500/20 flex items-center justify-center text-emerald-600 dark:text-emerald-300">
            <ShieldCheck className="w-4 h-4" />
          </span>
        </div>
        <div className="mt-2 text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
          {metrics.deduplicatedCount + metrics.outOfOrderReconciledCount}
        </div>
        <div className="mt-1.5 text-xs text-slate-500 dark:text-slate-400">
          {metrics.deduplicatedCount} deduplicated · {metrics.outOfOrderReconciledCount} reordered
        </div>
      </div>
    </div>
  );

  const partitionAndReps = (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
      <div className="lg:col-span-7 glass-card p-5 sm:p-6 flex flex-col justify-between">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              Partitioned Event Queue Distribution
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Events hashed by customer ID across 8 serialized consumer lanes (P0–P7)
            </p>
          </div>
          <span
            className={`px-2.5 py-1 text-xs font-mono font-semibold rounded-full border shrink-0 ${
              metrics.dlqDepth > 0
                ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/25'
                : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/25'
            }`}
          >
            DLQ: {metrics.dlqDepth}
          </span>
        </div>

        <div className="mt-6 grid grid-cols-8 gap-3 items-end h-36 pt-4">
          {metrics.partitionCounts.map((count, idx) => {
            const pct = Math.max(10, Math.round((count / maxPartition) * 100));
            return (
              <div key={idx} className="flex flex-col items-center gap-1.5 h-full justify-end">
                <span className="text-xs font-mono tabular-nums text-slate-600 dark:text-slate-300">
                  {count}
                </span>
                <div className="w-full bg-slate-900/5 dark:bg-white/10 rounded-xl h-24 flex items-end overflow-hidden p-0.5 border border-white/30 dark:border-white/10">
                  <div
                    className="w-full rounded-lg bg-gradient-to-t from-indigo-600 via-violet-500 to-sky-400 transition-all duration-300"
                    style={{ height: `${pct}%` }}
                  />
                </div>
                <span className="text-xs font-mono text-slate-500 dark:text-slate-400">
                  P{idx}
                </span>
              </div>
            );
          })}
        </div>

        <div className="mt-5 pt-4 border-t border-white/30 dark:border-white/10 flex flex-wrap items-center justify-between gap-3">
          <div className="text-xs text-slate-600 dark:text-slate-300">
            Dormant customer sweep checks{' '}
            <span className="font-mono px-1.5 py-0.5 rounded bg-white/50 dark:bg-white/10">
              lastActivityAt
            </span>{' '}
            &gt; 7 days
          </div>
          <button
            type="button"
            onClick={handleScanInactive}
            disabled={busyId === 'scan'}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-800 dark:text-white bg-white/70 dark:bg-white/15 hover:bg-white dark:hover:bg-white/25 border border-white/50 dark:border-white/20 rounded-full transition-all whitespace-nowrap shrink-0 shadow-xs"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${busyId === 'scan' ? 'animate-spin' : ''}`} />
            Scan Inactive Leads &amp; Trigger Reactivation
          </button>
        </div>
        {scanNotice && (
          <div className="mt-3 text-xs text-emerald-700 dark:text-emerald-300 bg-emerald-500/15 border border-emerald-500/25 px-3.5 py-2.5 rounded-xl">
            {scanNotice}
          </div>
        )}
      </div>

      <div className="lg:col-span-5 glass-card p-5 sm:p-6">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              Sales Rep Routing Load
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Live CRM capacity for qualified lead handoffs
            </p>
          </div>
        </div>

        <div className="mt-4 divide-y divide-slate-200/50 dark:divide-white/10">
          {reps.map((rep) => {
            const util = Math.min(100, Math.round((rep.activeLoad / rep.maxCapacity) * 100));
            return (
              <div key={rep.id} className="py-3 flex items-center justify-between gap-4">
                <div className="min-w-0">
                  <div className="text-sm font-medium text-slate-900 dark:text-white truncate">
                    {rep.name}
                  </div>
                  <div className="text-xs text-slate-500 dark:text-slate-400 truncate">
                    {rep.role} · {rep.region} · {rep.specialty}
                  </div>
                </div>
                <div className="flex items-center gap-3 shrink-0">
                  <div className="w-20 h-2 bg-slate-900/10 dark:bg-white/10 rounded-full overflow-hidden">
                    <div
                      className={`h-full rounded-full transition-all duration-300 ${
                        util > 80
                          ? 'bg-gradient-to-r from-amber-500 to-rose-500'
                          : 'bg-gradient-to-r from-indigo-500 to-sky-400'
                      }`}
                      style={{ width: `${util}%` }}
                    />
                  </div>
                  <span className="text-xs font-mono tabular-nums text-slate-700 dark:text-slate-200 w-12 text-right">
                    {rep.activeLoad}/{rep.maxCapacity}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );

  const eventBusPanel = (
    <div className="glass-card overflow-hidden">
      <div className="px-5 py-4 border-b border-white/30 dark:border-white/10 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold text-slate-900 dark:text-white">
            Recent Event Bus Messages
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Latest partitioned queue frames across ingest, commands, webhooks, timers, and DLQ
          </p>
        </div>
        <span className="text-xs font-mono tabular-nums px-2.5 py-1 rounded-full bg-white/50 dark:bg-white/10 text-slate-600 dark:text-slate-300 border border-white/30 dark:border-white/15">
          Showing latest {Math.min(12, recentQueueMessages.length)} events
        </span>
      </div>
      <div className="divide-y divide-slate-200/40 dark:divide-white/10">
        {recentQueueMessages.slice(0, 12).map((msg) => (
          <div
            key={msg.messageId}
            className="px-5 py-3 flex flex-wrap items-center justify-between gap-3 text-xs hover:bg-white/40 dark:hover:bg-white/[0.06] transition-colors"
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <span className="px-2 py-0.5 rounded-lg bg-indigo-500/10 text-indigo-700 dark:text-sky-300 font-mono font-semibold shrink-0">
                P{msg.partition}
              </span>
              <span className="font-mono font-medium text-slate-800 dark:text-slate-200 shrink-0">
                {msg.topic}
              </span>
              <span className="text-slate-300 dark:text-slate-600" aria-hidden="true">
                ·
              </span>
              <span className="font-semibold text-slate-900 dark:text-white shrink-0">
                {msg.eventType}
              </span>
              <span className="text-slate-300 dark:text-slate-600" aria-hidden="true">
                ·
              </span>
              <span className="text-slate-600 dark:text-slate-300 truncate">{msg.summary}</span>
            </div>
            <div className="flex items-center gap-3 shrink-0 font-mono tabular-nums">
              <span
                className={`px-2.5 py-0.5 rounded-full border text-[11px] font-semibold ${getQueueStatusChipClass(
                  msg.status
                )}`}
              >
                {msg.status}
              </span>
              <span className="text-slate-500 dark:text-slate-400">
                {new Date(msg.enqueuedAt).toLocaleTimeString()}
              </span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );

  const executionsPanel = (
    <div className="glass-card overflow-hidden">
      <div className="px-5 py-4 border-b border-white/30 dark:border-white/10 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold text-slate-900 dark:text-white">
            Workflow Executions &amp; State Persistence Monitor
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Inspect checkpoints, pause/resume/cancel live journeys, or replay DLQ failures
          </p>
        </div>

        <div className="flex items-center gap-1 p-1 bg-slate-900/5 dark:bg-white/10 rounded-full border border-white/30 dark:border-white/10">
          {(
            [
              ['ALL', 'All'],
              ['ACTIVE', 'Active'],
              ['WAITING', 'Waiting / Paused'],
              ['DLQ', `DLQ (${metrics.dlqDepth})`],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setExecFilter(key)}
              className={`px-3.5 py-1.5 text-xs font-medium rounded-full transition-all whitespace-nowrap shrink-0 ${
                execFilter === key
                  ? 'bg-white dark:bg-white/20 text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-white/30 dark:border-white/10 bg-white/40 dark:bg-white/[0.04] text-xs font-medium text-slate-500 dark:text-slate-400">
              <th className="py-3 px-4">Execution / Lead</th>
              <th className="py-3 px-4">Workflow</th>
              <th className="py-3 px-4">Current Node</th>
              <th className="py-3 px-4">State</th>
              <th className="py-3 px-4 text-right">Retries</th>
              <th className="py-3 px-4 text-right">Lifecycle Controls</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200/40 dark:divide-white/10 text-sm">
            {filteredExecutions.length === 0 ? (
              <tr>
                <td
                  colSpan={6}
                  className="py-10 text-center text-xs text-slate-500 dark:text-slate-400"
                >
                  No executions match the selected filter.
                </td>
              </tr>
            ) : (
              filteredExecutions.slice(0, 20).map((ex) => {
                const isBusy = busyId === ex.executionId;
                return (
                  <tr
                    key={ex.executionId}
                    className="hover:bg-white/40 dark:hover:bg-white/[0.05] transition-colors"
                  >
                    <td className="py-3 px-4">
                      <button
                        type="button"
                        onClick={() => onSelectLead(ex.leadId)}
                        className="text-left group"
                      >
                        <div className="font-medium text-slate-900 dark:text-white group-hover:text-indigo-600 dark:group-hover:text-sky-300 transition-colors">
                          {ex.leadName}
                        </div>
                        <div className="text-xs font-mono text-slate-500 dark:text-slate-400">
                          {ex.executionId} · v{ex.version}
                        </div>
                      </button>
                    </td>
                    <td className="py-3 px-4">
                      <div className="text-xs font-medium text-slate-800 dark:text-slate-200">
                        {ex.workflowName}
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400">
                        Revision {ex.workflowVersion} · {ex.checkpoints.length} steps
                      </div>
                    </td>
                    <td className="py-3 px-4 font-mono text-xs text-slate-700 dark:text-slate-300">
                      {ex.currentNodeId}
                    </td>
                    <td className="py-3 px-4">
                      <span
                        className={`inline-flex items-center px-2.5 py-0.5 rounded-full border text-[11px] font-semibold ${getExecutionChipClass(
                          ex.status
                        )}`}
                      >
                        {ex.status}
                      </span>
                      {ex.lastError && (
                        <div
                          className="text-xs text-rose-600 dark:text-rose-400 truncate max-w-[220px] mt-1"
                          title={ex.lastError}
                        >
                          {ex.lastError}
                        </div>
                      )}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-xs text-slate-700 dark:text-slate-300">
                      {ex.retryCount}/{ex.maxRetries}
                    </td>
                    <td className="py-3 px-4 text-right">
                      <div className="inline-flex items-center justify-end gap-1.5">
                        {(ex.status === 'WAITING_DELAY' || ex.status === 'WAITING_WEBHOOK') && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() =>
                              runAction(ex.executionId, () =>
                                api.advanceExecution(ex.executionId, 'INTERESTED')
                              )
                            }
                            title="Advance / Complete Waiting Step"
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-indigo-700 dark:text-sky-300 hover:bg-indigo-500/15 rounded-full transition-colors whitespace-nowrap"
                          >
                            <FastForward className="w-3.5 h-3.5" />
                            Advance
                          </button>
                        )}
                        {(ex.status === 'RUNNING' ||
                          ex.status === 'WAITING_DELAY' ||
                          ex.status === 'WAITING_WEBHOOK') && (
                          <>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() =>
                                runAction(ex.executionId, () =>
                                  api.pauseExecution(ex.executionId)
                                )
                              }
                              title="Pause workflow"
                              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-white/60 dark:hover:bg-white/10 rounded-full transition-colors"
                            >
                              <Pause className="w-3.5 h-3.5" />
                              Pause
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() =>
                                runAction(ex.executionId, () =>
                                  api.injectFailure(ex.executionId)
                                )
                              }
                              title="Simulate failure to test DLQ recovery"
                              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-amber-700 dark:text-amber-300 hover:bg-amber-500/15 rounded-full transition-colors"
                            >
                              <AlertTriangle className="w-3.5 h-3.5" />
                              Fail
                            </button>
                          </>
                        )}
                        {ex.status === 'PAUSED' && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() =>
                              runAction(ex.executionId, () =>
                                api.resumeExecution(ex.executionId)
                              )
                            }
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/15 rounded-full transition-colors"
                          >
                            <Play className="w-3.5 h-3.5" />
                            Resume
                          </button>
                        )}
                        {ex.status === 'FAILED_DLQ' && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() =>
                              runAction(ex.executionId, () =>
                                api.recoverExecution(ex.executionId)
                              )
                            }
                            className="inline-flex items-center gap-1 px-3 py-1 text-xs font-semibold text-white bg-gradient-to-r from-indigo-600 to-sky-600 hover:from-indigo-500 hover:to-sky-500 rounded-full shadow-xs transition-all whitespace-nowrap"
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                            Recover DLQ
                          </button>
                        )}
                        {ex.status !== 'COMPLETED' && ex.status !== 'CANCELLED' && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() =>
                              runAction(ex.executionId, () =>
                                api.cancelExecution(ex.executionId)
                              )
                            }
                            title="Cancel workflow"
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-rose-700 dark:text-rose-300 hover:bg-rose-500/15 rounded-full transition-colors"
                          >
                            <XCircle className="w-3.5 h-3.5" />
                            Cancel
                          </button>
                        )}
                        {ex.status === 'COMPLETED' && (
                          <button
                            type="button"
                            onClick={() => onSelectLead(ex.leadId)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white rounded-full hover:bg-white/50 dark:hover:bg-white/10 transition-colors"
                          >
                            <ShieldCheck className="w-3.5 h-3.5 text-emerald-500" />
                            Inspect
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );

  return (
    <div className="space-y-6">
      {focusQueue ? (
        <>
          {partitionAndReps}
          {eventBusPanel}
          {executionsPanel}
        </>
      ) : (
        <>
          {kpiCards}
          {partitionAndReps}
          {executionsPanel}
          {eventBusPanel}
        </>
      )}
    </div>
  );
};
