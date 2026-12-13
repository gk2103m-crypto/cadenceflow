import crypto from 'crypto';
import type { Pool } from 'pg';
import { PgBoss, type JobResult } from 'pg-boss';
import type { QueueTopic } from '../../shared/types.ts';

export interface EnqueueOptions {
  retryLimit?: number;
  retryDelay?: number;
  retryBackoff?: boolean;
  retryDelayMax?: number;
  singletonKey?: string;
  startAfter?: Date | number;
}

export interface WorkerJob<T = Record<string, unknown>> {
  id: string;
  name: QueueTopic;
  data: T;
  retryCount: number;
}

export type QueueJobHandler<T = Record<string, unknown>> = (
  job: WorkerJob<T>
) => Promise<void>;

export interface BatchJobOutcome {
  id: string;
  status: 'completed' | 'failed';
  error?: string;
}

export type QueueBatchHandler<T = Record<string, unknown>> = (
  jobs: WorkerJob<T>[]
) => Promise<BatchJobOutcome[]>;

export interface QueueDriver {
  readonly mode: 'pg-boss' | 'in-process';
  start(): Promise<void>;
  stop(): Promise<void>;
  registerWorker<T = Record<string, unknown>>(
    topic: QueueTopic,
    concurrency: number,
    handler: QueueJobHandler<T>
  ): void;
  registerBatchWorker<T = Record<string, unknown>>(
    topic: QueueTopic,
    concurrency: number,
    batchSize: number,
    handler: QueueBatchHandler<T>
  ): void;
  enqueue<T extends object>(
    topic: QueueTopic,
    data: T,
    options?: EnqueueOptions
  ): Promise<string | null>;
  enqueueBatch<T extends object>(
    topic: QueueTopic,
    items: Array<{ data: T; options?: EnqueueOptions }>
  ): Promise<void>;
  enqueueAfter<T extends object>(
    topic: QueueTopic,
    data: T,
    delayMs: number,
    options?: EnqueueOptions
  ): Promise<string | null>;
  hasQueuedJob(topic: QueueTopic, singletonKey: string): Promise<boolean>;
  purgeAll(): Promise<void>;
}

const WORKER_TOPICS: QueueTopic[] = [
  'lead.ingest',
  'workflow.commands',
  'channel.webhooks',
  'timers.delayed',
];

export class PgBossQueueDriver implements QueueDriver {
  public readonly mode = 'pg-boss' as const;
  private boss: PgBoss;
  private workers: Array<{
    topic: QueueTopic;
    concurrency: number;
    batchSize: number;
    singleHandler?: QueueJobHandler<any>;
    batchHandler?: QueueBatchHandler<any>;
  }> = [];
  private topicWorkerIds = new Map<QueueTopic, string[]>();
  private started = false;

  constructor(databaseUrl: string, sharedPool?: Pool) {
    const isLocal =
      databaseUrl.includes('localhost') || databaseUrl.includes('127.0.0.1');
    this.boss = new PgBoss(
      sharedPool
        ? {
            db: {
              executeSql: (text: string, values?: unknown[]) =>
                sharedPool.query(text, values),
              poolCounts: () => ({
                max: sharedPool.options.max ?? 12,
                total: sharedPool.totalCount,
                idle: sharedPool.idleCount,
                waiting: sharedPool.waitingCount,
              }),
            },
            useListenNotify: false,
            monitorIntervalSeconds: 30,
          }
        : {
            connectionString: databaseUrl,
            ssl: isLocal ? false : { rejectUnauthorized: false },
            max: 4,
            useListenNotify: false,
            monitorIntervalSeconds: 30,
          }
    );
    this.boss.on('error', (err) => {
      console.error('[pg-boss] runtime error:', err);
    });
  }

  public registerWorker<T = Record<string, unknown>>(
    topic: QueueTopic,
    concurrency: number,
    handler: QueueJobHandler<T>
  ): void {
    this.workers.push({ topic, concurrency, batchSize: 1, singleHandler: handler });
  }

  public registerBatchWorker<T = Record<string, unknown>>(
    topic: QueueTopic,
    concurrency: number,
    batchSize: number,
    handler: QueueBatchHandler<T>
  ): void {
    this.workers.push({ topic, concurrency, batchSize, batchHandler: handler });
  }

