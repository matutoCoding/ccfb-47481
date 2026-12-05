// ============================================================
// 逐层温度场热仿真内核 (确定性, 纯 TypeScript, 可在浏览器/Node 运行)。
//
// 多尺度简化模型 (面向工艺决策与预警, 非认证 FEM):
//   - 宏观 2.5D 温度网格 (dx ~ 最长边/96): 每层
//       ① 层间冷却携带 (向预热温度指数回落, 热量跨层累积)
//       ② 矢量扫描路径按线能量 (P/v·dl) 经宽高斯核样条为剂量场
//       ③ 剂量场按材料 rho*cp*单元柱体积 + 标定增益换算温升
//       ④ 显式五点热扩散 (双缓冲, 零通量边界) —— 热传导自写
//   - 层温度场直接用于最高温/梯度统计、过热(>=tOver)/未熔合(<tm)
//     标记与逐层回放; 高分辨率熔池形貌由 Rosenthal 解析模型渲染
//     (见 meltPoolUniforms / computeMeltPool 与 WebGPU 熔池视图)。
//   - 全部循环固定顺序、无随机/时间源参与结果 -> 同参数逐位一致。
//
// 性能: 1000 层 / ~100x60 网格在 Node 中为数秒量级。
// ============================================================

import type {
  LayerMetrics, MaterialPreset, MeshData, PlacementAnalysis,
  ScanConfig, SimResult,
} from './types';
import { fnv1a, clamp } from './mathutil';
import { prepareBuild, layerMidZ, naturalLayerCount, type PreparedBuild } from './build';
import { sliceMeshAtZ, buildLayerPaths, buildMacroMask, type Grid2D } from './slicer';

// ---------------- 标定常数 (经 scripts/calib 趋势校验) ----------------
const ETA_ABS = 0.5;            // 激光有效吸收系数 (剂量权重用)
/**
 * 源项标定增益: 宏观网格 (~1mm) 远粗于熔池 (~0.15mm), 且三维导热
 * 损失由层间冷却/二维扩散近似, 用单一标定系数把能量剂量换算到
 * 网格尺度的准稳态温度区间 (calib 扫描选定, 默认 0.012)。
 */
const SOURCE_CALIB = 0.09;
/** 源核物理尺度 (mm): 与宏网格分辨率无关, 表示熔池/热影响区横向展宽 */
const KERNEL_SIGMA_MM = 0.8;
const KERNEL_RADIUS_MM = 2.2;
const DIFF_D = 0.2;             // 显式扩散稳定系数 (<=0.25)
const DIFF_ITERS_DEFAULT = 22;
/**
 * 层间热留存系数: 每层结束后, 场中超额温度只有该比例进入下一层
 * (其余经向已固化层/基板的三维导热、铺粉与对流损失)。
 * 取 0.55 使千层累积有界且仍能看出后期层温抬升。
 */
const CARRY_FACTOR = 0.55;
const SUPPORT_ENERGY_FACTOR = 0.5;
const GRAD_REF = 420;           // 梯度归一化参考 K/mm
const HASH_FNV_OFFSET = 0x811c9dc5;

export class SimCancelled extends Error {
  constructor() { super('仿真已取消'); this.name = 'SimCancelled'; }
}

export interface SimInput {
  part: MeshData;
  material: MaterialPreset;
  placement: import('./types').PlacementConfig;
  scan: ScanConfig;
  partId?: string;
  partName?: string;
  /** 保留每层温度场与缺陷掩码 (UI 回放需要); 对比批量运行可关 */
  keepFrames?: boolean;
  /** 强制层数 (基准测试) */
  forceLayers?: number;
  /** 源项标定覆盖 (标定脚本用) */
  calibGain?: number;
  onLayer?: (m: LayerMetrics, done: number, total: number) => void;
  shouldCancel?: () => boolean;
}

/** FNV-1a 对 ArrayBuffer/Uint8 字节 */
export function fnvBytes(buf: ArrayBuffer | Uint8Array, seed = HASH_FNV_OFFSET): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let h = seed >>> 0;
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i];
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

interface KernelEntry { di: number; dj: number; w: number; }

