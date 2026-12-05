// ============================================================
// 层温度场视图: WebGPU (r32float 温度纹理 + r8uint 缺陷纹理 +
// 手写 WGSL 热色阶/缺陷叠加) 为主, Canvas2D ImageData 为兜底;
// 另含一个 2D 叠加层绘制扫描路径与激光光点。
// ============================================================

import type { LayerPaths } from '../core/types';
import { fitWorldToCanvas, worldToCanvas, THERMAL_LUT, type FitMapping } from './colormap';

export interface HeatFrame {
  field: Float32Array;
  flags: Uint8Array | null;
  nx: number;
  ny: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  tMin: number;
  tMax: number;
}

const WGSL = /* wgsl */ `
struct U {
  res: vec2<f32>,
  grid: vec2<f32>,
  range: vec2<f32>,
  showFlags: f32,
  pad: f32,
};
@group(0) @binding(0) var heatTex: texture_2d<f32>;
@group(0) @binding(1) var flagTex: texture_2d<u32>;
@group(0) @binding(2) var<uniform> u: U;

fn thermalRamp(t: f32) -> vec3<f32> {
  let x = clamp(t, 0.0, 1.0);
  // 黑 -> 深红 -> 红 -> 橙 -> 黄 -> 白
  if (x < 0.22) { return mix(vec3(0.03,0.02,0.06), vec3(0.34,0.05,0.25), x/0.22); }
  if (x < 0.42) { return mix(vec3(0.34,0.05,0.25), vec3(0.75,0.16,0.16), (x-0.22)/0.20); }
  if (x < 0.62) { return mix(vec3(0.75,0.16,0.16), vec3(0.94,0.47,0.12), (x-0.42)/0.20); }
  if (x < 0.80) { return mix(vec3(0.94,0.47,0.12), vec3(0.98,0.80,0.27), (x-0.62)/0.18); }
  return mix(vec3(0.98,0.80,0.27), vec3(1.0,0.98,0.90), (x-0.80)/0.20);
}

@vertex fn vs(@builtin(vertex_index) vi: u32) -> @builtin(position) vec4<f32> {
  var pos = array<vec2<f32>, 3>(vec2(-1.0,-1.0), vec2(3.0,-1.0), vec2(-1.0,3.0));
  return vec4<f32>(pos[vi], 0.0, 1.0);
}

@fragment fn fs(@builtin(position) frag: vec4<f32>) -> @location(0) vec4<f32> {
  let cv = vec2<f32>(frag.x / u.res.x, 1.0 - frag.y / u.res.y);
  let ca = u.res.x / u.res.y;
  let ga = u.grid.x / u.grid.y;
  var fuv: vec2<f32>;
  if (ca > ga) {
    let w = ga / ca;
    fuv = vec2<f32>((cv.x - (1.0 - w) * 0.5) / w, cv.y);
  } else {
    let h = ca / ga;
    fuv = vec2<f32>(cv.x, (cv.y - (1.0 - h) * 0.5) / h);
  }
  let bg = vec3<f32>(0.043, 0.063, 0.094);
  if (fuv.x < 0.0 || fuv.x > 1.0 || fuv.y < 0.0 || fuv.y > 1.0) {
    return vec4<f32>(bg, 1.0);
  }
  let gi = clamp(vec2<i32>(fuv * u.grid), vec2<i32>(0, 0), vec2<i32>(i32(u.grid.x) - 1, i32(u.grid.y) - 1));
  let T = textureLoad(heatTex, gi, 0).x;
  let fl = textureLoad(flagTex, gi, 0).x;
  let tn = clamp((T - u.range.x) / max(1.0, u.range.y - u.range.x), 0.0, 1.0);
  var col = thermalRamp(tn);
  // 轻微等高线
  let iso = fract(tn * 8.0);
  col *= 0.92 + 0.08 * smoothstep(0.92, 1.0, iso);
  if (u.showFlags > 0.5) {
    if (fl == 1u || fl == 3u) {
      col = mix(col, vec3(1.0, 0.12, 0.12), 0.82);
    } else if (fl == 2u) {
      // 未熔合: 红色斜纹叠加
      let hatch = fract((fuv.x * u.grid.x + fuv.y * u.grid.y) * 0.55);
      let stripe = step(0.55, hatch);
      col = mix(col, vec3(1.0, 0.32, 0.16), 0.55 + 0.3 * stripe);
    }
  }
  return vec4<f32>(col, 1.0);
}
`;

