// ============================================================
// 切片与扫描路径生成 (确定性, 无随机)。
//
// 管线:
//   网格三角面 ∩ 层平面 z  -> 切片线段集合 (世界 XY)
//   线段 -> 扫描线奇偶填充 -> 二值掩膜 (宏热网格 / 精细路径网格)
//   条带: 扫描帧内按 hatchSpacing 逐行提取游程, 按条带宽度分组、蛇形排序
//   棋盘: 世界轴对齐岛格, 每岛按奇偶 0/90° 局部栅格化提取游程
//   轮廓: 世界帧精细掩膜的网格边界追踪 (Marching 边链), 腐蚀得到多道内轮廓
//
// 同一输入永远产生同一输出 (固定循环顺序, 无 Math.random/Date)。
// ============================================================

import type { LayerPaths, ScanPath, ScanConfig, Vec2 } from './types';

// ------------------------------------------------------------
// 三角网格切片
// ------------------------------------------------------------

/**
 * 求网格在高度 z 处的截面线段。
 * 返回扁平数组 [x1,y1,x2,y2, x1,y1,x2,y2, ...] (世界坐标 mm)。
 */
export function sliceMeshAtZ(tris: Float32Array, z: number): Float32Array {
  const out: number[] = [];
  const eps = 1e-9;
  for (let t = 0; t < tris.length; t += 9) {
    const ax = tris[t], ay = tris[t + 1], az = tris[t + 2];
    const bx = tris[t + 3], by = tris[t + 4], bz = tris[t + 5];
    const cx = tris[t + 6], cy = tris[t + 7], cz = tris[t + 8];

    const pts: number[] = [];
    // 三条边, 半开区间规则避免顶点重复计数
    intersectEdge(ax, ay, az, bx, by, bz, z, pts);
    intersectEdge(bx, by, bz, cx, cy, cz, z, pts);
    intersectEdge(cx, cy, cz, ax, ay, az, z, pts);

    // 去重
    const uniq: number[] = [];
    for (let i = 0; i < pts.length; i += 3) {
      const px = pts[i], py = pts[i + 1], pz = pts[i + 2];
      let dup = false;
      for (let j = 0; j < uniq.length; j += 3) {
        if (Math.abs(uniq[j] - px) < 1e-6 && Math.abs(uniq[j + 1] - py) < 1e-6) { dup = true; break; }
      }
      if (!dup) uniq.push(px, py, pz);
    }
    if (uniq.length === 6) {
      out.push(uniq[0], uniq[1], uniq[3], uniq[4]);
    } else if (uniq.length >= 6) {
      // 退化 (三角形共面等): 取前两个不同点
      out.push(uniq[0], uniq[1], uniq[3], uniq[4]);
    }
    void eps;
  }
  return new Float32Array(out);
}

function intersectEdge(
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  z: number, out: number[],
): void {
  const da = az - z, db = bz - z;
  // 严格跨面, 或端点恰在面上 (半开)
  const cross = (da < 0 && db >= 0) || (db < 0 && da >= 0) || (da === 0 && db !== 0) || (db === 0 && da !== 0);
  if (!cross) return;
  const t = da / (da - db); // z 线性插值参数 (az + t*(bz-az) = z)
  if (t < -1e-9 || t > 1 + 1e-9) return;
  const tc = Math.min(1, Math.max(0, t));
  out.push(ax + (bx - ax) * tc, ay + (by - ay) * tc, z);
}

// ------------------------------------------------------------
// 坐标帧变换 (扫描方向角)
// ------------------------------------------------------------

export interface Frame {
  cos: number;
  sin: number;
  /** 世界 -> 扫描帧: u 沿扫描方向, v 垂直 */
  toU: (x: number, y: number) => number;
  toV: (x: number, y: number) => number;
  /** 扫描帧 -> 世界 */
  toX: (u: number, v: number) => number;
  toY: (u: number, v: number) => number;
}

