// ============================================================
// 轻量 3D 网格预览 (Canvas2D 正交投影 + 画家算法 + 双面光照)
// 用于零件卡片缩略图与摆放页交互式摆放预览; 另含 2D 切片/路径绘制。
// ============================================================

import type { LayerPaths } from '../core/types';
import { fitWorldToCanvas, worldToCanvas, type FitMapping } from './colormap';

export interface Camera { yaw: number; pitch: number; zoom: number; }

const DEFAULT_CAM: Camera = { yaw: -0.65, pitch: 0.52, zoom: 1 };

function setCanvasSize(canvas: HTMLCanvasElement): { w: number; h: number; dpr: number } {
  const w = Math.max(60, canvas.clientWidth || canvas.width || 300);
  const h = Math.max(60, canvas.clientHeight || canvas.height || 200);
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const ctx = canvas.getContext('2d')!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { w, h, dpr };
}

interface DrawJob {
  pts: Float32Array; // 9 floats / tri, 已按相机变换? 我们存世界并在绘制时变换
  color: [number, number, number];
  isSupport?: boolean;
}

/** 渲染一个网格 (可选支撑) 到 canvas (一次性静态预览) */
export function renderStaticPreview(
  canvas: HTMLCanvasElement,
  tris: Float32Array,
  supportTris: Float32Array | null = null,
  cam: Camera = DEFAULT_CAM,
): void {
  const { w, h } = setCanvasSize(canvas);
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = '#0d1420';
  ctx.fillRect(0, 0, w, h);
  renderScene(ctx, w, h, [
    { pts: tris, color: [159, 180, 200] as [number, number, number] },
    ...(supportTris ? [{ pts: supportTris, color: [217, 164, 65] as [number, number, number], isSupport: true }] : []),
  ], cam, true);
}

/** 交互式网格预览控制器 */
export class MeshPreview {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private tris: Float32Array | null = null;
  private supportTris: Float32Array | null = null;
  cam: Camera = { ...DEFAULT_CAM };
  autoRotate = false;
  private raf = 0;
  private ro: ResizeObserver;
  private dragging = false;
  private lastX = 0; private lastY = 0;
  private destroyed = false;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d')!;
    canvas.classList.add('mesh-preview');
    this.ro = new ResizeObserver(() => this.render());
    this.ro.observe(canvas);
    canvas.addEventListener('pointerdown', this.onDown);
    window.addEventListener('pointermove', this.onMove);
    window.addEventListener('pointerup', this.onUp);
    canvas.addEventListener('wheel', this.onWheel, { passive: false });
  }

  setMesh(tris: Float32Array, supportTris: Float32Array | null): void {
    this.tris = tris;
    this.supportTris = supportTris;
    this.render();
  }

  setAutoRotate(b: boolean): void {
    this.autoRotate = b;
    if (b) this.loop(); else cancelAnimationFrame(this.raf);
  }

  resetView(): void {
    this.cam = { ...DEFAULT_CAM };
    this.render();
  }

  private loop = (): void => {
    if (this.destroyed) return;
    if (this.autoRotate && !this.dragging) {
      this.cam.yaw += 0.004;
      this.render();
    }
    this.raf = requestAnimationFrame(this.loop);
  };

  private onDown = (e: PointerEvent): void => {
    this.dragging = true;
    this.lastX = e.clientX; this.lastY = e.clientY;
    this.canvas.setPointerCapture?.(e.pointerId);
  };
  private onMove = (e: PointerEvent): void => {
    if (!this.dragging) return;
    const dx = e.clientX - this.lastX, dy = e.clientY - this.lastY;
    this.lastX = e.clientX; this.lastY = e.clientY;
    this.cam.yaw += dx * 0.008;
    this.cam.pitch = Math.max(-0.2, Math.min(1.35, this.cam.pitch + dy * 0.006));
    this.render();
  };
  private onUp = (): void => { this.dragging = false; };
  private onWheel = (e: WheelEvent): void => {
    e.preventDefault();
    this.cam.zoom = Math.max(0.5, Math.min(3, this.cam.zoom * (e.deltaY < 0 ? 1.08 : 0.92)));
    this.render();
  };

  render(): void {
    if (this.destroyed) return;
    const { w, h } = setCanvasSize(this.canvas);
    this.ctx.clearRect(0, 0, w, h);
    const bg = this.ctx.createLinearGradient(0, 0, 0, h);
    bg.addColorStop(0, '#101a2c');
    bg.addColorStop(1, '#0a0f1a');
    this.ctx.fillStyle = bg;
    this.ctx.fillRect(0, 0, w, h);
    const jobs: DrawJob[] = [];
    if (this.tris) jobs.push({ pts: this.tris, color: [159, 180, 200] });
    if (this.supportTris) jobs.push({ pts: this.supportTris, color: [217, 164, 65], isSupport: true });
    renderScene(this.ctx, w, h, jobs, this.cam, false);
  }

  destroy(): void {
    this.destroyed = true;
    cancelAnimationFrame(this.raf);
    this.ro.disconnect();
    this.canvas.removeEventListener('pointerdown', this.onDown);
    window.removeEventListener('pointermove', this.onMove);
    window.removeEventListener('pointerup', this.onUp);
    this.canvas.removeEventListener('wheel', this.onWheel);
  }
}