export class HeatView {
  readonly container: HTMLElement;
  heatCanvas: HTMLCanvasElement;
  readonly overlayCanvas: HTMLCanvasElement;
  kind: 'webgpu' | 'canvas2d' = 'canvas2d';

  private device: any = null;
  private ctx: any = null;
  private format: string = 'bgra8unorm';
  private pipeline: any = null;
  private bindGroup: any = null;
  private heatTex: any = null;
  private flagTex: any = null;
  private ubo: any = null;
  private uboData = new Float32Array(8);

  private ctx2d: CanvasRenderingContext2D | null = null;
  private off2d: HTMLCanvasElement | null = null;
  private offCtx: CanvasRenderingContext2D | null = null;
  private overlayCtx: CanvasRenderingContext2D | null = null;

  private frame: HeatFrame | null = null;
  private paths: LayerPaths | null = null;
  private laser: { x: number; y: number } | null = null;
  private showDefects = true;
  private showPaths = true;
  private map: FitMapping | null = null;
  private ro: ResizeObserver | null = null;
  private destroyed = false;

  constructor(container: HTMLElement) {
    this.container = container;
    container.classList.add('heat-view-wrap');
    this.heatCanvas = document.createElement('canvas');
    this.heatCanvas.className = 'heat-canvas';
    this.overlayCanvas = document.createElement('canvas');
    this.overlayCanvas.className = 'heat-overlay';
    container.appendChild(this.heatCanvas);
    container.appendChild(this.overlayCanvas);
    this.overlayCtx = this.overlayCanvas.getContext('2d');
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(container);
  }

  async init(): Promise<'webgpu' | 'canvas2d'> {
    const gpu = (navigator as Navigator & { gpu?: any }).gpu;
    try {
      if (gpu) {
        const adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' });
        if (adapter) {
          const device = await adapter.requestDevice();
          const ctx = this.heatCanvas.getContext('webgpu') as any;
          if (ctx) {
            this.device = device;
            this.ctx = ctx;
            this.format = gpu.getPreferredCanvasFormat();
            ctx.configure({ device, format: this.format, alphaMode: 'opaque' });
            const module = device.createShaderModule({ code: WGSL });
            try {
              const info = await module.getCompilationInfo?.();
              const errs = (info?.messages ?? []).filter((m: any) => m.type === 'error');
              if (errs.length) console.warn('Heat WGSL 编译错误:', errs.map((e: any) => `${e.lineNum}:${e.linePos} ${e.message}`).join(' | '));
            } catch { /* 旧实现无 getCompilationInfo */ }
            this.pipeline = await device.createRenderPipelineAsync({
              layout: 'auto',
              vertex: { module, entryPoint: 'vs' },
              fragment: { module, entryPoint: 'fs', targets: [{ format: this.format }] },
              primitive: { topology: 'triangle-list' },
            });
            this.ubo = device.createBuffer({ size: 32, usage: 0x40 | 0x08 }); // UNIFORM|COPY_DST
            this.kind = 'webgpu';
            this.resize();
            if (this.frame) this.uploadAndRender();
            return 'webgpu';
          }
        }
      }
    } catch (e) {
      console.warn('WebGPU 温度视图初始化失败, 回退 Canvas2D:', e);
    }
    return this.useCanvas2D();
  }

  /** 2D 兜底: 若原 canvas 已绑定 webgpu 上下文, 替换为全新 canvas */
  private useCanvas2D(): 'canvas2d' {
    const fresh = document.createElement('canvas');
    fresh.className = 'heat-canvas';
    this.heatCanvas.replaceWith(fresh);
    this.heatCanvas = fresh;
    this.kind = 'canvas2d';
    this.ctx2d = fresh.getContext('2d');
    this.off2d = document.createElement('canvas');
    this.offCtx = this.off2d.getContext('2d');
    this.resize();
    if (this.frame) this.render2D();
    this.drawOverlay();
    return 'canvas2d';
  }

