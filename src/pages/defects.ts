// ============================================================
// 页面 5: 缺陷预警 — 综合风险仪表、跨层缺陷聚合图、逐层缺陷
// 柱状图 (点击层跳转仿真)、最差层明细表与基于规则的工艺建议。
// ============================================================

import { store } from '../state';
import { h, card, badge, statCard, toast } from '../ui/dom';
import { riskGauge, defectBarChart } from '../ui/charts';
import { drawDefectMap } from '../render/preview3d';
import { getMaterial } from '../core/materials';
import type { SimResult } from '../core/types';

export function mountDefects(root: HTMLElement): () => void {
  root.innerHTML = '';
  const cleanup: Array<() => void> = [];
  const sim = store.state.sim;

  const header = h('div', { class: 'page-header' },
    h('div', {},
      h('h1', {}, '缺陷预警'),
      h('p', { class: 'page-desc' }, '基于逐层温度场与材料阈值识别过热 (≥ tOver, 红色) 与未熔合 (< Tm, 橙红) 区域, 并给出工艺调整方向。'),
    ),
    h('div', { class: 'header-actions' },
      h('button', { class: 'btn btn-primary', onClick: () => store.navigate('sim') }, sim ? '返回热仿真' : '去运行仿真 →'),
    ),
  );
  root.append(header);

  if (!sim) {
    root.append(card('暂无仿真结果',
      h('div', { class: 'empty-state big' },
        h('div', { class: 'empty-icon' }, '🌡'),
        h('p', {}, '请先在热仿真页完成一次逐层推演, 缺陷预警将在这里汇总。'),
        h('button', { class: 'btn btn-primary', onClick: () => store.navigate('sim') }, '前往热仿真'),
      ),
    ));
    return () => cleanup.forEach((fn) => fn());
  }

  const mat = getMaterial(sim.materialId);
  const cellLayers = sim.layers.reduce((s, m) => s + m.partCells, 0);
  const overRatio = (sim.totalOverCells / Math.max(1, cellLayers)) * 100;
  const lofRatio = (sim.totalLofCells / Math.max(1, cellLayers)) * 100;
  const worst = [...sim.layers].sort((a, b) => (b.overheatCells + b.lofCells) - (a.overheatCells + a.lofCells)).slice(0, 12);

  // ---- 总览 ----
  const gaugeHost = h('div', { class: 'gauge-host' });
  riskGauge(gaugeHost, sim.warpRisk);
  const overview = h('div', { class: 'defect-overview' },
    gaugeHost,
    h('div', { class: 'stat-grid-3' },
      statCard('过热细胞层累计', sim.totalOverCells.toLocaleString(), `占比 ${overRatio.toFixed(2)}% · 阈值 ${mat.tOver}°C`, sim.totalOverCells > 0 ? 'red' : 'green'),
      statCard('未熔合细胞层累计', sim.totalLofCells.toLocaleString(), `占比 ${lofRatio.toFixed(2)}% · 熔点 ${mat.tm}°C`, sim.totalLofCells > 0 ? 'orange' : 'green'),
      statCard('最大梯度', `${sim.maxGradAll.toFixed(1)} K/mm`, `最高温 ${sim.maxTempAll.toFixed(0)}°C`, sim.maxGradAll > 250 ? 'orange' : 'cyan'),
    ),
  );
  root.append(card('风险总览', overview));

  // ---- 建议 ----
  const advice = buildAdvice(sim);
  const adviceCard = card('工艺调整建议 (规则引擎)',
    h('ul', { class: 'advice-list' }, ...advice.map((a) => h('li', { class: `advice advice-${a.tone}` },
      h('span', { class: 'advice-tag' }, a.tag), h('span', {}, a.text))))
  );
  root.append(adviceCard);

  // ---- 聚合缺陷图 ----
  const mapCanvas = h('canvas', { class: 'defect-map-canvas' });
  const mapCard = card('跨层缺陷聚合图 (红=过热频次, 橙=未熔合频次)',
    h('div', { class: 'defect-map-stage' }, mapCanvas),
    h('div', { class: 'map-legend' },
      h('span', { class: 'lg-item' }, h('i', { class: 'swatch sw-over' }), '过热区域'),
      h('span', { class: 'lg-item' }, h('i', { class: 'swatch sw-lof' }), '未熔合区域'),
      h('span', { class: 'hint-text' }, '颜色越亮表示该 XY 位置在越多层触发缺陷'),
    ),
  );
  root.append(mapCard);
  requestAnimationFrame(() => drawDefectMap(mapCanvas, sim));

  // ---- 逐层图表 ----
  const chartHost = h('div', {});
  const chartCard = card('逐层缺陷分布 (点击柱条跳转该层)', chartHost);
  root.append(chartCard);
  defectBarChart(chartHost, sim.layers.map((m) => ({ over: m.overheatCells, lof: m.lofCells })), {
    height: 220,
    onPick: (i) => {
      store.state.selectedLayer = i;
      store.navigate('sim');
      toast(`跳转到第 ${i + 1} 层`, 'info');
    },
  });

  // ---- 最差层表 ----
  const rows = worst.map((m) => h('tr', {
    class: 'clickable-row',
    onClick: () => { store.state.selectedLayer = m.layer; store.navigate('sim'); },
  },
    h('td', {}, h('strong', {}, `第 ${m.layer + 1} 层`)),
    h('td', { class: 'num' }, `${m.z.toFixed(2)}`),
    h('td', { class: 'num' }, `${m.maxT.toFixed(0)}`),
    h('td', { class: 'num' }, `${m.maxGrad.toFixed(1)}`),
    h('td', { class: 'num', style: { color: '#ff6b6b' } }, String(m.overheatCells)),
    h('td', { class: 'num', style: { color: '#ff9a4d' } }, String(m.lofCells)),
    h('td', {}, badge(layerVerdict(m, mat.tm, mat.tOver), m.overheatCells > m.lofCells ? 'red' : 'orange')),
  ));
  const table = h('table', { class: 'data-table' },
    h('thead', {}, h('tr', {},
      h('th', {}, '层'), h('th', {}, 'z (mm)'), h('th', {}, '最高温 °C'), h('th', {}, '梯度 K/mm'),
      h('th', {}, '过热'), h('th', {}, '未熔合'), h('th', {}, '判定'))),
    h('tbody', {}, ...rows),
  );
  root.append(card('缺陷最严重的 12 层 (点击行查看)', table));

  return () => cleanup.forEach((fn) => fn());
}