function boundsOfTrisXY(tris: Float32Array) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < tris.length; i += 3) {
    const x = tris[i], y = tris[i + 1];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
  }
  return { minX, minY, maxX, maxY };
}

export class ThermalEngine {
  readonly input: SimInput;
  readonly prepared: PreparedBuild;
  readonly material: MaterialPreset;
  readonly scan: ScanConfig;
  readonly nLayers: number;
  readonly dz: number;
  readonly grid: Grid2D;
  readonly nx: number;
  readonly ny: number;
  readonly cell: number;
  readonly configFingerprint: string;
  readonly sourceGain: number;

  private T: Float32Array;
  private Tn: Float32Array;
  private dose: Float32Array;
  private partMask: Uint8Array;
  private kernel: KernelEntry[] = [];
  private invCellHeatCap: number;
  private coolFactor: number;
  private diffIters: number;

  private overAccum: Uint16Array;
  private lofAccum: Uint16Array;
  private everOver: Uint8Array;
  private everLof: Uint8Array;
  private frames: Float32Array[] | null;
  private flagsAll: Uint8Array[] | null;
  readonly layers: LayerMetrics[] = [];

  private totalOver = 0;
  private totalLof = 0;
  private maxTempAll = -Infinity;
  private maxGradAll = 0;
  private areaSamples: number[] = [];
  private partCellLayerSum = 0;

  constructor(input: SimInput) {
    this.input = input;
    this.material = input.material;
    this.scan = input.scan;
    this.prepared = prepareBuild(input.part, input.placement);

    const b = this.prepared.bounds;
    const sb = this.prepared.support.mesh ? boundsOfTrisXY(this.prepared.supportTris!) : null;
    const minX = Math.min(b.minX, sb ? sb.minX : Infinity) - 3;
    const minY = Math.min(b.minY, sb ? sb.minY : Infinity) - 3;
    const maxX = Math.max(b.maxX, sb ? sb.maxX : -Infinity) + 3;
    const maxY = Math.max(b.maxY, sb ? sb.maxY : -Infinity) + 3;
    const spanX = maxX - minX, spanY = maxY - minY;

    const quality = clamp(Math.round(input.scan.gridQuality), 40, 200);
    this.cell = Math.max(spanX, spanY) / quality;
    this.nx = Math.max(8, Math.ceil(spanX / this.cell));
    this.ny = Math.max(8, Math.ceil(spanY / this.cell));
    this.grid = { nx: this.nx, ny: this.ny, ox: minX, oy: minY, cell: this.cell };

    const zMax = b.maxZ;
    this.nLayers = input.forceLayers ?? naturalLayerCount(zMax, input.scan.layerThickness);
    this.dz = zMax / this.nLayers;
    this.diffIters = clamp(Math.round(input.scan.diffusionIters || DIFF_ITERS_DEFAULT), 2, 30);
    this.sourceGain = input.calibGain ?? SOURCE_CALIB;

    const n = this.nx * this.ny;
    this.T = new Float32Array(n).fill(input.scan.preheat);
    this.Tn = new Float32Array(n);
    this.dose = new Float32Array(n);
    this.partMask = new Uint8Array(n);
    this.overAccum = new Uint16Array(n);
    this.lofAccum = new Uint16Array(n);
    this.everOver = new Uint8Array(n);
    this.everLof = new Uint8Array(n);
    this.frames = input.keepFrames ? [] : null;
    this.flagsAll = input.keepFrames ? [] : null;

    // 高斯核 (物理 mm 尺度 -> 细胞单位, 权重归一)
    const sigmaCells = KERNEL_SIGMA_MM / this.cell;
    const radCells = Math.max(1, Math.ceil(KERNEL_RADIUS_MM / this.cell));
    let wsum = 0;
    const sig2 = 2 * sigmaCells * sigmaCells;
    for (let dj = -radCells; dj <= radCells; dj++) {
      for (let di = -radCells; di <= radCells; di++) {
        const w = Math.exp(-(di * di + dj * dj) / sig2);
        this.kernel.push({ di, dj, w });
        wsum += w;
      }
    }
    for (const k of this.kernel) k.w /= wsum;

    // 单元柱热容量 rho*cp*(cell^2*dz) [J/K]; mm -> m 乘 1e-9;
    // sourceGain 吸收尺度/三维损失标定。
    const rhoCp = this.material.density * this.material.cp;
    const volumeM3 = this.cell * this.cell * this.dz * 1e-9;
    this.invCellHeatCap = this.sourceGain / (rhoCp * volumeM3);
    this.coolFactor = CARRY_FACTOR;

    this.configFingerprint = fnv1a(JSON.stringify({
      partId: input.part.id,
      trisHash: fnvBytes(new Uint8Array(input.part.tris.buffer, input.part.tris.byteOffset, input.part.tris.byteLength)),
      materialId: this.material.id,
      placement: input.placement,
      scan: input.scan,
      nLayers: this.nLayers,
      nx: this.nx, ny: this.ny, cell: this.cell, dz: this.dz,
      gain: this.sourceGain,
    }));
  }