  setFrame(f: HeatFrame): void {
    this.frame = f;
    this.resize();
    if (this.kind === 'webgpu') this.uploadAndRender();
    else this.render2D();
    this.drawOverlay();
  }

  setPaths(lp: LayerPaths | null): void {
    this.paths = lp;
    this.drawOverlay();
  }

  setLaser(p: { x: number; y: number } | null): void {
    this.laser = p;
    this.drawOverlay();
  }

  setShowDefects(b: boolean): void {
    this.showDefects = b;
    if (this.kind === 'webgpu') this.uploadAndRender();
    else this.render2D();
  }

  setShowPaths(b: boolean): void {
    this.showPaths = b;
    this.drawOverlay();
  }

  resize(): void {
    if (this.destroyed) return;
    const w = Math.max(50, this.container.clientWidth);
    const h = Math.max(50, this.container.clientHeight);
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    for (const c of [this.heatCanvas, this.overlayCanvas]) {
      const pw = Math.round(w * dpr), ph = Math.round(h * dpr);
      if (c.width !== pw) c.width = pw;
      if (c.height !== ph) c.height = ph;
      c.style.width = w + 'px';
      c.style.height = h + 'px';
    }
    if (this.overlayCtx) this.overlayCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (this.ctx && this.kind === 'webgpu') {
      try { this.ctx.configure({ device: this.device, format: this.format, alphaMode: 'opaque' }); } catch { /* ignore */ }
    }
    if (this.frame) {
      this.map = fitWorldToCanvas(this.frame.minX, this.frame.minY, this.frame.maxX, this.frame.maxY, w, h, 0);
    }
    if (this.kind === 'webgpu' && this.frame) this.uploadAndRender();
    else if (this.kind === 'canvas2d' && this.frame) this.render2D();
    this.drawOverlay();
  }

