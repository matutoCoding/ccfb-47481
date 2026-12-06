import type { LayerScanPath, ProcessParams, ScanSegment, SupportConfig } from './types';
import {
  computeBounds, polygonArea, sliceMesh, stitchLoops, type Bounds,
} from './geometry';
import type { MeshData, Vec2 } from './types';

export function layerZ(k: number, lt: number): number {
  return (k + 0.5) * lt;
}

export function layerCountFor(bounds: Bounds, lt: number): number {
  return Math.max(1, Math.ceil(bounds.size.z / lt - 1e-9));
}

// ---------------- 支撑规划（基于逐层占据对比的悬垂识别） ----------------

export interface SupportAnchor {
  x: number;
  y: number;
  topZ: number;
}

export interface SupportPlan {
  type: SupportConfig['type'];
  spacing: number;
  width: number;
  anchors: SupportAnchor[];
  /** block 模式的墙线行/列锚点 */
  rows: number[];
  cols: number[];
}

/** 把切片线段按扫描线奇偶填充光栅化为 N×N 实体掩膜（用于缺陷域与支撑分析） */
export function rasterizeSliceMask(seg: Float64Array, N: number, P: number): Uint8Array {
  const mask = new Uint8Array(N * N);
  const dx = P / N;
  const rows = new Float64Array(N);
  for (let j = 0; j < N; j++) rows[j] = -P / 2 + (j + 0.5) * dx;
  for (let j = 0; j < N; j++) {
    const y = rows[j];
    const xs: number[] = [];
    for (let s = 0; s < seg.length / 4; s++) {
      const y1 = seg[s * 4 + 1], y2 = seg[s * 4 + 3];
      if ((y1 <= y && y2 > y) || (y2 <= y && y1 > y)) {
        const t = (y - y1) / (y2 - y1);
        xs.push(seg[s * 4] + (seg[s * 4 + 2] - seg[s * 4]) * t);
      }
    }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const a = xs[k], b = xs[k + 1];
      // 仅标记格心落在区间内的格（避免边界膨胀导致的假未熔合）
      const i0 = Math.max(0, Math.ceil((a + P / 2 - 0.5 * dx) / dx));
      const i1 = Math.min(N - 1, Math.floor((b + P / 2 - 0.5 * dx) / dx));
      for (let i = i0; i <= i1; i++) {
        const cx = -P / 2 + (i + 0.5) * dx;
        if (cx >= a - 1e-9 && cx <= b + 1e-9) mask[j * N + i] = 1;
      }
    }
  }
  return mask;
}

function maskFromSeg(seg: Float64Array, _z: number, N: number, P: number): Uint8Array {
  return rasterizeSliceMask(seg, N, P);
}

/**
 * 两遍式支撑规划：逐层出粗网格占据，找出相对下层“新出现”的悬垂格，
 * 映射到支撑锚点网格，锚点顶高 = 附近悬垂的最高层 z。完全确定性。
 */
export function buildSupportPlan(
  mesh: MeshData,
  layerCount: number,
  lt: number,
  N: number,
  P: number,
  cfg: SupportConfig,
): SupportPlan {
  const empty: SupportPlan = { type: cfg.type, spacing: cfg.spacing, width: cfg.width, anchors: [], rows: [], cols: [] };
  if (cfg.type === 'none') return empty;
  const sp = cfg.spacing;
  // 锚点网格（与工作台对齐）
  const axs: number[] = [];
  const ays: number[] = [];
  for (let a = -P / 2 + sp / 2; a < P / 2; a += sp) { axs.push(a); ays.push(a); }
  const top = new Float64Array(axs.length * ays.length);
  let prev: Uint8Array | null = null;
  const dx = P / N;
  for (let k = 0; k < layerCount; k++) {
    const z = layerZ(k, lt);
    const seg = sliceMesh(mesh, z);
    const mask = maskFromSeg(seg, z, N, P);
    if (prev && k > 0) {
      for (let j = 0; j < N; j++) {
        for (let i = 0; i < N; i++) {
          const id = j * N + i;
          if (mask[id] && !prev[id]) {
            const cx = -P / 2 + (i + 0.5) * dx;
            const cy = -P / 2 + (j + 0.5) * dx;
            // 找最近锚点（半径 sp*0.8）
            const ai = Math.round((cx - (-P / 2 + sp / 2)) / sp);
            const aj = Math.round((cy - (-P / 2 + sp / 2)) / sp);
            for (let dj = -1; dj <= 1; dj++) {
              for (let di = -1; di <= 1; di++) {
                const ii = ai + di, jj = aj + dj;
                if (ii < 0 || jj < 0 || ii >= axs.length || jj >= ays.length) continue;
                const ax = axs[ii], ay = ays[jj];
                if (Math.hypot(cx - ax, cy - ay) <= sp * 0.85) {
                  const aid = jj * axs.length + ii;
                  if (z > top[aid]) top[aid] = z;
                }
              }
            }
          }
        }
      }
    }
    prev = mask;
  }
  const anchors: SupportAnchor[] = [];
  for (let jj = 0; jj < ays.length; jj++) {
    for (let ii = 0; ii < axs.length; ii++) {
      const t = top[jj * axs.length + ii];
      if (t > 0) anchors.push({ x: axs[ii], y: ays[jj], topZ: t });
    }
  }
  return { type: cfg.type, spacing: sp, width: cfg.width, anchors, rows: ays, cols: axs };
}

