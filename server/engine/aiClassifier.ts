import { GoogleGenAI, Type } from '@google/genai';
import type { CallOutcome, ConflictResolutionRecord } from '../../shared/types.ts';

export type ClassificationSource = 'gemini' | 'rules';

export interface OutcomeClassificationResult {
  label: CallOutcome;
  confidence: number;
  reasoning: string;
  source: ClassificationSource;
  model?: string;
}

export interface WhatsAppIntentClassificationResult {
  label: ConflictResolutionRecord['detectedIntent'];
  confidence: number;
  reasoning: string;
  source: ClassificationSource;
  model?: string;
  recommendedPolicy?: ConflictResolutionRecord['policyApplied'];
}

const VALID_CALL_OUTCOMES: CallOutcome[] = [
  'INTERESTED',
  'CALLBACK_REQUESTED',
  'VOICEMAIL',
  'NO_ANSWER',
  'NOT_INTERESTED',
  'PREEMPTED_BY_WHATSAPP',
  'FAILED',
];

const VALID_WA_INTENTS: ConflictResolutionRecord['detectedIntent'][] = [
  'DEFER_TO_TEXT',
  'HIGH_INTENT_BUY',
  'OPT_OUT',
  'GENERAL_QUESTION',
];

const VALID_POLICIES: ConflictResolutionRecord['policyApplied'][] = [
  'PREEMPT_CALL_AND_PIVOT',
  'INJECT_CONTEXT_SUPPRESS_DUPLICATE',
  'OPT_OUT_HALT_ALL',
];

const DEFAULT_GEMINI_MODEL = 'gemini-4-hydrogen';
const GEMINI_TIMEOUT_MS = 6500;

export function getConfiguredGeminiModel(): string {
  return process.env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL;
}

let cachedClient: { apiKey: string; client: GoogleGenAI } | null = null;

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) return null;
  if (cachedClient && cachedClient.apiKey === apiKey) {
    return cachedClient.client;
  }
  const client = new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
  cachedClient = { apiKey, client };
  return client;
}

function clampConfidence(val: unknown, fallback = 0.8): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.round(Math.max(0, Math.min(1, n)) * 100) / 100;
}

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Gemini request timed out after ${ms}ms`)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function classifyCallOutcomeByRules(
  transcript: string | null | undefined,
  fallbackOutcome: CallOutcome
): OutcomeClassificationResult {
  const lower = (transcript || '').toLowerCase();
  let label: CallOutcome = fallbackOutcome;
  let confidence = 0.86;
  let reasoning = `Rule engine confirmed outcome ${fallbackOutcome} from carrier signal.`;

  if (lower.trim()) {
    if (/(voicemail|leave a message|after the tone|automated carrier)/.test(lower)) {
      label = 'VOICEMAIL';
      confidence = 0.94;
      reasoning = 'Matched voicemail carrier indicator in call transcript.';
    } else if (/(no answer|no pickup|unanswered|rang for)/.test(lower)) {
      label = 'NO_ANSWER';
      confidence = 0.92;
      reasoning = 'Matched unanswered ring indicator in call transcript.';
    } else if (/(callback|call me back|call back|in \d+ minutes|after standup|reschedule)/.test(lower)) {
      label = 'CALLBACK_REQUESTED';
      confidence = 0.9;
      reasoning = 'Matched explicit callback window request in call transcript.';
    } else if (/(not interested|no thanks|stop calling|renewed.*contract|remove me)/.test(lower)) {
      label = 'NOT_INTERESTED';
      confidence = 0.91;
      reasoning = 'Matched explicit decline or competitor lock-in phrase in call transcript.';
    } else if (/(preempted|whatsapp)/.test(lower)) {
      label = 'PREEMPTED_BY_WHATSAPP';
      confidence = 0.93;
      reasoning = 'Matched mid-call WhatsApp preemption signal in transcript.';
    } else if (/(sip.*timeout|trunk.*fail|carrier error|failed)/.test(lower)) {
      label = 'FAILED';
      confidence = 0.92;
      reasoning = 'Matched carrier failure diagnostic in call transcript.';
    } else if (/(budget|approved|demo|pricing|interested|speak.*executive|rollout|ready to move)/.test(lower)) {
      label = 'INTERESTED';
      confidence = 0.91;
      reasoning = 'Matched buying intent and engagement signals in call transcript.';
    }
  }

  return {
    label,
    confidence,
    reasoning,
    source: 'rules',
  };
}

export async function classifyCallOutcome(input: {
  transcript?: string | null;
  fallbackOutcome: CallOutcome;
  leadName?: string;
  company?: string;
  loadTestMode?: boolean;
}): Promise<OutcomeClassificationResult> {
  const ruleResult = classifyCallOutcomeByRules(input.transcript, input.fallbackOutcome);
  const transcript = (input.transcript || '').trim();

  if (input.loadTestMode || !transcript) {
    return ruleResult;
  }

  const client = getGeminiClient();
  if (!client) {
    return ruleResult;
  }

  const model = getConfiguredGeminiModel();
  try {
    const response = await withTimeout(
      client.models.generateContent({
        model,
        contents: `Classify this customer voice call transcript into one lifecycle outcome.
