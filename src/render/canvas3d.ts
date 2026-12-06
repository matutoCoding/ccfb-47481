// 自研 Canvas2D 软件 3D 网格预览：轨道旋转/缩放、画家算法、平面着色、基板网格与支撑柱。
import type { MeshData } from '../core/types';
import { computeBounds } from '../core/geometry';

export interface SupportVisual { x: number; y: number; topZ: number }

export interface MeshViewerOptions {
  color?: string;
  autoRotate?: boolean;
  plateSize?: number;
  supports?: SupportVisual[];
  showPlate?: boolean;
}

interface Tri {
  x0: number; y0: number; z0: number; x1: number; y1: number; z1: number; x2: number; y2: number; z2: number;
  depth: number; shade: number;
}

export class MeshViewer {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private mesh: MeshData | null;
  private opts: Required<Omit<MeshViewerOptions, 'supports'>> & { supports: SupportVisual[] };
  private az = -0.7;
  private el = 0.42;
  private zoom = 1;
  private dragging = false;
  private lastX = 0; private lastY = 0;
  private raf = 0;
  private ro: ResizeObserver;
  private colorRGB: [number, number, number];
  private destroyed = false;
  private dpr = 1;

  constructor(canvas: HTMLCanvasElement, mesh: MeshData | undefined, opts: MeshViewerOptions = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d')!;
    this.mesh = mesh ?? null;
    this.opts = {
      color: opts.color ?? '#8fa8c4',
      autoRotate: opts.autoRotate ?? false,
      plateSize: opts.plateSize ?? 120,
      showPlate: opts.showPlate ?? true,
      supports: opts.supports ?? [],
    };
    this.colorRGB = hexToRgb(this.opts.color);
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(canvas);
    this.resize();
    canvas.addEventListener('pointerdown', this.onDown);
    window.addEventListener('pointermove', this.onMove);
    window.addEventListener('pointerup', this.onUp);
    canvas.addEventListener('wheel', this.onWheel, { passive: false });
    this.loop();
  }

  updateMesh(mesh: MeshData | undefined): void { this.mesh = mesh ?? null; }
  updateSupports(s: SupportVisual[]): void { this.opts.supports = s; }
  setAutoRotate(v: boolean): void { this.opts.autoRotate = v; }

  destroy(): void {
    this.destroyed = true;
    cancelAnimationFrame(this.raf);
    this.ro.disconnect();
    this.canvas.removeEventListener('pointerdown', this.onDown);
    window.removeEventListener('pointermove', this.onMove);
    window.removeEventListener('pointerup', this.onUp);
    this.canvas.removeEventListener('wheel', this.onWheel);
  }

  private resize(): void {
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(64, this.canvas.clientWidth);
    const h = Math.max(64, this.canvas.clientHeight);
    if (this.canvas.width !== Math.round(w * this.dpr) || this.canvas.height !== Math.round(h * this.dpr)) {
      this.canvas.width = Math.round(w * this.dpr);
      this.canvas.height = Math.round(h * this.dpr);
    }
  }

  private onDown = (e: PointerEvent): void => {
    this.dragging = true; this.lastX = e.clientX; this.lastY = e.clientY;
    this.canvas.setPointerCapture?.(e.pointerId);
  };
  private onMove = (e: PointerEvent): void => {
    if (!this.dragging) return;
    const dx = e.clientX - this.lastX, dy = e.clientY - this.lastY;
    this.lastX = e.clientX; this.lastY = e.clientY;
    this.az += dx * 0.01;
    this.el = Math.max(-0.2, Math.min(1.35, this.el + dy * 0.008));
  };
  private onUp = (): void => { this.dragging = false; };
  private onWheel = (e: WheelEvent): void => {
    e.preventDefault();
    this.zoom = Math.max(0.5, Math.min(4, this.zoom * (e.deltaY > 0 ? 0.92 : 1.08)));
  };

  private loop = (): void => {
    if (this.destroyed) return;
    if (this.opts.autoRotate && !this.dragging) this.az += 0.0035;
    this.draw();
    this.raf = requestAnimationFrame(this.loop);
  };

