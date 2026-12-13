import React, { useEffect, useState } from 'react';
import { Activity, Download, Gauge, Play } from 'lucide-react';
import type {
  LoadTestProgressEvent,
  LoadTestReport,
  OrchestratorStateSnapshot,
} from '../../shared/types';
import { api } from '../lib/api';

interface LoadTestBenchmarkProps {
  state: OrchestratorStateSnapshot;
  onRefresh: () => void;
}

const STAGE_COLORS: Record<string, string> = {
  ROUTED_TO_REP: '#10b981',
  QUALIFIED: '#34d399',
  ENGAGED_WHATSAPP: '#6366f1',
  CALLBACK_SCHEDULED: '#0ea5e9',
  NURTURE_DELAY: '#8b5cf6',
  DISQUALIFIED: '#64748b',
  QUARANTINED: '#f59e0b',
  AI_CALLING: '#a855f7',
  CAPTURED: '#94a3b8',
};

export const LoadTestBenchmark: React.FC<LoadTestBenchmarkProps> = ({ state, onRefresh }) => {
  const [leadCount, setLeadCount] = useState(1000);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<LoadTestProgressEvent | null>(null);
  const [latestReport, setLatestReport] = useState<LoadTestReport | null>(
    state.loadTestHistory[0] || null
  );
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!latestReport && state.loadTestHistory[0]) {
      setLatestReport(state.loadTestHistory[0]);
    }
  }, [state.loadTestHistory, latestReport]);

  useEffect(() => {
    const es = new EventSource('/api/stream');

    const onProgress = (e: MessageEvent) => {
      try {
        const evt = JSON.parse(e.data) as LoadTestProgressEvent;
        setProgress(evt);
        if (
          evt.phase === 'INGESTING' ||
          evt.phase === 'WAITING_WORKERS' ||
          evt.phase === 'FINALIZING'
        ) {
          setRunning(true);
        } else if (evt.phase === 'FAILED') {
          setRunning(false);
          setError(evt.error || 'Load test failed');
        }
      } catch {
        // ignore malformed SSE payload
      }
    };

    const onCompleted = (e: MessageEvent) => {
      try {
        const report = JSON.parse(e.data) as LoadTestReport;
        setLatestReport(report);
        setRunning(false);
        onRefresh();
      } catch {
        // ignore malformed SSE payload
      }
    };

    es.addEventListener('load_test_progress', onProgress as EventListener);
    es.addEventListener('load_test_completed', onCompleted as EventListener);
    return () => {
      es.removeEventListener('load_test_progress', onProgress as EventListener);
      es.removeEventListener('load_test_completed', onCompleted as EventListener);
      es.close();
    };
  }, [onRefresh]);

  const activeReport = latestReport || state.loadTestHistory[0] || null;

  const handleRunTest = async () => {
    setRunning(true);
    setError(null);
    setProgress(null);
    try {
      await api.startLoadTestAsync(leadCount);
    } catch (err) {
      setRunning(false);
      setError(err instanceof Error ? err.message : 'Failed to start load test');
    }
  };

  const downloadJson = () => {
    if (!activeReport) return;
    const blob = new Blob([JSON.stringify(activeReport, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `cadenceflow-load-test-${activeReport.totalLeads}-leads.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const downloadCsv = () => {
    if (!activeReport) return;
    const rows = [
      ['Metric', 'Value'],
      ['Run ID', activeReport.runId],
      ['Total Leads', String(activeReport.totalLeads)],
      ['Valid Leads', String(activeReport.validLeads)],
      ['Quarantined Leads', String(activeReport.quarantinedLeads)],
      ['Total Events Processed', String(activeReport.totalEventsProcessed)],
      ['Duration (ms)', String(activeReport.durationMs)],
      ['Throughput (leads/sec)', String(activeReport.leadsPerSecond)],
      ['Throughput (events/sec)', String(activeReport.eventsPerSecond)],
      ['Latency p50 (ms)', String(activeReport.latencyMs.p50)],
      ['Latency p95 (ms)', String(activeReport.latencyMs.p95)],
      ['Latency p99 (ms)', String(activeReport.latencyMs.p99)],
      ['Latency max (ms)', String(activeReport.latencyMs.max)],
      ['Queue Lag avg (ms)', String(activeReport.queueLagMs?.avg ?? 0)],
      ['Queue Lag p95 (ms)', String(activeReport.queueLagMs?.p95 ?? 0)],
      ['Queue Lag max (ms)', String(activeReport.queueLagMs?.max ?? 0)],
      ['Duplicate Events Deduplicated', String(activeReport.deduplicatedCount)],
      ['Concurrent Conflicts Resolved', String(activeReport.conflictsResolved)],
      ['Out-of-Order Webhooks Reconciled', String(activeReport.reorderedCount)],
      ['Transient Failures Recovered', String(activeReport.recoveredRetries)],
      ['DLQ Count', String(activeReport.dlqCount ?? 0)],
    ];
    const csv = rows.map((r) => r.join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `cadenceflow-load-test-${activeReport.totalLeads}-leads.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const completionPct =
    progress && progress.totalLeads > 0
      ? Math.min(100, Math.round((progress.completedLeads / progress.totalLeads) * 100))
      : 0;
  const ingestionPct =
    progress && progress.totalLeads > 0
      ? Math.min(100, Math.round((progress.sentLeads / progress.totalLeads) * 100))
      : 0;

  return (
    <div className="space-y-6">
      {/* Control Banner */}
      <div className="glass-card p-6 flex flex-wrap items-center justify-between gap-6">
        <div className="max-w-2xl">
          <div className="inline-flex items-center gap-2 px-2.5 py-1 rounded-full text-xs font-semibold bg-indigo-500/15 text-indigo-700 dark:text-sky-300 border border-indigo-500/20">
            <Gauge className="w-3.5 h-3.5" />
            Real HTTP Ingress &amp; Partitioned Worker Queue Benchmark
          </div>
          <h2 className="text-base font-semibold text-slate-900 dark:text-white mt-2.5">
            Stream Concurrent Inbound Leads Through POST /api/leads &amp; Background Workers
          </h2>
          <p className="text-xs text-slate-600 dark:text-slate-300 mt-1 leading-relaxed">
            Sends real HTTP POST requests into{' '}
            <span className="font-mono px-1.5 py-0.5 rounded bg-white/50 dark:bg-white/10">
              /api/leads
            </span>{' '}
            and{' '}
            <span className="font-mono px-1.5 py-0.5 rounded bg-white/50 dark:bg-white/10">
              /api/webhooks/channel
            </span>{' '}
            with randomized weighted outcomes (interested, callback, no-answer, voicemail,
            mid-call WhatsApp collisions, out-of-order webhooks, duplicate keys, invalid payloads,
            and transient/DLQ retries).
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <select
            value={leadCount}
            onChange={(e) => setLeadCount(Number(e.target.value))}
            disabled={running}
            className="px-3.5 py-2 text-xs font-mono glass-select"
          >
            <option value={100}>100 leads</option>
            <option value={250}>250 leads</option>
            <option value={500}>500 leads</option>
            <option value={1000}>1,000 leads (Target)</option>
            <option value={2000}>2,000 leads</option>
          </select>

          <button
            type="button"
            disabled={running}
            onClick={handleRunTest}
            className="inline-flex items-center gap-2 px-5 py-2 text-xs font-semibold text-white bg-gradient-to-r from-indigo-600 via-violet-600 to-sky-600 hover:from-indigo-500 hover:via-violet-500 hover:to-sky-500 disabled:opacity-50 rounded-full shadow-md shadow-indigo-500/20 transition-all whitespace-nowrap shrink-0"
          >
            <Play className="w-3.5 h-3.5" />
            {running
              ? `Running (${completionPct}%)...`
              : `Run ${leadCount.toLocaleString()}-Lead Load Test`}
          </button>
        </div>
      </div>

      {/* Live SSE Progress Panel */}
      {(running || (progress && progress.phase !== 'COMPLETED')) && progress && (
        <div className="glass-card border-indigo-400/40 p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-xs font-semibold text-indigo-700 dark:text-sky-300">
              <Activity className="w-4 h-4 animate-pulse" />
              <span>
                Live Stream ({progress.runId}) —{' '}
                {progress.phase === 'INGESTING'
                  ? 'Ingesting HTTP Requests'
                  : progress.phase === 'WAITING_WORKERS'
                  ? 'Draining Background Workers'
                  : progress.phase === 'FINALIZING'
                  ? 'Computing Latency & Queue Lag'
                  : progress.phase}
              </span>
            </div>
            <div className="text-xs font-mono tabular-nums text-slate-600 dark:text-slate-300">
              {(progress.elapsedMs / 1000).toFixed(1)}s elapsed · {progress.leadsPerSecond}{' '}
              leads/s
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex justify-between text-xs font-mono tabular-nums text-slate-600 dark:text-slate-300">
              <span>
                HTTP Ingress: {progress.sentLeads.toLocaleString()} /{' '}
                {progress.totalLeads.toLocaleString()}
              </span>
              <span>{ingestionPct}%</span>
            </div>
            <div className="w-full h-2 bg-slate-900/10 dark:bg-white/10 rounded-full overflow-hidden">
              <div
                className="h-full bg-slate-500 dark:bg-slate-400 transition-all duration-200 rounded-full"
                style={{ width: `${ingestionPct}%` }}
              />
            </div>

            <div className="flex justify-between text-xs font-mono tabular-nums text-slate-800 dark:text-white pt-1">
              <span>
                Workers Completed: {progress.completedLeads.toLocaleString()} /{' '}
                {progress.totalLeads.toLocaleString()}
              </span>
              <span>{completionPct}%</span>
            </div>
            <div className="w-full h-2.5 bg-slate-900/10 dark:bg-white/10 rounded-full overflow-hidden">
              <div
                className="h-full bg-gradient-to-r from-indigo-600 via-violet-500 to-sky-400 transition-all duration-200 rounded-full"
                style={{ width: `${completionPct}%` }}
              />
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-6 gap-3 pt-1 text-xs font-mono tabular-nums">
            <div className="glass-subcard px-3 py-2.5">
              <div className="text-[11px] text-slate-500 dark:text-slate-400 font-sans">
                Active Execs
              </div>
              <div className="text-slate-900 dark:text-white font-semibold mt-0.5">
                {progress.activeExecutions}
              </div>
            </div>
            <div className="glass-subcard px-3 py-2.5">
              <div className="text-[11px] text-slate-500 dark:text-slate-400 font-sans">
                Queued Jobs
              </div>
              <div className="text-slate-900 dark:text-white font-semibold mt-0.5">
                {progress.queuedJobs}
              </div>
            </div>
            <div className="glass-subcard px-3 py-2.5">
              <div className="text-[11px] text-slate-500 dark:text-slate-400 font-sans">
                Deduplicated
              </div>
              <div className="text-slate-900 dark:text-white font-semibold mt-0.5">
                {progress.deduplicatedCount}
              </div>
            </div>
            <div className="glass-subcard px-3 py-2.5">
              <div className="text-[11px] text-slate-500 dark:text-slate-400 font-sans">
                Conflicts
              </div>
              <div className="text-indigo-600 dark:text-sky-300 font-semibold mt-0.5">
                {progress.conflictsResolved}
              </div>
            </div>
            <div className="glass-subcard px-3 py-2.5">
              <div className="text-[11px] text-slate-500 dark:text-slate-400 font-sans">
                OOO Reordered
              </div>
              <div className="text-slate-900 dark:text-white font-semibold mt-0.5">
                {progress.reorderedCount}
              </div>
            </div>
            <div className="glass-subcard px-3 py-2.5">
              <div className="text-[11px] text-slate-500 dark:text-slate-400 font-sans">
                DLQ Execs
              </div>
              <div className="text-amber-700 dark:text-amber-300 font-semibold mt-0.5">
                {progress.dlqCount}
              </div>
            </div>
          </div>
        </div>
      )}

      {error && (
        <div className="p-4 text-xs text-rose-700 dark:text-rose-300 bg-rose-500/15 border border-rose-500/25 rounded-2xl">
          {error}
        </div>
      )}

      {!activeReport ? (
        <div className="glass-card p-12 text-center space-y-3">
          <div className="text-sm font-semibold text-slate-900 dark:text-white">
            No load test benchmark executed yet
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
            Click &ldquo;Run 1,000-Lead Load Test&rdquo; above to benchmark HTTP ingress throughput,
            queue lag, latency percentiles, idempotency deduplication, conflict resolution, and DLQ
            handling.
          </p>
        </div>
      ) : (
        <>
          {/* Summary Metrics Strip */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="glass-card p-5">
              <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
                Total Leads Processed
              </div>
              <div className="mt-1.5 text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
                {activeReport.totalLeads.toLocaleString()}
              </div>
              <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                {activeReport.validLeads} valid · {activeReport.quarantinedLeads} quarantined
              </div>
            </div>

            <div className="glass-card p-5">
              <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
                Sustained Throughput
              </div>
              <div className="mt-1.5 text-2xl font-bold font-mono tabular-nums text-indigo-600 dark:text-sky-300">
                {activeReport.leadsPerSecond.toLocaleString()} leads/s
              </div>
              <div className="mt-1 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                {activeReport.eventsPerSecond.toLocaleString()} events/s ·{' '}
                {(activeReport.durationMs / 1000).toFixed(1)}s
              </div>
            </div>

            <div className="glass-card p-5">
              <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
                Latency (p50 / p95 / p99) &amp; Queue Lag
              </div>
              <div className="mt-1.5 text-xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
                {activeReport.latencyMs.p50} / {activeReport.latencyMs.p95} /{' '}
                {activeReport.latencyMs.p99}ms
              </div>
              <div className="mt-1 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                queue lag avg: {activeReport.queueLagMs?.avg ?? 0}ms · p95:{' '}
                {activeReport.queueLagMs?.p95 ?? 0}ms
              </div>
            </div>

            <div className="glass-card p-5">
              <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
                Resilience &amp; DLQ
              </div>
              <div className="mt-1.5 text-xl font-bold font-mono tabular-nums text-emerald-700 dark:text-emerald-300">
                {activeReport.conflictsResolved} Conflicts · {activeReport.deduplicatedCount} Dedup
              </div>
              <div className="mt-1 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                {activeReport.reorderedCount} OOO · {activeReport.recoveredRetries} retried ·{' '}
                {activeReport.dlqCount ?? 0} DLQ
              </div>
            </div>
          </div>

          {/* Charts Row: Latency + Queue Lag Distribution & Stage Distribution */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-6 glass-card p-6 flex flex-col justify-between">
              <div>
                <div className="pb-3 border-b border-white/30 dark:border-white/10 flex items-center justify-between">
                  <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                    Latency &amp; Queue Lag Percentiles (ms)
                  </h3>
                  <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                    max {activeReport.latencyMs.max}ms
                  </span>
                </div>
                <LatencyBarChart report={activeReport} />
              </div>

              <div className="mt-4 pt-3 border-t border-white/30 dark:border-white/10 grid grid-cols-3 gap-3 text-xs font-mono tabular-nums">
                <div>
                  <div className="text-[11px] font-sans text-slate-500 dark:text-slate-400">
                    Queue Lag Avg
                  </div>
                  <div className="font-semibold text-slate-900 dark:text-white">
                    {activeReport.queueLagMs?.avg ?? 0}ms
                  </div>
                </div>
                <div>
                  <div className="text-[11px] font-sans text-slate-500 dark:text-slate-400">
                    Queue Lag p95
                  </div>
                  <div className="font-semibold text-slate-900 dark:text-white">
                    {activeReport.queueLagMs?.p95 ?? 0}ms
                  </div>
                </div>
                <div>
                  <div className="text-[11px] font-sans text-slate-500 dark:text-slate-400">
                    Queue Lag Max
                  </div>
                  <div className="font-semibold text-slate-900 dark:text-white">
                    {activeReport.queueLagMs?.max ?? 0}ms
                  </div>
                </div>
              </div>
            </div>

            <div className="lg:col-span-6 glass-card p-6">
              <div className="pb-3 border-b border-white/30 dark:border-white/10 flex items-center justify-between">
                <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                  Final Customer Lifecycle Stage Breakdown
                </h3>
                <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                  {activeReport.totalLeads.toLocaleString()} leads
                </span>
              </div>

              <StageStackedBar
                breakdown={activeReport.stageBreakdown}
                totalLeads={activeReport.totalLeads}
              />

              <div className="mt-4 space-y-2.5">
                {Object.entries(activeReport.stageBreakdown)
                  .sort(([, a], [, b]) => b - a)
                  .map(([stage, count]) => {
                    const pct = Math.round((count / Math.max(1, activeReport.totalLeads)) * 100);
                    const color = STAGE_COLORS[stage] || '#6366f1';
                    return (
                      <div key={stage} className="space-y-1">
                        <div className="flex items-center justify-between text-xs">
                          <span className="inline-flex items-center gap-2 font-mono font-medium text-slate-800 dark:text-slate-200">
                            <span
                              className="w-2.5 h-2.5 rounded-full inline-block"
                              style={{ backgroundColor: color }}
                            />
                            {stage}
                          </span>
                          <span className="font-mono tabular-nums text-slate-600 dark:text-slate-300">
                            {count} leads ({pct}%)
                          </span>
                        </div>
                        <div className="w-full h-1.5 bg-slate-900/10 dark:bg-white/10 rounded-full overflow-hidden">
                          <div
                            className="h-full rounded-full"
                            style={{ width: `${Math.max(2, pct)}%`, backgroundColor: color }}
                          />
                        </div>
                      </div>
                    );
                  })}
              </div>
            </div>
          </div>

          {/* Fault & Concurrency Assertion Matrix + Historical Throughput Trend */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-6 glass-card p-6">
              <div className="flex items-center justify-between pb-3 border-b border-white/30 dark:border-white/10">
                <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                  Fault &amp; Concurrency Assertion Matrix
                </h3>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={downloadJson}
                    className="inline-flex items-center gap-1 px-3 py-1 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white/60 dark:bg-white/10 hover:bg-white dark:hover:bg-white/20 border border-white/40 dark:border-white/15 rounded-full transition-colors"
                  >
                    <Download className="w-3.5 h-3.5" />
                    JSON
                  </button>
                  <button
                    type="button"
                    onClick={downloadCsv}
                    className="inline-flex items-center gap-1 px-3 py-1 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white/60 dark:bg-white/10 hover:bg-white dark:hover:bg-white/20 border border-white/40 dark:border-white/15 rounded-full transition-colors"
                  >
                    <Download className="w-3.5 h-3.5" />
                    CSV
                  </button>
                </div>
              </div>

              <div className="mt-3 divide-y divide-slate-200/40 dark:divide-white/10 text-xs">
                <div className="py-2.5 flex items-center justify-between">
                  <span className="text-slate-600 dark:text-slate-300">
                    Duplicate Submissions &amp; Webhooks Prevented
                  </span>
                  <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-white">
                    {activeReport.deduplicatedCount} / {activeReport.duplicateEventsSent}
                  </span>
                </div>
                <div className="py-2.5 flex items-center justify-between">
                  <span className="text-slate-600 dark:text-slate-300">
                    Mid-Call WhatsApp Conflicts Arbitrated
                  </span>
                  <span className="font-mono tabular-nums font-semibold text-indigo-600 dark:text-sky-300">
                    {activeReport.conflictsResolved} / {activeReport.concurrentConflictsInjected}
                  </span>
                </div>
                <div className="py-2.5 flex items-center justify-between">
                  <span className="text-slate-600 dark:text-slate-300">
                    Out-of-Order Webhooks Reconciled
                  </span>
                  <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-white">
                    {activeReport.reorderedCount} / {activeReport.outOfOrderWebhooks}
                  </span>
                </div>
                <div className="py-2.5 flex items-center justify-between">
                  <span className="text-slate-600 dark:text-slate-300">
                    Transient Carrier 503 Failures Recovered
                  </span>
                  <span className="font-mono tabular-nums font-semibold text-emerald-700 dark:text-emerald-300">
                    {activeReport.recoveredRetries} / {activeReport.transientFailuresInjected}
                  </span>
                </div>
                <div className="py-2.5 flex items-center justify-between">
                  <span className="text-slate-600 dark:text-slate-300">
                    Dead-Letter Queue (Exhausted Retries)
                  </span>
                  <span className="font-mono tabular-nums font-semibold text-rose-700 dark:text-rose-300">
                    {activeReport.dlqCount ?? 0}
                  </span>
                </div>
                <div className="py-2.5 flex items-center justify-between">
                  <span className="text-slate-600 dark:text-slate-300">
                    Invalid Payloads Quarantined
                  </span>
                  <span className="font-mono tabular-nums font-semibold text-amber-700 dark:text-amber-300">
                    {activeReport.quarantinedLeads}
                  </span>
                </div>
                <div className="py-2.5 flex items-center justify-between">
                  <span className="text-slate-600 dark:text-slate-300">
                    Total Queue Events Processed
                  </span>
                  <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-white">
                    {activeReport.totalEventsProcessed.toLocaleString()}
                  </span>
                </div>
              </div>
            </div>

            <div className="lg:col-span-6 glass-card p-6">
              <div className="pb-3 border-b border-white/30 dark:border-white/10 flex items-center justify-between">
                <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                  Run Throughput &amp; p95 Latency Trend
                </h3>
                <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                  {state.loadTestHistory.length} saved runs
                </span>
              </div>
              <RunTrendChart history={state.loadTestHistory} />
            </div>
          </div>

          {/* Benchmark Run History */}
          {state.loadTestHistory.length > 0 && (
            <div className="glass-card overflow-hidden">
              <div className="px-5 py-4 border-b border-white/30 dark:border-white/10">
                <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                  Load Test Run History
                </h3>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-white/30 dark:border-white/10 bg-white/40 dark:bg-white/[0.04] text-slate-500 dark:text-slate-400">
                      <th className="py-3 px-4">Run ID</th>
                      <th className="py-3 px-4">Timestamp</th>
                      <th className="py-3 px-4 text-right">Leads</th>
                      <th className="py-3 px-4 text-right">Events</th>
                      <th className="py-3 px-4 text-right">Duration</th>
                      <th className="py-3 px-4 text-right">Throughput</th>
                      <th className="py-3 px-4 text-right">Queue Lag</th>
                      <th className="py-3 px-4 text-right">p95 Latency</th>
                      <th className="py-3 px-4 text-right">DLQ</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200/40 dark:divide-white/10 font-mono tabular-nums">
                    {state.loadTestHistory.map((r) => (
                      <tr
                        key={r.runId}
                        onClick={() => setLatestReport(r)}
                        className={`hover:bg-white/40 dark:hover:bg-white/[0.05] cursor-pointer transition-colors ${
                          activeReport.runId === r.runId
                            ? 'bg-indigo-500/10 dark:bg-indigo-400/15'
                            : ''
                        }`}
                      >
                        <td className="py-2.5 px-4 text-slate-900 dark:text-white">{r.runId}</td>
                        <td className="py-2.5 px-4 text-slate-500 dark:text-slate-400">
                          {new Date(r.completedAt).toLocaleTimeString()}
                        </td>
                        <td className="py-2.5 px-4 text-right">{r.totalLeads}</td>
                        <td className="py-2.5 px-4 text-right">{r.totalEventsProcessed}</td>
                        <td className="py-2.5 px-4 text-right">{r.durationMs}ms</td>
                        <td className="py-2.5 px-4 text-right text-indigo-600 dark:text-sky-300">
                          {r.leadsPerSecond}/s
                        </td>
                        <td className="py-2.5 px-4 text-right">{r.queueLagMs?.avg ?? 0}ms</td>
                        <td className="py-2.5 px-4 text-right">{r.latencyMs.p95}ms</td>
                        <td className="py-2.5 px-4 text-right text-amber-700 dark:text-amber-300">
                          {r.dlqCount ?? 0}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
};

const LatencyBarChart: React.FC<{ report: LoadTestReport }> = ({ report }) => {
  const items = [
    { label: 'Exec p50', value: report.latencyMs.p50, color: '#6366f1' },
    { label: 'Exec p95', value: report.latencyMs.p95, color: '#4f46e5' },
    { label: 'Exec p99', value: report.latencyMs.p99, color: '#7c3aed' },
    { label: 'Lag avg', value: report.queueLagMs?.avg ?? 0, color: '#0ea5e9' },
    { label: 'Lag p95', value: report.queueLagMs?.p95 ?? 0, color: '#38bdf8' },
  ];
  const maxVal = Math.max(10, ...items.map((i) => i.value));

  return (
    <div className="mt-4">
      <svg viewBox="0 0 460 185" className="w-full h-44 overflow-visible">
        {[0, 0.25, 0.5, 0.75, 1].map((tick) => {
          const y = 148 - tick * 124;
          return (
            <g key={tick}>
              <line
                x1={38}
                y1={y}
                x2={448}
                y2={y}
                stroke="currentColor"
                strokeOpacity={0.1}
                strokeWidth={1}
              />
              <text
                x={32}
                y={y + 3}
                textAnchor="end"
                className="fill-slate-400 text-[9px] font-mono"
              >
                {Math.round(maxVal * tick)}
              </text>
            </g>
          );
        })}

        {items.map((item, idx) => {
          const barW = 46;
          const gap = 30;
          const x = 56 + idx * (barW + gap);
          const h = Math.max(2, (item.value / maxVal) * 124);
          const y = 148 - h;
          return (
            <g key={item.label}>
              <rect x={x} y={y} width={barW} height={h} rx={6} fill={item.color} />
              <text
                x={x + barW / 2}
                y={y - 6}
                textAnchor="middle"
                className="fill-slate-700 dark:fill-slate-200 text-[10px] font-mono font-semibold"
              >
                {item.value}ms
              </text>
              <text
                x={x + barW / 2}
                y={168}
                textAnchor="middle"
                className="fill-slate-500 dark:fill-slate-400 text-[10px] font-sans"
              >
                {item.label}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
};

const StageStackedBar: React.FC<{
  breakdown: Record<string, number>;
  totalLeads: number;
}> = ({ breakdown, totalLeads }) => {
  const entries = Object.entries(breakdown).sort(([, a], [, b]) => b - a);
  const denom = Math.max(1, totalLeads);

  return (
    <div className="mt-4">
      <div className="w-full h-4 rounded-full overflow-hidden flex bg-slate-900/10 dark:bg-white/10">
        {entries.map(([stage, count]) => {
          const pct = (count / denom) * 100;
          if (pct <= 0) return null;
          return (
            <div
              key={stage}
              title={`${stage}: ${count}`}
              style={{
                width: `${pct}%`,
                backgroundColor: STAGE_COLORS[stage] || '#6366f1',
              }}
            />
          );
        })}
      </div>
    </div>
  );
};

const RunTrendChart: React.FC<{ history: LoadTestReport[] }> = ({ history }) => {
  if (history.length === 0) {
    return (
      <div className="py-12 text-center text-xs text-slate-400">
        Run benchmarks to visualize historical throughput and p95 latency trends.
      </div>
    );
  }

  const ordered = [...history].slice(0, 8).reverse();
  const maxTput = Math.max(10, ...ordered.map((r) => r.leadsPerSecond));
  const maxP95 = Math.max(10, ...ordered.map((r) => r.latencyMs.p95));
  const count = ordered.length;
  const xFor = (idx: number) => (count === 1 ? 230 : 48 + (idx / (count - 1)) * 364);
  const yTput = (val: number) => 142 - (val / maxTput) * 116;
  const yP95 = (val: number) => 142 - (val / maxP95) * 116;

  const tputPath = ordered
    .map((r, i) => `${i === 0 ? 'M' : 'L'} ${xFor(i)} ${yTput(r.leadsPerSecond)}`)
    .join(' ');
  const p95Path = ordered
    .map((r, i) => `${i === 0 ? 'M' : 'L'} ${xFor(i)} ${yP95(r.latencyMs.p95)}`)
    .join(' ');

  return (
    <div className="mt-4 space-y-3">
      <svg viewBox="0 0 460 175" className="w-full h-44 overflow-visible">
        {[0, 0.5, 1].map((t) => {
          const y = 142 - t * 116;
          return (
            <line
              key={t}
              x1={40}
              y1={y}
              x2={424}
              y2={y}
              stroke="currentColor"
              strokeOpacity={0.1}
              strokeWidth={1}
            />
          );
        })}

        {count > 1 && (
          <>
            <path d={tputPath} fill="none" stroke="#6366f1" strokeWidth={2.5} />
            <path
              d={p95Path}
              fill="none"
              stroke="#38bdf8"
              strokeWidth={2}
              strokeDasharray="4 3"
            />
          </>
        )}

        {ordered.map((r, idx) => {
          const cx = xFor(idx);
          const cyT = yTput(r.leadsPerSecond);
          const cyP = yP95(r.latencyMs.p95);
          return (
            <g key={r.runId}>
              <circle cx={cx} cy={cyT} r={4} fill="#6366f1" />
              <text
                x={cx}
                y={cyT - 8}
                textAnchor="middle"
                className="fill-indigo-700 dark:fill-indigo-300 text-[9px] font-mono"
              >
                {r.leadsPerSecond}/s
              </text>
              <circle cx={cx} cy={cyP} r={3.5} fill="#38bdf8" />
              <text
                x={cx}
                y={162}
                textAnchor="middle"
                className="fill-slate-500 dark:fill-slate-400 text-[9px] font-mono"
              >
                {r.totalLeads}L
              </text>
            </g>
          );
        })}
      </svg>

      <div className="flex items-center justify-between text-[11px] text-slate-600 dark:text-slate-300 pt-1 border-t border-white/30 dark:border-white/10">
        <span className="inline-flex items-center gap-1.5">
          <span className="w-3 h-0.5 bg-indigo-500 inline-block" /> Throughput (leads/s)
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-3 h-0.5 bg-sky-400 inline-block" /> p95 Latency ({maxP95}ms peak)
        </span>
      </div>
    </div>
  );
};
