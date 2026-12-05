// ============================================================
// 熔池特写视图: Rosenthal 移动点源解析温度场, WebGPU 片元着色器
// 逐像素计算 (与 thermal.meltPoolUniforms 同一公式), Canvas2D 兜底。
// 相机始终跟随激光并沿扫描方向定向 (熔池尾迹朝后)。
// 另含 LayerLaserPlayer: 沿某层矢量路径驱动激光光点 (加热图叠加层)。
// ============================================================

import type { LayerPaths, ScanPath } from '../core/types';
import { polylineCumulative, samplePolyline } from '../core/mathutil';
import { thermalColor } from './colormap';

export interface PoolUniforms {
  A: number;    // K·mm
  lambda: number; // 1/mm
  tm: number;
  t0: number;
  /** 建议水平半视场 mm (按池长自适应) */
  halfX: number;
}

const POOL_WGSL = /* wgsl */ `
struct U {
  A: f32, lambda: f32, tm: f32, t0: f32,
  res: vec2<f32>,
  half: vec2<f32>,
  time: f32, flick: f32,
};
@group(0) @binding(0) var<uniform> u: U;

fn ramp(t: f32) -> vec3<f32> {
  let x = clamp(t, 0.0, 1.0);
  if (x < 0.25) { return mix(vec3(0.02,0.02,0.05), vec3(0.30,0.04,0.22), x/0.25); }
  if (x < 0.5) { return mix(vec3(0.30,0.04,0.22), vec3(0.80,0.18,0.12), (x-0.25)/0.25); }
  if (x < 0.72) { return mix(vec3(0.80,0.18,0.12), vec3(0.98,0.55,0.12), (x-0.5)/0.22); }
  if (x < 0.88) { return mix(vec3(0.98,0.55,0.12), vec3(1.0,0.85,0.35), (x-0.72)/0.16); }
  return mix(vec3(1.0,0.85,0.35), vec3(1.0,0.99,0.92), (x-0.88)/0.12);
}

@vertex fn vs(@builtin(vertex_index) vi: u32) -> @builtin(position) vec4<f32> {
  var pos = array<vec2<f32>, 3>(vec2(-1.0,-1.0), vec2(3.0,-1.0), vec2(-1.0,3.0));
  return vec4<f32>(pos[vi], 0.0, 1.0);
}

@fragment fn fs(@builtin(position) frag: vec4<f32>) -> @location(0) vec4<f32> {
  let uv = vec2<f32>(frag.x / u.res.x, 1.0 - frag.y / u.res.y);
  let p = (uv - vec2<f32>(0.5)) * 2.0 * u.half;
  let R = length(p);
  let safeR = max(R, 0.012);
  var dT = (u.A / safeR) * exp(-u.lambda * (R + p.x));
  dT *= 1.0 + 0.03 * sin(u.time * 9.0) * u.flick;
  let T = u.t0 + dT;
  let tn = clamp((T - u.t0) / max(1.0, u.tm * 1.35 - u.t0), 0.0, 1.0);
  var col = ramp(tn);
  // 熔池边界 (Tm 等值线)
  let edge = smoothstep(u.tm * 0.94, u.tm * 1.0, T) * (1.0 - smoothstep(u.tm * 1.0, u.tm * 1.12, T));
  col = mix(col, vec3(0.75, 0.95, 1.0), edge * 0.95);
  // 激光核心
  let spot = exp(-(R * R) / 0.012);
  col += vec3(1.0, 0.92, 0.75) * spot * 0.9;
  // 背景粉末颗粒感 (确定性网格噪声)
  let n = fract(sin(dot(floor(uv * vec2<f32>(260.0, 180.0)), vec2<f32>(12.9898, 78.233))) * 43758.5453);
  col *= 0.92 + 0.08 * n;
  return vec4<f32>(col, 1.0);
}
`;

export class PoolView {
  readonly container: HTMLElement;
  canvas: HTMLCanvasElement;
  kind: 'webgpu' | 'canvas2d' = 'canvas2d';

  private device: any = null;
  private ctx: any = null;
  private pipeline: any = null;
  private ubo: any = null;
  private uboData = new Float32Array(10);
  private ctx2d: CanvasRenderingContext2D | null = null;
  private ro: ResizeObserver | null = null;
  private raf = 0;
  private running = false;
  private params: PoolUniforms = { A: 200, lambda: 1, tm: 1600, t0: 120, halfX: 2.4 };
  private last2d = 0;
  private destroyed = false;

  constructor(container: HTMLElement) {
    this.container = container;
    container.classList.add('pool-view-wrap');
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'pool-canvas';
    container.appendChild(this.canvas);
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(container);
  }