  private notifyTopicWorkers(topic: QueueTopic): void {
    if (!this.started) return;
    const ids = this.topicWorkerIds.get(topic);
    if (!ids || ids.length === 0) return;
    for (const id of ids) {
      this.boss.notifyWorker(id);
    }
  }

  public async start(): Promise<void> {
    if (this.started) return;
    await this.boss.start();

    await this.boss.createQueue('dlq.failed', {
      retryLimit: 0,
      retentionSeconds: 60 * 60 * 24 * 14,
      deleteAfterSeconds: 60 * 60 * 24 * 7,
    });

    for (const topic of WORKER_TOPICS) {
      await this.boss.createQueue(topic, {
        deadLetter: 'dlq.failed',
        retryLimit: 3,
        retryBackoff: true,
        retryDelay: 1,
        retryDelayMax: 15,
        retentionSeconds: 60 * 60 * 24 * 7,
        deleteAfterSeconds: 60 * 60 * 24 * 3,
      });
    }

    for (const w of this.workers) {
      if (w.batchHandler && w.batchSize > 1) {
        const batchHandler = w.batchHandler;
        await this.boss.work(
          w.topic,
          {
            localConcurrency: w.concurrency,
            batchSize: w.batchSize,
            burstWhenBatchFull: true,
            perJobResults: true,
            pollingIntervalSeconds: 0.75,
          },
          async (jobs): Promise<JobResult[]> => {
            const mapped: WorkerJob<any>[] = jobs.map((job) => ({
              id: job.id,
              name: w.topic,
              data: job.data as Record<string, unknown>,
              retryCount: job.retryCount,
            }));
            const outcomes = await batchHandler(mapped);
            const map = new Map(outcomes.map((o) => [o.id, o]));
            return jobs.map((job): JobResult => {
              const res = map.get(job.id);
              if (!res || res.status === 'failed') {
                return {
                  id: job.id,
                  status: 'failed',
                  output: { message: res?.error || 'Job failed in batch handler' },
                };
              }
              return { id: job.id, status: 'completed' };
            });
          }
        );
      } else if (w.singleHandler) {
        const singleHandler = w.singleHandler;
        await this.boss.work(
          w.topic,
          {
            localConcurrency: w.concurrency,
            batchSize: 1,
            pollingIntervalSeconds: 0.75,
          },
          async (jobs) => {
            for (const job of jobs) {
              await singleHandler({
                id: job.id,
                name: w.topic,
                data: job.data as Record<string, unknown>,
                retryCount: job.retryCount,
              });
            }
          }
        );
      }
    }

    const wip = this.boss.getWipData();
    this.topicWorkerIds.clear();
    for (const info of wip) {
      const t = info.name as QueueTopic;
      const list = this.topicWorkerIds.get(t) || [];
      list.push(info.id);
      this.topicWorkerIds.set(t, list);
    }

    this.started = true;
  }

  public async stop(): Promise<void> {
    if (!this.started) return;
    await this.boss.stop({ graceful: true, timeout: 5000 });
    this.topicWorkerIds.clear();
    this.started = false;
  }

  public async enqueue<T extends object>(
    topic: QueueTopic,
    data: T,
    options?: EnqueueOptions
  ): Promise<string | null> {
    const jobId = await this.boss.send(topic, data, {
      retryLimit: options?.retryLimit ?? 3,
      retryDelay: options?.retryDelay ?? 1,
      retryBackoff: options?.retryBackoff ?? true,
      retryDelayMax: options?.retryDelayMax ?? 15,
      singletonKey: options?.singletonKey,
      startAfter: options?.startAfter,
      deadLetter: topic === 'dlq.failed' ? undefined : 'dlq.failed',
    });
    if (!options?.startAfter) {
      this.notifyTopicWorkers(topic);
    }
    return jobId;
  }

  public async enqueueBatch<T extends object>(
    topic: QueueTopic,
    items: Array<{ data: T; options?: EnqueueOptions }>
  ): Promise<void> {
    if (items.length === 0) return;
    const chunkSize = 200;
    for (let i = 0; i < items.length; i += chunkSize) {
      const chunk = items.slice(i, i + chunkSize);
      const jobs = chunk.map((item) => ({
        data: item.data,
        retryLimit: item.options?.retryLimit ?? 3,
        retryDelay: item.options?.retryDelay ?? 1,
        retryBackoff: item.options?.retryBackoff ?? true,
        retryDelayMax: item.options?.retryDelayMax ?? 15,
        singletonKey: item.options?.singletonKey,
        startAfter: item.options?.startAfter,
        deadLetter: topic === 'dlq.failed' ? undefined : 'dlq.failed',
      }));
      await this.boss.insert(topic, jobs);
    }
    this.notifyTopicWorkers(topic);
  }

