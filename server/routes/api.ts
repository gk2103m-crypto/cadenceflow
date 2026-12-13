import { GoogleGenAI, Type } from '@google/genai';
import { Router, type NextFunction, type Request, type Response } from 'express';
import type { AssignmentRule, CallOutcome, WorkflowDefinition } from '../../shared/types.ts';
import { getConfiguredGeminiModel } from '../engine/aiClassifier.ts';
import { orchestrator, type ChannelWebhookInput, type LeadCaptureInput } from '../engine/orchestrator.ts';

export const apiRouter = Router();

apiRouter.use(async (_req: Request, _res: Response, next: NextFunction) => {
  try {
    await orchestrator.ensureReady();
    next();
  } catch (err) {
    next(err);
  }
});

apiRouter.get('/health', (_req: Request, res: Response) => {
  res.json({
    ok: true,
    storageMode: orchestrator.getStorageMode(),
    queueMode: orchestrator.getQueueMode(),
    timestamp: new Date().toISOString(),
  });
});

apiRouter.get('/state', async (req: Request, res: Response) => {
  try {
    const limitRaw = Number(req.query.limit || 120);
    const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 1500) : 120;
    const snapshot = await orchestrator.getSnapshot(limit);
    res.json(snapshot);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load state' });
  }
});

apiRouter.get('/stream', (req: Request, res: Response) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  const onStateChanged = (payload: { timestamp: string }) => {
    res.write(`event: state_changed\ndata: ${JSON.stringify(payload)}\n\n`);
  };
  const onLoadProgress = (payload: unknown) => {
    res.write(`event: load_test_progress\ndata: ${JSON.stringify(payload)}\n\n`);
  };
  const onLoadCompleted = (payload: unknown) => {
    res.write(`event: load_test_completed\ndata: ${JSON.stringify(payload)}\n\n`);
  };

  orchestrator.on('state_changed', onStateChanged);
  orchestrator.on('load_test_progress', onLoadProgress);
  orchestrator.on('load_test_completed', onLoadCompleted);
  const heartbeat = setInterval(() => {
    res.write(': ping\n\n');
  }, 15000);

  req.on('close', () => {
    clearInterval(heartbeat);
    orchestrator.off('state_changed', onStateChanged);
    orchestrator.off('load_test_progress', onLoadProgress);
    orchestrator.off('load_test_completed', onLoadCompleted);
  });
});

apiRouter.get('/leads/:id', async (req: Request, res: Response) => {
  try {
    const detail = await orchestrator.getLeadDetail(String(req.params.id));
    if (!detail) {
      res.status(404).json({ error: 'Lead not found' });
      return;
    }
    res.json(detail);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load lead detail' });
  }
});

apiRouter.post('/leads', async (req: Request, res: Response) => {
  try {
    const body = req.body as Partial<LeadCaptureInput>;
    if (!body || typeof body.name !== 'string' || typeof body.email !== 'string') {
      res.status(400).json({ error: 'name and email are required strings' });
      return;
    }
    const result = await orchestrator.captureLead({
      name: body.name,
      email: body.email,
      phone: typeof body.phone === 'string' ? body.phone : '',
      company: typeof body.company === 'string' ? body.company : undefined,
      region: body.region,
      source: body.source,
      score: body.score,
      estimatedValue: body.estimatedValue,
      idempotencyKey: body.idempotencyKey,
      workflowId: body.workflowId,
      autoCompleteVoiceOutcome: body.autoCompleteVoiceOutcome,
      simulateFailureOnce: Boolean(body.simulateFailureOnce),
      simulatePermanentFailure: Boolean(body.simulatePermanentFailure),
      fastMode: Boolean(body.fastMode),
      loadRunId: typeof body.loadRunId === 'string' ? body.loadRunId : undefined,
      loadOutcomeType:
        typeof body.loadOutcomeType === 'string' ? body.loadOutcomeType : undefined,
    });
    res.status(result.deduplicated ? 200 : 202).json(result);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to capture lead' });
  }
});