Lead: ${input.leadName || 'Unknown'} (${input.company || 'Unknown'})
Reported Carrier/Simulation Signal: ${input.fallbackOutcome}
Call Transcript: "${transcript}"`,
        config: {
          systemInstruction:
            'You are a customer lifecycle orchestration classifier. Classify the voice call transcript strictly into one of INTERESTED, CALLBACK_REQUESTED, VOICEMAIL, NO_ANSWER, NOT_INTERESTED, PREEMPTED_BY_WHATSAPP, or FAILED. Return a calibrated confidence between 0 and 1 and a concise 1-sentence reasoning.',
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              label: {
                type: Type.STRING,
                description:
                  'One of INTERESTED, CALLBACK_REQUESTED, VOICEMAIL, NO_ANSWER, NOT_INTERESTED, PREEMPTED_BY_WHATSAPP, FAILED',
              },
              confidence: {
                type: Type.NUMBER,
                description: 'Calibrated confidence score from 0.0 to 1.0',
              },
              reasoning: {
                type: Type.STRING,
                description: 'Concise 1-sentence explanation grounded in the transcript',
              },
            },
            required: ['label', 'confidence', 'reasoning'],
          },
        },
      }),
      GEMINI_TIMEOUT_MS
    );

    const parsed = JSON.parse((response.text ?? '{}').trim()) as {
      label?: string;
      confidence?: number;
      reasoning?: string;
    };
    const normalizedLabel = String(parsed.label || '').trim().toUpperCase() as CallOutcome;
    if (!VALID_CALL_OUTCOMES.includes(normalizedLabel)) {
      return ruleResult;
    }

    return {
      label: normalizedLabel,
      confidence: clampConfidence(parsed.confidence, 0.88),
      reasoning:
        typeof parsed.reasoning === 'string' && parsed.reasoning.trim()
          ? parsed.reasoning.trim()
          : `Gemini classified transcript as ${normalizedLabel}.`,
      source: 'gemini',
      model,
    };
  } catch {
    return ruleResult;
  }
}

export function detectWhatsAppIntentByRules(message: string): {
  result: WhatsAppIntentClassificationResult;
  isAmbiguous: boolean;
} {
  const lower = message.toLowerCase();
  const isOptOut = /(stop|unsubscribe|do not call|opt out|remove me|never call)/.test(lower);
  const isDefer = /(meeting|busy|text|whatsapp|message me|send.*detail|can't talk|cannot talk)/.test(lower);
  const isBuy = /(buy|pricing|contract|demo|ready|sign up|quote)/.test(lower);
  const matchCount = [isOptOut, isDefer, isBuy].filter(Boolean).length;

  if (isOptOut) {
    return {
      isAmbiguous: matchCount > 1,
      result: {
        label: 'OPT_OUT',
        confidence: matchCount > 1 ? 0.78 : 0.95,
        reasoning: 'Matched explicit opt-out / stop-contact keyword in WhatsApp message.',
        source: 'rules',
        recommendedPolicy: 'OPT_OUT_HALT_ALL',
      },
    };
  }

  if (isDefer) {
    return {
      isAmbiguous: matchCount > 1,
      result: {
        label: 'DEFER_TO_TEXT',
        confidence: matchCount > 1 ? 0.72 : 0.9,
        reasoning: 'Matched request to defer live voice call and continue over WhatsApp text.',
        source: 'rules',
        recommendedPolicy: 'PREEMPT_CALL_AND_PIVOT',
      },
    };
  }

  if (isBuy) {
    return {
      isAmbiguous: matchCount > 1,
      result: {
        label: 'HIGH_INTENT_BUY',
        confidence: 0.89,
        reasoning: 'Matched commercial buying/pricing/demo intent keyword in WhatsApp message.',
        source: 'rules',
        recommendedPolicy: 'PREEMPT_CALL_AND_PIVOT',
      },
    };
  }

  return {
    isAmbiguous: true,
    result: {
      label: 'GENERAL_QUESTION',
      confidence: 0.6,
      reasoning: 'No deterministic intent keyword matched; classified as general WhatsApp inquiry.',
      source: 'rules',
      recommendedPolicy: 'INJECT_CONTEXT_SUPPRESS_DUPLICATE',
    },
  };
}

export async function classifyWhatsAppIntent(input: {
  message: string;
  inChannelConflict?: boolean;
  activeCallSessionId?: string | null;
  conflictPolicyHint?: ConflictResolutionRecord['policyApplied'];
  leadName?: string;
  loadTestMode?: boolean;
}): Promise<WhatsAppIntentClassificationResult> {
  const { result: ruleResult, isAmbiguous } = detectWhatsAppIntentByRules(input.message);

  // Use deterministic rules in load-test mode, or when a standalone (non-conflict) message is unambiguous.
  if (input.loadTestMode || (!input.inChannelConflict && !isAmbiguous)) {
    return ruleResult;
  }

  const client = getGeminiClient();
  if (!client || !input.message.trim()) {
    return ruleResult;
  }

  const model = getConfiguredGeminiModel();
  try {
    const response = await withTimeout(
      client.models.generateContent({
        model,
        contents: `Classify this inbound WhatsApp customer message${
          input.inChannelConflict
            ? ` received mid-call during active AI Voice session ${input.activeCallSessionId || 'active'}`
            : ''
        }.