function supportSegmentsForLayer(plan: SupportPlan, z: number): ScanSegment[] {
  if (plan.type === 'none' || plan.anchors.length === 0) return [];
  const out: ScanSegment[] = [];
  const w = plan.width;
  const sp = plan.spacing;
  if (plan.type === 'pillar') {
    plan.anchors.forEach((a, gi) => {
      if (z > a.topZ + 1e-6) return;
      const h = w / 2;
      const corners: [number, number][] = [
        [a.x - h, a.y - h], [a.x + h, a.y - h], [a.x + h, a.y + h], [a.x - h, a.y + h],
      ];
      for (let e = 0; e < 4; e++) {
        const c1 = corners[e], c2 = corners[(e + 1) % 4];
        out.push({ x1: c1[0], y1: c1[1], x2: c2[0], y2: c2[1], kind: 4, group: gi });
      }
    });
  } else if (plan.type === 'grid') {
    plan.anchors.forEach((a, gi) => {
      if (z > a.topZ + 1e-6) return;
      const L = sp * 0.9;
      out.push({ x1: a.x - L / 2, y1: a.y, x2: a.x + L / 2, y2: a.y, kind: 4, group: gi * 2 });
      out.push({ x1: a.x, y1: a.y - L / 2, x2: a.x, y2: a.y + L / 2, kind: 4, group: gi * 2 + 1 });
    });
  } else {
    // block：沿有支撑活动锚点的行/列生成连续支撑墙
    const active = plan.anchors.filter((a) => z <= a.topZ + 1e-6);
    if (active.length === 0) return [];
    const byRow = new Map<number, SupportAnchor[]>();
    const byCol = new Map<number, SupportAnchor[]>();
    for (const a of active) {
      const rk = Math.round(a.y / sp) * sp;
      const ck = Math.round(a.x / sp) * sp;
      if (!byRow.has(rk)) byRow.set(rk, []);
      if (!byCol.has(ck)) byCol.set(ck, []);
      byRow.get(rk)!.push(a);
      byCol.get(ck)!.push(a);
    }
    let g = 0;
    for (const [ry, arr] of byRow) {
      const xs = arr.map((a) => a.x).sort((a, b) => a - b);
      out.push({ x1: xs[0] - sp / 2, y1: ry, x2: xs[xs.length - 1] + sp / 2, y2: ry, kind: 4, group: g++ });
    }
    for (const [cx, arr] of byCol) {
      const ys = arr.map((a) => a.y).sort((a, b) => a - b);
      out.push({ x1: cx, y1: ys[0] - sp / 2, x2: cx, y2: ys[ys.length - 1] + sp / 2, kind: 4, group: g++ });
    }
  }
  return out;
}

// ---------------- 轮廓环偏移 ----------------

function offsetLoop(loop: Vec2[], d: number, towardCentroid: boolean): Vec2[] {
  let cx = 0, cy = 0;
  for (const p of loop) { cx += p.x; cy += p.y; }
  cx /= loop.length; cy /= loop.length;
  return loop.map((p) => {
    const dx = towardCentroid ? cx - p.x : p.x - cx;
    const dy = towardCentroid ? cy - p.y : p.y - cy;
    const len = Math.hypot(dx, dy) || 1;
    return { x: p.x + (dx / len) * d, y: p.y + (dy / len) * d };
  });
}

interface LoopMeta {
  pts: Vec2[];
  closed: boolean;
  area: number;
  centroid: Vec2;
  isHole: boolean;
}

