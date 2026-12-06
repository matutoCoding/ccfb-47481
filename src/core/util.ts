// 确定性工具函数：仿真核心严禁使用 Math.random / Date（结果可复现）

export const clamp = (v: number, lo: number, hi: number): number =>
  v < lo ? lo : v > hi ? hi : v;

export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

export const deg2rad = (d: number): number => (d * Math.PI) / 180;

/** FNV-1a 字符串哈希（32bit，确定性） */
export function fnv1aString(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return ('00000000' + (h >>> 0).toString(16)).slice(-8);
}

/** 对数值数组做确定性校验和（先量化再求和，避免浮点噪声影响跨环境一致性） */
export function checksumArray(a: ArrayLike<number>, scale = 1): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < a.length; i++) {
    // 量化到 0.01 单位，保证不同 JS 引擎/调用次序下哈希稳定
    const q = Math.round(a[i] * scale * 100) / 100;
    const bits = Math.fround(q);
    // 把 float32 位模式混入哈希
    const buf = new ArrayBuffer(4);
    new Float32Array(buf)[0] = bits;
    const u = new Uint32Array(buf)[0];
    h ^= u >>> 0;
    h = Math.imul(h, 0x01000193);
    h ^= i;
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** 组合多层统计为总哈希 */
export function hashLayerSequence(hashes: number[]): string {
  let h = 0x811c9dc5;
  for (const x of hashes) {
    h ^= x >>> 0;
    h = Math.imul(h, 0x01000193);
  }
  return ('00000000' + (h >>> 0).toString(16)).slice(-8);
}

/** 可种子化伪随机（仅用于非物理的装饰性抖动；热仿真路径不使用） */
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

export function formatNum(v: number, digits = 1): string {
  if (!Number.isFinite(v)) return '—';
  return v.toFixed(digits);
}

export function formatMs(ms: number): string {
  if (ms < 1000) return `${ms.toFixed(0)} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

/** 下载文本文件（浏览器端） */
export function downloadText(filename: string, text: string, mime = 'text/plain'): void {
  const blob = new Blob([text], { type: `${mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export function downloadArrayBuffer(filename: string, data: ArrayBuffer | Uint8Array, mime: string): void {
  const blob = new Blob([data], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
