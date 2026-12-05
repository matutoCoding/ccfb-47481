// ============================================================
// 支撑生成与摆放分析 (确定性)。
// 在"已旋转 + 已落板"的零件网格上检测朝下悬垂面, 按支撑形式
// 生成线/网格/块状支撑网格 (与零件面接触、不体积重叠),
// 并统计悬垂面积、支撑数量与体积, 供摆放页与风险评分使用。
// ============================================================

import type { MeshData, PlacementConfig, Vec3 } from './types';
import { MeshBuilder } from './testParts';
import { sliceMeshAtZ, rasterMask, type Grid2D } from './slicer';

export interface SupportBuild {
  mesh: MeshData | null;
  /** 支撑柱/墙单元数 */
  count: number;
  /** 支撑体积估计 mm³ */
  volume: number;
  /** 朝下悬垂面积 mm² */
  overhangArea: number;
  /** 悬垂风险分 0..1 */
  overhangScore: number;
  /** 锚点 (支撑顶端位置) */
  anchors: Vec3[];
}

/** 计算三角形几何法向 (未归一化) 与面积 */
function triNormalArea(
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
): { nx: number; ny: number; nz: number; area: number } {
  const ux = bx - ax, uy = by - ay, uz = bz - az;
  const vx = cx - ax, vy = cy - ay, vz = cz - az;
  const nx = uy * vz - uz * vy;
  const ny = uz * vx - ux * vz;
  const nz = ux * vy - uy * vx;
  const len = Math.hypot(nx, ny, nz);
  return { nx, ny, nz, area: len / 2 };
}

/**
 * 检测悬垂并生成支撑。
 * @param placedTris 已施加摆放旋转并落板 (minZ=0) 的零件三角形
 */
export function buildSupports(placedTris: Float32Array, p: PlacementConfig): SupportBuild {
  const anchors: Vec3[] = [];
  let overhangArea = 0;

  if (!p.supportEnabled) {
    return { mesh: null, count: 0, volume: 0, overhangArea: scanOverhangArea(placedTris, p.supportAngle), overhangScore: 0, anchors };
  }

  const angleRad = (p.supportAngle * Math.PI) / 180;
  const cosLimit = Math.cos(angleRad); // 倾角 < 阈值 <=> |nz| > cos(阈值)

  // 候选锚点用 spacing 网格去重
  const seen = new Map<string, Vec3>();
  const densityHash = (ix: number, iy: number) => {
    let h = (ix * 73856093) ^ (iy * 19349663);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  };

  for (let t = 0; t < placedTris.length; t += 9) {
    const ax = placedTris[t], ay = placedTris[t + 1], az = placedTris[t + 2];
    const bx = placedTris[t + 3], by = placedTris[t + 4], bz = placedTris[t + 5];
    const cx = placedTris[t + 6], cy = placedTris[t + 7], cz = placedTris[t + 8];
    const n = triNormalArea(ax, ay, az, bx, by, bz, cx, cy, cz);
    const nl = Math.hypot(n.nx, n.ny, n.nz) || 1;
    const nzN = n.nz / nl;
    // 朝下且与基板夹角小于临界角
    if (nzN > -0.02) continue;
    const incl = Math.acos(Math.min(1, Math.abs(nzN))); // 与 XY 平面夹角
    if (incl > angleRad) continue;
    overhangArea += n.area;

    // 在三角形 XY 投影包围盒内按 spacing 布点, 重心坐标判内并插值 z
    const minX = Math.min(ax, bx, cx), maxX = Math.max(ax, bx, cx);
    const minY = Math.min(ay, by, cy), maxY = Math.max(ay, by, cy);
    const step = p.supportSpacing;
    const i0 = Math.floor(minX / step), i1 = Math.ceil(maxX / step);
    const j0 = Math.floor(minY / step), j1 = Math.ceil(maxY / step);
    for (let ix = i0; ix <= i1; ix++) {
      for (let jy = j0; jy <= j1; jy++) {
        const px = ix * step + step * 0.5;
        const py = jy * step + step * 0.5;
        if (px < minX || px > maxX || py < minY || py > maxY) continue;
        const bary = barycentricXY(px, py, ax, ay, bx, by, cx, cy);
        if (!bary) continue;
        if (densityHash(ix, jy) > p.supportDensity) continue;
        const zTop = bary.w0 * az + bary.w1 * bz + bary.w2 * cz;
        const key = ix + ',' + jy;
        const exist = seen.get(key);
        if (!exist || zTop > exist.z) seen.set(key, { x: px, y: py, z: zTop });
      }
    }
  }

  for (const a of seen.values()) anchors.push(a);
  anchors.sort((a, b) => (a.y - b.y) || (a.x - b.x));

  // 生成支撑网格
  const mb = new MeshBuilder();
  const gap = 0.15;
  let volume = 0;
  const w = p.supportWidth;
  for (const a of anchors) {
    const h = Math.max(1, a.z - gap);
    const cz = h / 2;
    if (p.supportType === 'block') {
      const s = p.supportSpacing * 0.82;
      mb.box(a.x, a.y, cz, s, s, h);
      volume += s * s * h;
    } else if (p.supportType === 'grid') {
      const L = p.supportSpacing * 1.25;
      mb.box(a.x, a.y, cz, L, w, h);
      mb.box(a.x, a.y, cz, w, L, h);
      volume += 2 * L * w * h;
    } else {
      mb.box(a.x, a.y, cz, w, w, h);
      volume += w * w * h;
    }
  }

  // 悬垂风险分: 相对参考层面积 (约 3000 mm²) 与支撑覆盖率
  const overhangScore = Math.max(0, Math.min(1, overhangArea / 2600));
  return {
    mesh: anchors.length > 0 ? mb.build('supports', '支撑') : null,
    count: anchors.length,
    volume,
    overhangArea,
    overhangScore,
    anchors,
  };
}

