// ============================================================
// 页面 2: 摆放 — 旋转角度、支撑形式/密度/临界角可调,
// 3D 交互预览 + 实时悬垂/支撑/层面积分析, 以及多摆放方案
// 最高温/梯度/风险对比 (同参数确定性推演)。
// ============================================================

import { store } from '../state';
import { h, card, sliderRow, toggleRow, segmented, badge, toast } from '../ui/dom';
import { MeshPreview } from '../render/preview3d';
import { estimateLayerAreas } from '../core/support';
import { naturalLayerCount } from '../core/build';
import { compareBars } from '../ui/charts';
import type { SupportType } from '../core/types';

export function mountPlacement(root: HTMLElement): () => void {
  root.innerHTML = '';
  const timers: number[] = [];
  const cleanupFns: Array<() => void> = [];

  const p = store.state.placement;
  const part = store.currentPart();

  const header = h('div', { class: 'page-header' },
    h('div', {},
      h('h1', {}, '摆放与支撑'),
      h('p', { class: 'page-desc' }, `当前零件: ${part.name}。同一个件改变摆放方向, 层截面、悬垂与热路径完全不同 —— 这正是翘曲开裂的主要来源。拖拽预览可旋转视角。`),
    ),
    h('div', { class: 'header-actions' },
      h('button', { class: 'btn btn-ghost', onClick: () => store.navigate('parts') }, '← 更换零件'),
      h('button', { class: 'btn btn-primary', onClick: () => store.navigate('scan') }, '下一步: 扫描策略 →'),
    ),
  );

  // ---- 预览 ----
  const previewCanvas = h('canvas', { class: 'preview-canvas' }) as HTMLCanvasElement;
  const preview = new MeshPreview(previewCanvas);
  cleanupFns.push(() => preview.destroy());

  const viewBtns = h('div', { class: 'preview-tools' },
    h('button', { class: 'btn btn-ghost btn-sm', onClick: () => preview.resetView() }, '重置视角'),
    toggleRow('自动旋转', false, (v) => preview.setAutoRotate(v)),
  );

  const previewCard = card('摆放预览 (蓝灰=零件, 琥珀=支撑)',
    h('div', { class: 'preview-stage' }, previewCanvas, h('div', { class: 'preview-hint' }, '拖动旋转 · 滚轮缩放')),
    viewBtns,
    h('div', { class: 'stat-row', id: 'place-stats' }),
  );

  // ---- 角度控制 ----
  const anglePresets = [0, 15, 30, 45, 60, 90];
  const presetBar = h('div', { class: 'preset-bar' },
    ...anglePresets.map((a) => h('button', {
      class: 'preset-btn' + (store.state.placement.rotY === a && store.state.placement.rotX === 0 ? ' active' : ''),
      onClick: () => {
        store.updatePlacement({ rotX: 0, rotY: a, rotZ: 0 });
        refreshControls();
      },
    }, `${a}°`)),
  );

  const angleCard = card('摆放角度 (度)',
    presetBar,
    sliderRow({
      label: '绕 X 轴倾斜 (前后)', value: p.rotX, min: -90, max: 90, step: 1, unit: '°',
      onChange: (v) => { store.updatePlacement({ rotX: v }); },
    }),
    sliderRow({
      label: '绕 Y 轴倾斜 (左右, 悬臂方向)', value: p.rotY, min: -90, max: 90, step: 1, unit: '°',
      onChange: (v) => { store.updatePlacement({ rotY: v }); refreshPresets(); },
    }),
    sliderRow({
      label: '绕 Z 轴旋转 (平面朝向)', value: p.rotZ, min: 0, max: 360, step: 1, unit: '°',
      onChange: (v) => { store.updatePlacement({ rotZ: v }); },
    }),
  );

  // ---- 支撑控制 ----
  const supportCard = card('支撑设计',
    toggleRow('启用支撑', p.supportEnabled, (v) => { store.updatePlacement({ supportEnabled: v }); refreshControls(); }, '在朝下悬垂面生成支撑, 并参与扫描热计算'),
    h('div', { id: 'support-controls' },
      segmented<SupportType>([
        { value: 'line', label: '线支撑' },
        { value: 'grid', label: '网格支撑' },
        { value: 'block', label: '块状支撑' },
      ], p.supportType, (v) => store.updatePlacement({ supportType: v })),
      sliderRow({ label: '支撑间距', value: p.supportSpacing, min: 2, max: 12, step: 0.5, unit: 'mm', onChange: (v) => store.updatePlacement({ supportSpacing: v }) }),
      sliderRow({ label: '支撑厚度', value: p.supportWidth, min: 0.4, max: 2, step: 0.1, unit: 'mm', format: (v) => v.toFixed(1), onChange: (v) => store.updatePlacement({ supportWidth: v }) }),
      sliderRow({ label: '悬垂临界角 (与基板)', value: p.supportAngle, min: 20, max: 70, step: 1, unit: '°', onChange: (v) => store.updatePlacement({ supportAngle: v }) }),
      sliderRow({ label: '支撑采样密度', value: p.supportDensity, min: 0.2, max: 1, step: 0.05, format: (v) => v.toFixed(2), onChange: (v) => store.updatePlacement({ supportDensity: v }) }),
    ),
  );

  const controlsCol = h('div', { class: 'controls-col' }, angleCard, supportCard);
  const topGrid = h('div', { class: 'page-grid-2' }, previewCard, controlsCol);

  // ---- 对比区 ----
  const compareChartHost = h('div', { class: 'chart-host' });
  const compareTableHost = h('div', {});
  const compareStatus = h('div', { class: 'compare-status' });
  const compareBtn = h('button', { class: 'btn btn-primary', onClick: () => void runCompare() }, '运行 5 方案对比 (0/15/30/45/90°)');
  const cancelCompareBtn = h('button', {
    class: 'btn btn-ghost', style: { display: 'none' },
    onClick: () => store.cancelCompare(),
  }, '停止对比');

  const compareCard = card('摆放方案对比 — 最高温 / 梯度 / 风险',
    h('div', { class: 'compare-toolbar' }, compareBtn, cancelCompareBtn, compareStatus),
    h('div', { class: 'compare-chart-wrap' }, compareChartHost),
    compareTableHost,
    h('p', { class: 'hint-text' }, '对比使用当前扫描策略、工艺参数与材料, 仅改变摆放角度; 每个方案独立完整推演, 结果确定性可复现。'),
  );

  root.append(header, topGrid, compareCard);

  // ---- 预览/统计刷新 (防抖) ----
  const statsEl = previewCard.querySelector('#place-stats') as HTMLElement;
  const refreshPreview = () => {
    const prepared = store.getPrepared();
    preview.setMesh(prepared.placedTris, prepared.supportTris);
    const b = prepared.bounds;
    const layerCount = naturalLayerCount(b.maxZ, store.state.scan.layerThickness);
    statsEl.innerHTML = '';
    statsEl.append(
      stat('成形尺寸', `${(b.maxX - b.minX).toFixed(0)}×${(b.maxY - b.minY).toFixed(0)}×${b.maxZ.toFixed(0)} mm`),
      stat('层数', String(layerCount), `层厚 ${(store.state.scan.layerThickness * 1000).toFixed(0)}µm`),
      stat('悬垂面积', `${prepared.support.overhangArea.toFixed(0)} mm²`, `风险分 ${prepared.support.overhangScore.toFixed(2)}`),
      stat('支撑单元', String(prepared.support.count), prepared.support.mesh ? `体积约 ${prepared.support.volume.toFixed(0)} mm³` : '未启用'),
    );
    // 层面积统计较重, 延迟计算
    const t = window.setTimeout(() => {
      const areas = estimateLayerAreas(prepared.placedTris, b.maxZ, 18);
      const areaEl = statsEl.querySelector<HTMLElement>('.stat-card:last-child .stat-sub');
      if (areaEl && areas.avg > 0) areaEl.textContent = `平均层截面 ${areas.avg.toFixed(0)} mm²`;
    }, 350);
    timers.push(t);
  };
  const schedulePreview = () => {
    const t = window.setTimeout(refreshPreview, 70);
    timers.push(t);
  };

  function refreshPresets() {
    presetBar.querySelectorAll('.preset-btn').forEach((bEl, i) => {
      bEl.classList.toggle('active', store.state.placement.rotY === anglePresets[i] && store.state.placement.rotX === 0);
    });
  }
  function refreshControls() {
    // 支撑控件禁用态
    const sc = document.getElementById('support-controls');
    if (sc) sc.style.opacity = store.state.placement.supportEnabled ? '1' : '0.45';
    sc?.querySelectorAll('input,button').forEach((el) => { (el as HTMLInputElement).disabled = !store.state.placement.supportEnabled; });
    refreshPresets();
    schedulePreview();
  }

  // ---- 对比渲染 ----
  function renderCompare() {
    const cmp = store.state.compare;
    const running = store.state.compareRunning;
    compareBtn.style.display = running ? 'none' : '';
    cancelCompareBtn.style.display = running ? '' : 'none';
    const cp = store.state.compareProgress;
    compareStatus.textContent = running && cp ? `正在推演方案 ${cp.index + 1}/${cp.total}: ${cp.label} …` : (cmp && cmp.length ? `已完成 ${cmp.length} 个方案` : '');

    if (!cmp || cmp.length === 0) {
      compareChartHost.innerHTML = '';
      compareTableHost.innerHTML = running ? '<div class="empty-state">仿真进行中, 每个方案约数秒…</div>' : '';
      return;
    }
    compareBars(compareChartHost, cmp.map((c) => ({ label: c.label, a: c.result.maxTempAll, b: c.result.maxGradAll })));

    // 推荐: 风险最低 (并列取梯度最小)
    const best = [...cmp].sort((a, b2) => a.result.warpRisk - b2.result.warpRisk || a.result.maxGradAll - b2.result.maxGradAll)[0];

    const rows = cmp.map((c) => {
      const r = c.result;
      const isBest = c === best;
      return h('tr', { class: isBest ? 'row-recommend' : '' },
        h('td', {}, h('strong', {}, c.label), isBest ? badge('推荐', 'green') : null),
        h('td', {}, String(r.layerCount)),
        h('td', { class: 'num' }, r.maxTempAll.toFixed(0) + ' °C'),
        h('td', { class: 'num' }, r.maxGradAll.toFixed(1)),
        h('td', {}, h('span', { class: `risk-pill risk-${r.warpRisk >= 70 ? 'high' : r.warpRisk >= 40 ? 'mid' : 'low'}` }, String(r.warpRisk))),
        h('td', { class: 'num' }, String(r.totalOverCells)),
        h('td', { class: 'num' }, String(r.totalLofCells)),
        h('td', {}, h('button', {
          class: 'btn btn-ghost btn-sm',
          onClick: () => {
            store.updatePlacement({ ...c.placement });
            store.navigate('sim');
            toast(`已载入 ${c.label} 摆放方案`, 'ok');
          },
        }, '去仿真')),
      );
    });
    const table = h('table', { class: 'data-table' },
      h('thead', {}, h('tr', {},
        h('th', {}, '摆放'), h('th', {}, '层数'), h('th', {}, '最高温'), h('th', {}, '最大梯度'),
        h('th', {}, '风险'), h('th', {}, '过热'), h('th', {}, '未熔合'), h('th', {}, ''))),
      h('tbody', {}, ...rows),
    );
    compareTableHost.innerHTML = '';
    compareTableHost.append(
      h('div', { class: 'recommend-banner' },
        `🎯 综合推荐: ${best.label} 摆放 —— 风险 ${best.result.warpRisk}, 最高温 ${best.result.maxTempAll.toFixed(0)}°C, 最大梯度 ${best.result.maxGradAll.toFixed(1)} K/mm。`,
      ),
      table,
    );
  }

  async function runCompare() {
    try {
      await store.runCompare();
      toast('方案对比完成', 'ok');
    } catch (e) {
      toast('对比失败: ' + (e as Error).message, 'err');
    }
  }

  const unsub = store.subscribe(() => {
    renderCompare();
    schedulePreview();
  });
  cleanupFns.push(unsub);

  refreshControls();
  refreshPreview();
  renderCompare();

  return () => {
    cleanupFns.forEach((fn) => fn());
    timers.forEach((t) => clearTimeout(t));
  };
}

function stat(label: string, value: string, sub?: string): HTMLElement {
  return h('div', { class: 'stat-card' },
    h('div', { class: 'stat-value', style: { fontSize: '15px' } }, value),
    h('div', { class: 'stat-label' }, label),
    sub ? h('div', { class: 'stat-sub' }, sub) : null,
  );
}
