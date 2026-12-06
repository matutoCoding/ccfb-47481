import type {
  DefectEvent, LayerStats, MaterialProps, ProcessParams, RunSummary, ScanSegment, SupportConfig,
} from './types';
import { getMaterial, resolveEfficiency, resolvePreheat, volumetricEnergyDensity } from './materials';
import { computeBounds, sliceMesh } from './geometry';
import { buildLayerScan, buildSupportPlan, layerCountFor, rasterizeSliceMask, type SupportPlan } from './scan';
import { hashLayerSequence, checksumArray, clamp } from './util';

// ================= 标定常量（降阶模型，经基准扫参标定） =================
/** 全局标定系数（综合等效受热深度、激光-材料耦合、潜热与未建模损失）；标定见 scripts/bench.ts */
export const HEAT_GAIN = 1.6;
const THERM_CAL = 1.6;
/** 每多少条扫描段做一次扩散松弛 */
const BATCH_SEG = 24;
/** 显式扩散系数 r = αΔt/Δx²（稳定限 0.25） */
const DIFF_R = 0.2;
/** 层间冷却时间常数 s（铺粉/等待 + 向基板导热的集总等效） */
const TAU_COOL = 26;
/** 层末额外扩散步数 */
const FINAL_DIFFUSE = 4;
/** 未熔合判定：宏观粗场峰值低于熔点 × 系数（粗网格低估轨峰，降阶标定） */
export const LOF_RATIO = 0.85;
/** 过热判定阈值相对熔点-沸点区间的位置 */
const OVER_FRAC = 0.45;
/** 梯度预警阈值 °C/mm */
export const GRAD_WARN = 220;
/** 轮廓轨为亚网格集中热源，宏观场按此系数补偿其网格尺度欠分辨 */
const CONTOUR_MACRO_BOOST = 8.0;
const SUPPORT_MACRO_BOOST = 0.8;

/** 材料导热修正（仅用于经验风险/展示；物理热容已在源项中） */
function matSourceScale(m: MaterialProps): number {
  return clamp(0.85 + 0.15 * Math.pow(3.76 / m.alpha, 0.3), 0.7, 1.15);
}

export function overheatThreshold(m: MaterialProps): number {
  return m.meltTemp + (m.overheatTemp - m.meltTemp) * OVER_FRAC;
}

// ================= 单层热求解器（确定性） =================
// 源项为能量守恒的归一化高斯沉积：每个采样点的能量按核权重分配到网格，
// 温升 = 能量 / 单元格热容（ρ·cp·dx²·hEff），尺度由材料与工艺能量决定，
// 不随网格分辨率/零件几何漂移；扩散为显式有限差分。

const H_EFF_MM = 0.5; // 等效受热深度（层厚+熔深+近场基板），降阶标定
const KERNEL_SIG_MM = 1.0; // 宏观热源核物理 σ

interface SolverKernel { off: Int32Array; wn: Float32Array; radius: number }

export class LayerSolver {
  readonly N: number;
  readonly P: number;
  readonly dx: number;
  readonly T: Float32Array; // 当前温度场（会被原地推进）
  readonly peak: Float32Array; // 本层峰值场
  readonly covered: Uint8Array; // 被热源覆盖的格
  readonly sink: Uint8Array; // 支撑散热格
  readonly dose: Float32Array; // 轨道能量剂量场
  private tmp: Float32Array;
  private segCount = 0;
  private readonly cal: number;
  private readonly eta: number;
  private readonly preheat: number;
  private readonly cellC: number; // 单元格热容 J/K
  private readonly kernel: SolverKernel;
  readonly material: MaterialProps;
  private _power = 200;
  private _speed = 800;

