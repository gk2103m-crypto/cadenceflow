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
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/F', '/T', '/PID', String(serverProc.pid)], { stdio: 'ignore' });
    } else {
      serverProc.kill('SIGKILL');
    }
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
  throw new Error('Server did not become healthy in time');
}

async function jsonReq(path, method = 'GET', body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}

async function waitForLead(leadId, pred, timeoutMs = 20000) {
  const start = Date.now();
  let last = null;
  while (Date.now() - start < timeoutMs) {
    const r = await jsonReq(`/api/leads/${leadId}`);
    if (r.status === 200) {
      last = r.data;
      if (pred(r.data)) return r.data;
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`Timeout waiting for lead ${leadId}. Last stage=${last?.lead?.stage}, exec=${last?.executions?.[0]?.status}, timeline=${last?.timeline?.map(t=>t.eventType).join(',')}`);
}

const results = [];

try {
  startServer();
  const health = await waitHealthy();
  console.log('HEALTH:', health);
  assert.equal(health.storageMode, 'postgres', 'Expected postgres storageMode');
  assert.equal(health.queueMode, 'pg-boss', 'Expected pg-boss queueMode');

  // Ensure workflow has clean default 24h delay before starting
  const initState = await jsonReq('/api/state?limit=20');
  const origWf = initState.data.workflows.find((w) => w.id === 'wf-lead-lifecycle');
  assert.ok(origWf, 'wf-lead-lifecycle must exist');
  const clean24hNodes = origWf.nodes.map((n) =>
    n.id === 'n-delay-24h' ? { ...n, delayMs: 86400000, delayLabel: '24 hours' } : n
  );
  if (origWf.nodes.find((n) => n.id === 'n-delay-24h')?.delayMs !== 86400000) {
    await jsonReq('/api/workflows/wf-lead-lifecycle', 'PUT', {
      nodes: clean24hNodes,
      conflictPolicy: origWf.conflictPolicy,
      description: origWf.description,
    });
  }

  // 1. Valid lead capture -> 202 -> validated, assigned, AI call, outcome classified, WhatsApp fires
  {
    const email = `qa.valid.${Date.now()}@acme-qa.io`;
    const r1 = await jsonReq('/api/leads', 'POST', {
      name: 'QA Valid Lead',
      email,
      phone: '+14155550191',
      company: 'Acme QA',
      region: 'NA',
      source: 'WEB_FORM',
      score: 88,
      estimatedValue: 25000,
      autoCompleteVoiceOutcome: 'VOICEMAIL',
    });
    console.log('T1 POST:', r1.status, r1.data?.lead?.id, 'dedup=', r1.data?.deduplicated);
    assert.equal(r1.status, 202);
    const leadId = r1.data.lead.id;
    const detail = await waitForLead(leadId, (d) =>
      d.timeline.some((t) => t.eventType === 'WA_OUTBOUND_SENT') &&
      d.timeline.some((t) => t.eventType === 'OUTCOME_ANALYZED')
    );
    const evTypes = detail.timeline.map((t) => t.eventType);
    console.log('T1 TIMELINE:', evTypes.join(' -> '));
    console.log('T1 REP:', detail.lead.assignedRepName, 'OUTCOME:', detail.lead.lastCallOutcome);
    assert.ok(detail.lead.assignedRepName, 'Lead should be assigned to a rep');
    assert.ok(evTypes.includes('LEAD_VALIDATED'));
    assert.ok(evTypes.includes('LEAD_ASSIGNED'));
    assert.ok(evTypes.includes('CALL_INITIATED'));
    assert.ok(evTypes.includes('OUTCOME_ANALYZED'));
    assert.ok(evTypes.includes('WA_OUTBOUND_SENT'));
    results.push({ test: '1. Valid lead lifecycle', status: 'PASS', detail: `202 -> ${evTypes.join(', ')}` });

    // 2. Duplicate lead -> deduplicated, no second call
    const r2 = await jsonReq('/api/leads', 'POST', {
      name: 'QA Valid Lead',
      email,
      phone: '+14155550191',
      company: 'Acme QA',
      region: 'NA',
      source: 'WEB_FORM',
      score: 88,
      estimatedValue: 25000,
    });
    console.log('T2 DUP POST:', r2.status, 'dedup=', r2.data?.deduplicated);
    assert.equal(r2.status, 200);
    assert.equal(r2.data.deduplicated, true);
    const detailAfterDup = await jsonReq(`/api/leads/${leadId}`);
    const callCount = detailAfterDup.data.timeline.filter((t) => t.eventType === 'CALL_INITIATED').length;
    assert.equal(callCount, 1, 'Should have only 1 CALL_INITIATED');
    results.push({ test: '2. Duplicate lead dedup', status: 'PASS', detail: `200 deduplicated=true, calls=${callCount}` });
  }

  // 3. Invalid phone/email
  {
    const r3Missing = await jsonReq('/api/leads', 'POST', { company: 'NoNameOrEmail' });
    const r3Bad = await jsonReq('/api/leads', 'POST', {
      name: 'QA Invalid Lead',
      email: `bad-email-${Date.now()}`,
      phone: '12',
      company: 'BadCo',
    });
    console.log('T3 MISSING:', r3Missing.status, r3Missing.data);
    console.log('T3 BAD:', r3Bad.status, r3Bad.data?.lead?.id);
    assert.equal(r3Bad.status, 202);
    const detail3 = await waitForLead(r3Bad.data.lead.id, (d) => d.lead.stage === 'QUARANTINED');
    console.log('T3 QUARANTINED:', detail3.lead.stage, detail3.executions[0]?.lastError);
    results.push({
      test: '3. Invalid phone/email',
      status: 'PASS',
      detail: `Missing=${r3Missing.status} (${r3Missing.data?.error}); Malformed=${detail3.lead.stage} (${detail3.executions[0]?.lastError})`,
    });
  }

  // 4. Out-of-order webhooks (completed before ringing)
  {
    const r4 = await jsonReq('/api/leads', 'POST', {
      name: 'QA OOO Lead',
      email: `qa.ooo.${Date.now()}@acme-qa.io`,
      phone: '+14155550192',
      company: 'OOO Corp',
      region: 'NA',
      score: 80,
      estimatedValue: 20000,
    });
    assert.equal(r4.status, 202);
    const leadId = r4.data.lead.id;
    await waitForLead(leadId, (d) => d.lead.activeChannelLock === 'VOICE_CALL');

    const w1 = await jsonReq('/api/webhooks/channel', 'POST', {
      leadId,
      channel: 'VOICE_AI',
      eventType: 'CALL_COMPLETED',
      sequence: 4,
      idempotencyKey: `qa-ooo-done-${Date.now()}`,
      callOutcome: 'INTERESTED',
      transcript: 'We want to proceed immediately.',
    });
    assert.equal(w1.status, 202);
    await waitForLead(leadId, (d) => d.lead.stage === 'ROUTED_TO_REP');

    const w2 = await jsonReq('/api/webhooks/channel', 'POST', {
      leadId,
      channel: 'VOICE_AI',
      eventType: 'CALL_RINGING',
      sequence: 2,
      idempotencyKey: `qa-ooo-ring-${Date.now()}`,
    });
    assert.equal(w2.status, 202);
    const detail4 = await waitForLead(leadId, (d) => d.timeline.some((t) => t.outOfOrderResolved === true));
    assert.equal(detail4.lead.stage, 'ROUTED_TO_REP', 'State must not regress');
    console.log('T4 OOO PASS:', detail4.lead.stage);
    results.push({ test: '4. Out-of-order webhooks', status: 'PASS', detail: `Stage stayed ${detail4.lead.stage}, outOfOrderResolved=true` });
  }

  // 5. WhatsApp reply during active AI call -> conflict resolved, no duplicate message
  {
    const r5 = await jsonReq('/api/leads', 'POST', {
      name: 'QA Conflict Lead',
      email: `qa.conflict.${Date.now()}@acme-qa.io`,
      phone: '+14155550193',
      company: 'Conflict Corp',
      region: 'NA',
      score: 70,
      estimatedValue: 20000,
    });
    assert.equal(r5.status, 202);
    const leadId = r5.data.lead.id;
    await waitForLead(leadId, (d) => d.lead.activeChannelLock === 'VOICE_CALL');

    const w5 = await jsonReq('/api/webhooks/channel', 'POST', {
      leadId,
      channel: 'WHATSAPP',
      eventType: 'WA_INBOUND_MESSAGE',
      sequence: 5,
      idempotencyKey: `qa-wa-conf-${Date.now()}`,
      messageText: 'I am in a meeting, please text me details on WhatsApp.',
    });
    assert.equal(w5.status, 202);
    const detail5 = await waitForLead(leadId, (d) => d.conflicts.length > 0 && d.lead.activeChannelLock !== 'VOICE_CALL');
    const waOutbound = detail5.timeline.filter((t) => t.eventType === 'WA_OUTBOUND_SENT');
    console.log('T5 CONFLICT PASS: conflicts=', detail5.conflicts.length, 'waOutboundSent=', waOutbound.length);
    assert.ok(detail5.conflicts.length >= 1);
    assert.equal(waOutbound.length, 0, 'Post-call duplicate WA_OUTBOUND_SENT should be suppressed');
    results.push({ test: '5. Mid-call WhatsApp conflict', status: 'PASS', detail: `conflicts=${detail5.conflicts.length}, duplicateWa=${waOutbound.length}` });
  }

  // 6. Short DELAY fires automatically; restart server and confirm pending timer still fires
  {
    const delayNodes = clean24hNodes.map((n) =>
      n.id === 'n-delay-24h' ? { ...n, delayMs: 2500, delayLabel: '2.5s QA' } : n
    );
    const up1 = await jsonReq('/api/workflows/wf-lead-lifecycle', 'PUT', {
      nodes: delayNodes,
      conflictPolicy: origWf.conflictPolicy,
      description: origWf.description,
    });
    assert.equal(up1.status, 200);

    const r6a = await jsonReq('/api/leads', 'POST', {
      name: 'QA Delay Auto',
      email: `qa.delay.auto.${Date.now()}@acme-qa.io`,
      phone: '+14155550194',
      company: 'Delay Corp',
      region: 'NA',
      score: 70,
      estimatedValue: 20000,
      autoCompleteVoiceOutcome: 'VOICEMAIL',
    });
    const leadId6a = r6a.data.lead.id;
    const detail6a = await waitForLead(
      leadId6a,
      (d) => d.timeline.some((t) => t.eventType === 'DELAY_TIMER_FIRED') && d.executions[0]?.status === 'COMPLETED',
      20000
    );
    console.log('T6a DELAY AUTO FIRED:', detail6a.lead.stage, detail6a.executions[0]?.status);

    const delayNodes6s = clean24hNodes.map((n) =>
      n.id === 'n-delay-24h' ? { ...n, delayMs: 6000, delayLabel: '6s QA Restart' } : n
    );
    await jsonReq('/api/workflows/wf-lead-lifecycle', 'PUT', {
      nodes: delayNodes6s,
      conflictPolicy: origWf.conflictPolicy,
      description: origWf.description,
    });
    const r6b = await jsonReq('/api/leads', 'POST', {
      name: 'QA Delay Restart',
      email: `qa.delay.restart.${Date.now()}@acme-qa.io`,
      phone: '+14155550195',
      company: 'Restart Corp',
      region: 'NA',
      score: 70,
      estimatedValue: 20000,
      autoCompleteVoiceOutcome: 'VOICEMAIL',
    });
    const leadId6b = r6b.data.lead.id;
    await waitForLead(leadId6b, (d) => d.executions[0]?.status === 'WAITING_DELAY', 15000);
    console.log('T6b WAITING_DELAY reached; restarting server tree now...');

    stopServerTree();
    await new Promise((r) => setTimeout(r, 2000));
    startServer();
    await waitHealthy();
    console.log('T6b Server restarted; waiting for pending timer to fire...');

    const detail6b = await waitForLead(
      leadId6b,
      (d) => d.timeline.some((t) => t.eventType === 'DELAY_TIMER_FIRED') && d.executions[0]?.status === 'COMPLETED',
      25000
    );
    console.log('T6b RESTART TIMER FIRED:', detail6b.lead.stage, detail6b.executions[0]?.status);

    await jsonReq('/api/workflows/wf-lead-lifecycle', 'PUT', {
      nodes: clean24hNodes,
      conflictPolicy: origWf.conflictPolicy,
      description: origWf.description,
    });
    results.push({ test: '6. Short delay + restart persistence', status: 'PASS', detail: `auto & post-restart timers fired (${detail6b.lead.stage})` });
  }

  // 7. 1,000-lead load test from API and confirm report saves
  {
    console.log('T7 Starting 1,000-lead load test...');
    const t0 = Date.now();
    const r7 = await jsonReq('/api/load-test', 'POST', { count: 1000, async: false });
    console.log('T7 LOAD TEST STATUS:', r7.status, 'elapsed_ms:', Date.now() - t0);
    assert.equal(r7.status, 200);
    assert.equal(r7.data.totalLeads, 1000);
    const st = await jsonReq('/api/state?limit=20');
    const saved = st.data.loadTestHistory.some((rep) => rep.runId === r7.data.runId);
    assert.ok(saved, 'Load test report must be saved in loadTestHistory');
    console.log('T7 REPORT:', r7.data.runId, 'leads/s=', r7.data.leadsPerSecond, 'p95=', r7.data.latencyMs?.p95, 'dlq=', r7.data.dlqCount);
    results.push({ test: '7. 1,000-lead load test', status: 'PASS', detail: `runId=${r7.data.runId}, ${r7.data.leadsPerSecond} leads/s, saved=${saved}` });
  }

  console.log('\n=== QA SUMMARY ===');
  console.table(results);
} finally {
  stopServerTree();
}
