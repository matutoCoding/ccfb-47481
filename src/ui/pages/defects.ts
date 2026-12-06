import { h, card, button, badge, clear } from '../dom';
import { store } from '../store';
import { navigate } from '../nav';
import { session } from '../session';
import { thermalLUT } from '../../render/heat-view';
import { drawLineChart } from '../../render/charts';
import { exportProcessCardHtml } from '../../core/card';
import { getMaterial } from '../../core/materials';
import { computeBounds } from '../../core/geometry';
import { getBuiltinMesh, getTestPart } from '../../core/parts';
import type { RunSummary } from '../../core/types';

export function mountDefects(root: HTMLElement): () => void {
  const run: RunSummary | null = session.lastRun;
  const cleanups: (() => void)[] = [];

  root.appendChild(h('div', { class: 'page-head' },
    h('div', {}, h('h1', {}, '缺陷预警 · 过热与未熔合'),
      h('p', {}, '基于逐层温度场峰值、梯度与能量判据聚合：过热区域与未熔合区域均以红色系标注，点击事件可跳转对应层。')),
    h('div', { class: 'page-actions' },
      button('🔥 去热仿真', () => navigate('#/sim'), 'primary'),
      button('📄 导出缺陷报告/工艺卡', () => {
        if (!run) return;
        const partName = store.state.partId === 'custom' ? store.state.customName ?? '自定义零件' : getTestName();
        const mesh = store.state.partId === 'custom' ? store.state.customMesh : getBuiltinMesh(store.state.partId);
        const b = computeBounds(mesh!);
        exportProcessCardHtml({
          state: store.state, partName,
          partDims: `${b.size.x.toFixed(1)}×${b.size.y.toFixed(1)}×${b.size.z.toFixed(1)} mm`,
          triCount: mesh!.indices.length / 3, run, compare: session.lastCompare, determinism: session.determinism,
        });
      }, 'ghost', !run))));

  if (!run) {
    root.appendChild(card('', h('div', { class: 'empty-state' },
      h('span', { class: 'es-ico' }, '🛰️'),
      h('div', { style: 'font-size:15px;margin-bottom:6px' }, '暂无仿真结果'),
      h('div', { class: 'muted' }, '请先在「热仿真」页执行一次逐层推演，缺陷地图与事件列表将在这里汇总。'),
      h('div', { style: 'margin-top:18px' }, button('前往热仿真 →', () => navigate('#/sim'), 'primary')))));
    return () => {};
  }

  const material = getMaterial(store.state.params.materialId);
  const riskColor = run.riskScore >= 70 ? '#ef4444' : run.riskScore >= 45 ? '#f59e0b' : '#34d399';

  // ---- 风险总览 ----
  const ring = h('div', { class: 'risk-ring', style: `--p:${run.riskScore};--ring-color:${riskColor}` },
    h('div', { class: 'risk-ring-inner' }, h('div', {},
      h('div', { class: 'risk-ring-num', style: `color:${riskColor}` }, String(run.riskScore)),
      h('div', { class: 'risk-ring-label' }, '综合风险 /100'))));

  const overview = card('风险总览',
    h('div', { style: 'display:flex;gap:20px;align-items:center;flex-wrap:wrap' },
      ring,
      h('div', { style: 'flex:1;min-width:220px' },
        h('div', { class: 'stat-grid' },
          statCard('全域最高温', `${run.maxTAll}°C`, undefined, run.maxTAll >= material.overheatTemp * 0.9 ? 'err' : 'accent'),
          statCard('最大梯度', `${run.maxGradAll}`, '°C/mm', run.maxGradAll > 300 ? 'err' : run.maxGradAll > 200 ? 'warn' : 'ok'),
          statCard('过热层数', String(run.overLayers), `/ ${run.layers}`, run.overLayers > run.layers * 0.3 ? 'err' : 'warn'),
          statCard('未熔合层数', String(run.lofLayers), `/ ${run.layers}`, run.lofLayers > run.layers * 0.3 ? 'err' : 'warn')),
        h('div', { style: 'margin-top:10px;display:flex;gap:8px;flex-wrap:wrap' },
          badge(`哈希 ${run.hash}`, 'info'),
          badge(`${run.layers} 层`, 'muted'),
          badge(`VED ${run.ved} J/mm³`, run.ved > material.vedMax || run.ved < material.vedMin ? 'warn' : 'ok'),
          badge(run.riskScore >= 70 ? '高风险' : run.riskScore >= 45 ? '中等风险' : '低风险', run.riskScore >= 70 ? 'err' : run.riskScore >= 45 ? 'warn' : 'ok')))));

  // ---- 缺陷地图 ----
  const overCanvas = h('canvas') as HTMLCanvasElement;
  const lofCanvas = h('canvas') as HTMLCanvasElement;
  const peakCanvas = h('canvas') as HTMLCanvasElement;
  drawCountMap(overCanvas, run.overMap, run.grid, 'over');
  drawCountMap(lofCanvas, run.lofMap, run.grid, 'lof');
  drawPeakMap(peakCanvas, run.peakMap, run.grid, material.meltTemp, material.overheatTemp);

  const maps = h('div', { class: 'defect-map-grid' },
    mapCard('过热累计地图（红色越深=越多层过热）', overCanvas, 'over'),
    mapCard('未熔合累计地图（深红斜纹语义）', lofCanvas, 'lof'),
    mapCard('跨层最高温场', peakCanvas, 'peak'));

  // ---- 逐层趋势 ----
  const trendCanvas = h('canvas', { style: 'width:100%;height:220px' }) as HTMLCanvasElement;
  requestAnimationFrame(() => drawLineChart(trendCanvas, [
    { name: 'over', color: '#f87171', values: run.stats.map((s) => s.overCells) },
    { name: 'lof', color: '#b91c1c', values: run.stats.map((s) => s.lofCells) },
  ], { unit: '缺陷格数/层' }));
  const trendCard = card('逐层缺陷格数趋势', trendCanvas);

  // ---- 事件列表 ----
  const eventList = h('div', {});
  const events = run.events.slice(0, 200);
  for (const ev of events) {
    const icon = ev.type === 'overheat' ? '🔴' : ev.type === 'lof' ? '🟥' : '🌡️';
    const row = h('div', { class: 'event-row', onclick: () => { session.focusLayer = ev.layer; navigate('#/sim'); } },
      h('span', { style: 'font-size:15px;text-align:center' }, icon),
      h('span', { class: 'mono', style: 'font-size:11.5px' }, `L${ev.layer}`),
      h('span', { class: 'ev-msg', title: ev.message }, ev.message),
      badge(ev.severity === 'critical' ? '严重' : '预警', ev.severity === 'critical' ? 'err' : 'warn'));
    eventList.appendChild(row);
  }
  const eventCard = card(`缺陷事件（${run.events.length}，显示前 ${events.length}；点击跳转图层）`,
    run.events.length ? h('div', { style: 'max-height:460px;overflow-y:auto' }, eventList) : h('div', { class: 'empty-state' }, '未触发缺陷事件（阈值内）'));

  // ---- 建议 ----
  const advices = buildAdvices(run, material.id);
  const adviceCard = card('工艺改进建议', h('ul', { style: 'margin:0;padding-left:20px;line-height:2;color:var(--fg-dim);font-size:13px' },
    ...advices.map((a) => h('li', {}, a))));

  root.appendChild(h('div', { style: 'display:flex;flex-direction:column;gap:16px' }, overview, maps, trendCard,
    h('div', { class: 'grid grid-2' }, eventCard, adviceCard)));

  return () => { cleanups.forEach((fn) => fn()); };
}