  constructor(N: number, P: number, params: ProcessParams, material: MaterialProps, initial?: Float32Array, calOverride?: number) {
    this.N = N; this.P = P; this.dx = P / N;
    this.material = material;
    this.preheat = resolvePreheat(params, material);
    this.eta = resolveEfficiency(params, material);
    this.cal = (calOverride ?? THERM_CAL) * matSourceScale(material);
    const C = N * N;
    this.T = initial ? initial.slice() : new Float32Array(C).fill(this.preheat);
    this.peak = this.T.slice();
    this.tmp = new Float32Array(C);
    this.covered = new Uint8Array(C);
    this.sink = new Uint8Array(C);
    this.dose = new Float32Array(C);
    // 单元格热容（SI）
    const dxM = this.dx * 1e-3;
    this.cellC = material.density * material.cp * dxM * dxM * (H_EFF_MM * 1e-3);
    // 物理核 -> 格坐标，归一化权重
    const sigC = KERNEL_SIG_MM / this.dx;
    const radius = Math.max(2, Math.min(5, Math.ceil(2.5 * sigC)));
    const off: number[] = [];
    const rawW: number[] = [];
    let sumW = 0;
    const s2 = 2 * sigC * sigC;
    for (let oy = -radius; oy <= radius; oy++) {
      for (let ox = -radius; ox <= radius; ox++) {
        const w = Math.exp(-(ox * ox + oy * oy) / s2);
        off.push(ox, oy); rawW.push(w); sumW += w;
      }
    }
    this.kernel = { off: new Int32Array(off), wn: new Float32Array(rawW.map((w) => w / sumW)), radius };
  }

  setProcess(power: number, speed: number): void { this._power = power; this._speed = speed; }

  /** 沉积一条扫描段（沿段按 dx 步长采样，能量守恒分配） */
  depositSegment(s: ScanSegment): void {
    const { N, P, dx, T, peak, covered, kernel, cellC, cal } = this;
    const ePerMm = (this.eta * this._power) / Math.max(1, this._speed); // 吸收线能量 J/mm
    const len = Math.hypot(s.x2 - s.x1, s.y2 - s.y1);
    const ns = Math.max(1, Math.round(len / dx));
    const dl = len / ns;
    const eSample = ePerMm * dl; // 每个采样点能量 J
    // 轮廓/支撑轨在宏观网格下的亚网格集中补偿
    const kindBoost = s.kind === 0 ? CONTOUR_MACRO_BOOST : s.kind === 4 ? SUPPORT_MACRO_BOOST : 1;
    const gx0 = (s.x1 + P / 2) / dx;
    const gy0 = (s.y1 + P / 2) / dx;
    const gx1 = (s.x2 + P / 2) / dx;
    const gy1 = (s.y2 + P / 2) / dx;
    const R = kernel.radius;
    const isSupport = s.kind === 4;
    for (let i = 0; i < ns; i++) {
      const t = (i + 0.5) / ns;
      const gx = gx0 + (gx1 - gx0) * t;
      const gy = gy0 + (gy1 - gy0) * t;
      const ix = Math.round(gx);
      const iy = Math.round(gy);
      if (ix < -R || iy < -R || ix >= N + R || iy >= N + R) continue;
      const eEff = eSample * kindBoost * cal;
      for (let k = 0; k < kernel.wn.length; k++) {
        const cx = ix + kernel.off[k * 2];
        const cy = iy + kernel.off[k * 2 + 1];
        if (cx < 0 || cy < 0 || cx >= N || cy >= N) continue;
        const id = cy * N + cx;
        const wn = kernel.wn[k];
        const add = (eEff * wn) / cellC;
        T[id] += add;
        this.dose[id] += eSample * wn * kindBoost;
        if (T[id] > peak[id]) peak[id] = T[id];
        if (wn > 0.05) covered[id] = 1;
        if (isSupport) this.sink[id] = 1;
      }
    }
    this.segCount++;
    if (this.segCount % BATCH_SEG === 0) this.diffuse(1);
  }

  /** 显式有限差分扩散（Jacobi，r 稳定），含支撑向基板散热 */
  diffuse(steps: number): void {
    const { N, T, tmp, sink, preheat } = this;
    const r = DIFF_R;
    for (let st = 0; st < steps; st++) {
      for (let y = 0; y < N; y++) {
        const row = y * N;
        for (let x = 0; x < N; x++) {
          const id = row + x;
          const c = T[id];
          const l = x > 0 ? T[id - 1] : c;
          const rr = x < N - 1 ? T[id + 1] : c;
          const u = y > 0 ? T[id - N] : c;
          const d = y < N - 1 ? T[id + N] : c;
          let nv = c + r * (l + rr + u + d - 4 * c);
          if (sink[id]) nv += (preheat - nv) * 0.06; // 支撑柱导热到基板
          tmp[id] = nv;
        }
      }
      T.set(tmp);
    }
  }