/** 不生成支撑时仍统计悬垂面积 */
function scanOverhangArea(tris: Float32Array, angleDeg: number): number {
  const angleRad = (angleDeg * Math.PI) / 180;
  let area = 0;
  for (let t = 0; t < tris.length; t += 9) {
    const n = triNormalArea(
      tris[t], tris[t + 1], tris[t + 2],
      tris[t + 3], tris[t + 4], tris[t + 5],
      tris[t + 6], tris[t + 7], tris[t + 8],
    );
    const nl = Math.hypot(n.nx, n.ny, n.nz) || 1;
    const nzN = n.nz / nl;
    if (nzN > -0.02) continue;
    const incl = Math.acos(Math.min(1, Math.abs(nzN)));
    if (incl <= angleRad) area += n.area;
  }
  return area;
}

function barycentricXY(
  px: number, py: number,
  ax: number, ay: number, bx: number, by: number, cx: number, cy: number,
): { w0: number; w1: number; w2: number } | null {
  const denom = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
  if (Math.abs(denom) < 1e-12) return null;
  const w0 = ((by - cy) * (px - cx) + (cx - bx) * (py - cy)) / denom;
  const w1 = ((cy - ay) * (px - cx) + (ax - cx) * (py - cy)) / denom;
  const w2 = 1 - w0 - w1;
  const eps = 1e-6;
  if (w0 >= -eps && w1 >= -eps && w2 >= -eps) return { w0, w1, w2 };
  return null;
}

/**
 * 采样若干高度估计层截面面积统计 (摆放页实时用, 轻量)。
 */
export function estimateLayerAreas(tris: Float32Array, zMax: number, sampleCount = 20): { avg: number; max: number; min: number } {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < tris.length; i += 3) {
    minX = Math.min(minX, tris[i]); maxX = Math.max(maxX, tris[i]);
    minY = Math.min(minY, tris[i + 1]); maxY = Math.max(maxY, tris[i + 1]);
  }
  const span = Math.max(maxX - minX, maxY - minY, 10);
  const cell = span / 110;
  const g: Grid2D = { nx: 120, ny: 120, ox: minX - cell * 2, oy: minY - cell * 2, cell };
  const areas: number[] = [];
  for (let s = 1; s <= sampleCount; s++) {
    const z = (s / (sampleCount + 1)) * zMax;
    const seg = sliceMeshAtZ(tris, z);
    if (seg.length < 4) { areas.push(0); continue; }
    const mask = rasterMask(seg, g);
    let cells = 0;
    for (let i = 0; i < mask.length; i++) cells += mask[i];
    areas.push(cells * cell * cell);
  }
  const valid = areas.filter((a) => a > 0);
  if (valid.length === 0) return { avg: 0, max: 0, min: 0 };
  return {
    avg: valid.reduce((a, b) => a + b, 0) / valid.length,
    max: Math.max(...valid),
    min: Math.min(...valid),
  };
}