apiRouter.post('/webhooks/channel', async (req: Request, res: Response) => {
  try {
    const body = req.body as Partial<ChannelWebhookInput>;
    if (
      !body ||
      typeof body.leadId !== 'string' ||
      typeof body.channel !== 'string' ||
      typeof body.eventType !== 'string' ||
      typeof body.idempotencyKey !== 'string'
    ) {
      res.status(400).json({
        error: 'leadId, channel, eventType, and idempotencyKey are required',
      });
      return;
    }
    const result = await orchestrator.handleChannelWebhook({
      leadId: body.leadId,
      channel: body.channel as ChannelWebhookInput['channel'],
      eventType: body.eventType,
      sequence: Number(body.sequence ?? 1),
      idempotencyKey: body.idempotencyKey,
      callSessionId: body.callSessionId,
      callOutcome: body.callOutcome,
      transcript: body.transcript,
      messageText: body.messageText,
      executionId: body.executionId,
      bufferIfOutOfOrder: Boolean(body.bufferIfOutOfOrder),
    });
    res.status(result.status === 'DEDUPLICATED' ? 200 : 202).json(result);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Webhook processing error' });
  }
});

apiRouter.post('/executions/:id/pause', async (req: Request, res: Response) => {
  try {
    const exec = await orchestrator.pauseExecution(String(req.params.id));
    res.json(exec);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Pause failed' });
  }
});

apiRouter.post('/executions/:id/resume', async (req: Request, res: Response) => {
  try {
    const exec = await orchestrator.resumeExecution(String(req.params.id));
    res.json(exec);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Resume failed' });
  }
});

apiRouter.post('/executions/:id/cancel', async (req: Request, res: Response) => {
  try {
    const exec = await orchestrator.cancelExecution(String(req.params.id));
    res.json(exec);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Cancel failed' });
  }
});

apiRouter.post('/executions/:id/inject-failure', async (req: Request, res: Response) => {
  try {
    const reason =
      typeof req.body?.reason === 'string'
        ? req.body.reason
        : 'Injected carrier 503 failure for DLQ recovery verification';
    const exec = await orchestrator.injectFailureToDLQ(String(req.params.id), reason);
    res.json(exec);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failure injection error' });
  }
});

apiRouter.post('/executions/:id/recover', async (req: Request, res: Response) => {
  try {
    const exec = await orchestrator.recoverFromDLQ(String(req.params.id));
    res.json(exec);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Recovery failed' });
  }
});

apiRouter.post('/executions/:id/advance', async (req: Request, res: Response) => {
  try {
    const outcome = req.body?.callOutcome as CallOutcome | undefined;
    const exec = await orchestrator.advanceWaitingExecution(String(req.params.id), outcome);
    res.json(exec);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Advance failed' });
  }
});

apiRouter.put('/workflows/:id', async (req: Request, res: Response) => {
  try {
    const patch = req.body as Partial<WorkflowDefinition>;
    const updated = await orchestrator.updateWorkflow(String(req.params.id), patch);
    res.json(updated);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Workflow update failed' });
  }
});

apiRouter.put('/rules', async (req: Request, res: Response) => {
  try {
    const rules = req.body?.rules as AssignmentRule[];
    if (!Array.isArray(rules)) {
      res.status(400).json({ error: 'rules array required' });
      return;
    }
    res.json(await orchestrator.updateRules(rules));
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Rules update failed' });
  }
});

apiRouter.post('/workflows/scan-inactive', async (req: Request, res: Response) => {
  try {
    const days = Number(req.body?.inactivityDays ?? 7);
    const result = await orchestrator.scanInactiveLeads(Number.isFinite(days) ? days : 7);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Inactivity scan failed' });
  }
});

apiRouter.post('/demos/reset', async (_req: Request, res: Response) => {
  try {
    await orchestrator.resetToDemoState();
    res.json(await orchestrator.getSnapshot());
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Reset failed' });
  }
});

