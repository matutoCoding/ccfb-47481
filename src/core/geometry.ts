import type { MeshData, Vec2, Vec3 } from './types';
import earcut from 'earcut';

// ---------------- STL 解析 / 导出 ----------------

export function parseSTL(buffer: ArrayBuffer, fallbackName = '导入零件'): MeshData {
  const bytes = new Uint8Array(buffer);
  // 二进制 STL: 80 头 + 4 三角数 + 每三角 50 字节
  if (bytes.length >= 84) {
    const dv = new DataView(buffer);
    const triCount = dv.getUint32(80, true);
    const expected = 84 + triCount * 50;
    const head = new TextDecoder().decode(bytes.subarray(0, 5));
    const looksAscii = head.trimStart().toLowerCase().startsWith('solid');
    if (!looksAscii || expected === bytes.length) {
      if (expected === bytes.length || (triCount > 0 && expected <= bytes.length && bytes.length - expected < 4)) {
        return parseBinarySTL(buffer, triCount, fallbackName);
      }
    }
  }
  return parseAsciiSTL(new TextDecoder().decode(buffer), fallbackName);
}

function parseBinarySTL(buffer: ArrayBuffer, triCount: number, name: string): MeshData {
  const dv = new DataView(buffer);
  const positions = new Float32Array(triCount * 9);
  const indices = new Uint32Array(triCount * 3);
  let off = 84;
  for (let t = 0; t < triCount; t++) {
    off += 12; // 法向
    for (let v = 0; v < 3; v++) {
      const base = t * 9 + v * 3;
      positions[base] = dv.getFloat32(off, true);
      positions[base + 1] = dv.getFloat32(off + 4, true);
      positions[base + 2] = dv.getFloat32(off + 8, true);
      off += 12;
    }
    off += 2; // attribute
    const i = t * 3;
    indices[i] = t * 3;
    indices[i + 1] = t * 3 + 1;
    indices[i + 2] = t * 3 + 2;
  }
  return { name, positions, indices };
}

function parseAsciiSTL(text: string, name: string): MeshData {
  const verts: number[] = [];
  const re = /vertex\s+([-\d.eE+]+)\s+([-\d.eE+]+)\s+([-\d.eE+]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    verts.push(parseFloat(m[1]), parseFloat(m[2]), parseFloat(m[3]));
  }
  const triCount = Math.floor(verts.length / 9);
  const positions = new Float32Array(verts.slice(0, triCount * 9));
  const indices = new Uint32Array(triCount * 3);
  for (let t = 0; t < triCount; t++) {
    indices[t * 3] = t * 3;
    indices[t * 3 + 1] = t * 3 + 1;
    indices[t * 3 + 2] = t * 3 + 2;
  }
  return { name, positions, indices };
}

export function meshToSTLBinary(mesh: MeshData): ArrayBuffer {
  const triCount = mesh.indices.length / 3;
  const buf = new ArrayBuffer(84 + triCount * 50);
  const dv = new DataView(buf);
  const header = new TextEncoder().encode('LPBF-SIM generated STL');
  new Uint8Array(buf, 0, Math.min(80, header.length)).set(header.subarray(0, 80));
  dv.setUint32(80, triCount, true);
  let off = 84;
  const p = mesh.positions;
  const idx = mesh.indices;
  for (let t = 0; t < triCount; t++) {
    const i0 = idx[t * 3] * 3;
    const i1 = idx[t * 3 + 1] * 3;
    const i2 = idx[t * 3 + 2] * 3;
    const ax = p[i1] - p[i0], ay = p[i1 + 1] - p[i0 + 1], az = p[i1 + 2] - p[i0 + 2];
    const bx = p[i2] - p[i0], by = p[i2 + 1] - p[i0 + 1], bz = p[i2 + 2] - p[i0 + 2];
    let nx = ay * bz - az * by;
    let ny = az * bx - ax * bz;
    let nz = ax * by - ay * bx;
    const nl = Math.hypot(nx, ny, nz) || 1;
    nx /= nl; ny /= nl; nz /= nl;
    dv.setFloat32(off, nx, true); dv.setFloat32(off + 4, ny, true); dv.setFloat32(off + 8, nz, true);
    off += 12;
    for (const vi of [i0, i1, i2]) {
      dv.setFloat32(off, p[vi], true);
      dv.setFloat32(off + 4, p[vi + 1], true);
      dv.setFloat32(off + 8, p[vi + 2], true);
      off += 12;
    }
    dv.setUint16(off, 0, true);
    off += 2;
  }
  return buf;
}

