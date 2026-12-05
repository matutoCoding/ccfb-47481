// ============================================================
// 页面 3: 扫描策略 — 材料选择与推荐工艺、条带/棋盘/轮廓策略、
// 功率/速度/层厚/间距/角度等参数, 实时能量密度与 Rosenthal
// 熔池尺寸, 以及当前策略在中层的矢量路径预览。
// ============================================================

import { store } from '../state';
import { h, card, sliderRow, selectRow, toggleRow, segmented, badge, toast } from '../ui/dom';
import { MATERIALS, getMaterial } from '../core/materials';
import { computeMeltPool } from '../core/thermal';
import { pathsForLayer, naturalLayerCount } from '../core/build';
import { drawPathLayer2D } from '../render/preview3d';
import { estimateLayerAreas } from '../core/support';
import type { StrategyId } from '../core/types';

const STRATEGY_INFO: Record<StrategyId, { name: string; desc: string }> = {
  stripe: { name: '条带', desc: '截面划分为等宽条带, 条带内平行填充、蛇形扫描, 条带间顺序推进; 利于分散热应力。' },
  checker: { name: '棋盘', desc: '截面分为岛格, 相邻岛 hatch 方向 0°/90° 交替、逐岛扫描; 热输入均匀, 降低变形与残余应力。' },
  contour: { name: '轮廓', desc: '先扫边界轮廓 (多道内偏) 保证尺寸与表面, 可选内部填充; 轮廓道决定成形精度。' },
};