  /** 层末统计与缺陷标记；domain 为切片实体掩膜（缺陷只在零件材料域内判定）。
   *  缺陷分类在轻度平滑的峰值场上进行，抑制网格/采样噪声；suppressLof 用于
   *  轮廓策略且熔池覆盖充分的层（粗网格不分辨轨级熔化，由熔池模型保证）。 */
  finish(params: ProcessParams, domain?: Uint8Array, opts: { suppressLof?: boolean } = {}): {
    maxT: number; meanT: number; maxGrad: number; p95Grad: number;
    meltCells: number; overCells: number; lofCells: number; maskCells: number;
    flags: Uint8Array; // bit0=over bit1=lof
    grad: Float32Array;
    overCentroid: { x: number; y: number; n: number };
    lofCentroid: { x: number; y: number; n: number };
  } {
    this.diffuse(FINAL_DIFFUSE);
    const { N, P, dx, peak, T, covered } = this;
    const m = this.material;
    const tOver = overheatThreshold(m);
    const tMeltLo = m.meltTemp * LOF_RATIO;
    // 峰值场轻度平滑（2 次 Jacobi，r=0.25），用于稳健的缺陷分类
    const sp = peak.slice();
    const spTmp = new Float32Array(N * N);
    for (let sw = 0; sw < 2; sw++) {
      for (let y = 0; y < N; y++) {
        for (let x = 0; x < N; x++) {
          const id = y * N + x;
          const c = sp[id];
          const l = x > 0 ? sp[id - 1] : c;
          const rr = x < N - 1 ? sp[id + 1] : c;
          const u = y > 0 ? sp[id - N] : c;
          const d = y < N - 1 ? sp[id + N] : c;
          spTmp[id] = c + 0.25 * (l + rr + u + d - 4 * c);
        }
      }
      sp.set(spTmp);
    }
    const flags = new Uint8Array(N * N);
    const grad = new Float32Array(N * N);
    let maxT = -Infinity;
    let sumT = 0;
    let maskCells = 0;
    let meltCells = 0, overCells = 0, lofCells = 0;
    let maxGrad = 0;
    const grads: number[] = [];
    let ox = 0, oy = 0, on = 0, lx = 0, ly = 0, ln = 0;
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < N; x++) {
        const id = y * N + x;
        const inDomain = domain ? domain[id] === 1 : covered[id] === 1;
        if (!inDomain) continue;
        maskCells++;
        const pkRaw = peak[id];
        if (pkRaw > maxT) maxT = pkRaw;
        sumT += T[id];
        const pk = sp[id];
        if (pk >= tMeltLo) meltCells++;
        if (!opts.suppressLof && pk < tMeltLo) {
          lofCells++;
          flags[id] |= 2;
          lx += -P / 2 + (x + 0.5) * dx; ly += -P / 2 + (y + 0.5) * dx; ln++;
        }
        if (pk >= tOver) {
          overCells++;
          flags[id] |= 1;
          ox += -P / 2 + (x + 0.5) * dx; oy += -P / 2 + (y + 0.5) * dx; on++;
        }
        const gx = x > 0 && x < N - 1 ? (T[id + 1] - T[id - 1]) / (2 * dx) : 0;
        const gy = y > 0 && y < N - 1 ? (T[id + N] - T[id - N]) / (2 * dx) : 0;
        const g = Math.hypot(gx, gy);
        grad[id] = g;
        if (g > maxGrad) maxGrad = g;
        grads.push(g);
      }
    }
    grads.sort((a, b) => a - b);
    const p95Grad = grads.length ? grads[Math.floor(grads.length * 0.95)] : 0;
    void params;
    return {
      maxT: maskCells ? maxT : this.preheat,
      meanT: maskCells ? sumT / maskCells : this.preheat,
      maxGrad, p95Grad, meltCells, overCells, lofCells, maskCells, flags, grad,
      overCentroid: { x: on ? ox / on : 0, y: on ? oy / on : 0, n: on },
      lofCentroid: { x: ln ? lx / ln : 0, y: ln ? ly / ln : 0, n: ln },
    };
  }
}

// ================= 熔池 Rosenthal 解析模型（自写） =================

export interface MeltPoolModel {
  peakT: number;
  length: number; // mm 沿扫描方向（总长）
  width: number; // mm 横向
  depth: number; // mm 熔深
  tailLength: number; // 拖尾长度
  contour: Vec2Like[]; // 顶面熔合等温线点（局部坐标，u 沿扫描方向）
  uniforms: {
    power: number; speed: number; eta: number; k: number; alpha: number;
    t0: number; tm: number; gain: number;
  };
}
interface Vec2Like { x: number; y: number }