  async init(): Promise<'webgpu' | 'canvas2d'> {
    const gpu = (navigator as Navigator & { gpu?: any }).gpu;
    try {
      if (gpu) {
        const adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' });
        const device = await adapter?.requestDevice();
        const ctx = this.canvas.getContext('webgpu') as any;
        if (device && ctx) {
          this.device = device;
          this.ctx = ctx;
          const format = gpu.getPreferredCanvasFormat();
          ctx.configure({ device, format, alphaMode: 'opaque' });
          const module = device.createShaderModule({ code: POOL_WGSL });
          try {
            const info = await module.getCompilationInfo?.();
            const errs = (info?.messages ?? []).filter((m: any) => m.type === 'error');
            if (errs.length) console.warn('Pool WGSL 编译错误:', errs.map((e: any) => `${e.lineNum}:${e.linePos} ${e.message}`).join(' | '));
          } catch { /* ignore */ }
          this.pipeline = await device.createRenderPipelineAsync({
            layout: 'auto',
            vertex: { module, entryPoint: 'vs' },
            fragment: { module, entryPoint: 'fs', targets: [{ format }] },
            primitive: { topology: 'triangle-list' },
          });
          this.ubo = device.createBuffer({ size: 40, usage: 0x40 | 0x08 });
          this.kind = 'webgpu';
          this.resize();
          this.start();
          return 'webgpu';
        }
      }
    } catch (e) {
      console.warn('熔池 WebGPU 初始化失败, 回退 Canvas2D:', e);
    }
    return this.useCanvas2D();
  }

  /** 2D 兜底: 替换可能已绑定 webgpu 的 canvas */
  private useCanvas2D(): 'canvas2d' {
    const fresh = document.createElement('canvas');
    fresh.className = 'pool-canvas';
    this.canvas.replaceWith(fresh);
    this.canvas = fresh;
    this.kind = 'canvas2d';
    this.ctx2d = fresh.getContext('2d');
    this.resize();
    this.start();
    this.draw2D(performance.now());
    return 'canvas2d';
  }

  setParams(p: PoolUniforms): void {
    this.params = p;
    if (this.kind === 'canvas2d') this.draw2D(performance.now());
    else this.renderGPU(performance.now());
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    const loop = (t: number) => {
      if (!this.running || this.destroyed) return;
      if (this.kind === 'webgpu') this.renderGPU(t);
      else if (t - this.last2d > 90) { this.last2d = t; this.draw2D(t); }
      this.raf = requestAnimationFrame(loop);
    };
    this.raf = requestAnimationFrame(loop);
  }

  stop(): void {
    this.running = false;
    cancelAnimationFrame(this.raf);
  }

  private resize(): void {
    if (this.destroyed) return;
    const w = Math.max(80, this.container.clientWidth);
    const h = Math.max(80, this.container.clientHeight);
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    this.canvas.style.width = w + 'px';
    this.canvas.style.height = h + 'px';
    if (this.ctx && this.kind === 'webgpu') {
      try { this.ctx.configure({ device: this.device, format: this.ctx.format ?? 'bgra8unorm', alphaMode: 'opaque' }); } catch { /* ignore */ }
    }
  }