// ------------------------------------------------------------
// 场景绘制核心
// ------------------------------------------------------------

function renderScene(
  ctx: CanvasRenderingContext2D,
  w: number, h: number,
  jobs: DrawJob[],
  cam: Camera,
  staticMode: boolean,
): void {
  const cy = Math.cos(cam.yaw), sy = Math.sin(cam.yaw);
  const cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch);

  // 世界包围盒 (用于拟合)
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const j of jobs) {
    const t = j.pts;
    for (let i = 0; i < t.length; i += 3) {
      const x = t[i], y = t[i + 1], z = t[i + 2];
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
      if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
    }
  }
  if (!isFinite(minX)) return;
  const cx = (minX + maxX) / 2, cyW = (minY + maxY) / 2, cz = (minZ + maxZ) / 2;
  const span = Math.max(maxX - minX, maxY - minY, maxZ - minZ, 20);
  const scale = (Math.min(w, h) / (span * 1.55)) * cam.zoom;
  const originX = w / 2;
  const originY = h * 0.62;

  // 相机变换: 绕 Z yaw -> 绕 X pitch; 返回屏幕坐标与深度
  const project = (x: number, y: number, z: number): [number, number, number] => {
    const x1 = (x - cx) * cy - (y - cyW) * sy;
    const y1 = (x - cx) * sy + (y - cyW) * cy;
    const z1 = z - cz;
    const y2 = y1 * cp - z1 * sp;
    const z2 = y1 * sp + z1 * cp;
    const sx = originX + x1 * scale;
    const syScreen = originY - z2 * scale;
    return [sx, syScreen, y2]; // depth = y2
  };

  // 基板网格 (z = minZ 即落板面)
  drawPlate(ctx, w, h, project, minX, maxX, minY, maxY, minZ, scale);

  // 收集三角形并按深度排序 (画家算法)
  interface Tri {
    pts: Array<[number, number]>;
    depth: number;
    shade: number;
    color: [number, number, number];
  }
  const tris: Tri[] = [];
  const L: [number, number, number] = [0.35, -0.55, 0.76];
  const ll = Math.hypot(...L); L[0] /= ll; L[1] /= ll; L[2] /= ll;

  for (const job of jobs) {
    const t = job.pts;
    for (let i = 0; i < t.length; i += 9) {
      const v = [
        [t[i], t[i + 1], t[i + 2]],
        [t[i + 3], t[i + 4], t[i + 5]],
        [t[i + 6], t[i + 7], t[i + 8]],
      ] as number[][];
      const p = v.map((q) => project(q[0], q[1], q[2]));
      // 相机空间法线 (用变换后坐标叉积)
      const ax = p[1][0] - p[0][0], ay = p[1][1] - p[0][1];
      const bx = p[2][0] - p[0][0], by = p[2][1] - p[0][1];
      // 屏幕叉积的 z 分量对应深度方向; 用世界法线变换更稳:
      const ux = v[1][0] - v[0][0], uy = v[1][1] - v[0][1], uz = v[1][2] - v[0][2];
      const wx = v[2][0] - v[0][0], wy = v[2][1] - v[0][1], wz = v[2][2] - v[0][2];
      let nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
      const nl = Math.hypot(nx, ny, nz) || 1; nx /= nl; ny /= nl; nz /= nl;
      // 变换法线到相机空间 (与 project 同旋转, 去掉平移)
      const n1x = nx * cy - ny * sy;
      const n1y = nx * sy + ny * cy;
      const n1z = nz;
      const n2y = n1y * cp - n1z * sp;
      const n2z = n1y * sp + n1z * cp;
      void n2y;
      const ndl = Math.abs(n1x * L[0] + n2y * L[1] + n2z * L[2]);
      const shade = 0.42 + 0.58 * ndl;
      const depth = (p[0][2] + p[1][2] + p[2][2]) / 3;
      tris.push({
        pts: [[p[0][0], p[0][1]], [p[1][0], p[1][1]], [p[2][0], p[2][1]]],
        depth, shade, color: job.color,
      });
      void ax; void ay; void bx; void by;
    }
  }
  // 远 (depth 小?) 先画: 相机深度 y2, 观察方向... 用排序保证遮挡: depth 升序绘制
  tris.sort((a, b) => a.depth - b.depth);
  ctx.lineWidth = staticMode ? 0.5 : 0.4;
  for (const tr of tris) {
    const [r, g, b] = tr.color;
    ctx.fillStyle = `rgb(${Math.min(255, Math.round(r * tr.shade))},${Math.min(255, Math.round(g * tr.shade))},${Math.min(255, Math.round(b * tr.shade))})`;
    ctx.strokeStyle = 'rgba(8,14,24,0.35)';
    ctx.beginPath();
    ctx.moveTo(tr.pts[0][0], tr.pts[0][1]);
    ctx.lineTo(tr.pts[1][0], tr.pts[1][1]);
    ctx.lineTo(tr.pts[2][0], tr.pts[2][1]);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }
}

