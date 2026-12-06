// 熔池特写渲染：WebGPU 片元着色器实时计算正则化 Rosenthal 移动点热源温度场，
// 自写热力着色与熔合等温线；Canvas2D 回退绘制解析熔池等值线。
import { computeMeltPool, type MeltPoolModel } from '../core/thermal';
import type { MaterialProps, ProcessParams } from '../core/types';

export interface PoolFrame {
  laserX: number; // 工作台坐标 mm（当前激光点）
  laserY: number;
  angle: number; // 扫描方向角 rad
  params: ProcessParams;
  material: MaterialProps;
  time?: number;
}

export interface PoolView {
  readonly kind: 'webgpu' | 'canvas2d';
  render(f: PoolFrame): void;
  resize(): void;
  destroy(): void;
}

const WGSL_POOL = /* wgsl */ `
struct U { a: vec4f, b: vec4f, c: vec4f, d: vec4f };
@group(0) @binding(0) var<uniform> u: U;
struct VO { @builtin(position) pos: vec4f, @location(0) uv: vec2f };
@vertex fn vs(@builtin(vertex_index) vi: u32) -> VO {
  var p = array<vec2f,3>(vec2f(-1.0,-1.0), vec2f(3.0,-1.0), vec2f(-1.0,3.0));
  var o: VO; o.pos = vec4f(p[vi],0.0,1.0); o.uv = p[vi]*0.5+0.5; return o;
}
fn cmap(t0: f32) -> vec3f {
  let t = clamp(t0,0.0,1.0);
  let c0=vec3f(0.015,0.02,0.05), c1=vec3f(0.10,0.12,0.38), c2=vec3f(0.45,0.12,0.55),
      c3=vec3f(0.85,0.22,0.30), c4=vec3f(1.0,0.55,0.12), c5=vec3f(1.0,0.86,0.4), c6=vec3f(1.0,1.0,0.95);
  if (t<0.18){return mix(c0,c1,t/0.18);}
  if (t<0.38){return mix(c1,c2,(t-0.18)/0.20);}
  if (t<0.58){return mix(c2,c3,(t-0.38)/0.20);}
  if (t<0.76){return mix(c3,c4,(t-0.58)/0.18);}
  if (t<0.92){return mix(c4,c5,(t-0.76)/0.16);}
  return mix(c5,c6,(t-0.92)/0.08);
}
// 正则化 Rosenthal：R = sqrt(u^2+v^2+r0^2)，单位换算在 CPU 侧已把参数转成 SI 不合适，
// 这里直接用 mm 输入并在函数内换算。
fn rosenthal(u: f32, v: f32, p: vec4f, m: vec4f) -> f32 {
  let r0 = 0.05; // 光斑正则半径 mm
  let Rmm = sqrt(u*u + v*v + r0*r0);
  let R = Rmm * 1e-3;
  let uu = u * 1e-3;
  let alpha = m.x * 1e-6;
  let vSI = p.y * 1e-3;
  let coeff = (p.z * p.x) / (2.0 * 3.14159265 * p.w * R);
  let e = exp(-vSI * (R + uu) / (2.0 * alpha));
  return m.y + coeff * e;
}
@fragment fn fs(in: VO) -> @location(0) vec4f {
  let halfW = u.a.x; let halfH = u.a.y;
  let lx = u.b.x; let ly = u.b.y; let ang = u.b.z;
  // 画布坐标 -> 以激光为中心的世界 mm
  let dx = (in.uv.x - 0.5) * 2.0 * halfW;
  let dy = (in.uv.y - 0.5) * 2.0 * halfH;
  let wx = lx + dx; let wy = ly + dy;
  // 旋转到扫描坐标系（u 沿扫描方向，拖尾在 -u）
  let ca = cos(ang); let sa = sin(ang);
  let uS = ca*(wx-lx) + sa*(wy-ly);
  let vS = -sa*(wx-lx) + ca*(wy-ly);
  let T = rosenthal(uS, vS, u.c, u.d);
  let tm = u.d.z;
  let tt = clamp((T - tm*0.55) / (tm*0.95), 0.0, 1.0);
  var col = cmap(tt);
  // 熔合等温线高亮
  let band = 1.0 - smoothstep(0.0, tm*0.03, abs(T - tm));
  col = mix(col, vec3f(0.6,0.98,1.0), band*0.85);
  // 激光核心
  let core = smoothstep(tm*1.7, tm*2.6, T);
  col = mix(col, vec3f(1.0,0.98,0.9), core);
  // 工程网格（0.25mm）
  let gx = abs(fract(wx/0.25)-0.5); let gy = abs(fract(wy/0.25)-0.5);
  let grid = smoothstep(0.46,0.5,max(gx,gy));
  col = mix(col, vec3f(0.25,0.35,0.5), grid*0.18);
  // 暗角
  let vig = smoothstep(0.9, 0.35, length(in.uv-0.5));
  col *= 0.75 + 0.25*vig;
  return vec4f(col, 1.0);
}
`;