export function makeFrame(angleDeg: number): Frame {
  const a = (angleDeg * Math.PI) / 180;
  const cos = Math.cos(a), sin = Math.sin(a);
  return {
    cos, sin,
    toU: (x, y) => x * cos + y * sin,
    toV: (x, y) => -x * sin + y * cos,
    toX: (u, v) => u * cos - v * sin,
    toY: (u, v) => u * sin + v * cos,
  };
}

/** 把世界线段变换到扫描帧, 返回新扁平数组 */
export function transformSegments(seg: Float32Array, f: Frame): Float32Array {
  const out = new Float32Array(seg.length);
  for (let i = 0; i < seg.length; i += 4) {
    const x1 = seg[i], y1 = seg[i + 1], x2 = seg[i + 2], y2 = seg[i + 3];
    out[i] = f.toU(x1, y1);
    out[i + 1] = f.toV(x1, y1);
    out[i + 2] = f.toU(x2, y2);
    out[i + 3] = f.toV(x2, y2);
  }
  return out;
}

// ------------------------------------------------------------
// 扫描线奇偶栅格化
// ------------------------------------------------------------

export interface Grid2D {
  nx: number;
  ny: number;
  ox: number; // 原点 (格 0 左/下边) 世界或帧坐标
  oy: number;
  cell: number;
}

/**
 * 用线段的扫描线奇偶填充生成二值掩膜 (1=截面内)。
 * 采用"逐段登记跨越行"避免 O(行数×线段数)。
 */
export function rasterMask(seg: Float32Array, g: Grid2D): Uint8Array {
  const mask = new Uint8Array(g.nx * g.ny);
  // 每行的交叉点列表
  const rows: number[][] = new Array(g.ny);
  for (let j = 0; j < g.ny; j++) rows[j] = [];

  for (let i = 0; i < seg.length; i += 4) {
    const x1 = seg[i], y1 = seg[i + 1], x2 = seg[i + 2], y2 = seg[i + 3];
    if (Math.abs(y2 - y1) < 1e-12) continue; // 平行扫描线
    const yLo = Math.min(y1, y2), yHi = Math.max(y1, y2);
    // 行中心 yc_j = oy + (j+0.5)*cell
    let j0 = Math.floor((yLo - g.oy) / g.cell - 0.5) + 1;
    let j1 = Math.ceil((yHi - g.oy) / g.cell - 0.5);
    j0 = Math.max(0, j0);
    j1 = Math.min(g.ny - 1, j1);
    for (let j = j0; j <= j1; j++) {
      const yc = g.oy + (j + 0.5) * g.cell;
      if (yc <= yLo || yc >= yHi) continue;
      const t = (yc - y1) / (y2 - y1);
      const xc = x1 + (x2 - x1) * t;
      rows[j].push(xc);
    }
  }

  for (let j = 0; j < g.ny; j++) {
    const cr = rows[j];
    if (cr.length < 2) continue;
    cr.sort((a, b) => a - b);
    const rowBase = j * g.nx;
    for (let k = 0; k + 1 < cr.length; k += 2) {
      const a = cr[k], b = cr[k + 1];
      // 细胞中心 xc_i = ox + (i+0.5)*cell 落在 [a,b]
      let i0 = Math.ceil((a - g.ox) / g.cell - 0.5);
      let i1 = Math.floor((b - g.ox) / g.cell - 0.5);
      i0 = Math.max(0, i0);
      i1 = Math.min(g.nx - 1, i1);
      for (let i = i0; i <= i1; i++) mask[rowBase + i] = 1;
    }
  }
  return mask;
}

/** 线段包围盒 */
export function segmentsBounds(seg: Float32Array): { minX: number; minY: number; maxX: number; maxY: number } {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < seg.length; i += 4) {
    minX = Math.min(minX, seg[i], seg[i + 2]);
    maxX = Math.max(maxX, seg[i], seg[i + 2]);
    minY = Math.min(minY, seg[i + 1], seg[i + 3]);
    maxY = Math.max(maxY, seg[i + 1], seg[i + 3]);
  }
  if (!isFinite(minX)) return { minX: 0, minY: 0, maxX: 1, maxY: 1 };
  return { minX, minY, maxX, maxY };
}

