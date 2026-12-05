// ============================================================
// 轻量 SVG 图表: 折线 (层指标曲线)、堆叠柱 (逐层缺陷)、
// 分组柱 (方案对比)。全部确定性生成。
// ============================================================

function svgEl(inner: string, w: number, h: number, vb?: string): string {
  return `<svg viewBox="${vb ?? `0 0 ${w} ${h}`}" width="100%" height="${h}" preserveAspectRatio="none" class="chart-svg">${inner}</svg>`;
}

export interface LineSeries { name: string; color: string; values: number[]; }

/** 多序列折线 (自动归一化到各自? 不, 共享 min/max 由调用方给) */
export function lineChart(
  container: HTMLElement,
  series: LineSeries[],
  opts: { height?: number; yMin?: number; yMax?: number; unit?: string; markers?: number } = {},
): void {
  const H = opts.height ?? 180;
  const W = 600;
  const padL = 46, padR = 12, padT = 12, padB = 22;
  const n = Math.max(...series.map((s) => s.values.length), 2);
  let yMin = opts.yMin ?? Infinity, yMax = opts.yMax ?? -Infinity;
  if (opts.yMin === undefined) for (const s of series) for (const v of s.values) yMin = Math.min(yMin, v);
  if (opts.yMax === undefined) for (const s of series) for (const v of s.values) yMax = Math.max(yMax, v);
  if (!isFinite(yMin)) { yMin = 0; yMax = 1; }
  if (yMax - yMin < 1e-6) yMax = yMin + 1;
  const X = (i: number) => padL + (i / (n - 1)) * (W - padL - padR);
  const Y = (v: number) => padT + (1 - (v - yMin) / (yMax - yMin)) * (H - padT - padB);

  let grid = '';
  for (let g = 0; g <= 4; g++) {
    const v = yMin + ((yMax - yMin) * g) / 4;
    const y = Y(v);
    grid += `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" stroke="rgba(148,178,220,0.14)" stroke-width="1"/>`;
    grid += `<text x="${padL - 6}" y="${(y + 3).toFixed(1)}" text-anchor="end" font-size="10" fill="#7d8fa8">${v >= 1000 ? (v / 1000).toFixed(1) + 'k' : v.toFixed(0)}</text>`;
  }
  let paths = '';
  for (const s of series) {
    const d = s.values.map((v, i) => `${i === 0 ? 'M' : 'L'}${X(i).toFixed(1)},${Y(v).toFixed(1)}`).join(' ');
    paths += `<path d="${d}" fill="none" stroke="${s.color}" stroke-width="1.8" stroke-linejoin="round"/>`;
  }
  const xLabels = [0, Math.floor(n / 2), n - 1].map((i) =>
    `<text x="${X(i).toFixed(1)}" y="${H - 6}" text-anchor="middle" font-size="10" fill="#7d8fa8">层 ${i + 1}</text>`).join('');
  const legend = series.map((s, i) =>
    `<g transform="translate(${padL + i * 110},${H - 2})"><rect width="10" height="3" y="-4" fill="${s.color}"/><text x="14" y="0" font-size="10" fill="#aebcd2">${s.name}</text></g>`).join('');
  container.innerHTML = svgEl(grid + paths + xLabels + legend, W, H);
}

/** 逐层缺陷堆叠柱 (采样到 maxBars 根) */
export function defectBarChart(
  container: HTMLElement,
  layers: Array<{ over: number; lof: number }>,
  opts: { height?: number; onPick?: (layerIndex: number) => void } = {},
): void {
  const H = opts.height ?? 200;
  const W = 720;
  const padL = 40, padR = 8, padT = 10, padB = 20;
  const maxBars = 120;
  const step = Math.max(1, Math.ceil(layers.length / maxBars));
  const sampled: Array<{ i: number; over: number; lof: number }> = [];
  for (let i = 0; i < layers.length; i += step) {
    let over = 0, lof = 0, cnt = 0;
    for (let k = i; k < Math.min(i + step, layers.length); k++) { over += layers[k].over; lof += layers[k].lof; cnt++; }
    sampled.push({ i, over: over / cnt, lof: lof / cnt });
  }
  const maxV = Math.max(1, ...sampled.map((s) => s.over + s.lof));
  const bw = (W - padL - padR) / sampled.length;
  const Y = (v: number) => padT + (1 - v / maxV) * (H - padT - padB);
  let bars = '';
  for (let g = 0; g <= 3; g++) {
    const v = (maxV * g) / 3;
    const y = Y(v);
    bars += `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="rgba(148,178,220,0.12)"/>`;
    bars += `<text x="${padL - 5}" y="${y + 3}" text-anchor="end" font-size="9" fill="#7d8fa8">${v.toFixed(0)}</text>`;
  }
  sampled.forEach((s, idx) => {
    const x = padL + idx * bw;
    const hOver = (s.over / maxV) * (H - padT - padB);
    const hLof = (s.lof / maxV) * (H - padT - padB);
    const yOver = Y(s.over);
    const yLof = Y(s.over + s.lof);
    const pick = opts.onPick ? `data-layer="${s.i}" style="cursor:pointer"` : '';
    bars += `<rect x="${x.toFixed(1)}" y="${yOver.toFixed(1)}" width="${Math.max(1, bw - 1).toFixed(1)}" height="${Math.max(0, hOver).toFixed(1)}" fill="#ff3b3b" opacity="0.9"><title>第 ${s.i + 1} 层 过热 ${s.over.toFixed(0)}</title></rect>`;
    bars += `<rect x="${x.toFixed(1)}" y="${yLof.toFixed(1)}" width="${Math.max(1, bw - 1).toFixed(1)}" height="${Math.max(0, hLof).toFixed(1)}" fill="#ff8a3d" opacity="0.85"><title>第 ${s.i + 1} 层 未熔合 ${s.lof.toFixed(0)}</title></rect>`;
    void hOver; void hLof; void pick;
  });
  const legend = `<g transform="translate(${padL},${H - 4})"><rect width="10" height="8" fill="#ff3b3b"/><text x="14" y="8" font-size="10" fill="#aebcd2">过热细胞</text><rect x="90" width="10" height="8" fill="#ff8a3d"/><text x="104" y="8" font-size="10" fill="#aebcd2">未熔合细胞</text></g>`;
  container.innerHTML = svgEl(bars + legend, W, H);
  if (opts.onPick) {
    container.querySelectorAll<SVGRectElement>('rect[data-layer]').forEach((r) => {
      r.addEventListener('click', () => opts.onPick!(Number(r.getAttribute('data-layer'))));
    });
  }
}

