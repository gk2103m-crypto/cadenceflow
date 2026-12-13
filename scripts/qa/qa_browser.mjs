import { spawn, spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const USER_DATA = 'C:\\Users\\pppra\\.gemini\\antigravity\\brain\\39fab417-0e75-46d0-8009-d9516de6a146\\scratch\\chrome_qa_profile';
fs.mkdirSync(USER_DATA, { recursive: true });

const chromeProc = spawn(CHROME, [
  '--headless=new',
  '--disable-gpu',
  '--no-first-run',
  '--no-default-browser-check',
  '--remote-debugging-port=9229',
  `--user-data-dir=${USER_DATA}`,
  'about:blank',
], { stdio: 'ignore' });

async function getWsUrl() {
  for (let i = 0; i < 30; i++) {
    try {
      const r = await fetch('http://127.0.0.1:9229/json/list');
      const list = await r.json();
      const page = list.find((t) => t.type === 'page');
      if (page?.webSocketDebuggerUrl) return page.webSocketDebuggerUrl;
    } catch {}
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error('Chrome CDP did not start');
}

try {
  const wsUrl = await getWsUrl();
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => {
    ws.addEventListener('open', res, { once: true });
    ws.addEventListener('error', rej, { once: true });
  });

  let nextId = 1;
  const pending = new Map();
  const consoleErrors = [];
  const exceptions = [];
  const failedRequests = [];

  ws.addEventListener('message', (evt) => {
    const msg = JSON.parse(evt.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message));
      else resolve(msg.result);
    } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
      consoleErrors.push(msg.params.args?.map((a) => a.value ?? a.description).join(' '));
    } else if (msg.method === 'Runtime.exceptionThrown') {
      exceptions.push(msg.params.exceptionDetails?.text + ': ' + (msg.params.exceptionDetails?.exception?.description || ''));
    } else if (msg.method === 'Log.entryAdded' && msg.params?.entry?.level === 'error') {
      consoleErrors.push(`[Log] ${msg.params.entry.text}`);
    } else if (msg.method === 'Network.responseReceived' && msg.params?.response?.status >= 400) {
      failedRequests.push(`${msg.params.response.status} ${msg.params.response.url}`);
    }
  });

  const cdp = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });

  const evalJs = async (expression) => {
    const res = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (res.exceptionDetails) throw new Error(res.exceptionDetails.text);
    return res.result?.value;
  };

  await cdp('Page.enable');
  await cdp('Runtime.enable');
  await cdp('Log.enable');
  await cdp('Network.enable');

  await cdp('Page.navigate', { url: 'http://127.0.0.1:3000/' });

  // Wait for Dashboard KPIs to render
  let loaded = false;
  for (let i = 0; i < 30; i++) {
    const txt = await evalJs(`document.body.innerText`);
    if (txt && txt.includes('Processed Queue Events') && !txt.includes('Failed to load')) {
      loaded = true;
      break;
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  assert.ok(loaded, 'Dashboard did not render Processed Queue Events');

  const tabs = [
    { label: 'Dashboard', expect: 'Processed Queue Events' },
    { label: 'Leads', expect: 'Customer Directory' },
    { label: 'Workflows', expect: 'Configurable Workflow Graph' },
    { label: 'Queue', expect: 'Partitioned Event Queue Distribution' },
    { label: 'Load Test', expect: 'Load Test Run History' },
    { label: 'Audit Log', expect: 'Automated Action Audit Logs' },
    { label: 'Architecture', expect: 'Event-Driven Customer Journey Orchestration Architecture' },
  ];

  const viewReport = [];
  for (const tab of tabs) {
    const clicked = await evalJs(`(() => {
      const btns = Array.from(document.querySelectorAll('aside nav button'));
      const b = btns.find(el => el.textContent && el.textContent.trim() === ${JSON.stringify(tab.label)});
      if (!b) return false;
      b.click();
      return true;
    })()`);
    assert.ok(clicked, `Sidebar tab ${tab.label} not found`);
    await new Promise((r) => setTimeout(r, 1200));
    const text = await evalJs(`document.querySelector('main')?.innerText || ''`);
    const hasExpected = text.includes(tab.expect);
    viewReport.push({ tab: tab.label, rendered: hasExpected, textLen: text.length });
    assert.ok(hasExpected, `Tab ${tab.label} missing expected text: ${tab.expect}`);
  }

  console.table(viewReport);
  console.log('CONSOLE_ERRORS:', consoleErrors.length, consoleErrors);
  console.log('PAGE_EXCEPTIONS:', exceptions.length, exceptions);
  console.log('FAILED_REQUESTS:', failedRequests.length, failedRequests);

  assert.equal(consoleErrors.length, 0, `Console errors found: ${consoleErrors.join('; ')}`);
  assert.equal(exceptions.length, 0, `Page exceptions found: ${exceptions.join('; ')}`);
  assert.equal(failedRequests.length, 0, `Failed HTTP requests found: ${failedRequests.join('; ')}`);

  ws.close();
} finally {
  if (chromeProc.pid) {
    spawnSync('taskkill', ['/F', '/T', '/PID', String(chromeProc.pid)], { stdio: 'ignore' });
  }
}