  private draw(): void {
    const ctx = this.ctx;
    const W = this.canvas.width, H = this.canvas.height;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const bg = ctx.createLinearGradient(0, 0, 0, H);
    bg.addColorStop(0, '#101828');
    bg.addColorStop(1, '#0a0f1c');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    const mesh = this.mesh;
    const bounds = mesh ? computeBounds(mesh) : { center: { x: 0, y: 0, z: 20 }, size: { x: 60, y: 60, z: 40 } };
    const target = { x: bounds.center.x, y: bounds.center.y, z: bounds.size.z * 0.45 };
    const fitR = Math.max(bounds.size.x, bounds.size.y, bounds.size.z, 20) * 0.72;
    const focal = Math.min(W, H) * 0.9 * this.zoom;
    const scale = focal / (fitR * 2.4);

    // 相机基
    const ce = Math.cos(this.el), se = Math.sin(this.el);
    const camPos = {
      x: target.x + fitR * 2.6 * ce * Math.cos(this.az),
      y: target.y + fitR * 2.6 * ce * Math.sin(this.az),
      z: target.z + fitR * 2.6 * se + fitR * 0.4,
    };
    const d = norm({ x: target.x - camPos.x, y: target.y - camPos.y, z: target.z - camPos.z });
    const upRef = { x: 0, y: 0, z: 1 };
    const right = norm(cross(d, upRef));
    const camUp = cross(right, d);
    const project = (p: { x: number; y: number; z: number }): [number, number, number] => {
      const rx = p.x - target.x, ry = p.y - target.y, rz = p.z - target.z;
      const vx = rx * right.x + ry * right.y + rz * right.z;
      const vy = rx * camUp.x + ry * camUp.y + rz * camUp.z;
      const vz = rx * d.x + ry * d.y + rz * d.z;
      const persp = 1 / (1 + vz / (fitR * 6));
      return [W / 2 + vx * scale * persp, H / 2 - vy * scale * persp, vz];
    };

    // 基板 + 网格
    if (this.opts.showPlate) this.drawPlate(project, W, H);

    // 支撑柱
    if (this.opts.supports.length) this.drawSupports(project);

    if (!mesh) {
      ctx.fillStyle = 'rgba(160,180,210,0.6)';
      ctx.font = `${Math.round(13 * this.dpr)}px system-ui`;
      ctx.textAlign = 'center';
      ctx.fillText('暂无网格', W / 2, H / 2);
      return;
    }

    // 收集三角形并按深度排序
    const p = mesh.positions, ix = mesh.indices;
    const light = norm({ x: -0.45, y: -0.55, z: 0.85 });
    const tris: Tri[] = [];
    for (let t = 0; t < ix.length; t += 3) {
      const ia = ix[t] * 3, ib = ix[t + 1] * 3, ic = ix[t + 2] * 3;
      const A = { x: p[ia], y: p[ia + 1], z: p[ia + 2] };
      const B = { x: p[ib], y: p[ib + 1], z: p[ib + 2] };
      const C = { x: p[ic], y: p[ic + 1], z: p[ic + 2] };
      const n = norm(cross(sub(B, A), sub(C, A)));
      const diff = Math.abs(n.x * light.x + n.y * light.y + n.z * light.z);
      const shade = 0.32 + 0.68 * diff;
      const pa = project(A), pb = project(B), pc = project(C);
      const depth = (pa[2] + pb[2] + pc[2]) / 3;
      tris.push({ x0: pa[0], y0: pa[1], z0: pa[2], x1: pb[0], y1: pb[1], z1: pb[2], x2: pc[0], y2: pc[1], z2: pc[2], depth, shade });
    }
    tris.sort((a, b) => b.depth - a.depth); // 远的先画（depth 大=沿 d 更远）
    const edge = ix.length / 3 <= 2500;
    for (const tr of tris) {
      const r = Math.min(255, this.colorRGB[0] * tr.shade + 18);
      const g = Math.min(255, this.colorRGB[1] * tr.shade + 18);
      const b = Math.min(255, this.colorRGB[2] * tr.shade + 22);
      ctx.beginPath();
      ctx.moveTo(tr.x0, tr.y0); ctx.lineTo(tr.x1, tr.y1); ctx.lineTo(tr.x2, tr.y2); ctx.closePath();
      ctx.fillStyle = `rgb(${r | 0},${g | 0},${b | 0})`;
      ctx.fill();
      if (edge) { ctx.strokeStyle = 'rgba(10,16,30,0.35)'; ctx.lineWidth = 0.6 * this.dpr; ctx.stroke(); }
    }

    // 操作提示
    ctx.fillStyle = 'rgba(170,190,220,0.55)';
    ctx.font = `${Math.round(11 * this.dpr)}px system-ui`;
    ctx.textAlign = 'left';
    ctx.fillText('拖动旋转 · 滚轮缩放', 10 * this.dpr, H - 10 * this.dpr);
  }

  private drawPlate(project: (p: { x: number; y: number; z: number }) => [number, number, number], W: number, H: number): void {
    const ctx = this.ctx;
    const P = this.opts.plateSize / 2;
    const corners = [
      { x: -P, y: -P, z: 0 }, { x: P, y: -P, z: 0 }, { x: P, y: P, z: 0 }, { x: -P, y: P, z: 0 },
    ].map(project);
    ctx.beginPath();
    corners.forEach((c, i) => (i === 0 ? ctx.moveTo(c[0], c[1]) : ctx.lineTo(c[0], c[1])));
    ctx.closePath();
    ctx.fillStyle = 'rgba(70,96,140,0.18)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(120,160,220,0.5)';
    ctx.lineWidth = 1.2 * this.dpr;
    ctx.stroke();
    ctx.strokeStyle = 'rgba(120,160,220,0.16)';
    ctx.lineWidth = 1;
    const step = 10;
    for (let v = -P + step; v < P; v += step) {
      let a = project({ x: v, y: -P, z: 0 }); let b = project({ x: v, y: P, z: 0 });
      ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke();
      a = project({ x: -P, y: v, z: 0 }); b = project({ x: P, y: v, z: 0 });
      ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke();
    }
    void W; void H;
  }

  private drawSupports(project: (p: { x: number; y: number; z: number }) => [number, number, number]): void {
    const ctx = this.ctx;
    ctx.strokeStyle = 'rgba(255,176,64,0.8)';
    ctx.lineWidth = 1.4 * this.dpr;
    for (const s of this.opts.supports) {
      const a = project({ x: s.x, y: s.y, z: 0 });
      const b = project({ x: s.x, y: s.y, z: Math.max(0.5, s.topZ) });
      ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke();
      const t = project({ x: s.x, y: s.y, z: s.topZ });
      ctx.fillStyle = 'rgba(255,190,90,0.9)';
      ctx.beginPath(); ctx.arc(t[0], t[1], 2 * this.dpr, 0, Math.PI * 2); ctx.fill();
    }
  }
}

function hexToRgb(hex: string): [number, number, number] {
  const m = hex.replace('#', '');
  const n = parseInt(m.length === 3 ? m.split('').map((c) => c + c).join('') : m, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function sub(a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }) {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}
function cross(a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }) {
  return { x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x };
}
function norm(v: { x: number; y: number; z: number }) {
  const l = Math.hypot(v.x, v.y, v.z) || 1;
  return { x: v.x / l, y: v.y / l, z: v.z / l };
}
