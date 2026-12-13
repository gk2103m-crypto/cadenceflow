import { spawn, spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';

const BASE = 'http://127.0.0.1:3000';
const NODE = 'C:\\Users\\pppra\\nodejs\\node.exe';

let serverProc = null;
function startServer() {
  serverProc = spawn(NODE, ['./node_modules/tsx/dist/cli.mjs', 'server.ts'], {
    cwd: process.cwd(),
    env: { ...process.env, NODE_ENV: 'production' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  serverProc.stdout.on('data', (d) => process.stdout.write(`[srv] ${d}`));
  serverProc.stderr.on('data', (d) => process.stderr.write(`[srv:err] ${d}`));
}
function stopServerTree() {
  if (serverProc && serverProc.pid) {
    spawnSync('taskkill', ['/F', '/T', '/PID', String(serverProc.pid)], { stdio: 'ignore' });
    serverProc = null;
  }
}
async function waitHealthy() {
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`${BASE}/api/health`);
      if (r.ok) return await r.json();
    } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('Server did not become healthy');
}

try {
  startServer();
  const h = await waitHealthy();
  console.log('HEALTH:', h);

  const beforeState = await (await fetch(`${BASE}/api/state?limit=5`)).json();
  const beforeLatestId = beforeState.loadTestHistory?.[0]?.runId || null;
  console.log('BEFORE_LATEST_RUN:', beforeLatestId);

  const t0 = Date.now();
  const startRes = await fetch(`${BASE}/api/load-test`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ count: 1000, async: true }),
  });
  assert.equal(startRes.status, 202);
  console.log('STARTED 1,000-lead load test (202)');

  // Poll /api/state every 3s until a new loadTestHistory[0] appears
  let report = null;
  for (let i = 0; i < 100; i++) {
    await new Promise((r) => setTimeout(r, 3000));
    const st = await (await fetch(`${BASE}/api/state?limit=5`)).json();
    const latest = st.loadTestHistory?.[0];
    if (latest && latest.runId !== beforeLatestId && latest.totalLeads === 1000) {
      report = latest;
      break;
    }
    if (i % 5 === 0) {
      console.log(`Elapsed ${Math.round((Date.now() - t0) / 1000)}s | queueDepth=${st.metrics.queueDepth} | processed=${st.metrics.totalProcessedEvents}`);
    }
  }
  assert.ok(report, 'Expected new 1000-lead report in loadTestHistory');
  console.log('LOAD_TEST_SAVED:', JSON.stringify({
    runId: report.runId,
    totalLeads: report.totalLeads,
    validLeads: report.validLeads,
    quarantinedLeads: report.quarantinedLeads,
    leadsPerSecond: report.leadsPerSecond,
    eventsPerSecond: report.eventsPerSecond,
    durationMs: report.durationMs,
    latencyMs: report.latencyMs,
    conflictsResolved: report.conflictsResolved,
    deduplicatedCount: report.deduplicatedCount,
    reorderedCount: report.reorderedCount,
    dlqCount: report.dlqCount,
  }));
} finally {
  stopServerTree();
}