class PoolViewWebGPU implements PoolView {
  readonly kind = 'webgpu' as const;
  private device: GPUDevice;
  private context: GPUCanvasContext;
  private format: GPUTextureFormat;
  private pipeline: GPURenderPipeline;
  private uniformBuf: GPUBuffer;
  private canvas: HTMLCanvasElement;
  private ro: ResizeObserver;
  private last: PoolFrame | null = null;

  constructor(canvas: HTMLCanvasElement, device: GPUDevice) {
    this.canvas = canvas; this.device = device;
    const ctx = canvas.getContext('webgpu');
    if (!ctx) throw new Error('no webgpu context');
    this.context = ctx;
    this.format = navigator.gpu.getPreferredCanvasFormat();
    this.context.configure({ device, format: this.format, alphaMode: 'opaque' });
    const mod = device.createShaderModule({ code: WGSL_POOL });
    this.uniformBuf = device.createBuffer({ size: 64, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const bgl = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } }] });
    const layout = device.createPipelineLayout({ bindGroupLayouts: [bgl] });
    this.pipeline = device.createRenderPipeline({
      layout,
      vertex: { module: mod, entryPoint: 'vs' },
      fragment: { module: mod, entryPoint: 'fs', targets: [{ format: this.format }] },
      primitive: { topology: 'triangle-list' },
    });
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(canvas);
    this.resize();
  }

  resize(): void {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(64, Math.round(this.canvas.clientWidth * dpr));
    const h = Math.max(64, Math.round(this.canvas.clientHeight * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
    if (this.last) this.render(this.last);
  }

  render(f: PoolFrame): void {
    this.last = f;
    const aspect = this.canvas.width / Math.max(1, this.canvas.height);
    const halfW = 0.95;
    const halfH = halfW / aspect;
    const m = f.material;
    const data = new Float32Array([
      halfW, halfH, 0, 0,
      f.laserX, f.laserY, f.angle, f.time ?? 0,
      f.params.power, f.params.speed, resolveEta(f), m.conductivity,
      m.alpha, resolvePreheat(f), m.meltTemp, 0,
    ]);
    this.device.queue.writeBuffer(this.uniformBuf, 0, data);
    const bg = this.device.createBindGroup({ layout: this.pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: this.uniformBuf } }] });
    const enc = this.device.createCommandEncoder();
    const pass = enc.beginRenderPass({ colorAttachments: [{ view: this.context.getCurrentTexture().createView(), clearValue: { r: 0.01, g: 0.015, b: 0.04, a: 1 }, loadOp: 'clear', storeOp: 'store' }] });
    pass.setPipeline(this.pipeline); pass.setBindGroup(0, bg); pass.draw(3); pass.end();
    this.device.queue.submit([enc.finish()]);
  }

  destroy(): void { this.ro.disconnect(); this.uniformBuf.destroy(); }
}

function resolveEta(f: PoolFrame): number {
  return f.params.efficiency > 0 ? f.params.efficiency : f.material.absorptivity;
}
function resolvePreheat(f: PoolFrame): number {
  return f.params.preheat > 0 ? f.params.preheat : f.material.defaultPreheat;
}