  private ensureTextures(): void {
    const f = this.frame!;
    if (this.heatTex && this.heatTex._nx === f.nx && this.heatTex._ny === f.ny) return;
    this.heatTex?.destroy?.();
    this.flagTex?.destroy?.();
    this.heatTex = this.device.createTexture({
      size: [f.nx, f.ny, 1], format: 'r32float',
      usage: 0x02 | 0x04, // COPY_DST | TEXTURE_BINDING
    });
    this.heatTex._nx = f.nx; this.heatTex._ny = f.ny;
    this.flagTex = this.device.createTexture({
      size: [f.nx, f.ny, 1], format: 'r8uint',
      usage: 0x02 | 0x04,
    });
    this.bindGroup = this.device.createBindGroup({
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: this.heatTex.createView() },
        { binding: 1, resource: this.flagTex.createView() },
        { binding: 2, resource: { buffer: this.ubo } },
      ],
    });
  }

  private uploadAndRender(): void {
    if (!this.device || !this.frame || !this.pipeline) return;
    const f = this.frame;
    this.ensureTextures();
    this.device.queue.writeTexture(
      { texture: this.heatTex },
      f.field,
      { bytesPerRow: f.nx * 4, rowsPerImage: f.ny },
      { width: f.nx, height: f.ny, depthOrArrayLayers: 1 },
    );
    const flags = f.flags ?? new Uint8Array(f.nx * f.ny);
    this.device.queue.writeTexture(
      { texture: this.flagTex },
      flags,
      { bytesPerRow: f.nx, rowsPerImage: f.ny },
      { width: f.nx, height: f.ny, depthOrArrayLayers: 1 },
    );
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.uboData.set([
      this.heatCanvas.width, this.heatCanvas.height,
      f.nx, f.ny,
      f.tMin, f.tMax,
      this.showDefects ? 1 : 0, 0,
    ]);
    this.device.queue.writeBuffer(this.ubo, 0, this.uboData);

    const encoder = this.device.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      colorAttachments: [{ view: this.ctx.getCurrentTexture().createView(), clearValue: { r: 0.043, g: 0.063, b: 0.094, a: 1 }, loadOp: 'clear', storeOp: 'store' }],
    });
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.bindGroup);
    pass.draw(3);
    pass.end();
    this.device.queue.submit([encoder.finish()]);
  }

  private render2D(): void {
    if (!this.ctx2d || !this.off2d || !this.offCtx || !this.frame) return;
    const f = this.frame;
    this.off2d.width = f.nx; this.off2d.height = f.ny;
    const img = this.offCtx.createImageData(f.nx, f.ny);
    for (let i = 0; i < f.nx * f.ny; i++) {
      const tn = Math.max(0, Math.min(1, (f.field[i] - f.tMin) / (f.tMax - f.tMin || 1)));
      const li = Math.min(255, Math.round(tn * 255));
      let r = THERMAL_LUT[li * 3], g = THERMAL_LUT[li * 3 + 1], b = THERMAL_LUT[li * 3 + 2];
      const fl = f.flags?.[i] ?? 0;
      if (this.showDefects) {
        if (fl & 1) { r = 255; g = 45; b = 45; }
        else if (fl & 2) { r = Math.min(255, r + 120); g = Math.max(0, g - 70); b = Math.max(0, b - 70); }
      }
      img.data[i * 4] = r; img.data[i * 4 + 1] = g; img.data[i * 4 + 2] = b; img.data[i * 4 + 3] = 255;
    }
    this.offCtx.putImageData(img, 0, 0);
    const w = this.container.clientWidth, h = this.container.clientHeight;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.ctx2d.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.ctx2d.fillStyle = '#0b1018';
    this.ctx2d.fillRect(0, 0, w, h);
    const m = fitWorldToCanvas(f.minX, f.minY, f.maxX, f.maxY, w, h, 0);
    this.map = m;
    const [x0, yTop] = worldToCanvas(m, f.minX, f.maxY);
    this.ctx2d.imageSmoothingEnabled = true;
    this.ctx2d.drawImage(this.off2d, x0, yTop, m.width, m.height);
  }

  private drawOverlay(): void {
    const ctx = this.overlayCtx;
    if (!ctx) return;
    const w = this.container.clientWidth, h = this.container.clientHeight;
    ctx.clearRect(0, 0, w, h);
    if (!this.frame || !this.map) return;
    const m = this.map;

    if (this.showPaths && this.paths) {
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      for (const p of this.paths.paths) {
        const n = p.pts.length / 2;
        if (n < 2) continue;
        ctx.beginPath();
        for (let i = 0; i < n; i++) {
          const [px, py] = worldToCanvas(m, p.pts[i * 2], p.pts[i * 2 + 1]);
          if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
        }
        if (p.kind === 1) { ctx.strokeStyle = 'rgba(251,191,36,0.8)'; ctx.lineWidth = 1.0; }
        else if (p.kind === 2) { ctx.strokeStyle = 'rgba(217,164,65,0.5)'; ctx.lineWidth = 0.8; }
        else { ctx.strokeStyle = 'rgba(125,232,214,0.30)'; ctx.lineWidth = 0.6; }
        ctx.stroke();
      }
    }

    if (this.laser) {
      const [lx, ly] = worldToCanvas(m, this.laser.x, this.laser.y);
      const g = ctx.createRadialGradient(lx, ly, 0, lx, ly, 14);
      g.addColorStop(0, 'rgba(255,255,255,0.95)');
      g.addColorStop(0.25, 'rgba(255,220,120,0.8)');
      g.addColorStop(1, 'rgba(255,80,20,0)');
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(lx, ly, 14, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.9)';
      ctx.lineWidth = 1.2;
      ctx.beginPath(); ctx.arc(lx, ly, 4, 0, Math.PI * 2); ctx.stroke();
    }
  }

  destroy(): void {
    this.destroyed = true;
    this.ro?.disconnect();
    try { this.heatTex?.destroy?.(); this.flagTex?.destroy?.(); this.device?.destroy?.(); } catch { /* ignore */ }
    this.container.remove();
  }
}