// ---------------- 网格构造工具 ----------------

export interface Bounds {
  min: Vec3;
  max: Vec3;
  size: Vec3;
  center: Vec3;
}

export function computeBounds(mesh: MeshData): Bounds {
  const p = mesh.positions;
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < p.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      if (p[i + k] < min[k]) min[k] = p[i + k];
      if (p[i + k] > max[k]) max[k] = p[i + k];
    }
  }
  return {
    min: { x: min[0], y: min[1], z: min[2] },
    max: { x: max[0], y: max[1], z: max[2] },
    size: { x: max[0] - min[0], y: max[1] - min[1], z: max[2] - min[2] },
    center: { x: (min[0] + max[0]) / 2, y: (min[1] + max[1]) / 2, z: (min[2] + max[2]) / 2 },
  };
}

/** 合并多个网格（索引偏移） */
export function mergeMeshes(meshes: MeshData[], name = 'part'): MeshData {
  let vCount = 0;
  let iCount = 0;
  for (const m of meshes) {
    vCount += m.positions.length / 3;
    iCount += m.indices.length;
  }
  const positions = new Float32Array(vCount * 3);
  const indices = new Uint32Array(iCount);
  let vo = 0;
  let io = 0;
  for (const m of meshes) {
    positions.set(m.positions, vo * 3);
    const base = vo;
    for (let i = 0; i < m.indices.length; i++) indices[io + i] = m.indices[i] + base;
    vo += m.positions.length / 3;
    io += m.indices.length;
  }
  return { name, positions, indices };
}

export interface Transform3 {
  rx?: number; ry?: number; rz?: number; // 度，按 Rz*Ry*Rx 顺序
  tx?: number; ty?: number; tz?: number;
}

/** 仿射变换网格（欧拉角 + 平移），返回新网格 */
export function transformMesh(mesh: MeshData, t: Transform3): MeshData {
  const rx = ((t.rx ?? 0) * Math.PI) / 180;
  const ry = ((t.ry ?? 0) * Math.PI) / 180;
  const rz = ((t.rz ?? 0) * Math.PI) / 180;
  const cx = Math.cos(rx), sx = Math.sin(rx);
  const cy = Math.cos(ry), sy = Math.sin(ry);
  const cz = Math.cos(rz), sz = Math.sin(rz);
  const tx = t.tx ?? 0, ty = t.ty ?? 0, tz = t.tz ?? 0;
  const p = mesh.positions;
  const out = new Float32Array(p.length);
  for (let i = 0; i < p.length; i += 3) {
    let x = p[i], y = p[i + 1], z = p[i + 2];
    // Rx
    let y1 = y * cx - z * sx;
    let z1 = y * sx + z * cx;
    y = y1; z = z1;
    // Ry
    let x1 = x * cy + z * sy;
    z1 = -x * sy + z * cy;
    x = x1; z = z1;
    // Rz
    x1 = x * cz - y * sz;
    y1 = x * sz + y * cz;
    x = x1; y = y1;
    out[i] = x + tx;
    out[i + 1] = y + ty;
    out[i + 2] = z + tz;
  }
  return { name: mesh.name, positions: out, indices: mesh.indices.slice() };
}

/**
 * 应用摆放：旋转后把最低点落到 z=0（放在基板上），再按 tx/ty 平移到工作台。
 */
export function applyPlacement(mesh: MeshData, placement: { rotX: number; rotY: number; rotZ: number; tx: number; ty: number }): MeshData {
  let m = transformMesh(mesh, { rx: placement.rotX, ry: placement.rotY, rz: placement.rotZ });
  const b = computeBounds(m);
  m = transformMesh(m, { tz: -b.min.z });
  m = transformMesh(m, { tx: placement.tx, ty: placement.ty });
  return m;
}