function gridFromBounds(b: { minX: number; minY: number; maxX: number; maxY: number }, cell: number, margin = 0): Grid2D {
  const ox = b.minX - margin;
  const oy = b.minY - margin;
  const nx = Math.max(1, Math.ceil((b.maxX - b.minX + margin * 2) / cell));
  const ny = Math.max(1, Math.ceil((b.maxY - b.minY + margin * 2) / cell));
  return { nx, ny, ox, oy, cell };
}

// ------------------------------------------------------------
// 网格边界追踪 (轮廓路径)
// ------------------------------------------------------------

/**
 * 追踪二值掩膜的所有边界环, 返回世界坐标点列 (闭合, 不含重复终点)。
 * 边界 = 占据细胞与空细胞/网格外之间的格边; 用格点整数键链成环。
 */
export function traceBoundaryLoops(mask: Uint8Array, g: Grid2D): Vec2[][] {
  // 收集有向格边: 用 "格点键 -> 邻接格点键" 的边表 (无向, 每条边界格边唯一)
  const edgeKey = (i: number, j: number, corner: number): string => {
    // corner: 0=左下 1=右下 2=右上 3=左上, 由细胞 (i,j) 四角
    let cx = i, cy = j;
    if (corner === 1) cx = i + 1;
    if (corner === 2) { cx = i + 1; cy = j + 1; }
    if (corner === 3) cy = j + 1;
    return cx + ',' + cy;
  };
  const edges = new Map<string, { a: [number, number]; b: [number, number] }>();
  const addEdge = (p: [number, number], q: [number, number]) => {
    const ka = p[0] + ',' + p[1], kb = q[0] + ',' + q[1];
    const key = ka < kb ? ka + '|' + kb : kb + '|' + ka;
    if (!edges.has(key)) edges.set(key, { a: p, b: q });
  };
  const at = (i: number, j: number): number => (i < 0 || j < 0 || i >= g.nx || j >= g.ny ? 0 : mask[j * g.nx + i]);

  for (let j = 0; j < g.ny; j++) {
    for (let i = 0; i < g.nx; i++) {
      if (!mask[j * g.nx + i]) continue;
      // 下边 (角0->角1), 邻居 j-1
      if (!at(i, j - 1)) addEdge([i, j], [i + 1, j]);
      // 右边 (角1->角2), 邻居 i+1
      if (!at(i + 1, j)) addEdge([i + 1, j], [i + 1, j + 1]);
      // 上边 (角2->角3), 邻居 j+1
      if (!at(i, j + 1)) addEdge([i + 1, j + 1], [i, j + 1]);
      // 左边 (角3->角0), 邻居 i-1
      if (!at(i - 1, j)) addEdge([i, j + 1], [i, j]);
    }
  }

  // 邻接表: 格点 -> 相邻格点 (每条边两个方向)
  const adj = new Map<string, string[]>();
  const coordOf = (k: string): [number, number] => {
    const [x, y] = k.split(',').map(Number);
    return [x, y];
  };
  for (const e of edges.values()) {
    const ka = e.a[0] + ',' + e.a[1];
    const kb = e.b[0] + ',' + e.b[1];
    if (!adj.has(ka)) adj.set(ka, []);
    if (!adj.has(kb)) adj.set(kb, []);
    adj.get(ka)!.push(kb);
    adj.get(kb)!.push(ka);
  }

  // 链环: 从每条未用边出发, 每次在当前格点选一个未用边继续
  const usedEdges = new Set<string>();
  const loops: Vec2[][] = [];
  for (const [startKey, neighbors] of adj) {
    for (const firstNb of neighbors) {
      const ek = edgeKeyOf(startKey, firstNb);
      if (usedEdges.has(ek)) continue;
      const loop: Vec2[] = [];
      let cur = startKey;
      let next = firstNb;
      let guard = 0;
      while (guard++ < edges.size * 2 + 10) {
        const ekey = edgeKeyOf(cur, next);
        if (usedEdges.has(ekey)) break;
        usedEdges.add(ekey);
        const [gx, gy] = coordOf(cur);
        loop.push({ x: g.ox + gx * g.cell, y: g.oy + gy * g.cell });
        // 到达 next; 选下一条边 (优先不回退)
        const nk = next;
        const nbs = adj.get(nk) ?? [];
        let chosen: string | null = null;
        for (const cand of nbs) {
          if (cand === cur) continue;
          if (!usedEdges.has(edgeKeyOf(nk, cand))) { chosen = cand; break; }
        }
        if (!chosen) {
          // 可能只有回退边 (死端), 结束
          const back = nbs.find((c) => !usedEdges.has(edgeKeyOf(nk, c)));
          if (back) { chosen = back; } else break;
        }
        cur = nk;
        next = chosen;
        if (cur === startKey) break;
      }
      if (loop.length >= 3) {
        const simplified = simplifyCollinear(loop);
        loops.push(simplified);
      }
    }
  }
  return loops;
}

