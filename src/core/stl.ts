// ============================================================
// STL 读写: 支持二进制 STL 与 ASCII STL (导入用户零件),
// 以及把内置测试零件写成二进制 STL (scripts/gen-parts.ts)。
// 解析输出统一为 MeshData.tris: 每三角形 9 个 float (顶点 xyz*3)。
// ============================================================

import type { MeshData } from './types';

/** 解析 STL ArrayBuffer (自动识别二进制/ASCII) */
export function parseSTL(buffer: ArrayBuffer, id = 'imported', name = '导入零件'): MeshData {
  const bytes = new Uint8Array(buffer);
  // ASCII STL 以 "solid" 开头; 二进制 STL 头部也可能含 solid, 用尺寸校验兜底
  const head = readAsciiPrefix(bytes, 512);
  const isAsciiHead = /^\s*solid\b/i.test(head);

  if (isAsciiHead && looksLikeAsciiSTL(bytes)) {
    return parseAsciiSTL(head + decodeTail(bytes, 512), id, name);
  }
  return parseBinarySTL(buffer, id, name);
}

function readAsciiPrefix(bytes: Uint8Array, n: number): string {
  const slice = bytes.subarray(0, Math.min(n, bytes.length));
  let s = '';
  for (let i = 0; i < slice.length; i++) s += String.fromCharCode(slice[i]);
  return s;
}

function decodeTail(bytes: Uint8Array, start: number): string {
  const slice = bytes.subarray(start);
  let s = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < slice.length; i += CHUNK) {
    s += String.fromCharCode.apply(null, Array.from(slice.subarray(i, i + CHUNK)) as number[]);
  }
  return s;
}

function looksLikeAsciiSTL(bytes: Uint8Array): boolean {
  // 在头部 4KB 内寻找 facet/vertex 关键字
  const head = readAsciiPrefix(bytes, Math.min(4096, bytes.length)).toLowerCase();
  return head.includes('facet') && head.includes('vertex');
}

function parseBinarySTL(buffer: ArrayBuffer, id: string, name: string): MeshData {
  const dv = new DataView(buffer);
  if (buffer.byteLength < 84) throw new Error('STL 文件过小, 不是有效的二进制 STL');
  const triCount = dv.getUint32(80, true);
  const expected = 84 + triCount * 50;
  if (expected !== buffer.byteLength) {
    // 尺寸不符: 可能是 ASCII (头部 solid 但无 facet 在前 512 的极端情况)
    const text = decodeTail(new Uint8Array(buffer), 0);
    if (/facet\s+normal/i.test(text) && /vertex/i.test(text)) {
      return parseAsciiSTL(text, id, name);
    }
    throw new Error(
      `二进制 STL 尺寸校验失败: 头部声明 ${triCount} 三角形应占 ${expected} 字节, 实际 ${buffer.byteLength} 字节`,
    );
  }
  const tris = new Float32Array(triCount * 9);
  let off = 84;
  for (let t = 0; t < triCount; t++) {
    // 法向 3 float 跳过
    off += 12;
    for (let v = 0; v < 3; v++) {
      tris[t * 9 + v * 3] = dv.getFloat32(off, true);
      tris[t * 9 + v * 3 + 1] = dv.getFloat32(off + 4, true);
      tris[t * 9 + v * 3 + 2] = dv.getFloat32(off + 8, true);
      off += 12;
    }
    off += 2; // attribute byte count
  }
  return { id, name, tris };
}

function parseAsciiSTL(text: string, id: string, name: string): MeshData {
  const verts: number[] = [];
  const re = /vertex\s+([-\d.eE+]+)\s+([-\d.eE+]+)\s+([-\d.eE+]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    verts.push(parseFloat(m[1]), parseFloat(m[2]), parseFloat(m[3]));
  }
  if (verts.length < 9) throw new Error('ASCII STL 中未解析到有效的 vertex 数据');
  // 每个 facet 3 个顶点 = 9 floats; 截断到 9 的倍数
  const triCount = Math.floor(verts.length / 9);
  const tris = new Float32Array(triCount * 9);
  for (let i = 0; i < tris.length; i++) tris[i] = verts[i];
  return { id, name, tris };
}

/** 把 MeshData 写成二进制 STL (ArrayBuffer) */
export function writeBinarySTL(mesh: MeshData, header = 'LPBF SIM STUDIO'): ArrayBuffer {
  const triCount = mesh.tris.length / 9;
  const buffer = new ArrayBuffer(84 + triCount * 50);
  const dv = new DataView(buffer);
  const hdr = new Uint8Array(buffer, 0, 80);
  const h = header.slice(0, 79);
  for (let i = 0; i < h.length; i++) hdr[i] = h.charCodeAt(i) & 0xff;
  dv.setUint32(80, triCount, true);
  let off = 84;
  for (let t = 0; t < triCount; t++) {
    const base = t * 9;
    const ax = mesh.tris[base], ay = mesh.tris[base + 1], az = mesh.tris[base + 2];
    const bx = mesh.tris[base + 3], by = mesh.tris[base + 4], bz = mesh.tris[base + 5];
    const cx = mesh.tris[base + 6], cy = mesh.tris[base + 7], cz = mesh.tris[base + 8];
    // 法向 = (b-a) × (c-a)
    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = cx - ax, vy = cy - ay, vz = cz - az;
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const nl = Math.hypot(nx, ny, nz) || 1;
    nx /= nl; ny /= nl; nz /= nl;
    dv.setFloat32(off, nx, true); dv.setFloat32(off + 4, ny, true); dv.setFloat32(off + 8, nz, true);
    off += 12;
    dv.setFloat32(off, ax, true); dv.setFloat32(off + 4, ay, true); dv.setFloat32(off + 8, az, true);
    off += 12;
    dv.setFloat32(off, bx, true); dv.setFloat32(off + 4, by, true); dv.setFloat32(off + 8, bz, true);
    off += 12;
    dv.setFloat32(off, cx, true); dv.setFloat32(off + 4, cy, true); dv.setFloat32(off + 8, cz, true);
    off += 12;
    dv.setUint16(off, 0, true);
    off += 2;
  }
  return buffer;
}

/** 从 File 读取并解析 STL */
export async function parseSTLFile(file: File): Promise<MeshData> {
  const buf = await file.arrayBuffer();
  const base = file.name.replace(/\.stl$/i, '');
  return parseSTL(buf, `import-${Date.now()}-${base}`, base);
}