  public async enqueueAfter<T extends object>(
    topic: QueueTopic,
    data: T,
    delayMs: number,
    options?: EnqueueOptions
  ): Promise<string | null> {
    const startAfter = new Date(Date.now() + Math.max(250, delayMs));
    return this.boss.sendAfter(
      topic,
      data,
      {
        retryLimit: options?.retryLimit ?? 3,
        retryDelay: options?.retryDelay ?? 1,
        retryBackoff: options?.retryBackoff ?? true,
        retryDelayMax: options?.retryDelayMax ?? 15,
        singletonKey: options?.singletonKey,
        deadLetter: topic === 'dlq.failed' ? undefined : 'dlq.failed',
      },
      startAfter
    );
  }

  public async hasQueuedJob(topic: QueueTopic, singletonKey: string): Promise<boolean> {
    if (!this.started) return false;
    try {
      const jobs = await this.boss.findJobs(topic, {
        key: singletonKey,
        queued: true,
        limit: 1,
      });
      return jobs.length > 0;
    } catch {
      return false;
    }
  }

  public async purgeAll(): Promise<void> {
    if (!this.started) return;
    for (const topic of [...WORKER_TOPICS, 'dlq.failed'] as QueueTopic[]) {
      try {
        await this.boss.deleteQueuedJobs(topic);
      } catch {
        // ignore if queue empty
      }
    }
  }
}

interface InProcessQueuedJob {
  id: string;
  topic: QueueTopic;
  data: Record<string, unknown>;
  retryCount: number;
  retryLimit: number;
  retryDelay: number;
  retryBackoff: boolean;
  singletonKey?: string;
}

export class InProcessQueueDriver implements QueueDriver {
  public readonly mode = 'in-process' as const;
  private handlers = new Map<
    QueueTopic,
    {
      concurrency: number;
      batchSize: number;
      singleHandler?: QueueJobHandler<any>;
      batchHandler?: QueueBatchHandler<any>;
    }
  >();
  private queues = new Map<QueueTopic, InProcessQueuedJob[]>();
  private activeCount = new Map<QueueTopic, number>();
  private timers = new Set<NodeJS.Timeout>();
  private singletonKeys = new Set<string>();
  private started = false;

  public registerWorker<T = Record<string, unknown>>(
    topic: QueueTopic,
    concurrency: number,
    handler: QueueJobHandler<T>
  ): void {
    this.handlers.set(topic, { concurrency, batchSize: 1, singleHandler: handler });
  }

  public registerBatchWorker<T = Record<string, unknown>>(
    topic: QueueTopic,
    concurrency: number,
    batchSize: number,
    handler: QueueBatchHandler<T>
  ): void {
    this.handlers.set(topic, { concurrency, batchSize, batchHandler: handler });
  }

  public async start(): Promise<void> {
    this.started = true;
    for (const topic of this.handlers.keys()) {
      this.pump(topic);
    }
  }

  public async stop(): Promise<void> {
    this.started = false;
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
  }

  public async enqueue<T extends object>(
    topic: QueueTopic,
    data: T,
    options?: EnqueueOptions
  ): Promise<string | null> {
    if (options?.singletonKey) {
      const sk = `${topic}:${options.singletonKey}`;
      if (this.singletonKeys.has(sk)) return null;
      this.singletonKeys.add(sk);
    }

    const id = `mem_${crypto.randomBytes(6).toString('hex')}`;
    const job: InProcessQueuedJob = {
      id,
      topic,
      data: data as Record<string, unknown>,
      retryCount: 0,
      retryLimit: options?.retryLimit ?? 3,
      retryDelay: options?.retryDelay ?? 1,
      retryBackoff: options?.retryBackoff ?? true,
      singletonKey: options?.singletonKey,
    };

    const rawDelayMs =
      options?.startAfter instanceof Date
        ? Math.max(0, options.startAfter.getTime() - Date.now())
        : typeof options?.startAfter === 'number'
        ? Math.max(0, options.startAfter * 1000)
        : 0;
    const delayMs = Math.min(rawDelayMs, 2147483647);

    if (delayMs > 0) {
      const timer = setTimeout(() => {
        this.timers.delete(timer);
        this.pushJob(job);
      }, delayMs);
      this.timers.add(timer);
    } else {
      setImmediate(() => this.pushJob(job));
    }

    return id;
  }