Lead: ${input.leadName || 'Customer'}
Workflow Default Conflict Policy: ${input.conflictPolicyHint || 'PREEMPT_CALL_AND_PIVOT'}
WhatsApp Message: "${input.message}"`,
        config: {
          systemInstruction:
            'You are a customer journey conflict arbiter and WhatsApp intent classifier. Classify the customer intent strictly into one of OPT_OUT, DEFER_TO_TEXT, HIGH_INTENT_BUY, or GENERAL_QUESTION, recommend one conflict policy (OPT_OUT_HALT_ALL, PREEMPT_CALL_AND_PIVOT, or INJECT_CONTEXT_SUPPRESS_DUPLICATE), provide calibrated confidence 0..1, and write a concise 1-sentence reasoning.',
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              label: {
                type: Type.STRING,
                description: 'One of OPT_OUT, DEFER_TO_TEXT, HIGH_INTENT_BUY, GENERAL_QUESTION',
              },
              confidence: {
                type: Type.NUMBER,
                description: 'Calibrated confidence score from 0.0 to 1.0',
              },
              reasoning: {
                type: Type.STRING,
                description: 'Concise 1-sentence explanation grounded in the WhatsApp message',
              },
              recommendedPolicy: {
                type: Type.STRING,
                description:
                  'One of PREEMPT_CALL_AND_PIVOT, INJECT_CONTEXT_SUPPRESS_DUPLICATE, OPT_OUT_HALT_ALL',
              },
            },
            required: ['label', 'confidence', 'reasoning', 'recommendedPolicy'],
          },
        },
      }),
      GEMINI_TIMEOUT_MS
    );

    const parsed = JSON.parse((response.text ?? '{}').trim()) as {
      label?: string;
      confidence?: number;
      reasoning?: string;
      recommendedPolicy?: string;
    };

    const normalizedLabel = String(parsed.label || '')
      .trim()
      .toUpperCase() as ConflictResolutionRecord['detectedIntent'];
    if (!VALID_WA_INTENTS.includes(normalizedLabel)) {
      return ruleResult;
    }

    const rawPolicy = String(parsed.recommendedPolicy || '')
      .trim()
      .toUpperCase() as ConflictResolutionRecord['policyApplied'];
    const recommendedPolicy =
      normalizedLabel === 'OPT_OUT'
        ? 'OPT_OUT_HALT_ALL'
        : VALID_POLICIES.includes(rawPolicy)
        ? rawPolicy
        : ruleResult.recommendedPolicy;

    return {
      label: normalizedLabel,
      confidence: clampConfidence(parsed.confidence, 0.87),
      reasoning:
        typeof parsed.reasoning === 'string' && parsed.reasoning.trim()
          ? parsed.reasoning.trim()
          : `Gemini classified WhatsApp intent as ${normalizedLabel}.`,
      source: 'gemini',
      model,
      recommendedPolicy,
    };
  } catch {
    return ruleResult;
  }
}