function getTestName(): string {
  return getTestPart(store.state.partId)?.name ?? '自定义零件';
}

function statCard(label: string, value: string, sub?: string, tone?: string): HTMLElement {
  return h('div', { class: `stat${tone ? ` stat-${tone}` : ''}` },
    h('div', { class: 'stat-label' }, label),
    h('div', { class: 'stat-value' }, value),
    sub ? h('div', { class: 'stat-sub' }, sub) : null);
}

function mapCard(title: string, canvas: HTMLCanvasElement, _kind: string): HTMLElement {
  return card(title, h('div', { class: 'defect-map-wrap' }, canvas));
}

/** 计数地图：底图暗蓝 + 红色强度叠加（over 亮红 / lof 深红） */
function drawCountMap(canvas: HTMLCanvasElement, map: Float32Array, N: number, kind: 'over' | 'lof'): void {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const size = canvas.clientWidth || 320;
  canvas.width = size * dpr; canvas.height = size * dpr;
  const ctx = canvas.getContext('2d')!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const off = document.createElement('canvas'); off.width = N; off.height = N;
  const octx = off.getContext('2d')!;
  const img = octx.createImageData(N, N);
  let max = 1;
  for (let i = 0; i < map.length; i++) if (map[i] > max) max = map[i];
  for (let i = 0; i < N * N; i++) {
    const v = map[i] / max;
    const p = i * 4;
    if (kind === 'over') {
      img.data[p] = 12 + v * 243; img.data[p + 1] = 16 + v * 40; img.data[p + 2] = 30 + v * 40;
    } else {
      img.data[p] = 10 + v * 170; img.data[p + 1] = 12 + v * 14; img.data[p + 2] = 26 + v * 26;
    }
    img.data[p + 3] = 255;
  }
  octx.putImageData(img, 0, 0);
  ctx.imageSmoothingEnabled = true;
  ctx.clearRect(0, 0, size, size);
  ctx.drawImage(off, 0, 0, size, size);
  // 网格边框
  ctx.strokeStyle = 'rgba(120,160,220,0.35)'; ctx.lineWidth = 1;
  ctx.strokeRect(0.5, 0.5, size - 1, size - 1);
}