  public async enqueueBatch<T extends object>(
    topic: QueueTopic,
    items: Array<{ data: T; options?: EnqueueOptions }>
  ): Promise<void> {
    for (const item of items) {
      await this.enqueue(topic, item.data, item.options);
    }
  }

  public async enqueueAfter<T extends object>(
    topic: QueueTopic,
    data: T,
    delayMs: number,
    options?: EnqueueOptions
  ): Promise<string | null> {
    return this.enqueue(topic, data, {
      ...options,
      startAfter: new Date(Date.now() + Math.max(50, delayMs)),
    });
  }

  public async hasQueuedJob(topic: QueueTopic, singletonKey: string): Promise<boolean> {
    return this.singletonKeys.has(`${topic}:${singletonKey}`);
  }

  public async purgeAll(): Promise<void> {
    this.queues.clear();
    this.singletonKeys.clear();
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
  }

  private pushJob(job: InProcessQueuedJob): void {
    const list = this.queues.get(job.topic) || [];
    list.push(job);
    this.queues.set(job.topic, list);
    if (this.started) this.pump(job.topic);
  }

  private handleFailure(job: InProcessQueuedJob, err: unknown): void {
    if (job.retryCount < job.retryLimit) {
      const delaySec = job.retryBackoff
        ? job.retryDelay * Math.pow(2, job.retryCount)
        : job.retryDelay;
      const retryJob: InProcessQueuedJob = {
        ...job,
        retryCount: job.retryCount + 1,
      };
      const timer = setTimeout(() => {
        this.timers.delete(timer);
        this.pushJob(retryJob);
      }, Math.max(150, delaySec * 1000));
      this.timers.add(timer);
    } else {
      if (job.singletonKey) {
        this.singletonKeys.delete(`${job.topic}:${job.singletonKey}`);
      }
      if (job.topic !== 'dlq.failed') {
        void this.enqueue('dlq.failed', {
          ...job.data,
          sourceQueue: job.topic,
          sourceJobId: job.id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  private pump(topic: QueueTopic): void {
    if (!this.started) return;
    const reg = this.handlers.get(topic);
    if (!reg) return;

    const list = this.queues.get(topic) || [];
    let running = this.activeCount.get(topic) || 0;

    while (running < reg.concurrency && list.length > 0) {
      if (reg.batchHandler && reg.batchSize > 1) {
        const batch = list.splice(0, reg.batchSize);
        running += 1;
        this.activeCount.set(topic, running);

        void (async () => {
          try {
            const outcomes = await reg.batchHandler!(
              batch.map((job) => ({
                id: job.id,
                name: job.topic,
                data: job.data,
                retryCount: job.retryCount,
              }))
            );
            const outcomeMap = new Map(outcomes.map((o) => [o.id, o]));
            for (const job of batch) {
              const res = outcomeMap.get(job.id);
              if (!res || res.status === 'failed') {
                this.handleFailure(job, res?.error || 'Job failed');
              } else if (job.singletonKey) {
                this.singletonKeys.delete(`${job.topic}:${job.singletonKey}`);
              }
            }
          } catch (err) {
            for (const job of batch) {
              this.handleFailure(job, err);
            }
          } finally {
            this.activeCount.set(topic, Math.max(0, (this.activeCount.get(topic) || 1) - 1));
            this.pump(topic);
          }
        })();
      } else if (reg.singleHandler) {
        const job = list.shift()!;
        running += 1;
        this.activeCount.set(topic, running);

        void (async () => {
          try {
            await reg.singleHandler!({
              id: job.id,
              name: job.topic,
              data: job.data,
              retryCount: job.retryCount,
            });
            if (job.singletonKey) {
              this.singletonKeys.delete(`${job.topic}:${job.singletonKey}`);
            }
          } catch (err) {
            this.handleFailure(job, err);
          } finally {
            this.activeCount.set(topic, Math.max(0, (this.activeCount.get(topic) || 1) - 1));
            this.pump(topic);
          }
        })();
      } else {
        break;
      }
    }
  }
}