function drawPlate(
  ctx: CanvasRenderingContext2D, w: number, h: number,
  project: (x: number, y: number, z: number) => [number, number, number],
  minX: number, maxX: number, minY: number, maxY: number, z: number, scale: number,
): void {
  void w; void h; void scale;
  const x0 = Math.floor(minX / 10) * 10 - 10;
  const x1 = Math.ceil(maxX / 10) * 10 + 10;
  const y0 = Math.floor(minY / 10) * 10 - 10;
  const y1 = Math.ceil(maxY / 10) * 10 + 10;
  ctx.save();
  ctx.strokeStyle = 'rgba(110,170,230,0.22)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let x = x0; x <= x1; x += 10) {
    const [aX, aY] = project(x, y0, z);
    const [bX, bY] = project(x, y1, z);
    ctx.moveTo(aX, aY); ctx.lineTo(bX, bY);
  }
  for (let y = y0; y <= y1; y += 10) {
    const [aX, aY] = project(x0, y, z);
    const [bX, bY] = project(x1, y, z);
    ctx.moveTo(aX, aY); ctx.lineTo(bX, bY);
  }
  ctx.stroke();
  // 边框
  ctx.strokeStyle = 'rgba(140,200,255,0.5)';
  ctx.lineWidth = 1.4;
  const corners = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(([x, y]) => project(x, y, z));
  ctx.beginPath();
  ctx.moveTo(corners[0][0], corners[0][1]);
  for (let i = 1; i < 4; i++) ctx.lineTo(corners[i][0], corners[i][1]);
  ctx.closePath();
  ctx.stroke();
  ctx.restore();
}

// ------------------------------------------------------------
// 2D 切片线段 / 扫描路径绘制 (零件页切片预览 / 扫描页策略预览)
// ------------------------------------------------------------

export function drawSlice2D(canvas: HTMLCanvasElement, seg: Float32Array): void {
  const { w, h } = setCanvasSize(canvas);
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = '#0b1220';
  ctx.fillRect(0, 0, w, h);
  if (seg.length < 4) return;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < seg.length; i += 4) {
    minX = Math.min(minX, seg[i], seg[i + 2]); maxX = Math.max(maxX, seg[i], seg[i + 2]);
    minY = Math.min(minY, seg[i + 1], seg[i + 3]); maxY = Math.max(maxY, seg[i + 1], seg[i + 3]);
  }
  const m = fitWorldToCanvas(minX, minY, maxX, maxY, w, h, 14);
  ctx.strokeStyle = 'rgba(94,234,212,0.9)';
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  for (let i = 0; i < seg.length; i += 4) {
    const [x1, y1] = worldToCanvas(m, seg[i], seg[i + 1]);
    const [x2, y2] = worldToCanvas(m, seg[i + 2], seg[i + 3]);
    ctx.moveTo(x1, y1); ctx.lineTo(x2, y2);
  }
  ctx.stroke();
}