function edgeKeyOf(a: string, b: string): string {
  return a < b ? a + '|' + b : b + '|' + a;
}

/** 去掉共线中间点 (网格边界直行段) */
function simplifyCollinear(loop: Vec2[]): Vec2[] {
  const n = loop.length;
  if (n < 4) return loop;
  const out: Vec2[] = [];
  for (let i = 0; i < n; i++) {
    const p = loop[i];
    const prev = loop[(i - 1 + n) % n];
    const next = loop[(i + 1) % n];
    const cross = (p.x - prev.x) * (next.y - p.y) - (p.y - prev.y) * (next.x - p.x);
    if (Math.abs(cross) > 1e-9) out.push(p);
  }
  return out.length >= 3 ? out : loop;
}

/** 对掩膜做 r 次 4 邻域腐蚀 */
export function erodeMask(mask: Uint8Array, nx: number, ny: number, r: number): Uint8Array {
  let cur = mask;
  for (let k = 0; k < r; k++) {
    const nxt = new Uint8Array(nx * ny);
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const idx = j * nx + i;
        if (!cur[idx]) continue;
        if (i > 0 && cur[idx - 1] && i < nx - 1 && cur[idx + 1] &&
            j > 0 && cur[idx - nx] && j < ny - 1 && cur[idx + nx]) {
          nxt[idx] = 1;
        }
      }
    }
    cur = nxt;
  }
  return cur;
}

// ------------------------------------------------------------
// 路径提取
// ------------------------------------------------------------

interface Run {
  u0: number; u1: number; v: number;
  stripe: number;
  row: number;
}

/** 在扫描帧栅格中提取逐行游程 (hatch 线) */
function extractHatchRuns(
  segFrame: Float32Array,
  f: Frame,
  spacing: number,
  domain?: { minU: number; minV: number; maxU: number; maxV: number },
  worldClip?: (x: number, y: number) => boolean,
): { runs: Run[]; grid: Grid2D; mask: Uint8Array } {
  const b = domain
    ? { minX: domain.minU, minY: domain.minV, maxX: domain.maxU, maxY: domain.maxV }
    : segmentsBounds(segFrame);
  const g = gridFromBounds(b, spacing, spacing * 0.5);
  const mask = rasterMask(segFrame, g);
  const runs: Run[] = [];
  for (let j = 0; j < g.ny; j++) {
    const v = g.oy + (j + 0.5) * g.cell;
    let i = 0;
    while (i < g.nx) {
      if (!mask[j * g.nx + i]) { i++; continue; }
      let i0 = i;
      while (i < g.nx && mask[j * g.nx + i]) i++;
      const i1 = i - 1;
      const u0 = g.ox + i0 * g.cell;
      const u1 = g.ox + (i1 + 1) * g.cell;
      // 世界裁剪 (棋盘岛)
      if (worldClip) {
        const xc = f.toX((u0 + u1) / 2, v), yc = f.toY((u0 + u1) / 2, v);
        if (!worldClip(xc, yc)) continue;
      }
      runs.push({ u0, u1, v, stripe: Math.floor(v / spacing), row: j });
    }
  }
  return { runs, grid: g, mask };
}