/** Rosenthal 移动点热源：ΔT = ηP/(2πkR) · exp(-v(R+u)/(2α))，u 沿扫描方向，拖尾在 -u */
export function rosenthalDT(u: number, v: number, z: number, o: {
  power: number; speed: number; eta: number; k: number; alphaMm: number;
}): number {
  const alphaSI = o.alphaMm * 1e-6; // mm²/s -> m²/s
  const vSI = o.speed * 1e-3; // mm/s -> m/s
  const R = Math.hypot(u, v, z) * 1e-3; // mm -> m
  if (R < 1e-6) return 1e5;
  const uu = u * 1e-3;
  const coeff = (o.eta * o.power) / (2 * Math.PI * o.k * R);
  const expo = Math.exp((-vSI * (R + uu)) / (2 * alphaSI));
  return coeff * expo;
}

export function computeMeltPool(params: ProcessParams, material: MaterialProps): MeltPoolModel {
  const preheat = resolvePreheat(params, material);
  const eta = resolveEfficiency(params, material);
  const o = { power: params.power, speed: params.speed, eta, k: material.conductivity, alphaMm: material.alpha };
  // 熔池中心峰值：以体能量密度相对材料工艺窗口的经验估算（降阶模型，用于读数/着色归一）
  const ved = volumetricEnergyDensity(params, material);
  const vedNorm = (ved - material.vedOpt) / material.vedOpt;
  const peak = material.meltTemp + clamp(900 + 1500 * vedNorm, 200, 2200);
  // 数值求熔合等温线（顶面，细网格）
  const rangeU = 1.5, rangeV = 0.6, step = 0.012;
  const nu = Math.round((rangeU * 2) / step);
  const nv = Math.round((rangeV * 2) / step);
  let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
  const inside: Uint8Array = new Uint8Array(nu * nv);
  for (let i = 0; i < nu; i++) {
    const u = -rangeU + i * step;
    for (let j = 0; j < nv; j++) {
      const v = -rangeV + j * step;
      const T = preheat + rosenthalDT(u, v, 0, o);
      if (T >= material.meltTemp) {
        inside[j * nu + i] = 1;
        if (u < minU) minU = u; if (u > maxU) maxU = u;
        if (v < minV) minV = v; if (v > maxV) maxV = v;
      }
    }
  }
  // 熔深：u=0,v=0 沿 z 求等温面
  let depth = 0;
  for (let z = 0; z <= 2.0; z += 0.01) {
    const T = preheat + rosenthalDT(0, 0, z, o);
    if (T >= material.meltTemp) depth = z;
  }
  // 提取等温线轮廓（每列最外熔化点，上行 + 下行）
  const contour: Vec2Like[] = [];
  if (Number.isFinite(minU)) {
    for (let i = 0; i < nu; i++) {
      const u = -rangeU + i * step;
      let top = -Infinity;
      for (let j = 0; j < nv; j++) {
        if (inside[j * nu + i]) {
          const v = -rangeV + j * step;
          if (v > top) top = v;
        }
      }
      if (Number.isFinite(top)) contour.push({ x: u, y: top });
    }
    for (let i = nu - 1; i >= 0; i--) {
      const u = -rangeU + i * step;
      let bot = Infinity;
      for (let j = 0; j < nv; j++) {
        if (inside[j * nu + i]) {
          const v = -rangeV + j * step;
          if (v < bot) bot = v;
        }
      }
      if (Number.isFinite(bot)) contour.push({ x: u, y: bot });
    }
  }
  const length = Number.isFinite(minU) ? maxU - minU : 0;
  const width = Number.isFinite(minV) ? maxV - minV : 0;
  const tail = Number.isFinite(minU) ? -minU : 0;
  return {
    peakT: peak, length, width, depth, tailLength: tail, contour,
    uniforms: { power: params.power, speed: params.speed, eta, k: material.conductivity, alpha: material.alpha, t0: preheat, tm: material.meltTemp, gain: 1 },
  };
}

// ================= 整炉推演引擎 =================

export interface LayerStreamMsg {
  index: number;
  stats: LayerStats;
  T?: Float32Array;
  flags?: Uint8Array;
}

