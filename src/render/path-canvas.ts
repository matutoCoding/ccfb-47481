// 扫描路径 2D 绘制：按扫描类型着色，支持激光位置标记
import type { LayerScanPath, ScanKind } from '../core/types';

export const KIND_COLORS: Record<ScanKind, string> = {
  0: '#54e0ff', // 轮廓 青
  1: '#7c9cff', // 普通填充 蓝
  2: '#ffb454', // 条带 橙
  3: '#b98cff', // 棋盘 紫
  4: '#ffd166', // 支撑 黄
};

export const KIND_NAMES: Record<ScanKind, string> = {
  0: '轮廓', 1: '填充', 2: '条带', 3: '棋盘', 4: '支撑',
};

export interface LaserMarker { x: number; y: number; angle: number }

export interface PathDrawOpts {
  plateSize?: number;
  laser?: LaserMarker | null;
  /** 只画这些 kind */
  kinds?: ScanKind[];
  dim?: boolean;
}

export function drawScanPath(canvas: HTMLCanvasElement, path: LayerScanPath | null, opts: PathDrawOpts = {}): void {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const W = canvas.clientWidth || 600;
  const H = canvas.clientHeight || 400;
  if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) {
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
  }
  const ctx = canvas.getContext('2d')!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  // 背景
  const bg = ctx.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, '#0b1224'); bg.addColorStop(1, '#070b16');
  ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);

  const P = opts.plateSize ?? 120;
  const pad = 18;
  const s = Math.min(W - pad * 2, H - pad * 2) / P;
  const ox = W / 2, oy = H / 2;
  const tx = (x: number) => ox + x * s;
  const ty = (y: number) => oy - y * s; // y-up -> canvas y-down

  // 基板边框 + 网格
  ctx.strokeStyle = 'rgba(120,160,220,0.4)';
  ctx.lineWidth = 1;
  ctx.strokeRect(tx(-P / 2), ty(P / 2), P * s, P * s);
  ctx.strokeStyle = 'rgba(120,160,220,0.10)';
  for (let g = -P / 2 + 10; g < P / 2; g += 10) {
    ctx.beginPath(); ctx.moveTo(tx(g), ty(P / 2)); ctx.lineTo(tx(g), ty(-P / 2)); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(tx(-P / 2), ty(g)); ctx.lineTo(tx(P / 2), ty(g)); ctx.stroke();
  }

  if (!path) {
    ctx.fillStyle = 'rgba(170,190,225,0.6)';
    ctx.font = '13px system-ui'; ctx.textAlign = 'center';
    ctx.fillText('暂无路径数据', W / 2, H / 2);
    return;
  }

  const kindSet = opts.kinds ? new Set(opts.kinds) : null;
  ctx.lineCap = 'round';
  // 按 kind 批量绘制（减少状态切换）
  for (let kind = 0 as ScanKind; kind <= 4; kind = (kind + 1) as ScanKind) {
    if (kindSet && !kindSet.has(kind)) continue;
    const segs = path.segments.filter((s) => s.kind === kind);
    if (!segs.length) continue;
    ctx.strokeStyle = KIND_COLORS[kind];
    ctx.globalAlpha = opts.dim ? 0.35 : kind === 4 ? 0.85 : 0.9;
    ctx.lineWidth = kind === 0 ? Math.max(1.4, s * 0.16) : Math.max(0.8, s * 0.1);
    ctx.beginPath();
    for (const seg of segs) {
      ctx.moveTo(tx(seg.x1), ty(seg.y1));
      ctx.lineTo(tx(seg.x2), ty(seg.y2));
    }
    ctx.stroke();
  }
  ctx.globalAlpha = 1;

  // 激光标记
  if (opts.laser) {
    const lx = tx(opts.laser.x), ly = ty(opts.laser.y);
    const glow = ctx.createRadialGradient(lx, ly, 0, lx, ly, 16);
    glow.addColorStop(0, 'rgba(255,255,240,1)');
    glow.addColorStop(0.25, 'rgba(255,210,120,0.9)');
    glow.addColorStop(1, 'rgba(255,120,40,0)');
    ctx.fillStyle = glow;
    ctx.beginPath(); ctx.arc(lx, ly, 16, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.beginPath(); ctx.arc(lx, ly, 2.6, 0, Math.PI * 2); ctx.fill();
    // 方向线
    const a = opts.laser.angle;
    ctx.strokeStyle = 'rgba(255,255,255,0.8)';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(lx, ly);
    ctx.lineTo(lx + Math.cos(a) * 12, ly - Math.sin(a) * 12);
    ctx.stroke();
  }
}