export function drawPathLayer2D(
  canvas: HTMLCanvasElement,
  lp: LayerPaths,
  bounds: { minX: number; minY: number; maxX: number; maxY: number },
  zoom = false,
  spacing = 0.12,
): void {
  const { w, h } = setCanvasSize(canvas);
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = '#0b1220';
  ctx.fillRect(0, 0, w, h);

  let m: FitMapping;
  if (zoom && lp.paths.length > 0) {
    // 缩放视图: 以路径实际范围为中心, 让 hatch 间距约 3px, 纹理可见
    let px0 = Infinity, py0 = Infinity, px1 = -Infinity, py1 = -Infinity;
    for (const p of lp.paths) {
      for (let i = 0; i < p.pts.length; i += 2) {
        px0 = Math.min(px0, p.pts[i]); px1 = Math.max(px1, p.pts[i]);
        py0 = Math.min(py0, p.pts[i + 1]); py1 = Math.max(py1, p.pts[i + 1]);
      }
    }
    const cx = (px0 + px1) / 2, cy = (py0 + py1) / 2;
    const scale = Math.min(3.2 / Math.max(0.05, spacing), w / 24, h / 14);
    m = { scale, offsetX: w / 2 - cx * scale, offsetY: h / 2 - cy * scale, width: (px1 - px0) * scale, height: (py1 - py0) * scale, canvasW: w, canvasH: h };
  } else {
    m = fitWorldToCanvas(bounds.minX, bounds.minY, bounds.maxX, bounds.maxY, w, h, 10);
  }
  ctx.lineJoin = 'round'; ctx.lineCap = 'round';
  for (const p of lp.paths) {
    const n = p.pts.length / 2;
    if (n < 2) continue;
    ctx.beginPath();
    for (let i = 0; i < n; i++) {
      const [px, py] = worldToCanvas(m, p.pts[i * 2], p.pts[i * 2 + 1]);
      if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
    }
    if (p.kind === 1) { ctx.strokeStyle = '#fbbf24'; ctx.lineWidth = 1.3; }
    else if (p.kind === 2) { ctx.strokeStyle = 'rgba(217,164,65,0.7)'; ctx.lineWidth = 0.9; }
    else { ctx.strokeStyle = 'rgba(94,234,212,0.75)'; ctx.lineWidth = 0.8; }
    ctx.stroke();
  }
}

/** 缺陷聚合图 (Defects 页) */
export function drawDefectMap(
  canvas: HTMLCanvasElement,
  result: {
    nx: number; ny: number; dx: number; minX: number; minY: number;
    everOver: Uint8Array; everLof: Uint8Array;
    overAccum: Uint16Array; lofAccum: Uint16Array;
  },
): void {
  const { w, h } = setCanvasSize(canvas);
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#0b1220';
  ctx.fillRect(0, 0, w, h);
  const maxCount = Math.max(1, ...Array.from(result.overAccum), ...Array.from(result.lofAccum));
  const off = document.createElement('canvas');
  off.width = result.nx; off.height = result.ny;
  const octx = off.getContext('2d')!;
  const img = octx.createImageData(result.nx, result.ny);
  for (let i = 0; i < result.nx * result.ny; i++) {
    const o = result.overAccum[i] / maxCount;
    const l = result.lofAccum[i] / maxCount;
    let r = 16, g = 22, b = 34, a = 255;
    if (result.everOver[i]) { r = 255; g = Math.round(40 + 80 * (1 - o)); b = 40; }
    else if (result.everLof[i]) { r = 255; g = Math.round(120 + 60 * (1 - l)); b = 40; }
    img.data[i * 4] = r; img.data[i * 4 + 1] = g; img.data[i * 4 + 2] = b; img.data[i * 4 + 3] = a;
  }
  octx.putImageData(img, 0, 0);
  const m = fitWorldToCanvas(result.minX, result.minY, result.minX + result.nx * result.dx, result.minY + result.ny * result.dx, w, h, 6);
  ctx.imageSmoothingEnabled = true;
  const [x0, yTop] = worldToCanvas(m, result.minX, result.minY + result.ny * result.dx);
  ctx.drawImage(off, x0, yTop, m.width, m.height);
}
