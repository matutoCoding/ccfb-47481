// 温度场渲染：WebGPU 自定义 WGSL 热力着色 + 缺陷叠加 + 熔合等温线；
// 不可用时回退 Canvas2D（同一接口）。
import type { MaterialProps } from '../core/types';

export interface HeatDataOpts {
  tMin?: number;
  tMax?: number;
  tMelt?: number;
  showDefects?: boolean;
}

export interface HeatView {
  readonly kind: 'webgpu' | 'canvas2d';
  setData(T: Float32Array, N: number, flags?: Uint8Array, opts?: HeatDataOpts): void;
  resize(): void;
  destroy(): void;
}

export async function webgpuAvailable(): Promise<boolean> {
  try {
    if (!('gpu' in navigator) || !navigator.gpu) return false;
    const adapter = await navigator.gpu.requestAdapter();
    return !!adapter;
  } catch {
    return false;
  }
}

// 热力色带（冷=深蓝黑 → 红 → 橙 → 黄 → 白热），返回 0..255 RGB LUT
const STOPS: [number, [number, number, number]][] = [
  [0.0, [5, 7, 18]],
  [0.16, [24, 28, 88]],
  [0.34, [110, 30, 138]],
  [0.52, [206, 58, 78]],
  [0.7, [250, 138, 36]],
  [0.86, [255, 214, 96]],
  [1.0, [255, 255, 238]],
];

export function thermalLUT(size = 256): Uint8ClampedArray {
  const lut = new Uint8ClampedArray(size * 3);
  for (let i = 0; i < size; i++) {
    const t = i / (size - 1);
    let a = STOPS[0], b = STOPS[STOPS.length - 1];
    for (let s = 0; s < STOPS.length - 1; s++) {
      if (t >= STOPS[s][0] && t <= STOPS[s + 1][0]) { a = STOPS[s]; b = STOPS[s + 1]; break; }
    }
    const f = b[0] === a[0] ? 0 : (t - a[0]) / (b[0] - a[0]);
    for (let c = 0; c < 3; c++) lut[i * 3 + c] = a[1][c] + (b[1][c] - a[1][c]) * f;
  }
  return lut;
}

const WGSL_HEAT = /* wgsl */ `
struct Uniforms { v: vec4f, v2: vec4f };
@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var tempTex: texture_2d<f32>;
@group(0) @binding(2) var flagTex: texture_2d<f32>;

struct VSOut { @builtin(position) pos: vec4f, @location(0) uv: vec2f };
@vertex fn vs(@builtin(vertex_index) vi: u32) -> VSOut {
  var p = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
  var o: VSOut;
  o.pos = vec4f(p[vi], 0.0, 1.0);
  o.uv = p[vi] * 0.5 + 0.5;
  return o;
}

fn colormap(t0: f32) -> vec3f {
  let t = clamp(t0, 0.0, 1.0);
  let c0 = vec3f(0.02, 0.03, 0.07);
  let c1 = vec3f(0.09, 0.11, 0.35);
  let c2 = vec3f(0.43, 0.12, 0.54);
  let c3 = vec3f(0.81, 0.23, 0.31);
  let c4 = vec3f(0.98, 0.54, 0.14);
  let c5 = vec3f(1.0, 0.84, 0.38);
  let c6 = vec3f(1.0, 1.0, 0.93);
  if (t < 0.16) { return mix(c0, c1, t / 0.16); }
  if (t < 0.34) { return mix(c1, c2, (t - 0.16) / 0.18); }
  if (t < 0.52) { return mix(c2, c3, (t - 0.34) / 0.18); }
  if (t < 0.70) { return mix(c3, c4, (t - 0.52) / 0.18); }
  if (t < 0.86) { return mix(c4, c5, (t - 0.70) / 0.16); }
  return mix(c5, c6, (t - 0.86) / 0.14);
}

@fragment fn fs(in: VSOut) -> @location(0) vec4f {
  let N = u.v.z;
  let fp = clamp(floor(in.uv * N), vec2f(0.0), vec2f(N - 1.0));
  let coord = vec2i(fp);
  let T = textureLoad(tempTex, coord, 0).x;
  let flag = textureLoad(flagTex, coord, 0).x;
  let tMin = u.v.x; let tMax = u.v.y; let tMelt = u.v.w;
  let showDef = u.v2.x;
  var t = (T - tMin) / max(1.0, tMax - tMin);
  var c = colormap(t);
  // 熔合等温线（邻域穿越检测，青色）
  let Tp = textureLoad(tempTex, clamp(coord + vec2i(1, 0), vec2i(0), vec2i(i32(N) - 1)), 0).x;
  let Td = textureLoad(tempTex, clamp(coord + vec2i(0, 1), vec2i(0), vec2i(i32(N) - 1)), 0).x;
  if ((T - tMelt) * (Tp - tMelt) < 0.0 || (T - tMelt) * (Td - tMelt) < 0.0) {
    c = mix(c, vec3f(0.55, 0.95, 1.0), 0.75);
  }
  // 缺陷叠加：过热=亮红；未熔合=深红斜纹（同属红色预警族，纹理区分）
  if (showDef > 0.5) {
    if (flag > 0.5 && flag < 1.5) {
      c = mix(c, vec3f(1.0, 0.10, 0.10), 0.72);
    } else if (flag >= 1.5) {
      let hatch = step(0.5, fract(f32(coord.x + coord.y) * 0.22));
      c = mix(c, vec3f(0.72, 0.04, 0.07), 0.5 + 0.18 * hatch);
    }
  }
  return vec4f(c, 1.0);
}
`;