/** 轴对齐盒子（中心 cx,cy,cz，尺寸 sx,sy,sz），12 三角形 */
export function boxMesh(cx: number, cy: number, cz: number, sx: number, sy: number, sz: number, name = 'box'): MeshData {
  const hx = sx / 2, hy = sy / 2, hz = sz / 2;
  const v = [
    [cx - hx, cy - hy, cz - hz], [cx + hx, cy - hy, cz - hz], [cx + hx, cy + hy, cz - hz], [cx - hx, cy + hy, cz - hz],
    [cx - hx, cy - hy, cz + hz], [cx + hx, cy - hy, cz + hz], [cx + hx, cy + hy, cz + hz], [cx - hx, cy + hy, cz + hz],
  ];
  const faces = [
    [0, 3, 2], [0, 2, 1], // z-
    [4, 5, 6], [4, 6, 7], // z+
    [0, 1, 5], [0, 5, 4], // y-
    [2, 3, 7], [2, 7, 6], // y+
    [1, 2, 6], [1, 6, 5], // x+
    [0, 4, 7], [0, 7, 3], // x-
  ];
  return meshFromIndexed(v.flat(), faces.flat(), name);
}

/** 圆柱/圆环网格：axis 'z' 或 'y'；r0 内半径(0=实心)，r1 外半径 */
export function cylinderMesh(
  cx: number, cy: number, cz: number,
  rOuter: number, height: number, segments: number,
  opts: { axis?: 'z' | 'y'; rInner?: number; name?: string } = {},
): MeshData {
  const axis = opts.axis ?? 'z';
  const rIn = opts.rInner ?? 0;
  const name = opts.name ?? 'cylinder';
  const pos: number[] = [];
  const idx: number[] = [];
  const addV = (u: number, v: number, w: number): number => {
    if (axis === 'z') pos.push(cx + u, cy + v, cz + w);
    else pos.push(cx + u, cy + w, cz + v); // 剖面坐标 (u= x, v= z)，挤出沿 y=w
    return pos.length / 3 - 1;
  };
  const hh = height / 2;
  // 环上点：外/内 × 两端
  const ring = (r: number, w: number): number[] => {
    const ids: number[] = [];
    for (let i = 0; i < segments; i++) {
      const a = (i / segments) * Math.PI * 2;
      ids.push(addV(Math.cos(a) * r, Math.sin(a) * r, w));
    }
    return ids;
  };
  const oLo = ring(rOuter, -hh), oHi = ring(rOuter, hh);
  const iLo = rIn > 0 ? ring(rIn, -hh) : null;
  const iHi = rIn > 0 ? ring(rIn, hh) : null;
  const quad = (a: number, b: number, c: number, d: number) => { idx.push(a, b, c, a, c, d); };
  for (let i = 0; i < segments; i++) {
    const j = (i + 1) % segments;
    quad(oLo[i], oLo[j], oHi[j], oHi[i]); // 外壁
    if (iLo && iHi) quad(iLo[j], iLo[i], iHi[i], iHi[j]); // 内壁（反向）
    // 端面环带
    if (iLo && iHi) {
      quad(oHi[i], oHi[j], iHi[j], iHi[i]);
      quad(oLo[j], oLo[i], iLo[i], iLo[j]);
    } else {
      // 实心端盖：扇形中心
      const cHi = addV(0, 0, hh);
      const cLo = addV(0, 0, -hh);
      idx.push(cHi, oHi[i], oHi[j]);
      idx.push(cLo, oLo[j], oLo[i]);
    }
  }
  return meshFromIndexed(pos, idx, name);
}

/**
 * 沿 Z（或 Y）挤出带孔多边形。
 * profile 为 2D 轮廓点（轴 z 时 = XY；轴 y 时 = XZ），holes 为内孔环。
 * 端盖用 earcut 三角化，侧壁为四边形。
 */
