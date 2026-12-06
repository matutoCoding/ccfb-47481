/// <reference lib="webworker" />
// 仿真 Web Worker：所有重型计算在此线程，UI 保持流畅；核心引擎完全确定性。
import { runEngine } from '../core/thermal';
import { getBuiltinMesh, getTestPart } from '../core/parts';
import { applyPlacement } from '../core/geometry';
import { DEFAULT_PARAMS } from '../core/materials';
import type { MeshData, SchemeEntry, SchemeMetric, SimJobConfig } from '../core/types';

const ctx = self as unknown as DedicatedWorkerGlobalScope;
const stopFlags = new Map<string, boolean>();

export type WorkerRequest =
  | { type: 'run'; jobId: string; config: SimJobConfig; mesh?: MeshData }
  | { type: 'cancel'; jobId: string }
  | { type: 'verify'; jobId: string; config: SimJobConfig; mesh?: MeshData }
  | { type: 'benchmark'; jobId: string }
  | { type: 'compare'; jobId: string; base: Omit<SimJobConfig, 'jobId' | 'placement' | 'support'>; jobs: SchemeEntry[]; mesh?: MeshData };

function resolveMesh(cfg: SimJobConfig['partSource'], custom?: MeshData): MeshData {
  if (cfg.kind === 'builtin') return getBuiltinMesh(cfg.id);
  if (!custom) throw new Error('自定义零件网格缺失');
  return custom;
}

function partDisplayName(cfg: SimJobConfig): string {
  if (cfg.partName) return cfg.partName;
  if (cfg.partSource.kind === 'builtin') return getTestPart(cfg.partSource.id)?.name ?? cfg.partSource.id;
  return '自定义零件';
}

function post(msg: unknown, transfer: Transferable[] = []): void {
  ctx.postMessage(msg, transfer);
}

ctx.onmessage = async (e: MessageEvent<WorkerRequest>) => {
  const msg = e.data;
  try {
    if (msg.type === 'run') {
      stopFlags.set(msg.jobId, false);
      const raw = resolveMesh(msg.config.partSource, msg.mesh);
      const mesh = applyPlacement(raw, msg.config.placement);
      const summary = runEngine({
        jobId: msg.jobId,
        partName: partDisplayName(msg.config),
        mesh,
        params: msg.config.params,
        support: msg.config.support,
        grid: msg.config.grid,
        plateSize: msg.config.plateSize,
        emitFields: msg.config.emitFields,
        shouldStop: () => stopFlags.get(msg.jobId) === true,
        onLayer: (lm) => {
          const transfer: Transferable[] = [];
          if (lm.T) transfer.push(lm.T.buffer);
          post({ type: 'layer', jobId: msg.jobId, ...lm }, transfer);
        },
      });
      post({ type: 'done', jobId: msg.jobId, summary, stopped: stopFlags.get(msg.jobId) === true });
    } else if (msg.type === 'cancel') {
      stopFlags.set(msg.jobId, true);
    } else if (msg.type === 'verify') {
      const cfg = msg.config;
      const raw = resolveMesh(cfg.partSource, msg.mesh);
      const mk = () => {
        const mesh = applyPlacement(raw, cfg.placement);
        return runEngine({
          jobId: msg.jobId, partName: partDisplayName(cfg), mesh,
          params: cfg.params, support: cfg.support, grid: cfg.grid, plateSize: cfg.plateSize, emitFields: false,
        });
      };
      const t0 = performance.now();
      const a = mk();
      const t1 = performance.now();
      const b = mk();
      const t2 = performance.now();
      const sigA = a.stats.map((s) => `${s.maxT},${s.maxGrad},${s.overCells},${s.lofCells}`).join('|');
      const sigB = b.stats.map((s) => `${s.maxT},${s.maxGrad},${s.overCells},${s.lofCells}`).join('|');
      post({
        type: 'verify-done', jobId: msg.jobId,
        hashA: a.hash, hashB: b.hash, equal: a.hash === b.hash && sigA === sigB,
        msA: t1 - t0, msB: t2 - t1, layers: a.layers,
      });
    } else if (msg.type === 'benchmark') {
      // 固定基准：燃烧室环（高 40mm，层厚 0.04 => 1000 层）+ 默认条带工艺 + N=96
      const raw = getBuiltinMesh('combustor-ring');
      const mesh = applyPlacement(raw, { rotX: 0, rotY: 0, rotZ: 0, tx: 0, ty: 0 });
      const params = { ...DEFAULT_PARAMS, strategy: 'stripe' as const };
      const t0 = performance.now();
      const r = runEngine({
        jobId: msg.jobId, partName: '燃烧室环 · 1000层基准', mesh, params,
        support: { type: 'none', spacing: 4, width: 0.8 }, grid: 96, plateSize: 120, emitFields: false,
      });
      const t1 = performance.now();
      post({
        type: 'bench-done', jobId: msg.jobId, layers: r.layers, wallMs: t1 - t0,
        engineMs: r.totalComputeMs, hash: r.hash, maxT: r.maxTAll, maxGrad: r.maxGradAll, risk: r.riskScore,
      });
    } else if (msg.type === 'compare') {
      const raw = resolveMesh(msg.base.partSource, msg.mesh);
      const metrics: SchemeMetric[] = [];
      for (let i = 0; i < msg.jobs.length; i++) {
        const j = msg.jobs[i];
        const mesh = applyPlacement(raw, j.placement);
        const r = runEngine({
          jobId: `${msg.jobId}_${i}`, partName: msg.base.partName ?? '对比', mesh,
          params: msg.base.params, support: j.support, grid: msg.base.grid, plateSize: msg.base.plateSize, emitFields: false,
        });
        metrics.push({
          schemeId: j.id, schemeName: j.name, layers: r.layers,
          maxT: r.maxTAll, maxGrad: r.maxGradAll,
          overLayers: r.overLayers, lofCellsTotal: Math.round(r.lofMap.reduce((a, b) => a + b, 0)),
          riskScore: r.riskScore, computeMs: r.totalComputeMs, hash: r.hash, ved: r.ved,
        });
        post({ type: 'compare-progress', jobId: msg.jobId, index: i + 1, total: msg.jobs.length, metric: metrics[i] });
      }
      post({ type: 'compare-done', jobId: msg.jobId, metrics });
    }
  } catch (err) {
    post({ type: 'error', jobId: ('jobId' in msg ? msg.jobId : 'unknown'), message: err instanceof Error ? `${err.message}\n${err.stack ?? ''}` : String(err) });
  }
};