export function mountScan(root: HTMLElement): () => void {
  root.innerHTML = '';
  const timers: number[] = [];
  const unsubs: Array<() => void> = [];
  const s = store.state.scan;
  const mat = store.currentMaterial();
  const part = store.currentPart();

  const header = h('div', { class: 'page-header' },
    h('div', {},
      h('h1', {}, '扫描策略与工艺参数'),
      h('p', { class: 'page-desc' }, `零件: ${part.name} · 材料: ${mat.name}。参数变化会实时更新能量密度、熔池尺寸与路径预览; 随后可在热仿真页逐层推演。`),
    ),
    h('div', { class: 'header-actions' },
      h('button', { class: 'btn btn-ghost', onClick: () => store.navigate('placement') }, '← 摆放'),
      h('button', {
        class: 'btn btn-primary',
        onClick: () => { store.navigate('sim'); toast('进入热仿真, 可直接开始推演', 'info'); },
      }, '去热仿真 →'),
    ),
  );

  // ---- 材料卡 ----
  const materialSelect = selectRow({
    label: '材料 (热物性 / 阈值)',
    value: store.state.materialId,
    options: MATERIALS.map((m) => ({ value: m.id, label: m.name })),
    onChange: (v) => store.selectMaterial(v, false),
  });
  const materialCard = card('材料',
    h('div', { class: 'material-line' },
      h('span', { class: 'material-dot', style: { background: mat.color } }),
      h('div', {},
        h('strong', {}, mat.name),
        h('p', { class: 'hint-text' }, mat.description),
        h('div', { class: 'material-props' },
          badge(`Tm ${mat.tm}°C`, 'orange'), badge(`过热阈值 ${mat.tOver}°C`, 'red'),
          badge(`k ${mat.k} W/(m·K)`, 'cyan'), badge(`ρ ${mat.density} kg/m³`, 'gray')),
      ),
    ),
    materialSelect,
    h('button', {
      class: 'btn btn-secondary btn-sm',
      onClick: () => {
        store.selectMaterial(store.state.materialId, true);
        toast(`已应用 ${getMaterial(store.state.materialId).name} 推荐工艺`, 'ok');
        // 重挂载以同步滑块显示
        const cleanup = mountScan(root);
        unsubs.push(cleanup);
      },
    }, '应用该材料推荐参数'),
  );

  // ---- 策略卡 ----
  const strategyDesc = h('p', { class: 'strategy-desc' }, STRATEGY_INFO[s.strategy].desc);
  const strategySeg = segmented<StrategyId>([
    { value: 'stripe', label: '条带 Stripes' },
    { value: 'checker', label: '棋盘 Checker' },
    { value: 'contour', label: '轮廓 Contour' },
  ], s.strategy, (v) => {
    store.updateScan({ strategy: v });
    strategyDesc.textContent = STRATEGY_INFO[v].desc;
    strategyExtra.innerHTML = '';
    strategyExtra.appendChild(buildStrategyExtra(v));
    schedulePreview();
  });

  const strategyExtra = h('div', {});
  function buildStrategyExtra(strategy: StrategyId): HTMLElement {
    const cfg = store.state.scan;
    const wrap = h('div', { class: 'strategy-extra' });
    if (strategy === 'stripe') {
      wrap.appendChild(sliderRow({ label: '条带宽度', value: cfg.stripeWidth, min: 4, max: 20, step: 1, unit: 'mm', onChange: (v) => store.updateScan({ stripeWidth: v }) }));
    } else if (strategy === 'checker') {
      wrap.appendChild(sliderRow({ label: '棋盘岛尺寸', value: cfg.islandSize, min: 3, max: 15, step: 0.5, unit: 'mm', format: (v) => v.toFixed(1), onChange: (v) => store.updateScan({ islandSize: v }) }));
    } else {
      wrap.appendChild(sliderRow({ label: '轮廓道数', value: cfg.contourCount, min: 1, max: 4, step: 1, unit: '道', onChange: (v) => store.updateScan({ contourCount: v }) }));
      wrap.appendChild(sliderRow({ label: '轮廓内偏量', value: cfg.contourOffset, min: 0.02, max: 0.3, step: 0.01, unit: 'mm', format: (v) => v.toFixed(2), onChange: (v) => store.updateScan({ contourOffset: v }) }));
      wrap.appendChild(toggleRow('轮廓后内部填充', cfg.contourFill, (v) => store.updateScan({ contourFill: v }), '关闭后仅扫轮廓, 内部将大面积未熔合 (可用于预警演示)'));
    }
    return wrap;
  }

  const strategyCard = card('扫描策略', strategySeg, strategyDesc, strategyExtra);
  strategyExtra.appendChild(buildStrategyExtra(s.strategy));

  // ---- 工艺参数卡 ----
  const paramCard = card('激光与层参数',
    sliderRow({ label: '激光功率 P', value: s.power, min: 80, max: 500, step: 5, unit: 'W', onChange: (v) => { store.updateScan({ power: v }); updateLive(); } }),
    sliderRow({ label: '扫描速度 v', value: s.speed, min: 300, max: 2500, step: 10, unit: 'mm/s', onChange: (v) => { store.updateScan({ speed: v }); updateLive(); } }),
    sliderRow({ label: '层厚 t', value: s.layerThickness, min: 0.02, max: 0.12, step: 0.005, unit: 'mm', format: (v) => `${(v * 1000).toFixed(0)} µm`, onChange: (v) => { store.updateScan({ layerThickness: v }); updateLive(); schedulePreview(); } }),
    sliderRow({ label: '填充间距 h', value: s.hatchSpacing, min: 0.06, max: 0.3, step: 0.01, unit: 'mm', format: (v) => v.toFixed(2), onChange: (v) => { store.updateScan({ hatchSpacing: v }); updateLive(); schedulePreview(); } }),
    sliderRow({ label: '基准扫描角', value: s.hatchAngle, min: 0, max: 180, step: 5, unit: '°', onChange: (v) => store.updateScan({ hatchAngle: v }) }),
    sliderRow({ label: '层间角度旋转', value: s.layerRotation, min: 0, max: 90, step: 1, unit: '°/层', onChange: (v) => store.updateScan({ layerRotation: v }) }),
    sliderRow({ label: '预热温度', value: s.preheat, min: 20, max: 250, step: 10, unit: '°C', onChange: (v) => { store.updateScan({ preheat: v }); updateLive(); } }),
    selectRow({
      label: '热网格分辨率', value: String(s.gridQuality),
      options: [
        { value: '64', label: '64 (快速)' }, { value: '96', label: '96 (标准)' },
        { value: '128', label: '128 (精细)' }, { value: '160', label: '160 (高分辨率, 较慢)' },
      ],
      onChange: (v) => store.updateScan({ gridQuality: Number(v) }),
    }),
  );

  // ---- 实时指标卡 ----
  const vedEl = h('div', { class: 'live-metric' });
  const poolEl = h('div', { class: 'live-metric' });
  const timeEl = h('div', { class: 'live-metric' });
  const liveCard = card('实时工艺评估', vedEl, poolEl, timeEl, h('div', { class: 'hint-text', id: 'ved-hint' }));

  function updateLive() {
    const cfg = store.state.scan;
    const m = store.currentMaterial();
    const ved = cfg.power / (cfg.speed * cfg.hatchSpacing * cfg.layerThickness); // J/mm³
    const pool = computeMeltPool(m, cfg);
    const vedHint = ved < 35 ? '能量密度偏低: 未熔合风险高' : ved > 130 ? '能量密度偏高: 过热/匙孔风险' : '能量密度处于常用窗口 (约 40–120 J/mm³)';
    const vedTone = ved < 35 ? 'orange' : ved > 130 ? 'red' : 'green';
    vedEl.innerHTML = '';
    vedEl.append(
      h('div', { class: 'lm-head' }, h('span', {}, '体积能量密度 VED = P/(v·h·t)'), badge(`${ved.toFixed(1)} J/mm³`, vedTone as 'orange' | 'red' | 'green')),
      h('div', { class: 'ved-bar' }, h('div', {
        class: `ved-fill tone-${vedTone}`,
        style: { width: `${Math.min(100, (ved / 160) * 100)}%` },
      })),
    );
    const hint = document.getElementById('ved-hint');
    if (hint) hint.textContent = vedHint;
    poolEl.innerHTML = '';
    poolEl.append(h('div', { class: 'lm-head' }, h('span', {}, 'Rosenthal 预测熔池'), badge('解析模型', 'cyan')),
      h('div', { class: 'pool-readouts' },
        h('span', {}, `长 ${pool.length.toFixed(2)} mm`),
        h('span', {}, `宽 ${pool.width.toFixed(2)} mm`),
        h('span', {}, `深 ${pool.depth.toFixed(3)} mm`),
      ));
    // 打印时长估计
    const prepared = store.getPrepared();
    const nLayers = naturalLayerCount(prepared.bounds.maxZ, cfg.layerThickness);
    const t = window.setTimeout(() => {
      const areas = estimateLayerAreas(prepared.placedTris, prepared.bounds.maxZ, 12);
      const avgArea = areas.avg > 0 ? areas.avg : 1500;
      const layerSec = avgArea / cfg.hatchSpacing / cfg.speed + 12;
      const hours = (nLayers * layerSec) / 3600;
      timeEl.innerHTML = '';
      timeEl.append(h('div', { class: 'lm-head' }, h('span', {}, '预计整坯打印时长'), badge(`约 ${hours.toFixed(1)} h`, 'purple')),
        h('div', { class: 'hint-text' }, `${nLayers} 层 · 平均层截面 ${avgArea.toFixed(0)} mm² · 含铺粉 12s/层`));
    }, 200);
    timers.push(t);
  }

  // ---- 路径预览 ----
  const pathCanvas = h('canvas', { class: 'path-preview-canvas' });
  const pathCard = card('策略路径预览 (当前参数 · 中间层 · 青=填充 黄=轮廓 琥珀=支撑)',
    h('div', { class: 'path-preview-stage' }, pathCanvas),
    h('div', { class: 'path-legend' },
      h('span', { class: 'lg-dot', style: { background: 'rgba(94,234,212,0.8)' } }, '填充 hatch'),
      h('span', { class: 'lg-dot', style: { background: '#fbbf24' } }, '轮廓 contour'),
      h('span', { class: 'lg-dot', style: { background: 'rgba(217,164,65,0.8)' } }, '支撑 support'),
    ),
  );

  const updatePreview = () => {
    try {
      const cfg = store.state.scan;
      const prepared = store.getPrepared();
      const n = naturalLayerCount(prepared.bounds.maxZ, cfg.layerThickness);
      const mid = Math.min(n - 1, Math.floor(n * 0.5));
      const lp = pathsForLayer(prepared, cfg, mid, n);
      drawPathLayer2D(pathCanvas, lp, prepared.bounds, true, cfg.hatchSpacing);
    } catch (e) {
      console.warn('路径预览失败', e);
    }
  };
  const schedulePreview = () => {
    const t = window.setTimeout(updatePreview, 120);
    timers.push(t);
  };

  const rightCol = h('div', { class: 'controls-col' }, materialCard, strategyCard, paramCard, liveCard);
  const grid = h('div', { class: 'page-grid-2 scan-grid' }, rightCol, pathCard);
  root.append(header, grid);

  const unsub = store.subscribe(() => { /* 配置由控件直接驱动; 这里仅兜底外部载入 */ });
  unsubs.push(unsub);

  updateLive();
  // 等布局完成再画 canvas
  requestAnimationFrame(() => updatePreview());
  const t = window.setTimeout(updatePreview, 250);
  timers.push(t);

  return () => { timers.forEach(clearTimeout); unsubs.forEach((fn) => fn()); };
}