class PoolView2D implements PoolView {
  readonly kind = 'canvas2d' as const;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private ro: ResizeObserver;
  private poolCache = new Map<string, MeltPoolModel>();

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d')!;
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(canvas);
    this.resize();
  }
  resize(): void {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(64, Math.round(this.canvas.clientWidth * dpr));
    const h = Math.max(64, Math.round(this.canvas.clientHeight * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
  }
  destroy(): void { this.ro.disconnect(); }

  private poolFor(f: PoolFrame): MeltPoolModel {
    const key = `${f.material.id}|${f.params.power}|${f.params.speed}|${f.params.hatchSpacing}|${f.params.layerThickness}`;
    let p = this.poolCache.get(key);
    if (!p) { p = computeMeltPool(f.params, f.material); this.poolCache.set(key, p); }
    return p;
  }

  render(f: PoolFrame): void {
    const ctx = this.ctx;
    const W = this.canvas.width, H = this.canvas.height;
    ctx.fillStyle = '#070a16';
    ctx.fillRect(0, 0, W, H);
    const aspect = W / Math.max(1, H);
    const halfW = 0.95, halfH = halfW / aspect;
    const px = W / (2 * halfW); // px per mm
    const cx = W / 2, cy = H / 2;
    // 网格
    ctx.strokeStyle = 'rgba(90,120,180,0.15)';
    ctx.lineWidth = 1;
    for (let gx = -Math.ceil(halfW / 0.25); gx <= Math.ceil(halfW / 0.25); gx++) {
      const x = cx + gx * 0.25 * px;
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke();
    }
    for (let gy = -Math.ceil(halfH / 0.25); gy <= Math.ceil(halfH / 0.25); gy++) {
      const y = cy + gy * 0.25 * px;
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
    }
    // 熔池等值线（局部扫描坐标 -> 屏幕，旋转 angle；屏幕 y 向下故取负）
    const pool = this.poolFor(f);
    const ca = Math.cos(f.angle), sa = Math.sin(f.angle);
    const toScreen = (u: number, v: number): [number, number] => {
      const wx = f.laserX + (ca * u - sa * v);
      const wy = f.laserY + (sa * u + ca * v);
      // 视图以激光为中心：屏幕坐标 = 中心 + (世界-激光) 变换（与 shader 一致的旋转差）
      const dx = ca * u - sa * v;
      const dy = sa * u + ca * v;
      void wx; void wy;
      return [cx + dx * px, cy - dy * px];
    };
    if (pool.contour.length > 2) {
      ctx.save();
      ctx.beginPath();
      pool.contour.forEach((p, i) => {
        const [x, y] = toScreen(p.x, p.y);
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      });
      ctx.closePath();
      const [lx, ly] = toScreen(0, 0);
      const grad = ctx.createRadialGradient(lx, ly, 2, lx, ly, Math.max(pool.length, pool.width) * px * 0.7);
      grad.addColorStop(0, 'rgba(255,250,220,0.95)');
      grad.addColorStop(0.35, 'rgba(255,180,60,0.9)');
      grad.addColorStop(0.75, 'rgba(220,60,50,0.75)');
      grad.addColorStop(1, 'rgba(120,20,60,0.35)');
      ctx.shadowColor = 'rgba(255,120,40,0.8)';
      ctx.shadowBlur = 24;
      ctx.fillStyle = grad;
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.strokeStyle = 'rgba(140,240,255,0.9)';
      ctx.lineWidth = Math.max(1.5, px * 0.02);
      ctx.stroke();
      ctx.restore();
      // 激光核心
      const lg = ctx.createRadialGradient(lx, ly, 0, lx, ly, 10);
      lg.addColorStop(0, 'rgba(255,255,255,1)');
      lg.addColorStop(1, 'rgba(255,220,120,0)');
      ctx.fillStyle = lg;
      ctx.beginPath(); ctx.arc(lx, ly, 10, 0, Math.PI * 2); ctx.fill();
    }
  }
}

export async function createPoolView(canvas: HTMLCanvasElement): Promise<PoolView> {
  try {
    if (!('gpu' in navigator) || !navigator.gpu) throw new Error('no webgpu');
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) throw new Error('no adapter');
    const device = await adapter.requestDevice();
    return new PoolViewWebGPU(canvas, device);
  } catch (e) {
    console.warn('[PoolView] WebGPU 不可用，使用 Canvas2D 回退:', e);
    let c = canvas;
    if (canvas.getContext('webgpu')) {
      c = document.createElement('canvas');
      canvas.replaceWith(c);
    }
    return new PoolView2D(c);
  }
}