export interface EngineInput {
  jobId: string;
  partName: string;
  mesh: import('./types').MeshData;
  params: ProcessParams;
  support: SupportConfig;
  grid: number;
  plateSize: number;
  emitFields?: boolean;
  heatGain?: number;
  maxLayers?: number;
  onLayer?: (msg: LayerStreamMsg) => void;
  shouldStop?: () => boolean;
}

export function runEngine(input: EngineInput): RunSummary {
  const { jobId, partName, mesh, params, support, grid: N, plateSize: P } = input;
  const material = getMaterial(params.materialId);
  const lt = params.layerThickness;
  const bounds = computeBounds(mesh);
  const layerCountAll = layerCountFor(bounds, lt);
  const layerCount = Math.min(layerCountAll, input.maxLayers ?? layerCountAll);
  const ved = volumetricEnergyDensity(params, material);
  // 轮廓策略的熔合充分性门控（熔池宽度覆盖轮廓道距 + 能量不低于下限）
  const pool = computeMeltPool(params, material);
  const contourLofGate = params.strategy === 'contour'
    && ved >= material.vedMin * 0.9
    && pool.width >= Math.max(params.contourOffset, params.hatchSpacing * 0.5) * 1.15;
  const tStart = (typeof performance !== 'undefined' ? performance.now() : Date.now());

  // 支撑规划（确定性预分析）
  const plan: SupportPlan = buildSupportPlan(mesh, layerCount, lt, N, P, support);

  const C = N * N;
  let T = new Float32Array(C).fill(resolvePreheat(params, material));
  const overMap = new Float32Array(C);
  const lofMap = new Float32Array(C);
  const peakMap = new Float32Array(C).fill(resolvePreheat(params, material));
  const gradMap = new Float32Array(C);
  const maskAll = new Uint8Array(C);
  const stats: LayerStats[] = [];
  const events: DefectEvent[] = [];
  const layerHashes: number[] = [];
  let maxTAll = -Infinity;
  let maxGradAll = 0;
  let overLayers = 0;
  let lofLayers = 0;
  let stopped = false;

  for (let k = 0; k < layerCount; k++) {
    if (input.shouldStop?.()) { stopped = true; break; }
    const lStart = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const z = (k + 0.5) * lt;

    // 层间冷却（集总指数）
    if (k > 0) {
      const cool = Math.exp(-params.recoatTime / TAU_COOL);
      const t0 = resolvePreheat(params, material);
      for (let i = 0; i < C; i++) T[i] = t0 + (T[i] - t0) * cool;
    }

    const path = buildLayerScan(mesh, k, params, P, plan);
    const sliceSeg = sliceMesh(mesh, z);
    const domain = rasterizeSliceMask(sliceSeg, N, P);
    const solver = new LayerSolver(N, P, params, material, T, input.heatGain);
    solver.setProcess(params.power, params.speed);
    for (const seg of path.segments) solver.depositSegment(seg);
    const r = solver.finish(params, domain, { suppressLof: contourLofGate });
    T = solver.T; // 推进后的场作为下一层初值

    // 聚合地图
    for (let i = 0; i < C; i++) {
      if (r.flags[i] & 1) overMap[i] += 1;
      if (r.flags[i] & 2) lofMap[i] += 1;
      if (solver.peak[i] > peakMap[i]) peakMap[i] = solver.peak[i];
      if (r.grad[i] > gradMap[i]) gradMap[i] = r.grad[i];
      if (domain[i]) maskAll[i] = 1;
    }
    if (r.maxT > maxTAll) maxTAll = r.maxT;
    if (r.maxGrad > maxGradAll) maxGradAll = r.maxGrad;
    if (r.overCells > 0) overLayers++;
    if (r.lofCells > 0) lofLayers++;

    // 缺陷事件（每层每类至多一条代表事件；需达到最小格数门槛，避免边缘噪声）
    const minDefectCells = Math.max(3, Math.round(r.maskCells * 0.02));
    if (r.overCells >= minDefectCells && events.length < 500) {
      events.push({
        layer: k + 1, x: r.overCentroid.x, y: r.overCentroid.y, type: 'overheat',
        severity: r.maxT >= overheatThreshold(material) * 1.15 || r.overCells > r.maskCells * 0.25 ? 'critical' : 'warning',
        value: Math.round(r.maxT), threshold: Math.round(overheatThreshold(material)),
        message: `第 ${k + 1} 层出现过热区域 ${r.overCells} 格，峰值约 ${Math.round(r.maxT)}°C`,
      });
    }
    if (r.lofCells >= minDefectCells && events.length < 500) {
      events.push({
        layer: k + 1, x: r.lofCentroid.x, y: r.lofCentroid.y, type: 'lof',
        severity: r.lofCells > r.maskCells * 0.15 ? 'critical' : 'warning',
        value: Math.round(r.maxT), threshold: material.meltTemp,
        message: `第 ${k + 1} 层 ${r.lofCells} 个材料格峰值低于熔点 ${material.meltTemp}°C，疑似未熔合`,
      });
    }
    if (r.maxGrad > GRAD_WARN && events.length < 500) {
      events.push({
        layer: k + 1, x: 0, y: 0, type: 'gradient',
        severity: r.maxGrad > GRAD_WARN * 1.8 ? 'critical' : 'warning',
        value: Math.round(r.maxGrad), threshold: GRAD_WARN,
        message: `第 ${k + 1} 层最大温度梯度 ${Math.round(r.maxGrad)} °C/mm，翘曲/开裂风险升高`,
      });
    }

    const lEnd = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const lh = checksumArray(solver.peak, 1) ^ Math.round(r.maxT) ^ (r.overCells * 7919) ^ (r.lofCells * 104729) ^ Math.round(r.maxGrad * 10);
    layerHashes.push(lh >>> 0);
    const statsItem: LayerStats = {
      layer: k + 1, z: Math.round(z * 1000) / 1000,
      maxT: Math.round(r.maxT * 10) / 10,
      meanT: Math.round(r.meanT * 10) / 10,
      maxGrad: Math.round(r.maxGrad * 10) / 10,
      p95Grad: Math.round(r.p95Grad * 10) / 10,
      meltCells: r.meltCells,
      overCells: r.overCells,
      lofCells: r.lofCells,
      maskCells: r.maskCells,
      scanLength: Math.round(path.totalLength * 10) / 10,
      scanTime: Math.round(path.scanTime * 100) / 100,
      computeMs: Math.round((lEnd - lStart) * 100) / 100,
      hash: lh >>> 0,
    };
    stats.push(statsItem);

    if (input.onLayer) {
      input.onLayer({
        index: k,
        stats: statsItem,
        T: input.emitFields ? T.slice() : undefined,
        flags: input.emitFields ? r.flags.slice() : undefined,
      });
    }
  }

  const tEnd = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const totalComputeMs = Math.round((tEnd - tStart) * 100) / 100;
  const hash = hashLayerSequence(layerHashes) + (stopped ? '-stop' : '');

  // 风险评分（0..100，确定性公式；缺陷率按格层加权）
  const domainCellLayers = stats.reduce((a, s) => a + s.maskCells, 0) || 1;
  const overCellLayers = stats.reduce((a, s) => a + s.overCells, 0);
  const lofCellLayers = stats.reduce((a, s) => a + s.lofCells, 0);
  const overRate = clamp(overCellLayers / domainCellLayers, 0, 1);
  const lofRate = clamp(lofCellLayers / domainCellLayers, 0, 1);
  const gradNorm = clamp(maxGradAll / (GRAD_WARN * 2), 0, 1);
  const thermalNorm = clamp((maxTAll - material.meltTemp) / (material.overheatTemp - material.meltTemp), 0, 1.4) / 1.4;
  const energyRisk = clamp(
    (Math.abs(ved - material.vedOpt) / material.vedOpt) * 0.5 +
    (ved > material.vedMax ? 0.3 : 0) + (ved < material.vedMin ? 0.3 : 0), 0, 1,
  );
  const riskScore = Math.round(clamp(100 * (
    0.30 * overRate + 0.26 * lofRate + 0.22 * gradNorm + 0.12 * thermalNorm + 0.10 * energyRisk
  ), 0, 100));

  events.sort((a, b) => (a.severity === b.severity ? b.layer - a.layer : a.severity === 'critical' ? -1 : 1));

  return {
    jobId,
    partName,
    layers: stats.length,
    grid: N,
    plateSize: P,
    totalComputeMs,
    hash,
    stats,
    overMap, lofMap, peakMap, gradMap, maskAll,
    events: events.slice(0, 400),
    maxTAll: Math.round(maxTAll * 10) / 10,
    maxGradAll: Math.round(maxGradAll * 10) / 10,
    overLayers,
    lofLayers,
    riskScore,
    ved: Math.round(ved * 100) / 100,
    finishedAt: Date.now(),
  };
}