function contourSegments(seg: Float64Array, params: ProcessParams): ScanSegment[] {
  const stitched = stitchLoops(seg);
  if (stitched.length === 0) return [];
  const metas: LoopMeta[] = stitched.map((l) => {
    const area = polygonArea(l.pts);
    let cx = 0, cy = 0;
    for (const p of l.pts) { cx += p.x; cy += p.y; }
    return { pts: l.pts, closed: l.closed, area, centroid: { x: cx / l.pts.length, y: cy / l.pts.length }, isHole: false };
  });
  // 面积降序：外环在前；质心落在更大环内 => 孔环
  metas.sort((a, b) => Math.abs(b.area) - Math.abs(a.area));
  for (const m of metas) {
    for (const other of metas) {
      if (other === m || Math.abs(other.area) <= Math.abs(m.area)) continue;
      let inside = false;
      const poly = other.pts;
      for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const xi = poly[i].x, yi = poly[i].y, xj = poly[j].x, yj = poly[j].y;
        if ((yi > m.centroid.y) !== (yj > m.centroid.y) &&
          m.centroid.x < ((xj - xi) * (m.centroid.y - yi)) / (yj - yi || 1e-12) + xi) {
          inside = !inside;
        }
      }
      if (inside) { m.isHole = true; break; }
    }
  }
  const out: ScanSegment[] = [];
  let group = 0;
  const passes = Math.max(1, params.contourPasses);
  for (const m of metas) {
    for (let pass = 0; pass < passes; pass++) {
      const d = pass * params.contourOffset;
      const pts = d === 0 ? m.pts : offsetLoop(m.pts, d, !m.isHole);
      const edgeCount = m.closed ? pts.length : pts.length - 1;
      for (let i = 0; i < edgeCount; i++) {
        const a = pts[i];
        const b = pts[(i + 1) % pts.length];
        if (Math.hypot(b.x - a.x, b.y - a.y) < 1e-6) continue;
        out.push({ x1: a.x, y1: a.y, x2: b.x, y2: b.y, kind: 0, group: group * 10 + pass });
      }
    }
    group++;
  }
  return out;
}

// ---------------- 填充（条带 / 棋盘） ----------------

interface FrameSeg { u1: number; v1: number; u2: number; v2: number }

function infillSegments(seg: Float64Array, params: ProcessParams, P: number, layerIndex: number): ScanSegment[] {
  if (params.strategy === 'contour') return [];
  const theta = ((layerIndex * params.layerRotation) % 180) * Math.PI / 180;
  const cu = Math.cos(theta), su = Math.sin(theta);
  const toFrame = (x: number, y: number) => ({ u: x * cu + y * su, v: -x * su + y * cu });
  const toWorld = (u: number, v: number) => ({ x: cu * u - su * v, y: su * u + cu * v });

  const fs: FrameSeg[] = [];
  let vMin = Infinity, vMax = -Infinity;
  for (let s = 0; s < seg.length / 4; s++) {
    const a = toFrame(seg[s * 4], seg[s * 4 + 1]);
    const b = toFrame(seg[s * 4 + 2], seg[s * 4 + 3]);
    fs.push({ u1: a.u, v1: a.v, u2: b.u, v2: b.v });
    vMin = Math.min(vMin, a.v, b.v);
    vMax = Math.max(vMax, a.v, b.v);
  }
  if (fs.length === 0 || !Number.isFinite(vMin)) return [];
  const h = Math.max(0.02, params.hatchSpacing);

  // 每行 v 的奇偶区间（frame u）
  const rows: { v: number; intervals: [number, number][] }[] = [];
  let rIdx = 0;
  for (let v = Math.floor(vMin / h) * h + h * 0.5; v < vMax; v += h, rIdx++) {
    const us: number[] = [];
    for (const f of fs) {
      if ((f.v1 <= v && f.v2 > v) || (f.v2 <= v && f.v1 > v)) {
        const t = (v - f.v1) / (f.v2 - f.v1);
        us.push(f.u1 + (f.u2 - f.u1) * t);
      }
    }
    us.sort((a, b) => a - b);
    const intervals: [number, number][] = [];
    for (let k = 0; k + 1 < us.length; k += 2) {
      if (us[k + 1] - us[k] > 1e-4) intervals.push([us[k], us[k + 1]]);
    }
    if (intervals.length) rows.push({ v, intervals });
  }

  const out: ScanSegment[] = [];
  if (params.strategy === 'stripe') {
    const Ws = Math.max(h * 2, params.stripeWidth);
    const bands = new Map<number, { row: number; seg: ScanSegment[] }>();
    rows.forEach((row, ri) => {
      const b = Math.floor((row.v + P / 2) / Ws);
      let bucket = bands.get(b);
      if (!bucket) { bucket = { row: 0, seg: [] }; bands.set(b, bucket); }
      const rev = ri % 2 === 1; // 蛇形双向
      for (const [uA, uB] of row.intervals) {
        const wA = toWorld(uA, row.v), wB = toWorld(uB, row.v);
        const s: ScanSegment = rev
          ? { x1: wB.x, y1: wB.y, x2: wA.x, y2: wA.y, kind: 2, group: b }
          : { x1: wA.x, y1: wA.y, x2: wB.x, y2: wB.y, kind: 2, group: b };
        bucket.seg.push(s);
      }
    });
    [...bands.keys()].sort((a, b) => a - b).forEach((b) => out.push(...bands.get(b)!.seg));
  } else {
    // chess：按岛收集，棋盘奇偶序扫描
    const Cs = Math.max(h * 2, params.chessSize);
    const islands = new Map<number, { iu: number; iv: number; seg: ScanSegment[] }>();
    rows.forEach((row, ri) => {
      const iv = Math.floor((row.v + P / 2) / Cs);
      const rev = ri % 2 === 1;
      for (const [uA, uB] of row.intervals) {
        const iu0 = Math.floor((uA + P / 2) / Cs);
        const iu1 = Math.floor((uB + P / 2) / Cs);
        for (let iu = iu0; iu <= iu1; iu++) {
          const lo = iu * Cs - P / 2;
          const hi = (iu + 1) * Cs - P / 2;
          const ua = Math.max(uA, lo), ub = Math.min(uB, hi);
          if (ub - ua < 1e-4) continue;
          const id = iv * 100000 + iu;
          let isl = islands.get(id);
          if (!isl) { isl = { iu, iv, seg: [] }; islands.set(id, isl); }
          const wA = toWorld(ua, row.v), wB = toWorld(ub, row.v);
          isl.seg.push(rev
            ? { x1: wB.x, y1: wB.y, x2: wA.x, y2: wA.y, kind: 3, group: id }
            : { x1: wA.x, y1: wA.y, x2: wB.x, y2: wB.y, kind: 3, group: id });
        }
      }
    });
    const list = [...islands.values()];
    list.sort((a, b) => {
      const pa = (a.iu + a.iv) & 1, pb = (b.iu + b.iv) & 1;
      if (pa !== pb) return pa - pb; // 先偶数色岛
      if (a.iv !== b.iv) return a.iv - b.iv;
      return a.iu - b.iu;
    });
    for (const isl of list) {
      // 岛内蛇形：按段序交替方向（行已按 v 递增生成）
      isl.seg.forEach((s, i) => {
        if (i % 2 === 1) {
          const tmpX = s.x1, tmpY = s.y1;
          s.x1 = s.x2; s.y1 = s.y2; s.x2 = tmpX; s.y2 = tmpY;
        }
        out.push(s);
      });
    }
  }
  return out;
}

