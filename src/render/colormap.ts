// ============================================================
// 热色标 (thermal/inferno 风格) 与离屏缩略图、世界->画布拟合映射。
// WebGPU 着色器与 Canvas2D 兜底共用同一套色阶观感。
// ============================================================

export type RGB = [number, number, number];

// 5 段热色阶: 黑 -> 深红 -> 橙红 -> 橙黄 -> 亮黄 -> 白
const STOPS: Array<[number, RGB]> = [
  [0.0, [8, 6, 16]],
  [0.22, [86, 12, 64]],
  [0.42, [190, 42, 40]],
  [0.62, [240, 120, 30]],
  [0.8, [250, 205, 70]],
  [1.0, [255, 252, 230]],
];

export function thermalColor(t: number): RGB {
  const x = t < 0 ? 0 : t > 1 ? 1 : t;
  for (let i = 1; i < STOPS.length; i++) {
    if (x <= STOPS[i][0]) {
      const [t0, c0] = STOPS[i - 1];
      const [t1, c1] = STOPS[i];
      const k = (x - t0) / (t1 - t0 || 1);
      return [
        Math.round(c0[0] + (c1[0] - c0[0]) * k),
        Math.round(c0[1] + (c1[1] - c0[1]) * k),
        Math.round(c0[2] + (c1[2] - c0[2]) * k),
      ];
    }
  }
  return STOPS[STOPS.length - 1][1];
}

/** 预计算 256 色 LUT (供 ImageData 快速上色) */
export const THERMAL_LUT: Uint8ClampedArray = (() => {
  const lut = new Uint8ClampedArray(256 * 3);
  for (let i = 0; i < 256; i++) {
    const c = thermalColor(i / 255);
    lut[i * 3] = c[0]; lut[i * 3 + 1] = c[1]; lut[i * 3 + 2] = c[2];
  }
  return lut;
})();

/**
 * 计算世界坐标矩形 (grid 域) 拟合进画布像素矩形时的映射。
 * 保持 cell 正方形 (世界 x/y 等比例)。
 */
export interface FitMapping {
  scale: number;      // 像素 / mm
  offsetX: number;    // 世界原点 (minX,minY) 对应的画布像素
  offsetY: number;
  width: number;      // 拟合后场宽 px
  height: number;
  canvasW: number;
  canvasH: number;
}

export function fitWorldToCanvas(
  worldMinX: number, worldMinY: number, worldMaxX: number, worldMaxY: number,
  canvasW: number, canvasH: number, pad = 8,
): FitMapping {
  const ww = Math.max(1e-6, worldMaxX - worldMinX);
  const wh = Math.max(1e-6, worldMaxY - worldMinY);
  const scale = Math.min((canvasW - pad * 2) / ww, (canvasH - pad * 2) / wh);
  const width = ww * scale;
  const height = wh * scale;
  return {
    scale,
    offsetX: (canvasW - width) / 2 - worldMinX * scale,
    offsetY: (canvasH - height) / 2 - worldMinY * scale,
    width, height, canvasW, canvasH,
  };
}

/** 世界坐标 -> 画布像素 (y 翻转: 世界 y 向上, 画布 y 向下) */
export function worldToCanvas(m: FitMapping, x: number, y: number): [number, number] {
  return [m.offsetX + x * m.scale, m.canvasH - (m.offsetY + y * m.scale)];
}

/** 把某层温度场渲染成 PNG dataURL (工艺卡缩略图) */
export function makeThumbnail(
  frame: Float32Array,
  flags: Uint8Array | null,
  nx: number, ny: number,
  tMin: number, tMax: number,
  w = 360, h = 240,
): string {
  const off = document.createElement('canvas');
  off.width = nx; off.height = ny;
  const octx = off.getContext('2d')!;
  const img = octx.createImageData(nx, ny);
  for (let i = 0; i < nx * ny; i++) {
    const tn = Math.max(0, Math.min(1, (frame[i] - tMin) / (tMax - tMin || 1)));
    const li = Math.min(255, Math.round(tn * 255));
    let r = THERMAL_LUT[li * 3], g = THERMAL_LUT[li * 3 + 1], b = THERMAL_LUT[li * 3 + 2];
    const f = flags?.[i] ?? 0;
    if (f & 1) { r = 255; g = 45; b = 45; }
    else if (f & 2) { r = Math.min(255, r + 120); g = Math.max(0, g - 60); b = Math.max(0, b - 60); }
    img.data[i * 4] = r; img.data[i * 4 + 1] = g; img.data[i * 4 + 2] = b; img.data[i * 4 + 3] = 255;
  }
  octx.putImageData(img, 0, 0);
  const out = document.createElement('canvas');
  out.width = w; out.height = h;
  const ctx = out.getContext('2d')!;
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(off, 0, 0, w, h);
  return out.toDataURL('image/png');
}