class HeatViewWebGPU implements HeatView {
  readonly kind = 'webgpu' as const;
  private device: GPUDevice;
  private context: GPUCanvasContext;
  private format: GPUTextureFormat;
  private pipeline: GPURenderPipeline;
  private bindGroup: GPUBindGroup | null = null;
  private uniformBuf: GPUBuffer;
  private tempTex: GPUTexture | null = null;
  private flagTex: GPUTexture | null = null;
  private N = 0;
  private canvas: HTMLCanvasElement;
  private ro: ResizeObserver;
  private current: { T: Float32Array; flags?: Uint8Array; opts?: HeatDataOpts } | null = null;

  constructor(canvas: HTMLCanvasElement, device: GPUDevice) {
    this.canvas = canvas;
    this.device = device;
    const ctx = canvas.getContext('webgpu');
    if (!ctx) throw new Error('webgpu context 不可用');
    this.context = ctx;
    this.format = navigator.gpu.getPreferredCanvasFormat();
    this.context.configure({ device, format: this.format, alphaMode: 'opaque' });
    const shader = device.createShaderModule({ code: WGSL_HEAT });
    this.uniformBuf = device.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const bgl = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'unfilterable-float', viewDimension: '2d' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'unfilterable-float', viewDimension: '2d' } },
      ],
    });
    const layout = device.createPipelineLayout({ bindGroupLayouts: [bgl] });
    this.pipeline = device.createRenderPipeline({
      layout,
      vertex: { module: shader, entryPoint: 'vs' },
      fragment: { module: shader, entryPoint: 'fs', targets: [{ format: this.format }] },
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
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w; this.canvas.height = h;
    }
    if (this.current) this.render();
  }

  private ensureTextures(N: number): void {
    if (this.N === N && this.tempTex && this.flagTex) return;
    this.tempTex?.destroy(); this.flagTex?.destroy();
    const desc: GPUTextureDescriptor = {
      size: [N, N, 1], format: 'r32float',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    };
    this.tempTex = this.device.createTexture(desc);
    this.flagTex = this.device.createTexture(desc);
    this.N = N;
    this.bindGroup = this.device.createBindGroup({
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.uniformBuf } },
        { binding: 1, resource: this.tempTex.createView() },
        { binding: 2, resource: this.flagTex.createView() },
      ],
    });
  }

  setData(T: Float32Array, N: number, flags?: Uint8Array, opts?: HeatDataOpts): void {
    this.current = { T, flags, opts };
    this.ensureTextures(N);
    this.device.queue.writeTexture({ texture: this.tempTex! }, T, { bytesPerRow: N * 4, rowsPerImage: N }, { width: N, height: N });
    const f32 = new Float32Array(N * N);
    if (flags) for (let i = 0; i < f32.length; i++) f32[i] = flags[i];
    this.device.queue.writeTexture({ texture: this.flagTex! }, f32, { bytesPerRow: N * 4, rowsPerImage: N }, { width: N, height: N });
    const tMin = opts?.tMin ?? 20;
    const tMax = opts?.tMax ?? 2600;
    const tMelt = opts?.tMelt ?? 1425;
    this.device.queue.writeBuffer(this.uniformBuf, 0, new Float32Array([tMin, tMax, N, tMelt, opts?.showDefects === false ? 0 : 1, 0, 0, 0]));
    this.render();
  }

  private render(): void {
    if (!this.bindGroup) return;
    const encoder = this.device.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      colorAttachments: [{ view: this.context.getCurrentTexture().createView(), clearValue: { r: 0.02, g: 0.03, b: 0.07, a: 1 }, loadOp: 'clear', storeOp: 'store' }],
    });
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.bindGroup);
    pass.draw(3);
    pass.end();
    this.device.queue.submit([encoder.finish()]);
  }

  destroy(): void {
    this.ro.disconnect();
    this.tempTex?.destroy(); this.flagTex?.destroy();
    this.uniformBuf.destroy();
  }
}