function runsToPaths(runs: Run[], f: Frame, kind: ScanPath['kind'], serpentine: boolean): ScanPath[] {
  const paths: ScanPath[] = [];
  for (const r of runs) {
    let ua = r.u0, ub = r.u1;
    if (serpentine && (r.stripe & 1) === 1) { const tmp = ua; ua = ub; ub = tmp; }
    const x0 = f.toX(ua, r.v), y0 = f.toY(ua, r.v);
    const x1 = f.toX(ub, r.v), y1 = f.toY(ub, r.v);
    if (Math.hypot(x1 - x0, y1 - y0) < 1e-6) continue;
    paths.push({ pts: new Float32Array([x0, y0, x1, y1]), kind });
  }
  return paths;
}

/** 条带策略: 按条带宽度分组, 条带内按行序, 奇数条带反向 (蛇形) */
function buildStripePaths(seg: Float32Array, angleDeg: number, cfg: ScanConfig, kind: ScanPath['kind'] = 0): ScanPath[] {
  const f = makeFrame(angleDeg);
  const segF = transformSegments(seg, f);
  const { runs } = extractHatchRuns(segF, f, cfg.hatchSpacing);
  // 条带分组: 用条带宽度重新计算 stripeId (runs 里的 stripe 是按 spacing 的行号, 这里覆盖)
  const byStripe = new Map<number, Run[]>();
  for (const r of runs) {
    const sid = Math.floor(r.v / cfg.stripeWidth);
    if (!byStripe.has(sid)) byStripe.set(sid, []);
    byStripe.get(sid)!.push(r);
  }
  const ordered: Run[] = [];
  const sids = [...byStripe.keys()].sort((a, b) => a - b);
  for (const sid of sids) {
    const rs = byStripe.get(sid)!;
    rs.sort((a, b) => a.row - b.row);
    // 蛇形: 奇条带整体反转行序? 保持行序但游程方向在 runsToPaths 用 stripe 奇偶
    ordered.push(...rs);
  }
  // 重新标记 stripe 为条带 id 供蛇形方向
  for (const r of ordered) r.stripe = Math.floor(r.v / cfg.stripeWidth);
  return runsToPaths(ordered, f, kind, true);
}

/** 棋盘策略: 世界轴对齐岛格, 奇偶岛 hatch 角 0/90 交替 */
function buildCheckerPaths(seg: Float32Array, baseAngle: number, cfg: ScanConfig): ScanPath[] {
  const b = segmentsBounds(seg);
  const S = cfg.islandSize;
  const paths: ScanPath[] = [];
  const ix0 = Math.floor(b.minX / S), ix1 = Math.ceil(b.maxX / S);
  const iy0 = Math.floor(b.minY / S), iy1 = Math.ceil(b.maxY / S);
  for (let iy = iy0; iy <= iy1; iy++) {
    for (let ix = ix0; ix <= ix1; ix++) {
      const rx0 = ix * S, rx1 = (ix + 1) * S;
      const ry0 = iy * S, ry1 = (iy + 1) * S;
      // 岛与截面包围盒无交则跳过
      if (rx1 < b.minX || rx0 > b.maxX || ry1 < b.minY || ry0 > b.maxY) continue;
      const parity = (ix + iy) & 1;
      const angle = baseAngle + (parity ? 90 : 0);
      const f = makeFrame(angle);
      // 岛四角在扫描帧的包围域
      const corners: Array<[number, number]> = [
        [rx0, ry0], [rx1, ry0], [rx1, ry1], [rx0, ry1],
      ];
      let minU = Infinity, minV = Infinity, maxU = -Infinity, maxV = -Infinity;
      for (const [x, y] of corners) {
        const u = f.toU(x, y), v = f.toV(x, y);
        minU = Math.min(minU, u); maxU = Math.max(maxU, u);
        minV = Math.min(minV, v); maxV = Math.max(maxV, v);
      }
      const segF = transformSegments(seg, f);
      const clip = (x: number, y: number) => x >= rx0 - 1e-6 && x <= rx1 + 1e-6 && y >= ry0 - 1e-6 && y <= ry1 + 1e-6;
      const { runs } = extractHatchRuns(segF, f, cfg.hatchSpacing, { minU, minV, maxU, maxV }, clip);
      paths.push(...runsToPaths(runs, f, 0, false));
    }
  }
  return paths;
}