  /** 推进一层, 返回该层指标 */
  step(l: number): LayerMetrics {
    const { scan, material, grid, nx, ny, cell } = this;
    const n = nx * ny;
    const z = layerMidZ(this.prepared.bounds.maxZ, this.nLayers, l);

    // 1) 切片 + 零件宏掩膜
    const segP = sliceMeshAtZ(this.prepared.placedTris, z);
    const segS = this.prepared.supportTris ? sliceMeshAtZ(this.prepared.supportTris, z) : null;
    this.partMask.fill(0);
    this.partMask.set(buildMacroMask(segP, grid));
    let partCells = 0;
    for (let i = 0; i < n; i++) if (this.partMask[i]) partCells++;
    this.areaSamples.push(partCells * cell * cell);
    this.partCellLayerSum += partCells;

    // 2) 层间冷却 (向预热温度指数回落, 热量跨层携带)
    const T = this.T;
    const pre = scan.preheat;
    const cf = this.coolFactor;
    for (let i = 0; i < n; i++) T[i] = pre + (T[i] - pre) * cf;

    // 3) 路径 -> 剂量场
    const lp = buildLayerPaths(segP, scan, l, segS);
    const dose = this.dose;
    dose.fill(0);
    const kernel = this.kernel;
    const power = scan.power;
    const speed = scan.speed;
    const ds = cell * 0.75;

    for (const path of lp.paths) {
      const kindFactor = path.kind === 2 ? SUPPORT_ENERGY_FACTOR : 1;
      const pts = path.pts;
      const pcount = pts.length / 2;
      for (let seg = 0; seg < pcount - 1; seg++) {
        const x1 = pts[seg * 2], y1 = pts[seg * 2 + 1];
        const x2 = pts[(seg + 1) * 2], y2 = pts[(seg + 1) * 2 + 1];
        const L = Math.hypot(x2 - x1, y2 - y1);
        if (L < 1e-9) continue;
        const ns = Math.max(1, Math.ceil(L / ds));
        const dl = L / ns;
        // 该步线能量剂量 (J): eta * P * (dl/v) * 类型系数
        const qStep = ETA_ABS * power * (dl / speed) * kindFactor;
        for (let s = 0; s < ns; s++) {
          const tt = (s + 0.5) / ns;
          const sx = x1 + (x2 - x1) * tt;
          const sy = y1 + (y2 - y1) * tt;
          const ci = Math.floor((sx - grid.ox) / cell);
          const cj = Math.floor((sy - grid.oy) / cell);
          for (let k = 0; k < kernel.length; k++) {
            const ke = kernel[k];
            const ii = ci + ke.di, jj = cj + ke.dj;
            if (ii < 0 || jj < 0 || ii >= nx || jj >= ny) continue;
            dose[jj * nx + ii] += qStep * ke.w;
          }
        }
      }
    }

    // 4) 剂量 -> 温升并叠加
    const invC = this.invCellHeatCap;
    for (let i = 0; i < n; i++) T[i] += dose[i] * invC;

    // 5) 显式热扩散 (双缓冲): 非均质导热 —— 实体截面内全传导,
    //    实体->粉末/空区边界按粉末低导热系数交换, 减少横向漏热。
    const POWDER_COND = 0.12;
    let src = T;
    let dst = this.Tn;
    const mask = this.partMask;
    for (let it = 0; it < this.diffIters; it++) {
      for (let j = 0; j < ny; j++) {
        const row = j * nx;
        const rowU = (j > 0 ? j - 1 : j) * nx;
        const rowD = (j < ny - 1 ? j + 1 : j) * nx;
        for (let i = 0; i < nx; i++) {
          const idx = row + i;
          const c = src[idx];
          let flux = 0;
          if (i > 0) { const nb = src[idx - 1]; const g = mask[idx - 1] ? 1 : POWDER_COND; flux += g * (nb - c); }
          if (i < nx - 1) { const nb = src[idx + 1]; const g = mask[idx + 1] ? 1 : POWDER_COND; flux += g * (nb - c); }
          if (j > 0) { const nb = src[rowU + i]; const g = mask[rowU + i] ? 1 : POWDER_COND; flux += g * (nb - c); }
          if (j < ny - 1) { const nb = src[rowD + i]; const g = mask[rowD + i] ? 1 : POWDER_COND; flux += g * (nb - c); }
          dst[idx] = c + DIFF_D * flux;
        }
      }
      const tmpBuf = src; src = dst; dst = tmpBuf;
    }
    this.T = src;
    this.Tn = dst;
    const field = this.T;

    // 6) 梯度 (零件区, K/mm)
    let maxGrad = 0;
    for (let j = 0; j < ny; j++) {
      const row = j * nx;
      for (let i = 0; i < nx; i++) {
        const idx = row + i;
        if (!this.partMask[idx]) continue;
        if (i < nx - 1 && this.partMask[idx + 1]) {
          const g = Math.abs(field[idx + 1] - field[idx]) / cell;
          if (g > maxGrad) maxGrad = g;
        }
        if (j < ny - 1 && this.partMask[idx + nx]) {
          const g = Math.abs(field[idx + nx] - field[idx]) / cell;
          if (g > maxGrad) maxGrad = g;
        }
      }
    }

    // 7) 缺陷判定 (层温度场 vs 材料阈值)
    const flags = this.input.keepFrames ? new Uint8Array(n) : null;
    let overCells = 0, lofCells = 0, fusedCells = 0;
    let maxT = -Infinity, sumT = 0;
    const tOver = material.tOver;
    const tm = material.tm;
    for (let i = 0; i < n; i++) {
      if (!this.partMask[i]) continue;
      const tv = field[i];
      if (tv > maxT) maxT = tv;
      sumT += tv;
      if (tv >= tOver) {
        overCells++;
        if (flags) flags[i] |= 1;
        if (this.overAccum[i] < 65535) this.overAccum[i]++;
        this.everOver[i] = 1;
      } else if (tv < tm) {
        lofCells++;
        if (flags) flags[i] |= 2;
        if (this.lofAccum[i] < 65535) this.lofAccum[i]++;
        this.everLof[i] = 1;
      } else {
        fusedCells++;
      }
    }
    if (!isFinite(maxT)) maxT = pre;

    const scanTime = lp.totalLength / scan.speed;
    const defectFrac = partCells > 0 ? (overCells + lofCells) / partCells : 0;
    const warpIndex = clamp((maxGrad / GRAD_REF) * 0.6 + defectFrac * 0.4, 0, 1);

    const m: LayerMetrics = {
      layer: l,
      dz: this.dz,
      z,
      maxT,
      meanT: partCells > 0 ? sumT / partCells : pre,
      maxGrad,
      overheatCells: overCells,
      lofCells: lofCells,
      fusedCells,
      partCells,
      pathLength: lp.totalLength,
      scanTime,
      warpIndex,
    };
    this.layers.push(m);
    this.totalOver += overCells;
    this.totalLof += lofCells;
    if (maxT > this.maxTempAll) this.maxTempAll = maxT;
    if (maxGrad > this.maxGradAll) this.maxGradAll = maxGrad;

    if (this.frames) this.frames.push(field.slice());
    if (this.flagsAll && flags) this.flagsAll.push(flags);

    this.input.onLayer?.(m, l + 1, this.nLayers);
    return m;
  }

