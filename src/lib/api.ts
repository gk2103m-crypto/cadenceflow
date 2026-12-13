import type {
  AssignmentRule,
  AuditLogEntry,
  CallOutcome,
  ConflictResolutionRecord,
  CustomerTimelineEvent,
  Lead,
  LeadSource,
  LoadTestReport,
  OrchestratorStateSnapshot,
  Region,
  WorkflowDefinition,
  WorkflowExecution,
} from '../../shared/types';

async function requestJson<T>(url: string, options?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data?.error || `Request failed (${res.status})`);
  }
  return data as T;
}

export const api = {
  getState: (limit = 120) =>
    requestJson<OrchestratorStateSnapshot>(`/api/state?limit=${limit}`),

  getLeadDetail: (leadId: string) =>
    requestJson<{
      lead: Lead;
      executions: WorkflowExecution[];
      timeline: CustomerTimelineEvent[];
      auditLogs: AuditLogEntry[];
      conflicts: ConflictResolutionRecord[];
    }>(`/api/leads/${encodeURIComponent(leadId)}`),

  captureLead: (payload: {
    name: string;
    email: string;
    phone: string;
    company?: string;
    region?: Region;
    source?: LeadSource;
    score?: number;
    estimatedValue?: number;
    idempotencyKey?: string;
    workflowId?: string;
    autoCompleteVoiceOutcome?: CallOutcome;
    simulateFailureOnce?: boolean;
  }) =>
    requestJson<{ lead: Lead; execution: WorkflowExecution | null; deduplicated: boolean }>(
      '/api/leads',
      { method: 'POST', body: JSON.stringify(payload) }
    ),

  sendWebhook: (payload: {
    leadId: string;
    channel: 'VOICE_AI' | 'WHATSAPP' | 'CRM';
    eventType: string;
    sequence: number;
    idempotencyKey: string;
    callOutcome?: CallOutcome;
    transcript?: string;
    messageText?: string;
    executionId?: string;
    bufferIfOutOfOrder?: boolean;
  }) =>
    requestJson<{
      status: string;
      conflict?: ConflictResolutionRecord;
    }>('/api/webhooks/channel', { method: 'POST', body: JSON.stringify(payload) }),

  pauseExecution: (id: string) =>
    requestJson<WorkflowExecution>(`/api/executions/${encodeURIComponent(id)}/pause`, {
      method: 'POST',
    }),

  resumeExecution: (id: string) =>
    requestJson<WorkflowExecution>(`/api/executions/${encodeURIComponent(id)}/resume`, {
      method: 'POST',
    }),

  cancelExecution: (id: string) =>
    requestJson<WorkflowExecution>(`/api/executions/${encodeURIComponent(id)}/cancel`, {
      method: 'POST',
    }),

  injectFailure: (id: string) =>
    requestJson<WorkflowExecution>(`/api/executions/${encodeURIComponent(id)}/inject-failure`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  recoverExecution: (id: string) =>
    requestJson<WorkflowExecution>(`/api/executions/${encodeURIComponent(id)}/recover`, {
      method: 'POST',
    }),

  advanceExecution: (id: string, callOutcome?: CallOutcome) =>
    requestJson<WorkflowExecution>(`/api/executions/${encodeURIComponent(id)}/advance`, {
      method: 'POST',
      body: JSON.stringify({ callOutcome }),
    }),

  updateWorkflow: (id: string, patch: Partial<WorkflowDefinition>) =>
    requestJson<WorkflowDefinition>(`/api/workflows/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),

  updateRules: (rules: AssignmentRule[]) =>
    requestJson<AssignmentRule[]>('/api/rules', {
      method: 'PUT',
      body: JSON.stringify({ rules }),
    }),

  scanInactive: (inactivityDays = 7) =>
    requestJson<{ scanned: number; triggered: number; leadIds: string[] }>(
      '/api/workflows/scan-inactive',
      { method: 'POST', body: JSON.stringify({ inactivityDays }) }
    ),

  resetDemos: () =>
    requestJson<OrchestratorStateSnapshot>('/api/demos/reset', { method: 'POST' }),

  simulateConflict: () =>
    requestJson<{ lead: Lead; conflict?: ConflictResolutionRecord }>(
      '/api/demos/simulate-conflict',
      { method: 'POST' }
    ),

  simulateOutOfOrder: () =>
    requestJson<{ lead: Lead; steps: string[] }>('/api/demos/simulate-out-of-order', {
      method: 'POST',
    }),

  runLoadTest: (count = 1000) =>
    requestJson<LoadTestReport>('/api/load-test', {
      method: 'POST',
      body: JSON.stringify({ count }),
    }),

  startLoadTestAsync: (count = 1000) =>
    requestJson<{ started: boolean; count: number }>('/api/load-test', {
      method: 'POST',
      body: JSON.stringify({ count, async: true }),
    }),

  analyzeOutcomeWithAI: (payload: { transcript?: string; whatsappMessage?: string }) =>
    requestJson<{
      outcome: string;
      sentiment: string;
      recommendedAction: string;
      preemptVoiceCall: boolean;
      draftWhatsAppReply: string;
    }>('/api/ai/analyze-outcome', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
};
