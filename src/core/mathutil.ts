// ============================================================
// 数学 / 确定性工具: 所有随机与哈希都在此集中, 仿真内核不使用
// Math.random / Date, 保证同参数结果逐位一致。
// ============================================================

import type { Bounds, Vec3 } from './types';

export const clamp = (v: number, lo: number, hi: number): number =>
  v < lo ? lo : v > hi ? hi : v;

export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

/** 确定性字符串哈希 (FNV-1a 32bit), 用于配置指纹 */
export function fnv1a(str: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  // 转无符号十六进制
  return (h >>> 0).toString(16).padStart(8, '0');
}

/** 对任意可 JSON 化对象做稳定序列化 (键排序), 再 FNV */
export function fingerprint(obj: unknown): string {
  return fnv1a(stableStringify(obj));
}

export function stableStringify(value: unknown): string {
  const seen = new WeakSet<object>();
  const walk = (v: unknown): string => {
    if (v === null || typeof v !== 'object') {
      if (typeof v === 'number') {
        // 归一化 -0
        return Object.is(v, -0) ? '0' : String(v);
      }
      return JSON.stringify(v);
    }
    if (Array.isArray(v)) {
      return '[' + v.map(walk).join(',') + ']';
    }
    const o = v as Record<string, unknown>;
    if (seen.has(o)) return '"<cycle>"';
    seen.add(o);
    const keys = Object.keys(o).sort();
    return '{' + keys.map((k) => JSON.stringify(k) + ':' + walk(o[k])).join(',') + '}';
  };
  return walk(value);
}

/** 确定性伪随机数生成器 (mulberry32) — 仅用于测试零件的细微装饰, 不参与热求解 */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ------------------------------------------------------------
// 向量 / 包围盒
// ------------------------------------------------------------

export function boundsOfTris(tris: Float32Array): Bounds {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < tris.length; i += 3) {
    const x = tris[i], y = tris[i + 1], z = tris[i + 2];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  return { minX, minY, minZ, maxX, maxY, maxZ };
}

/** 平移网格顶点 (原地写入 out, 可与 src 相同) */
export function translateTris(src: Float32Array, dx: number, dy: number, dz: number, out?: Float32Array): Float32Array {
  const dst = out ?? new Float32Array(src.length);
  for (let i = 0; i < src.length; i += 3) {
    dst[i] = src[i] + dx;
    dst[i + 1] = src[i + 1] + dy;
    dst[i + 2] = src[i + 2] + dz;
  }
  return dst;
}

/**
 * 欧拉旋转 (度), 顺序 Rz * Ry * Rx (先绕 X, 再 Y, 再 Z)。
 * 用于摆放姿态: rotX/rotY 倾斜, rotZ 平面朝向。
 * 输出写入 out (长度 3 或整个 tris)。
 */
export function rotateVec3(p: Vec3, rxDeg: number, ryDeg: number, rzDeg: number, out?: Vec3): Vec3 {
  const rx = (rxDeg * Math.PI) / 180;
  const ry = (ryDeg * Math.PI) / 180;
  const rz = (rzDeg * Math.PI) / 180;
  const cx = Math.cos(rx), sx = Math.sin(rx);
  const cy = Math.cos(ry), sy = Math.sin(ry);
  const cz = Math.cos(rz), sz = Math.sin(rz);

  // Rx
  let y = p.y * cx - p.z * sx;
  let z = p.y * sx + p.z * cx;
  let x = p.x;
  // Ry
  const x2 = x * cy + z * sy;
  const z2 = -x * sy + z * cy;
  // Rz
  const x3 = x2 * cz - y * sz;
  const y3 = x2 * sz + y * cz;

  const o = out ?? { x: 0, y: 0, z: 0 };
  o.x = x3; o.y = y3; o.z = z2;
  return o;
}

/** 对整个三角网格施加摆放旋转, 返回新数组 */
export function rotateTris(tris: Float32Array, rx: number, ry: number, rz: number): Float32Array {
  const out = new Float32Array(tris.length);
  const p: Vec3 = { x: 0, y: 0, z: 0 };
  const q: Vec3 = { x: 0, y: 0, z: 0 };
  for (let i = 0; i < tris.length; i += 9) {
    for (let v = 0; v < 3; v++) {
      p.x = tris[i + v * 3];
      p.y = tris[i + v * 3 + 1];
      p.z = tris[i + v * 3 + 2];
      rotateVec3(p, rx, ry, rz, q);
      out[i + v * 3] = q.x;
      out[i + v * 3 + 1] = q.y;
      out[i + v * 3 + 2] = q.z;
    }
  }
  return out;
}

/**
 * 把旋转后的网格落到基板上: 平移使 minZ = 0, 并把 XY 中心移到原点。
 * 返回平移量与新数组。
 */
export function seatOnPlate(tris: Float32Array): { tris: Float32Array; shift: Vec3; bounds: Bounds } {
  const b = boundsOfTris(tris);
  const cx = (b.minX + b.maxX) / 2;
  const cy = (b.minY + b.maxY) / 2;
  const shift: Vec3 = { x: -cx, y: -cy, z: -b.minZ };
  const out = translateTris(tris, shift.x, shift.y, shift.z);
  const nb = boundsOfTris(out);
  return { tris: out, shift, bounds: nb };
}

/** 点到线段距离 */
export function distPointSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(px - ax, py - ay);
  let t = ((px - ax) * dx + (py - ay) * dy) / len2;
  t = clamp(t, 0, 1);
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/** 线性插值采样扁平点列 (pts: [x,y,...]), 返回 {x,y,angle} */
export function samplePolyline(pts: Float32Array, cum: Float32Array, s: number): { x: number; y: number; angle: number } {
  const n = cum.length - 1; // 段数 = 点数-1; cum 长度 = 点数
  const total = cum[cum.length - 1];
  const target = clamp(s, 0, total);
  // 二分找段
  let lo = 0, hi = n;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (cum[mid + 1] < target) lo = mid + 1;
    else hi = mid;
  }
  const seg = clamp(lo, 0, n - 1);
  const segLen = cum[seg + 1] - cum[seg] || 1e-9;
  const t = (target - cum[seg]) / segLen;
  const x0 = pts[seg * 2], y0 = pts[seg * 2 + 1];
  const x1 = pts[(seg + 1) * 2], y1 = pts[(seg + 1) * 2 + 1];
  return {
    x: lerp(x0, x1, t),
    y: lerp(y0, y1, t),
    angle: Math.atan2(y1 - y0, x1 - x0),
  };
}

/** 计算扁平点列的累计长度表 (长度 = 点数) */
export function polylineCumulative(pts: Float32Array): Float32Array {
  const count = pts.length / 2;
  const cum = new Float32Array(count);
  let acc = 0;
  cum[0] = 0;
  for (let i = 1; i < count; i++) {
    acc += Math.hypot(pts[i * 2] - pts[(i - 1) * 2], pts[i * 2 + 1] - pts[(i - 1) * 2 + 1]);
    cum[i] = acc;
  }
  return cum;
}

/** 数值积分梯形法 */
export function trapz(xs: number[], ys: number[]): number {
  let s = 0;
  for (let i = 1; i < xs.length; i++) s += ((ys[i] + ys[i - 1]) / 2) * (xs[i] - xs[i - 1]);
  return s;
}