  /** 汇总结果 */
  finish(elapsedMs: number): SimResult {
    const sup = this.prepared.support;
    const areas = this.areaSamples.filter((a) => a > 0);
    const analysis: PlacementAnalysis = {
      bounds: this.prepared.bounds,
      avgLayerArea: areas.length ? areas.reduce((a, b) => a + b, 0) / areas.length : 0,
      maxLayerArea: areas.length ? Math.max(...areas) : 0,
      minLayerArea: areas.length ? Math.min(...areas) : 0,
      overhangArea: sup.overhangArea,
      supportCount: sup.count,
      supportVolume: sup.volume,
      overhangScore: sup.overhangScore,
      footprintArea: (this.prepared.bounds.maxX - this.prepared.bounds.minX) *
        (this.prepared.bounds.maxY - this.prepared.bounds.minY),
    };

    const totalCellLayers = Math.max(1, this.partCellLayerSum);
    const gradScore = clamp(this.maxGradAll / GRAD_REF, 0, 1);
    const overScore = clamp((this.totalOver / totalCellLayers) * 10, 0, 1);
    const lofScore = clamp((this.totalLof / totalCellLayers) * 10, 0, 1);
    const late = this.layers.slice(Math.floor(this.layers.length * 0.8));
    const lateMean = late.length ? late.reduce((s, m) => s + m.meanT, 0) / late.length : this.scan.preheat;
    const accumScore = clamp((lateMean - this.scan.preheat) / (this.material.tm * 0.45), 0, 1);
    const overhangScore = clamp(sup.overhangScore, 0, 1);

    const warpRisk = Math.round(100 * clamp(
      0.32 * gradScore + 0.2 * overScore + 0.13 * lofScore + 0.2 * overhangScore + 0.15 * accumScore,
      0, 1,
    ));

    const digest = {
      cfg: this.configFingerprint,
      layers: this.layers.map((m) => [
        round6(m.maxT), round6(m.meanT), round6(m.maxGrad),
        m.overheatCells, m.lofCells, m.fusedCells,
        round3(m.pathLength), round3(m.scanTime), round6(m.warpIndex),
      ]),
      over: Array.from(this.overAccum),
      lof: Array.from(this.lofAccum),
      frames: this.frames ? this.frames.map((f) => fnvBytes(f.buffer as ArrayBuffer)) : null,
    };
    const checksum = fnv1a(JSON.stringify(digest));

    return {
      checksum,
      configFingerprint: this.configFingerprint,
      partId: this.input.part.id,
      partName: this.input.part.name,
      materialId: this.material.id,
      placement: this.input.placement,
      scan: this.scan,
      layerCount: this.nLayers,
      nx: this.nx, ny: this.ny, dx: this.cell,
      minX: this.grid.ox, minY: this.grid.oy,
      maxX: this.grid.ox + this.nx * this.cell,
      maxY: this.grid.oy + this.ny * this.cell,
      zMax: this.prepared.bounds.maxZ,
      layers: this.layers,
      frames: this.frames,
      flags: this.flagsAll,
      overAccum: this.overAccum,
      lofAccum: this.lofAccum,
      everOver: this.everOver,
      everLof: this.everLof,
      maxTempAll: this.maxTempAll,
      maxGradAll: this.maxGradAll,
      totalOverCells: this.totalOver,
      totalLofCells: this.totalLof,
      warpRisk,
      riskComponents: {
        gradient: round3(gradScore), overheat: round3(overScore), lof: round3(lofScore),
        overhang: round3(overhangScore), accumulation: round3(accumScore),
      },
      placementAnalysis: analysis,
      elapsedMs: Math.round(elapsedMs),
      effectiveLayerThickness: this.dz,
    };
  }
}