apiRouter.post('/demos/simulate-conflict', async (_req: Request, res: Response) => {
  try {
    const result = await orchestrator.simulateLiveConflict();
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Conflict simulation failed' });
  }
});

apiRouter.post('/demos/simulate-out-of-order', async (_req: Request, res: Response) => {
  try {
    const result = await orchestrator.simulateOutOfOrderSequence();
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'OOO simulation failed' });
  }
});

apiRouter.post('/load-test', async (req: Request, res: Response) => {
  try {
    const rawCount = Number(req.body?.count ?? 1000);
    const count = Math.max(10, Math.min(2500, Number.isFinite(rawCount) ? rawCount : 1000));
    if (req.body?.async === true) {
      void orchestrator.runLoadTest(count).catch((err) => {
        console.error('[load-test] background execution failed:', err);
        orchestrator.emit('load_test_progress', {
          runId: 'error',
          phase: 'FAILED',
          totalLeads: count,
          sentLeads: 0,
          completedLeads: 0,
          activeExecutions: 0,
          queuedJobs: 0,
          deduplicatedCount: 0,
          conflictsResolved: 0,
          reorderedCount: 0,
          dlqCount: 0,
          elapsedMs: 0,
          leadsPerSecond: 0,
          error: err instanceof Error ? err.message : 'Load test failed',
        });
      });
      res.status(202).json({ started: true, count });
      return;
    }
    const report = await orchestrator.runLoadTest(count);
    res.json(report);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Load test failed' });
  }
});

apiRouter.post('/ai/analyze-outcome', async (req: Request, res: Response) => {
  try {
    const transcript = typeof req.body?.transcript === 'string' ? req.body.transcript.trim() : '';
    const whatsappMessage =
      typeof req.body?.whatsappMessage === 'string' ? req.body.whatsappMessage.trim() : '';

    if (!transcript && !whatsappMessage) {
      res.status(400).json({ error: 'Provide a call transcript or WhatsApp message to analyze' });
      return;
    }

    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      res.status(503).json({
        error:
          'GEMINI_API_KEY is not configured in environment secrets. Add it in Settings > Secrets to run live AI transcript analysis.',
      });
      return;
    }

    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });

    const response = await ai.models.generateContent({
      model: getConfiguredGeminiModel(),
      contents: `Analyze this customer lifecycle interaction and classify the next orchestration action.
Voice Call Transcript: ${transcript || 'N/A'}
Concurrent WhatsApp Message: ${whatsappMessage || 'N/A'}`,
      config: {
        systemInstruction:
          'You are a customer journey orchestration classifier. Return structured JSON classifying call outcome, sentiment, recommended next workflow action, and whether an active voice call should be preempted.',
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            outcome: {
              type: Type.STRING,
              description:
                'One of INTERESTED, CALLBACK_REQUESTED, VOICEMAIL, NO_ANSWER, NOT_INTERESTED, PREEMPTED_BY_WHATSAPP',
            },
            sentiment: {
              type: Type.STRING,
              description: 'One of POSITIVE, NEUTRAL, NEGATIVE',
            },
            recommendedAction: {
              type: Type.STRING,
              description: 'Concise next orchestration step in plain English',
            },
            preemptVoiceCall: {
              type: Type.BOOLEAN,
              description: 'True if WhatsApp message indicates voice call should end and pivot to text',
            },
            draftWhatsAppReply: {
              type: Type.STRING,
              description: 'Single unified non-duplicate WhatsApp reply if appropriate',
            },
          },
          required: ['outcome', 'sentiment', 'recommendedAction', 'preemptVoiceCall', 'draftWhatsAppReply'],
        },
      },
    });

    const parsed = JSON.parse((response.text ?? '{}').trim());
    res.json(parsed);
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Gemini outcome analysis request failed',
    });
  }
});
