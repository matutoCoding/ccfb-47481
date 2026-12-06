// 仿真 Worker 客户端：单例 Worker + 请求路由 + 回调
import type { MeshData, RunSummary, SchemeEntry, SchemeMetric, SimJobConfig, LayerStats } from '../core/types';
import type { WorkerRequest } from './worker';

export interface LayerMsg {
  index: number;
  stats: LayerStats;
  T?: Float32Array;
  flags?: Uint8Array;
}

export interface VerifyResult {
  hashA: string; hashB: string; equal: boolean; msA: number; msB: number; layers: number;
}

export interface BenchResult {
  layers: number; wallMs: number; engineMs: number; hash: string; maxT: number; maxGrad: number; risk: number;
}

type Handler = (msg: Record<string, unknown>) => void;

class SimClient {
  private worker: Worker | null = null;
  private handlers = new Map<string, Handler>();
  private globalHandlers = new Set<(msg: Record<string, unknown>) => void>();

  private ensure(): Worker {
    if (this.worker) return this.worker;
    this.worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    this.worker.onmessage = (e: MessageEvent) => {
      const msg = e.data as Record<string, unknown>;
      const jid = msg.jobId as string | undefined;
      if (jid && this.handlers.has(jid)) this.handlers.get(jid)!(msg);
      this.globalHandlers.forEach((fn) => fn(msg));
    };
    this.worker.onerror = (e) => {
      console.error('[sim worker error]', e.message);
    };
    return this.worker;
  }

  onMessage(fn: (msg: Record<string, unknown>) => void): () => void {
    this.globalHandlers.add(fn);
    return () => this.globalHandlers.delete(fn);
  }

  private post(req: WorkerRequest, transfer: Transferable[] = []): void {
    this.ensure().postMessage(req, transfer);
  }

  /** 整炉推演；onLayer 流式回调；返回 summary 的 Promise 与 cancel */
  run(
    config: SimJobConfig,
    mesh: MeshData | undefined,
    onLayer: (m: LayerMsg) => void,
  ): { promise: Promise<RunSummary>; cancel: () => void } {
    const jobId = config.jobId;
    const promise = new Promise<RunSummary>((resolve, reject) => {
      this.handlers.set(jobId, (msg) => {
        if (msg.type === 'layer') {
          onLayer({ index: msg.index as number, stats: msg.stats as LayerStats, T: msg.T as Float32Array | undefined, flags: msg.flags as Uint8Array | undefined });
        } else if (msg.type === 'done') {
          this.handlers.delete(jobId);
          resolve(msg.summary as RunSummary);
        } else if (msg.type === 'error') {
          this.handlers.delete(jobId);
          reject(new Error(String(msg.message)));
        }
      });
      const req: WorkerRequest = { type: 'run', jobId, config, mesh };
      this.post(req);
    });
    return {
      promise,
      cancel: () => this.post({ type: 'cancel', jobId }),
    };
  }

  verify(config: SimJobConfig, mesh?: MeshData): Promise<VerifyResult> {
    const jobId = `verify_${Date.now()}`;
    return new Promise((resolve, reject) => {
      this.handlers.set(jobId, (msg) => {
        if (msg.type === 'verify-done') { this.handlers.delete(jobId); resolve(msg as unknown as VerifyResult); }
        else if (msg.type === 'error') { this.handlers.delete(jobId); reject(new Error(String(msg.message))); }
      });
      this.post({ type: 'verify', jobId, config, mesh });
    });
  }

  benchmark(): Promise<BenchResult> {
    const jobId = `bench_${Date.now()}`;
    return new Promise((resolve, reject) => {
      this.handlers.set(jobId, (msg) => {
        if (msg.type === 'bench-done') { this.handlers.delete(jobId); resolve(msg as unknown as BenchResult); }
        else if (msg.type === 'error') { this.handlers.delete(jobId); reject(new Error(String(msg.message))); }
      });
      this.post({ type: 'benchmark', jobId });
    });
  }

  compare(
    base: Omit<SimJobConfig, 'jobId' | 'placement' | 'support'>,
    jobs: SchemeEntry[],
    mesh: MeshData | undefined,
    onProgress?: (done: number, total: number, metric: SchemeMetric) => void,
  ): Promise<SchemeMetric[]> {
    const jobId = `cmp_${Date.now()}`;
    return new Promise((resolve, reject) => {
      this.handlers.set(jobId, (msg) => {
        if (msg.type === 'compare-progress') {
          onProgress?.(msg.index as number, msg.total as number, msg.metric as SchemeMetric);
        } else if (msg.type === 'compare-done') {
          this.handlers.delete(jobId);
          resolve(msg.metrics as SchemeMetric[]);
        } else if (msg.type === 'error') {
          this.handlers.delete(jobId);
          reject(new Error(String(msg.message)));
        }
      });
      this.post({ type: 'compare', jobId, base, jobs, mesh });
    });
  }
}

export const simClient = new SimClient();