const round3 = (v: number) => Math.round(v * 1000) / 1000;
const round6 = (v: number) => Math.round(v * 1e6) / 1e6;

function yieldToUI(): Promise<void> {
  return new Promise((r) => setTimeout(r, 0));
}

/** 同步运行 (Node 脚本 / 基准 / 一致性自检用) */
export function runSimulation(input: SimInput): SimResult {
  const eng = new ThermalEngine(input);
  const t0 = nowMs();
  for (let l = 0; l < eng.nLayers; l++) {
    if (input.shouldCancel?.()) throw new SimCancelled();
    eng.step(l);
  }
  return eng.finish(nowMs() - t0);
}

/** 异步运行 (浏览器 UI 用): 每 4 层让出主线程以刷新进度 */
export async function runSimulationAsync(
  input: SimInput,
  onProgress?: (done: number, total: number, last?: LayerMetrics) => void,
  isCancelled?: () => boolean,
): Promise<SimResult> {
  const eng = new ThermalEngine(input);
  const t0 = nowMs();
  for (let l = 0; l < eng.nLayers; l++) {
    if (isCancelled?.() || input.shouldCancel?.()) throw new SimCancelled();
    const m = eng.step(l);
    onProgress?.(l + 1, eng.nLayers, m);
    if ((l & 3) === 3) await yieldToUI();
  }
  return eng.finish(nowMs() - t0);
}