  private renderGPU(t: number): void {
    if (!this.device || !this.pipeline || !this.ctx) return;
    const w = this.canvas.width, h = this.canvas.height;
    const halfY = this.params.halfX * (h / Math.max(1, w));
    this.uboData.set([
      this.params.A, this.params.lambda, this.params.tm, this.params.t0,
      w, h,
      this.params.halfX, halfY,
      (t % 10000) / 1000, 1,
    ]);
    this.device.queue.writeBuffer(this.ubo, 0, this.uboData);
    const encoder = this.device.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      colorAttachments: [{
        view: this.ctx.getCurrentTexture().createView(),
        clearValue: { r: 0.02, g: 0.02, b: 0.05, a: 1 },
        loadOp: 'clear', storeOp: 'store',
      }],
    });
    pass.setPipeline(this.pipeline);
    // bind group 需要含 ubo; 懒创建
    if (!this.bindGroup) {
      this.bindGroup = this.device.createBindGroup({
        layout: this.pipeline.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: { buffer: this.ubo } }],
      });
    }
    pass.setBindGroup(0, this.bindGroup);
    pass.draw(3);
    pass.end();
    this.device.queue.submit([encoder.finish()]);
  }
  private bindGroup: any = null;

  /** Canvas2D 兜底: 低分辨率逐像素 Rosenthal */
  private draw2D(t: number): void {
    const ctx = this.ctx2d;
    if (!ctx) return;
    const W = 200, H = Math.max(90, Math.round(W * this.canvas.height / Math.max(1, this.canvas.width)));
    const off = this._off ?? (this._off = document.createElement('canvas'));
    off.width = W; off.height = H;
    const octx = off.getContext('2d')!;
    const img = octx.createImageData(W, H);
    const p = this.params;
    const halfY = p.halfX * (H / W);
    const flick = 1 + 0.03 * Math.sin(t * 0.009);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const a = ((x + 0.5) / W - 0.5) * 2 * p.halfX;
        const b = ((0.5 - (y + 0.5) / H)) * 2 * halfY;
        const R = Math.max(0.012, Math.hypot(a, b));
        let dT = (p.A / R) * Math.exp(-p.lambda * (R + a)) * flick;
        const T = p.t0 + dT;
        const tn = Math.max(0, Math.min(1, (T - p.t0) / Math.max(1, p.tm * 1.35 - p.t0)));
        let [r, g, bl] = thermalColor(tn);
        const edge = Math.max(0, Math.min(1, (T - p.tm * 0.94) / (p.tm * 0.06))) * (1 - Math.max(0, Math.min(1, (T - p.tm) / (p.tm * 0.12))));
        r = r + (190 - r) * edge * 0.9; g = g + (242 - g) * edge * 0.9; bl = bl + (255 - bl) * edge * 0.9;
        const spot = Math.exp(-(R * R) / 0.012);
        r = Math.min(255, r + 255 * spot * 0.9); g = Math.min(255, g + 235 * spot * 0.9); bl = Math.min(255, bl + 190 * spot * 0.9);
        const idx = (y * W + x) * 4;
        img.data[idx] = r; img.data[idx + 1] = g; img.data[idx + 2] = bl; img.data[idx + 3] = 255;
      }
    }
    octx.putImageData(img, 0, 0);
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(off, 0, 0, this.container.clientWidth, this.container.clientHeight);
  }
  private _off: HTMLCanvasElement | null = null;

  destroy(): void {
    this.destroyed = true;
    this.stop();
    this.ro?.disconnect();
    try { this.device?.destroy?.(); } catch { /* ignore */ }
    this.container.remove();
  }
}

// ------------------------------------------------------------
// 沿层路径的激光播放器 (世界坐标)
// ------------------------------------------------------------

export interface LaserState { x: number; y: number; angle: number; kind: ScanPath['kind']; }

export class LayerLaserPlayer {
  private lp: LayerPaths | null = null;
  private cums: Float32Array[] = [];
  private pi = 0;
  private d = 0;
  private raf = 0;
  private lastT = 0;
  playing = false;
  speed = 90; // 动画速度 mm/s (视觉时间尺度, 非真实扫描速度)
  onLaser: ((p: LaserState | null) => void) | null = null;

  setPaths(lp: LayerPaths | null): void {
    this.lp = lp;
    this.cums = (lp?.paths ?? []).map((p) => polylineCumulative(p.pts));
    this.pi = 0;
    this.d = 0;
    this.emit();
  }

  play(): void {
    if (this.playing || !this.lp || this.lp.paths.length === 0) return;
    this.playing = true;
    this.lastT = performance.now();
    const tick = (t: number) => {
      if (!this.playing) return;
      const dt = Math.min(0.05, (t - this.lastT) / 1000);
      this.lastT = t;
      this.advance(dt * this.speed);
      this.emit();
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }

  pause(): void {
    this.playing = false;
    cancelAnimationFrame(this.raf);
  }

  toggle(): boolean {
    if (this.playing) this.pause(); else this.play();
    return this.playing;
  }

  private advance(dist: number): void {
    if (!this.lp || this.lp.paths.length === 0) return;
    this.d += dist;
    let guard = 0;
    while (guard++ < this.lp.paths.length + 2) {
      const path = this.lp.paths[this.pi];
      const cum = this.cums[this.pi];
      const total = cum[cum.length - 1] || 0;
      if (this.d <= total) return;
      this.d -= total;
      this.pi = (this.pi + 1) % this.lp.paths.length;
      if (this.pi === 0) this.d = 0; // 循环
    }
  }

  private emit(): void {
    if (!this.onLaser) return;
    if (!this.lp || this.lp.paths.length === 0) { this.onLaser(null); return; }
    const path = this.lp.paths[this.pi];
    const cum = this.cums[this.pi];
    const s = samplePolyline(path.pts, cum, Math.min(this.d, cum[cum.length - 1] || 0));
    this.onLaser({ x: s.x, y: s.y, angle: s.angle, kind: path.kind });
  }

  destroy(): void {
    this.pause();
    this.onLaser = null;
  }
}