function layerVerdict(m: SimResult['layers'][number], tm: number, tOver: number): string {
  if (m.maxT >= tOver) return '过热';
  if (m.maxT < tm) return '未熔合';
  if (m.overheatCells + m.lofCells > 0) return '局部风险';
  return '正常';
}

interface Advice { tag: string; text: string; tone: 'red' | 'orange' | 'green' | 'cyan'; }

function buildAdvice(sim: SimResult): Advice[] {
  const adv: Advice[] = [];
  const c = sim.riskComponents;
  const overDominant = sim.totalOverCells > sim.totalLofCells * 1.2 && sim.totalOverCells > 0;
  const lofDominant = sim.totalLofCells > sim.totalOverCells * 1.2 && sim.totalLofCells > 0;

  if (overDominant || c.overheat > 0.3) {
    adv.push({ tag: '过热', tone: 'red', text: '过热/匙孔风险主导: 建议激光功率下调 10–20%, 或扫描速度提高 10–15%; 适当增大填充间距与层厚; 采用棋盘/67° 旋转扫描分散热输入, 并检查层间等待。' });
  }
  if (lofDominant || c.lof > 0.3) {
    adv.push({ tag: '未熔合', tone: 'orange', text: '未熔合主导: 建议提高功率 5–15%、降低速度或减小填充间距/层厚以提升体积能量密度; 确认保护气流与粉末干燥; 轮廓策略若关闭填充需开启内部填充。' });
  }
  if (c.gradient > 0.5 || sim.maxGradAll > 250) {
    adv.push({ tag: '梯度/应力', tone: 'orange', text: `最大梯度 ${sim.maxGradAll.toFixed(0)} K/mm 偏高, 翘曲开裂风险上升: 启用棋盘扫描与层间角度旋转, 提高预热温度, 优化摆放使悬垂方向沿构建轴, 并增加支撑。` });
  }
  if (c.overhang > 0.25 || sim.placementAnalysis.overhangArea > 1500) {
    adv.push({ tag: '摆放/支撑', tone: 'cyan', text: `悬垂面积约 ${sim.placementAnalysis.overhangArea.toFixed(0)} mm²、支撑 ${sim.placementAnalysis.supportCount} 单元: 在摆放页尝试 30°–45° 倾斜方案对比梯度与风险, 或加密/加厚支撑; 同参数可在摆放页运行五方案对比。` });
  }
  if (c.accumulation > 0.5) {
    adv.push({ tag: '热累积', tone: 'red', text: '后期层平均温度显著抬升 (千层热累积): 建议增加层间冷却/铺粉等待、降低连续高能量输入, 或采用分区扫描顺序, 避免后期层过热。' });
  }
  if (adv.length === 0) {
    adv.push({ tag: '良好', tone: 'green', text: '当前参数窗口下缺陷与梯度指标可控, 可保存工艺卡并安排实际打印验证; 建议关注首件金相/拉伸试验。' });
  }
  adv.push({ tag: '确定性', tone: 'cyan', text: `本结果指纹 ${sim.checksum.slice(0, 12)}; 相同零件/摆放/参数重复推演结果逐位一致, 可用于方案回溯与工艺库比对。` });
  return adv;
}