function nowMs(): number {
  return typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
}

// ============================================================
// Rosenthal 移动点源熔池解析模型 (熔池特写渲染与尺寸读数)
// 约定: a 轴沿扫描方向 (正=前方), 尾迹在 a<0; b 横向; z 深度。
// 公式 (SI→mm): dT = eta*P/(2*pi*k*R_m) * exp(-v_mm/(2alpha) * (R+a))
// 其中长度用 mm 时系数 A = eta*P/(2πk)*1000 [K·mm]。
// ============================================================

export interface MeltPoolShape {
  length: number;
  width: number;
  depth: number;
  peakRise: number;
  alpha: number; // mm^2/s
}

export function computeMeltPool(material: MaterialPreset, scan: ScanConfig): MeltPoolShape {
  const eta = ETA_ABS;
  const P = scan.power;
  const k = material.k;
  const alpha = (k / (material.density * material.cp)) * 1e6; // mm²/s
  const vMm = scan.speed;
  const A_mm = (eta * P) / (2 * Math.PI * k) * 1000; // K·mm
  const lambda = vMm / (2 * alpha); // 1/mm

  const dT = (a: number, b: number, z: number): number => {
    const R = Math.sqrt(a * a + b * b + z * z);
    if (R < 1e-6) return Infinity;
    return (A_mm / R) * Math.exp(-lambda * (R + a));
  };

  const Tm = material.tm;
  let aFront = 0, aBack = 0;
  for (let a = -6; a <= 3; a += 0.005) {
    if (dT(a, 0, 0) >= Tm) {
      if (a > aFront) aFront = a;
      if (a < aBack) aBack = a;
    }
  }
  let width = 0;
  for (let a = aBack; a <= aFront; a += 0.02) {
    for (let b = 0; b <= 2; b += 0.005) {
      if (dT(a, b, 0) >= Tm) {
        if (b > width) width = b;
      } else if (b > 0) break;
    }
  }
  let depth = 0;
  for (let z = 0; z <= 2; z += 0.005) {
    if (dT(0, 0, z) >= Tm) depth = z;
  }
  const peakRise = dT(0.02, 0, 0);

  return {
    length: Math.max(0, aFront - aBack),
    width: width * 2,
    depth,
    peakRise: isFinite(peakRise) ? peakRise : 9999,
    alpha,
  };
}

/** 供 WGSL 熔池着色器使用的 uniform 参数 (与 computeMeltPool 同一公式) */
export function meltPoolUniforms(material: MaterialPreset, scan: ScanConfig): {
  A: number; lambda: number; tm: number; t0: number;
} {
  const A = (ETA_ABS * scan.power) / (2 * Math.PI * material.k) * 1000;
  const alpha = (material.k / (material.density * material.cp)) * 1e6;
  const lambda = scan.speed / (2 * alpha);
  return { A, lambda, tm: material.tm, t0: scan.preheat };
}