export interface BarItem { label: string; a: number; b: number; }

/** 对比分组柱 (最高温 / 最大梯度双指标, 各自归一化) */
export function compareBars(container: HTMLElement, items: BarItem[]): void {
  const H = 240, W = 640;
  const padL = 44, padR = 12, padT = 16, padB = 34;
  const maxA = Math.max(1, ...items.map((i) => i.a));
  const maxB = Math.max(1, ...items.map((i) => i.b));
  const groupW = (W - padL - padR) / items.length;
  const bw = groupW * 0.28;
  let inner = '';
  for (let g = 0; g <= 4; g++) {
    const y = padT + (1 - g / 4) * (H - padT - padB);
    inner += `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="rgba(148,178,220,0.12)"/>`;
  }
  items.forEach((it, i) => {
    const gx = padL + i * groupW + groupW / 2;
    const ha = (it.a / maxA) * (H - padT - padB);
    const hb = (it.b / maxB) * (H - padT - padB);
    const y0 = H - padB;
    inner += `<rect x="${(gx - bw - 2).toFixed(1)}" y="${(y0 - ha).toFixed(1)}" width="${bw.toFixed(1)}" height="${ha.toFixed(1)}" fill="#38bdf8" rx="2"><title>${it.label} 最高温 ${it.a.toFixed(0)}°C</title></rect>`;
    inner += `<rect x="${(gx + 2).toFixed(1)}" y="${(y0 - hb).toFixed(1)}" width="${bw.toFixed(1)}" height="${hb.toFixed(1)}" fill="#f472b6" rx="2"><title>${it.label} 最大梯度 ${it.b.toFixed(1)} K/mm</title></rect>`;
    inner += `<text x="${gx.toFixed(1)}" y="${H - 12}" text-anchor="middle" font-size="11" fill="#aebcd2">${it.label}</text>`;
    inner += `<text x="${(gx - bw / 2 - 2).toFixed(1)}" y="${(y0 - ha - 5).toFixed(1)}" text-anchor="middle" font-size="9" fill="#7dd3fc">${it.a.toFixed(0)}</text>`;
    inner += `<text x="${(gx + bw / 2 + 2).toFixed(1)}" y="${(y0 - hb - 5).toFixed(1)}" text-anchor="middle" font-size="9" fill="#f9a8d4">${it.b.toFixed(0)}</text>`;
  });
  inner += `<g transform="translate(${padL},${H - 0})"><rect width="10" height="8" fill="#38bdf8"/><text x="14" y="8" font-size="10" fill="#aebcd2">最高温(°C, 归一)</text><rect x="150" width="10" height="8" fill="#f472b6"/><text x="164" y="8" font-size="10" fill="#aebcd2">最大梯度(K/mm, 归一)</text></g>`;
  container.innerHTML = svgEl(inner, W, H);
}

/** 风险仪表 (半圆) */
export function riskGauge(container: HTMLElement, risk: number): void {
  const W = 220, H = 130;
  const r = 80, cx = 110, cy = 110;
  const ang = Math.PI * (1 - risk / 100);
  const x = cx + r * Math.cos(ang), y = cy - r * Math.sin(ang);
  const color = risk >= 70 ? '#e5484d' : risk >= 40 ? '#f5a524' : '#2fbf71';
  const arc = (from: number, to: number, col: string, width: number) => {
    const x1 = cx + r * Math.cos(Math.PI * from), y1 = cy - r * Math.sin(Math.PI * from);
    const x2 = cx + r * Math.cos(Math.PI * to), y2 = cy - r * Math.sin(Math.PI * to);
    const large = (to - from) > 0.5 ? 1 : 0;
    return `<path d="M ${x1} ${y1} A ${r} ${r} 0 ${large} 1 ${x2} ${y2}" fill="none" stroke="${col}" stroke-width="${width}" stroke-linecap="round"/>`;
  };
  container.innerHTML = svgEl(
    arc(0, 0.33, 'rgba(47,191,113,0.35)', 12) + arc(0.33, 0.66, 'rgba(245,165,36,0.35)', 12) + arc(0.66, 1, 'rgba(229,72,77,0.35)', 12) +
    arc(0, risk / 100, color, 12) +
    `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="6" fill="#fff"/>` +
    `<text x="${cx}" y="${cy - 18}" text-anchor="middle" font-size="34" font-weight="700" fill="${color}">${risk}</text>` +
    `<text x="${cx}" y="${cy + 8}" text-anchor="middle" font-size="11" fill="#8fa0b8">综合成型风险</text>`,
    W, H, `0 0 ${W} ${H}`,
  );
}
