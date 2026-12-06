// 自研 Canvas 图表：逐层趋势折线 + 方案对比横向条形
export interface LineSeries { name: string; color: string; values: number[]; }

export function drawLineChart(canvas: HTMLCanvasElement, series: LineSeries[], opts: { yMin?: number; yMax?: number; unit?: string; xLabel?: string } = {}): void {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const W = canvas.clientWidth || 600;
  const H = canvas.clientHeight || 220;
  canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
  const ctx = canvas.getContext('2d')!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);
  const padL = 52, padR = 14, padT = 14, padB = 26;
  const pw = W - padL - padR, ph = H - padT - padB;
  const all = series.flatMap((s) => s.values);
  if (all.length === 0) return;
  let yMin = opts.yMin ?? Math.min(...all);
  let yMax = opts.yMax ?? Math.max(...all);
  if (yMax === yMin) { yMax += 1; yMin -= 1; }
  const span = yMax - yMin;
  yMin -= span * 0.05; yMax += span * 0.05;
  const n = Math.max(...series.map((s) => s.values.length));
  const X = (i: number) => padL + (n <= 1 ? pw / 2 : (i / (n - 1)) * pw);
  const Y = (v: number) => padT + ph - ((v - yMin) / (yMax - yMin)) * ph;
  // 网格 + Y 刻度
  ctx.strokeStyle = 'rgba(140,165,210,0.14)';
  ctx.fillStyle = 'rgba(170,190,225,0.75)';
  ctx.font = '10px system-ui';
  ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
  for (let g = 0; g <= 4; g++) {
    const v = yMin + ((yMax - yMin) * g) / 4;
    const y = Y(v);
    ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(W - padR, y); ctx.stroke();
    ctx.fillText(formatTick(v), padL - 6, y);
  }
  // X 刻度（层号）
  ctx.textAlign = 'center'; ctx.textBaseline = 'top';
  for (let g = 0; g <= 5; g++) {
    const i = Math.round(((n - 1) * g) / 5);
    ctx.fillText(String(i + 1), X(i), H - padB + 8);
  }
  // 轴线
  ctx.strokeStyle = 'rgba(140,165,210,0.35)';
  ctx.beginPath(); ctx.moveTo(padL, padT); ctx.lineTo(padL, padT + ph); ctx.lineTo(W - padR, padT + ph); ctx.stroke();
  // 系列
  for (const s of series) {
    if (s.values.length === 0) continue;
    ctx.strokeStyle = s.color;
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    s.values.forEach((v, i) => { const x = X(i), y = Y(v); i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y); });
    ctx.stroke();
    // 末端点
    const last = s.values[s.values.length - 1];
    ctx.fillStyle = s.color;
    ctx.beginPath(); ctx.arc(X(s.values.length - 1), Y(last), 2.6, 0, Math.PI * 2); ctx.fill();
  }
  if (opts.unit) {
    ctx.textAlign = 'left'; ctx.fillStyle = 'rgba(170,190,225,0.6)';
    ctx.fillText(opts.unit, 6, 8);
  }
}

export interface HBarItem { label: string; value: number; display?: string; color?: string; highlight?: boolean }

export function drawHBars(canvas: HTMLCanvasElement, items: HBarItem[], opts: { max?: number; unit?: string } = {}): void {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const W = canvas.clientWidth || 600;
  const rowH = 34;
  const H = Math.max(80, items.length * rowH + 10);
  canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
  canvas.style.height = `${H}px`;
  const ctx = canvas.getContext('2d')!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);
  const labelW = Math.min(190, W * 0.34);
  const valueW = 78;
  const barX = labelW + 10;
  const barW = W - labelW - valueW - 24;
  const max = opts.max ?? Math.max(...items.map((i) => i.value), 1);
  ctx.font = '12px system-ui';
  items.forEach((it, idx) => {
    const y = idx * rowH + 8;
    ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
    ctx.fillStyle = it.highlight ? '#ffd166' : 'rgba(214,226,245,0.92)';
    const label = it.label.length > 11 ? `${it.label.slice(0, 10)}…` : it.label;
    ctx.fillText(label, labelW, y + 9);
    const w = Math.max(2, (it.value / max) * barW);
    const color = it.color ?? '#4da3ff';
    const grad = ctx.createLinearGradient(barX, 0, barX + barW, 0);
    grad.addColorStop(0, color + '55');
    grad.addColorStop(1, color);
    ctx.fillStyle = grad;
    roundRect(ctx, barX, y + 2, w, 14, 7);
    ctx.fill();
    ctx.textAlign = 'left';
    ctx.fillStyle = 'rgba(230,238,252,0.95)';
    ctx.fillText(it.display ?? `${it.value}${opts.unit ?? ''}`, barX + w + 8, y + 9);
  });
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

function formatTick(v: number): string {
  if (Math.abs(v) >= 1000) return `${(v / 1000).toFixed(1)}k`;
  if (Math.abs(v) >= 10) return v.toFixed(0);
  return v.toFixed(1);
}

/** 监听容器尺寸变化重绘（返回注销函数） */
export function observeRedraw(canvas: HTMLCanvasElement, draw: () => void): () => void {
  const ro = new ResizeObserver(() => draw());
  ro.observe(canvas);
  return () => ro.disconnect();
}