/** 跨层最高温热力图 */
function drawPeakMap(canvas: HTMLCanvasElement, map: Float32Array, N: number, tMelt: number, tBoil: number): void {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const size = canvas.clientWidth || 320;
  canvas.width = size * dpr; canvas.height = size * dpr;
  const ctx = canvas.getContext('2d')!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const lut = thermalLUT(256);
  const off = document.createElement('canvas'); off.width = N; off.height = N;
  const octx = off.getContext('2d')!;
  const img = octx.createImageData(N, N);
  const tMin = 20, tMax = tBoil * 1.1;
  for (let i = 0; i < N * N; i++) {
    const t = Math.max(0, Math.min(1, (map[i] - tMin) / (tMax - tMin)));
    const li = Math.round(t * 255) * 3;
    const p = i * 4;
    img.data[p] = lut[li]; img.data[p + 1] = lut[li + 1]; img.data[p + 2] = lut[li + 2]; img.data[p + 3] = 255;
  }
  octx.putImageData(img, 0, 0);
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(off, 0, 0, size, size);
  void tMelt;
}

function buildAdvices(run: RunSummary, materialId: string): string[] {
  const m = getMaterial(materialId);
  const a: string[] = [];
  if (run.riskScore >= 70) a.push(`综合风险 ${run.riskScore}/100 偏高：建议优先调整摆放方向或增加支撑，再优化能量参数。`);
  if (run.overLayers > run.layers * 0.2) a.push(`过热波及 ${run.overLayers}/${run.layers} 层：降低功率 10–20% 或提高速度，层间增加冷却/铺粉时间；薄壁区采用轮廓策略并启用支撑散热。`);
  if (run.lofLayers > run.layers * 0.2) a.push(`未熔合波及 ${run.lofLayers}/${run.layers} 层：提高 VED（当前 ${run.ved}，${m.id} 推荐 ${m.vedOpt} J/mm³），减小扫描间距或层厚，检查棋盘/条带搭接。`);
  if (run.maxGradAll > 300) a.push(`最大梯度 ${run.maxGradAll} °C/mm 超过高风险阈值：热应力/翘曲开裂倾向大，建议基板预热至 ${m.defaultPreheat}°C、改用 67° 层间旋转与棋盘策略。`);
  if (run.ved > m.vedMax) a.push(`VED ${run.ved} 超出 ${m.id} 上限 ${m.vedMax}：匙孔与元素烧损风险，应降能量。`);
  if (run.ved < m.vedMin) a.push(`VED ${run.ved} 低于 ${m.id} 下限 ${m.vedMin}：熔合不足，应升能量。`);
  if (a.length === 0) a.push('当前方案在降阶模型中风险可控；建议按工艺卡执行首件，并以熔池监控与金相/CT 复检闭环验证。');
  a.push('提示：本预警来自确定性降阶热模型，用于工艺预判与方案筛选，不能替代专业热-力耦合仿真与实物验证。');
  return a;
}