export function extrudeProfile(
  outline: Vec2[], holes: Vec2[][],
  lo: number, hi: number,
  opts: { axis?: 'z' | 'y' | 'x'; origin?: Vec3; name?: string } = {},
): MeshData {
  const axis = opts.axis ?? 'z';
  const o = opts.origin ?? { x: 0, y: 0, z: 0 };
  const name = opts.name ?? 'extrude';
  const pos: number[] = [];
  const idx: number[] = [];
  const addV = (a: number, b: number, w: number): number => {
    if (axis === 'z') pos.push(o.x + a, o.y + b, o.z + w);
    else if (axis === 'y') pos.push(o.x + a, o.y + w, o.z + b);
    else pos.push(o.x + w, o.y + a, o.z + b); // axis 'x': 剖面 (a,b)=(y,z)
    return pos.length / 3 - 1;
  };
  // earcut 数据（所有环按顺序拼接，holeIndices 为孔起点的“顶点序号”）
  const data2d: number[] = [];
  const holeIndices: number[] = [];
  const rings: Vec2[][] = [outline, ...holes];
  for (const ring of rings) {
    if (ring === holes[0] || rings.indexOf(ring) > 0) {
      if (ring !== outline) holeIndices.push(data2d.length / 2);
    }
    for (const p of ring) data2d.push(p.x, p.y);
  }
  // 端盖用 earcut 三角化
  const tris = earcut(data2d, holeIndices.length ? holeIndices : undefined, 2);

  // 为端盖建立 2D 顶点 -> 3D 顶点索引（lo / hi 各一份）
  const capLo: number[] = [];
  const capHi: number[] = [];
  for (let i = 0; i < data2d.length / 2; i++) {
    capLo.push(addV(data2d[i * 2], data2d[i * 2 + 1], lo));
    capHi.push(addV(data2d[i * 2], data2d[i * 2 + 1], hi));
  }
  for (let t = 0; t < tris.length; t += 3) {
    const a = tris[t], b = tris[t + 1], c = tris[t + 2];
    idx.push(capHi[a], capHi[b], capHi[c]);
    idx.push(capLo[c], capLo[b], capLo[a]);
  }
  // 侧壁：每个环
  for (const ring of rings) {
    const n = ring.length;
    const loIds = ring.map((p) => addV(p.x, p.y, lo));
    const hiIds = ring.map((p) => addV(p.x, p.y, hi));
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      idx.push(loIds[i], loIds[j], hiIds[j], loIds[i], hiIds[j], hiIds[i]);
    }
  }
  return meshFromIndexed(pos, idx, name);
}

/** 多层环放样（用于涡轮叶片等扭转件）：rings 点数必须一致 */
export function loftMesh(rings: { z: number; pts: Vec2[] }[], name = 'loft'): MeshData {
  const pos: number[] = [];
  const idx: number[] = [];
  const n = rings[0].pts.length;
  const ringIds: number[][] = [];
  for (const r of rings) {
    const ids: number[] = [];
    for (const p of r.pts) {
      pos.push(p.x, p.y, r.z);
      ids.push(pos.length / 3 - 1);
    }
    ringIds.push(ids);
  }
  for (let k = 0; k < rings.length - 1; k++) {
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const a = ringIds[k][i], b = ringIds[k][j], c = ringIds[k + 1][j], d = ringIds[k + 1][i];
      idx.push(a, b, c, a, c, d);
    }
  }
  // 端盖扇形（环为简单凸/近似凸多边形）
  const bottomCenter = pos.length / 3;
  let bx = 0, by = 0;
  for (const p of rings[0].pts) { bx += p.x; by += p.y; }
  pos.push(bx / n, by / n, rings[0].z);
  const topCenter = pos.length / 3;
  let tx = 0, ty = 0;
  for (const p of rings[rings.length - 1].pts) { tx += p.x; ty += p.y; }
  pos.push(tx / n, ty / n, rings[rings.length - 1].z);
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    idx.push(bottomCenter, ringIds[0][j], ringIds[0][i]);
    idx.push(topCenter, ringIds[rings.length - 1][i], ringIds[rings.length - 1][j]);
  }
  return meshFromIndexed(pos, idx, name);
}

function meshFromIndexed(pos: number[], idx: number[], name: string): MeshData {
  return {
    name,
    positions: new Float32Array(pos),
    indices: new Uint32Array(idx),
  };
}

// ---------------- 切片 ----------------

/**
 * 用水平面 z 切网格，返回扁平线段 [x1,y1,x2,y2, ...]。
 * 半开边规则保证过顶点平面也稳定产出。
 */