// ---------------- 单层路径总装 ----------------

export function buildLayerScan(
  mesh: MeshData,
  k: number,
  params: ProcessParams,
  plateSize: number,
  plan?: SupportPlan,
): LayerScanPath {
  const lt = params.layerThickness;
  const z = layerZ(k, lt);
  const seg = sliceMesh(mesh, z);
  const segments: ScanSegment[] = [];
  // 支撑先扫（位于下层/悬垂区）
  if (plan) segments.push(...supportSegmentsForLayer(plan, z));
  // 轮廓
  const contour = contourSegments(seg, params);
  segments.push(...contour);
  // 填充
  if (params.strategy !== 'contour' && params.contourForInfill) {
    // 轮廓已加
  }
  segments.push(...infillSegments(seg, params, plateSize, k));

  let totalLength = 0;
  let contourLength = 0;
  let infillLength = 0;
  let supportLength = 0;
  for (const s of segments) {
    const len = Math.hypot(s.x2 - s.x1, s.y2 - s.y1);
    totalLength += len;
    if (s.kind === 0) contourLength += len;
    else if (s.kind === 4) supportLength += len;
    else infillLength += len;
  }
  return {
    layer: k,
    z,
    segments,
    totalLength,
    vectorCount: segments.length,
    scanTime: totalLength / Math.max(1, params.speed),
    contourLength,
    infillLength,
    supportLength,
  };
}

/** 供 UI 路径预览：切指定层生成路径；若开启支撑则构建完整支撑规划 */
export function previewLayerScan(
  mesh: MeshData,
  k: number,
  params: ProcessParams,
  plateSize: number,
  support?: SupportConfig,
  grid = 96,
): LayerScanPath {
  let plan: SupportPlan | undefined;
  if (support && support.type !== 'none') {
    const bounds = computeBounds(mesh);
    const lc = layerCountFor(bounds, params.layerThickness);
    plan = buildSupportPlan(mesh, lc, params.layerThickness, grid, plateSize, support);
  }
  return buildLayerScan(mesh, k, params, plateSize, plan);
}