/** 轮廓策略: 边界环 + 腐蚀内偏多道 + 可选填充 */
function buildContourPaths(seg: Float32Array, baseAngle: number, cfg: ScanConfig): ScanPath[] {
  const paths: ScanPath[] = [];
  const pc = Math.min(0.15, Math.max(0.06, cfg.hatchSpacing * 0.9));
  const g = gridFromBounds(segmentsBounds(seg), pc, pc * 0.5);
  const mask0 = rasterMask(seg, g);
  const passes = Math.max(1, Math.round(cfg.contourCount));
  for (let k = 0; k < passes; k++) {
    let mask = mask0;
    if (k > 0) {
      const rCells = Math.max(1, Math.round((k * cfg.contourOffset) / pc));
      mask = erodeMask(mask0, g.nx, g.ny, rCells);
    }
    const loops = traceBoundaryLoops(mask, g);
    for (const loop of loops) {
      if (loop.length < 3) continue;
      const pts = new Float32Array((loop.length + 1) * 2);
      for (let i = 0; i < loop.length; i++) {
        pts[i * 2] = loop[i].x;
        pts[i * 2 + 1] = loop[i].y;
      }
      pts[loop.length * 2] = loop[0].x;
      pts[loop.length * 2 + 1] = loop[0].y;
      paths.push({ pts, kind: 1 });
    }
  }
  if (cfg.contourFill) {
    paths.push(...buildStripePaths(seg, baseAngle, cfg, 0));
  }
  return paths;
}

/**
 * 构建某一层的全部扫描路径。
 * @param partSeg 零件截面线段
 * @param supportSeg 支撑截面线段 (可选)
 */
export function buildLayerPaths(
  partSeg: Float32Array,
  cfg: ScanConfig,
  layerIndex: number,
  supportSeg: Float32Array | null,
): LayerPaths {
  const baseAngle = cfg.hatchAngle + layerIndex * cfg.layerRotation;
  const paths: ScanPath[] = [];

  if (cfg.strategy === 'stripe') {
    paths.push(...buildStripePaths(partSeg, baseAngle, cfg, 0));
  } else if (cfg.strategy === 'checker') {
    paths.push(...buildCheckerPaths(partSeg, baseAngle, cfg));
  } else {
    paths.push(...buildContourPaths(partSeg, baseAngle, cfg));
  }

  if (supportSeg && supportSeg.length >= 4) {
    // 支撑扫描: 复用条带提取, 能量系数在热求解中按 kind=2 衰减
    paths.push(...buildStripePaths(supportSeg, cfg.hatchAngle + layerIndex * cfg.layerRotation * 0.5, cfg, 2));
  }

  let totalLength = 0;
  for (const p of paths) {
    for (let i = 1; i < p.pts.length / 2; i++) {
      totalLength += Math.hypot(p.pts[i * 2] - p.pts[(i - 1) * 2], p.pts[i * 2 + 1] - p.pts[(i - 1) * 2 + 1]);
    }
  }
  return { paths, totalLength };
}

/** 宏热网格掩膜 (细胞中心奇偶填充) */
export function buildMacroMask(seg: Float32Array, g: Grid2D): Uint8Array {
  return rasterMask(seg, g);
}