class HeatView2D implements HeatView {
  readonly kind = 'canvas2d' as const;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private off: HTMLCanvasElement;
  private offCtx: CanvasRenderingContext2D;
  private lut = thermalLUT(256);
  private ro: ResizeObserver;
  private img: ImageData | null = null;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d')!;
    this.off = document.createElement('canvas');
    this.offCtx = this.off.getContext('2d')!;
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

  setData(T: Float32Array, N: number, flags?: Uint8Array, opts?: HeatDataOpts): void {
    if (this.off.width !== N) { this.off.width = N; this.off.height = N; this.img = this.offCtx.createImageData(N, N); }
    const img = this.img!;
    const tMin = opts?.tMin ?? 20;
    const tMax = opts?.tMax ?? 2600;
    const tMelt = opts?.tMelt ?? 1425;
    const showDef = opts?.showDefects !== false;
    for (let i = 0; i < N * N; i++) {
      let t = (T[i] - tMin) / Math.max(1, tMax - tMin);
      t = Math.max(0, Math.min(1, t));
      const li = Math.min(255, Math.round(t * 255)) * 3;
      let r = this.lut[li], g = this.lut[li + 1], b = this.lut[li + 2];
      const f = flags?.[i] ?? 0;
      if (showDef && f === 1) { r = r * 0.28 + 255 * 0.72; g = g * 0.28 + 26 * 0.72; b = b * 0.28 + 26 * 0.72; }
      else if (showDef && f === 2) { const hatch = ((i % N) + Math.floor(i / N)) % 4 < 2 ? 1 : 0; r = r * 0.5 + 183 * 0.5; g = g * 0.5 + 10 * 0.5; b = b * 0.5 + 18 * 0.5; void hatch; }
      // 熔合等温线近似
      const o = i;
      if (Math.abs(T[o] - tMelt) < (tMax - tMin) * 0.012) { r = r * 0.3 + 140 * 0.7; g = g * 0.3 + 242 * 0.7; b = b * 0.3 + 255 * 0.7; }
      const p = i * 4;
      img.data[p] = r; img.data[p + 1] = g; img.data[p + 2] = b; img.data[p + 3] = 255;
    }
    this.offCtx.putImageData(img, 0, 0);
    this.ctx.imageSmoothingEnabled = true;
    this.ctx.imageSmoothingQuality = 'high';
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    // 保持方形居中
    const s = Math.min(this.canvas.width, this.canvas.height);
    this.ctx.drawImage(this.off, (this.canvas.width - s) / 2, (this.canvas.height - s) / 2, s, s);
  }

  destroy(): void { this.ro.disconnect(); }
}

export async function createHeatView(canvas: HTMLCanvasElement): Promise<HeatView> {
  try {
    if (!('gpu' in navigator) || !navigator.gpu) throw new Error('no webgpu');
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) throw new Error('no adapter');
    const device = await adapter.requestDevice();
    return new HeatViewWebGPU(canvas, device);
  } catch (e) {
    console.warn('[HeatView] WebGPU 不可用，使用 Canvas2D 回退:', e);
    let c = canvas;
    if (canvas.getContext('webgpu')) {
      c = document.createElement('canvas');
      canvas.replaceWith(c);
    }
    return new HeatView2D(c);
  }
}

/** 供 UI 计算色标范围：取场的分位数，避免极值压扁色阶 */
export function colorRange(T: Float32Array, material?: MaterialProps): { tMin: number; tMax: number; tMelt: number } {
  const sorted = Array.from(T).sort((a, b) => a - b);
  const p10 = sorted[Math.floor(sorted.length * 0.1)] ?? 20;
  const p99 = sorted[Math.floor(sorted.length * 0.99)] ?? 2000;
  const tMelt = material?.meltTemp ?? 1425;
  return { tMin: Math.min(p10, tMelt * 0.2), tMax: Math.max(p99, tMelt * 1.5), tMelt };
}