export function sliceMesh(mesh: MeshData, z: number): Float64Array {
  const p = mesh.positions;
  const ix = mesh.indices;
  const out: number[] = [];
  for (let t = 0; t < ix.length; t += 3) {
    const i0 = ix[t] * 3, i1 = ix[t + 1] * 3, i2 = ix[t + 2] * 3;
    const zs = [p[i0 + 2], p[i1 + 2], p[i2 + 2]];
    if (z < Math.min(zs[0], zs[1], zs[2]) || z > Math.max(zs[0], zs[1], zs[2])) continue;
    const xs = [p[i0], p[i1], p[i2]];
    const ys = [p[i0 + 1], p[i1 + 1], p[i2 + 1]];
    const pts: number[] = [];
    const edges = [[0, 1], [1, 2], [2, 0]];
    for (const [a, b] of edges) {
      const za = zs[a], zb = zs[b];
      if ((za <= z && zb > z) || (zb <= z && za > z)) {
        const tt = (z - za) / (zb - za);
        pts.push(xs[a] + (xs[b] - xs[a]) * tt, ys[a] + (ys[b] - ys[a]) * tt);
      }
    }
    if (pts.length === 4) {
      out.push(pts[0], pts[1], pts[2], pts[3]);
    }
  }
  return new Float64Array(out);
}

export interface StitchLoop {
  pts: Vec2[];
  closed: boolean;
}

/** 量化键缝合切片线段为有序环（容差 mm）；每条线段恰好使用一次 */
export function stitchLoops(seg: Float64Array, tol = 2e-3): StitchLoop[] {
  const n = seg.length / 4;
  if (n === 0) return [];
  const q = (v: number) => Math.round(v / tol);
  const key = (x: number, y: number) => `${q(x)},${q(y)}`;
  const ep = (s: number, end: 0 | 1): Vec2 =>
    end === 0 ? { x: seg[s * 4], y: seg[s * 4 + 1] } : { x: seg[s * 4 + 2], y: seg[s * 4 + 3] };
  const keyA = (s: number) => key(seg[s * 4], seg[s * 4 + 1]);
  const keyB = (s: number) => key(seg[s * 4 + 2], seg[s * 4 + 3]);
  // 端点键 -> 关联线段
  const adj = new Map<string, number[]>();
  const link = (k: string, s: number) => {
    let arr = adj.get(k);
    if (!arr) { arr = []; adj.set(k, arr); }
    arr.push(s);
  };
  for (let s = 0; s < n; s++) {
    link(keyA(s), s);
    link(keyB(s), s);
  }
  const used = new Uint8Array(n);
  const loops: StitchLoop[] = [];
  for (let s0 = 0; s0 < n; s0++) {
    if (used[s0]) continue;
    used[s0] = 1;
    const startKey = keyA(s0);
    const pts: Vec2[] = [ep(s0, 0), ep(s0, 1)];
    let atKey = keyB(s0);
    let closed = atKey === startKey;
    let guard = 0;
    while (!closed && guard++ < n + 2) {
      if (atKey === startKey) { closed = true; break; }
      const cand = adj.get(atKey);
      let next = -1;
      if (cand) for (const c of cand) { if (!used[c]) { next = c; break; } }
      if (next < 0) break; // 开口链
      used[next] = 1;
      if (keyA(next) === atKey) {
        pts.push(ep(next, 1));
        atKey = keyB(next);
      } else {
        pts.push(ep(next, 0));
        atKey = keyA(next);
      }
      if (atKey === startKey) closed = true;
    }
    loops.push({ pts, closed });
  }
  return loops;
}

export function polygonArea(loop: Vec2[]): number {
  let a = 0;
  for (let i = 0; i < loop.length; i++) {
    const j = (i + 1) % loop.length;
    a += loop[i].x * loop[j].y - loop[j].x * loop[i].y;
  }
  return a / 2;
}

export function pointInPolygon(p: Vec2, poly: Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x, yi = poly[i].y, xj = poly[j].x, yj = poly[j].y;
    if ((yi > p.y) !== (yj > p.y) && p.x < ((xj - xi) * (p.y - yi)) / (yj - yi || 1e-12) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

/** 圆多边形点 */
export function circlePoints(r: number, seg: number, cx = 0, cy = 0, startAngle = 0): Vec2[] {
  const pts: Vec2[] = [];
  for (let i = 0; i < seg; i++) {
    const a = startAngle + (i / seg) * Math.PI * 2;
    pts.push({ x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r });
  }
  return pts;
}

/** 矩形轮廓点（CCW） */
export function rectPoints(w: number, d: number, cx = 0, cy = 0): Vec2[] {
  const hx = w / 2, hy = d / 2;
  return [
    { x: cx - hx, y: cy - hy }, { x: cx + hx, y: cy - hy },
    { x: cx + hx, y: cy + hy }, { x: cx - hx, y: cy + hy },
  ];
}
