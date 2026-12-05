// ============================================================
// 页面 4: 热仿真 — 逐层温度场 (WebGPU) + Rosenthal 熔池特写
// (WebGPU), 层滑杆/自动播放, 激光沿路径动画, 进度与取消,
// 确定性一致性校验, 保存工艺库 / 导出工艺卡。
// ============================================================

import { store } from '../state';
import { h, card, sliderRow, selectRow, toggleRow, badge, toast, modal } from '../ui/dom';
import { HeatView } from '../render/heatView';
import { PoolView, LayerLaserPlayer } from '../render/poolView';
import { lineChart } from '../ui/charts';
import { makeThumbnail } from '../render/colormap';
import { computeMeltPool, meltPoolUniforms } from '../core/thermal';
import { pathsForLayer, prepareBuild } from '../core/build';
import { stableStringify } from '../core/mathutil';
import { getMaterial } from '../core/materials';
import { exportProcessCard } from '../export/card';
import type { SimResult } from '../core/types';

export function mountSim(root: HTMLElement): () => void {
  root.innerHTML = '';
  const timers: number[] = [];
  const unsubs: Array<() => void> = [];

  let curLayer = Math.min(store.state.selectedLayer, (store.state.sim?.layerCount ?? 1) - 1);
  let layerPlayTimer = 0;
  let heat: HeatView | null = null;
  let pool: PoolView | null = null;
  let player: LayerLaserPlayer | null = null;
  let shownSim: SimResult | null = null;
  let simPrepared: ReturnType<typeof prepareBuild> | null = null;

  const material = store.currentMaterial();

  // ---------- 顶部操作栏 ----------
  const progressFill = h('div', { class: 'progress-fill' });
  const progressText = h('span', { class: 'progress-text' }, '');
  const progressBar = h('div', { class: 'progress-bar' }, progressFill);
  const runBtn = h('button', { class: 'btn btn-primary btn-lg', onClick: () => void doRun() }, '▶ 开始逐层推演');
  const cancelBtn = h('button', {
    class: 'btn btn-ghost', style: { display: 'none' },
    onClick: () => { store.cancelSim(); toast('正在取消…', 'info'); },
  }, '停止');
  const determinismBtn = h('button', { class: 'btn btn-secondary', onClick: () => void doDeterminism() }, '🔁 同参数一致性校验');
  const detReport = h('span', { class: 'det-report' });

  const staleBanner = h('div', { class: 'stale-banner', style: { display: 'none' } },
    '⚠ 当前工艺/摆放参数与已展示结果不一致, 请重新推演。',
    h('button', { class: 'btn btn-primary btn-sm', onClick: () => void doRun() }, '重新推演'),
  );

  const header = h('div', { class: 'page-header sim-header' },
    h('div', {},
      h('h1', {}, '热仿真与熔池'),
      h('p', { class: 'page-desc' },
        `${store.currentPart().name} · ${material.name} · ${strategyName(store.state.scan.strategy)} · P ${store.state.scan.power}W / v ${store.state.scan.speed}mm/s / 层厚 ${(store.state.scan.layerThickness * 1000).toFixed(0)}µm`),
    ),
    h('div', { class: 'header-actions' },
      h('button', { class: 'btn btn-ghost', onClick: () => store.navigate('scan') }, '调参数'),
      runBtn, cancelBtn, determinismBtn,
    ),
  );

  // ---------- 视图区 ----------
  const heatHost = h('div', { class: 'heat-host' });
  const webgpuBadge = badge('渲染引擎检测中…', 'gray');

  const layerSlider = sliderRow({
    label: '层选择 (逐层温度场)', value: curLayer, min: 0, max: Math.max(0, (store.state.sim?.layerCount ?? 1) - 1), step: 1,
    format: (v) => `第 ${v + 1} / ${store.state.sim?.layerCount ?? '-'} 层`,
    onChange: (v) => { curLayer = v; showLayer(v); },
  });
  const layerPlayBtn = h('button', { class: 'btn btn-ghost btn-sm', onClick: () => toggleLayerPlay() }, '▶ 自动播放层');

  const defectToggle = toggleRow('缺陷红叠层 (过热/未熔合)', true, (v) => heat?.setShowDefects(v));
  const pathToggle = toggleRow('扫描路径叠加', true, (v) => heat?.setShowPaths(v));

  const layerReadout = h('div', { class: 'layer-readout' });
  const tempChartHost = h('div', { class: 'mini-chart' });
  const gradChartHost = h('div', { class: 'mini-chart' });

  const heatCard = card('逐层温度场 (宏观热传导网格 · WebGPU)',
    h('div', { class: 'heat-stage' }, heatHost, h('div', { class: 'heat-badge' }, webgpuBadge)),
    h('div', { class: 'heat-legend' },
      legendScale(),
      h('span', { class: 'lg-item' }, h('i', { class: 'swatch sw-over' }), '过热 ≥ tOver'),
      h('span', { class: 'lg-item' }, h('i', { class: 'swatch sw-lof' }), '未熔合 < Tm'),
    ),
    h('div', { class: 'layer-controls' }, layerSlider, layerPlayBtn),
    h('div', { class: 'toggle-row' }, defectToggle, pathToggle),
    layerReadout,
    tempChartHost, gradChartHost,
  );

  const poolHost = h('div', { class: 'pool-host' });
  const poolKindBadge = badge('熔池视图初始化…', 'gray');
  const poolReadouts = h('div', { class: 'pool-readouts-big' });
  const laserPlayBtn = h('button', { class: 'btn btn-primary btn-sm', onClick: () => { const on = player?.toggle(); laserPlayBtn.textContent = on ? '⏸ 暂停激光' : '▶ 播放激光'; } }, '▶ 播放激光');
  const laserSpeed = selectRow({
    label: '激光动画速度', value: '90',
    options: [{ value: '30', label: '慢速 30 mm/s' }, { value: '90', label: '标准 90 mm/s' }, { value: '240', label: '快速 240 mm/s' }],
    onChange: (v) => { if (player) player.speed = Number(v); },
  });
  const poolCard = card('熔池形状实时特写 (Rosenthal 解析 · WebGPU)',
    h('div', { class: 'pool-stage' }, poolHost, h('div', { class: 'heat-badge' }, poolKindBadge)),
    h('div', { class: 'toggle-row' }, laserPlayBtn, laserSpeed),
    poolReadouts,
    h('p', { class: 'hint-text' }, '特写相机跟随激光并沿扫描方向定向: 亮白核心为激光焦点, 青色等值线为熔点 Tm 熔池边界, 拖尾为后方热影响区。'),
  );

  const summaryHost = h('div', { class: 'summary-cards' });
  const saveBtn = h('button', { class: 'btn btn-secondary', onClick: () => openSaveModal() }, '💾 保存到工艺库');
  const cardBtn = h('button', { class: 'btn btn-secondary', onClick: () => void exportCard() }, '📄 导出工艺卡');
  const defectsBtn = h('button', { class: 'btn btn-ghost', onClick: () => store.navigate('defects') }, '缺陷预警 →');
  const libBtn = h('button', { class: 'btn btn-ghost', onClick: () => store.navigate('library') }, '工艺库 →');

  const actionCard = card('推演结论与交付', summaryHost,
    h('div', { class: 'action-row' }, saveBtn, cardBtn, defectsBtn, libBtn),
    detReport,
  );

  const rightCol = h('div', { class: 'controls-col sim-right' }, poolCard, actionCard);
  const grid = h('div', { class: 'sim-grid' }, heatCard, rightCol);

  root.append(header, staleBanner, progressBar, progressText, grid);

  // ---------- 渲染器初始化 ----------
  heat = new HeatView(heatHost);
  heat.init().then((kind) => {
    webgpuBadge.textContent = kind === 'webgpu' ? 'WebGPU 热场' : 'Canvas2D 兼容';
    webgpuBadge.className = 'badge badge-' + (kind === 'webgpu' ? 'cyan' : 'gray');
    if (shownSim) showLayer(curLayer);
  });
  pool = new PoolView(poolHost);
  pool.init().then((kind) => {
    poolKindBadge.textContent = kind === 'webgpu' ? 'WebGPU 熔池' : 'Canvas2D 熔池';
    poolKindBadge.className = 'badge badge-' + (kind === 'webgpu' ? 'cyan' : 'gray');
    if (shownSim) updatePool(shownSim);
  });
  player = new LayerLaserPlayer();
  player.onLaser = (ls) => heat?.setLaser(ls ? { x: ls.x, y: ls.y } : null);

  // ---------- 结果展示 ----------
  function isStale(sim: SimResult): boolean {
    const st = store.state;
    return stableStringify(sim.scan) !== stableStringify(st.scan) ||
      stableStringify(sim.placement) !== stableStringify(st.placement) ||
      sim.partId !== st.partId || sim.materialId !== st.materialId;
  }

  function showResult(sim: SimResult): void {
    shownSim = sim;
    // 用结果对应的零件网格与摆放快照复算路径 (与内核同源)
    const partEntry = store.state.parts.find((p) => p.id === sim.partId) ?? store.currentPart();
    simPrepared = prepareBuild(partEntry.mesh, sim.placement);
    curLayer = Math.min(curLayer, sim.layerCount - 1);
    // 同步滑杆范围
    const input = layerSlider.querySelector('input') as HTMLInputElement;
    input.max = String(sim.layerCount - 1);
    input.value = String(curLayer);
    layerSlider.querySelector('.ctrl-value')!.textContent = `第 ${curLayer + 1} / ${sim.layerCount} 层`;

    renderSummary(sim);
    renderCharts(sim);
    updatePool(sim);
    showLayer(curLayer);
    staleBanner.style.display = isStale(sim) ? 'flex' : 'none';
  }

  function showLayer(l: number): void {
    const sim = shownSim;
    if (!sim || !heat) return;
    curLayer = l;
    const frame = sim.frames?.[l];
    const flags = sim.flags?.[l] ?? null;
    if (frame) {
      heat.setFrame({
        field: frame, flags, nx: sim.nx, ny: sim.ny,
        minX: sim.minX, minY: sim.minY, maxX: sim.maxX, maxY: sim.maxY,
        tMin: sim.scan.preheat, tMax: getMaterial(sim.materialId).tOver,
      });
    }
    // 该层路径 (用结果快照配置复算, 与内核同一函数)
    try {
      if (simPrepared) {
        const lp = pathsForLayer(simPrepared, sim.scan, l, sim.layerCount);
        heat.setPaths(lp);
        player?.setPaths(lp);
      }
    } catch (e) { console.warn(e); }

    const m = sim.layers[l];
    if (m) {
      layerReadout.innerHTML = '';
      layerReadout.append(
        readout('z 高度', `${m.z.toFixed(2)} mm`),
        readout('最高温', `${m.maxT.toFixed(0)} °C`, m.maxT >= getMaterial(sim.materialId).tOver ? 'red' : undefined),
        readout('平均峰温', `${m.meanT.toFixed(0)} °C`),
        readout('最大梯度', `${m.maxGrad.toFixed(1)} K/mm`),
        readout('扫描长度', `${m.pathLength.toFixed(0)} mm`),
        readout('扫描时间', `${m.scanTime.toFixed(1)} s`),
        readout('过热/未熔合', `${m.overheatCells} / ${m.lofCells}`, m.overheatCells + m.lofCells > 0 ? 'orange' : 'green'),
      );
    }
  }

  function updatePool(sim: SimResult): void {
    const m = getMaterial(sim.materialId);
    const u = meltPoolUniforms(m, sim.scan);
    const shape = computeMeltPool(m, sim.scan);
    pool?.setParams({ A: u.A, lambda: u.lambda, tm: u.tm, t0: u.t0, halfX: Math.max(1.1, Math.min(4, shape.length * 1.5)) });
    poolReadouts.innerHTML = '';
    poolReadouts.append(
      readout('熔池长度', `${shape.length.toFixed(2)} mm`),
      readout('熔池宽度', `${shape.width.toFixed(2)} mm`),
      readout('熔深', `${shape.depth.toFixed(3)} mm`),
      readout('扩散系数 α', `${shape.alpha.toFixed(1)} mm²/s`),
    );
  }

  function renderSummary(sim: SimResult): void {
    summaryHost.innerHTML = '';
    summaryHost.append(
      sumCard('推演层数', String(sim.layerCount), `内核耗时 ${sim.elapsedMs} ms`),
      sumCard('全局最高温', `${sim.maxTempAll.toFixed(0)} °C`, `材料 ${getMaterial(sim.materialId).name}`, sim.maxTempAll >= getMaterial(sim.materialId).tOver ? 'red' : 'cyan'),
      sumCard('最大温度梯度', `${sim.maxGradAll.toFixed(1)} K/mm`, '层间/边界', sim.maxGradAll > 250 ? 'orange' : undefined),
      sumCard('过热细胞层', String(sim.totalOverCells), '红色预警', 'red'),
      sumCard('未熔合细胞层', String(sim.totalLofCells), '橙色预警', 'orange'),
      sumCard('综合风险', String(sim.warpRisk), riskWord(sim.warpRisk), sim.warpRisk >= 70 ? 'red' : sim.warpRisk >= 40 ? 'orange' : 'green'),
    );
  }

  function renderCharts(sim: SimResult): void {
    lineChart(tempChartHost, [{ name: '层最高温 °C', color: '#fb7185', values: sim.layers.map((m) => m.maxT) }], { height: 96, yMin: sim.scan.preheat });
    lineChart(gradChartHost, [{ name: '层最大梯度 K/mm', color: '#38bdf8', values: sim.layers.map((m) => m.maxGrad) }], { height: 96 });
  }

  // ---------- 运行 ----------
  async function doRun(): Promise<void> {
    runBtn.style.display = 'none';
    cancelBtn.style.display = '';
    progressBar.style.width = '0%';
    progressText.textContent = '初始化确定性内核…';
    try {
      const sim = await store.runSim();
      if (sim) {
        showResult(sim);
        // 跳到全局最高温层 (store 在完成时已计算 selectedLayer)
        const best = Math.min(store.state.selectedLayer, sim.layerCount - 1);
        curLayer = best;
        const input = layerSlider.querySelector('input') as HTMLInputElement;
        input.value = String(best);
        layerSlider.querySelector('.ctrl-value')!.textContent = `第 ${best + 1} / ${sim.layerCount} 层`;
        showLayer(best);
        toast(`推演完成: ${sim.layerCount} 层 / ${sim.elapsedMs}ms / 指纹 ${sim.checksum.slice(0, 8)}`, 'ok', 3600);
      } else {
        progressText.textContent = '已取消';
      }
    } catch (e) {
      toast('推演失败: ' + (e as Error).message, 'err', 5000);
    } finally {
      runBtn.style.display = '';
      cancelBtn.style.display = 'none';
      if (!store.state.simRunning) progressText.textContent = store.state.sim ? `完成 · 指纹 ${store.state.sim.checksum.slice(0, 12)}` : '';
    }
  }

  async function doDeterminism(): Promise<void> {
    determinismBtn.disabled = true;
    detReport.textContent = '校验中 (两次完整推演)…';
    try {
      const rep = await store.runDeterminismCheck();
      detReport.innerHTML = '';
      detReport.append(badge(rep.ok ? '✓ 结果一致' : '✗ 不一致', rep.ok ? 'green' : 'red'),
        h('span', { class: 'det-checksums' }, `${rep.checksumA.slice(0, 10)} = ${rep.checksumB.slice(0, 10)} · ${(rep.elapsedMs / 1000).toFixed(1)}s`));
      toast(rep.note, rep.ok ? 'ok' : 'err', 4200);
    } catch (e) {
      detReport.textContent = '校验失败: ' + (e as Error).message;
    } finally {
      determinismBtn.disabled = false;
    }
  }

  // ---------- 层自动播放 ----------
  function toggleLayerPlay(): void {
    if (layerPlayTimer) {
      clearInterval(layerPlayTimer); layerPlayTimer = 0;
      layerPlayBtn.textContent = '▶ 自动播放层';
      return;
    }
    if (!shownSim) return;
    layerPlayBtn.textContent = '⏸ 暂停层播放';
    layerPlayTimer = window.setInterval(() => {
      const n = shownSim!.layerCount;
      curLayer = (curLayer + 1) % n;
      const input = layerSlider.querySelector('input') as HTMLInputElement;
      input.value = String(curLayer);
      layerSlider.querySelector('.ctrl-value')!.textContent = `第 ${curLayer + 1} / ${n} 层`;
      showLayer(curLayer);
    }, 260);
    timers.push(layerPlayTimer);
  }

  // ---------- 保存 / 导出 ----------
  function openSaveModal(): void {
    if (!store.state.sim) { toast('请先完成一次推演', 'err'); return; }
    const sim = store.state.sim;
    const nameInput = h('input', { class: 'modal-input', value: `${store.currentPart().name}-${store.state.scan.strategy}` }) as HTMLInputElement;
    const noteInput = h('textarea', { class: 'modal-textarea', rows: 4, placeholder: '工艺备注: 设备、批次、注意事项…' }) as HTMLTextAreaElement;
    modal({
      title: '保存工艺方案到工艺库 (IndexedDB)',
      body: h('div', { class: 'modal-form' },
        h('label', {}, '方案名称', nameInput),
        h('label', {}, '备注', noteInput),
        h('p', { class: 'hint-text' }, `将保存当前参数与仿真结论 (${sim.layerCount} 层, 风险 ${sim.warpRisk}, 指纹 ${sim.checksum.slice(0, 10)})`)),
      actions: [
        { label: '取消', onClick: (m) => m.close() },
        { label: '保存', kind: 'primary', onClick: async (m) => {
          const frame = sim.frames?.[curLayer];
          let thumb: string | undefined;
          if (frame) thumb = makeThumbnail(frame, sim.flags?.[curLayer] ?? null, sim.nx, sim.ny, sim.scan.preheat, getMaterial(sim.materialId).tOver);
          await store.saveCurrentRecipe(nameInput.value.trim() || '未命名方案', noteInput.value, thumb);
          m.close();
          toast('工艺方案已存入 IndexedDB 工艺库', 'ok');
        } },
      ],
    });
  }

  async function exportCard(): Promise<void> {
    if (!store.state.sim) { toast('请先完成一次推演', 'err'); return; }
    try {
      const sim = store.state.sim;
      const frame = sim.frames?.[curLayer];
      const thumb = frame ? makeThumbnail(frame, sim.flags?.[curLayer] ?? null, sim.nx, sim.ny, sim.scan.preheat, getMaterial(sim.materialId).tOver) : undefined;
      const rec = await store.saveCurrentRecipe(`${store.currentPart().name}-工艺卡`, '由热仿真页导出', thumb);
      exportProcessCard(rec);
      toast('工艺卡 HTML 已下载 (可打印为 PDF)', 'ok', 3200);
    } catch (e) {
      toast('导出失败: ' + (e as Error).message, 'err');
    }
  }

  // ---------- 订阅进度 ----------
  const unsub = store.subscribe(() => {
    const st = store.state;
    if (st.simRunning && st.progress) {
      const pct = st.progress.total > 0 ? (st.progress.done / st.progress.total) * 100 : 0;
      progressBar.style.width = pct.toFixed(1) + '%';
      progressText.textContent = `推演中 ${st.progress.done}/${st.progress.total} 层 (${pct.toFixed(0)}%)` +
        (st.progress.lastMaxT ? ` · 当前层最高 ${st.progress.lastMaxT.toFixed(0)}°C` : '');
    }
    if (st.sim && st.sim !== shownSim && !st.simRunning) {
      showResult(st.sim);
    }
  });
  unsubs.push(unsub);

  // ---------- 初始展示 / 自动运行 ----------
  if (store.state.sim) {
    showResult(store.state.sim);
    if (isStale(store.state.sim)) staleBanner.style.display = 'flex';
  } else if (!store.state.simRunning) {
    void doRun();
  } else {
    runBtn.style.display = 'none';
    cancelBtn.style.display = '';
  }

  return () => {
    unsubs.forEach((fn) => fn());
    timers.forEach((t) => clearInterval(t));
    if (layerPlayTimer) clearInterval(layerPlayTimer);
    heat?.destroy();
    pool?.destroy();
    player?.destroy();
  };
}

// ---------- 小部件 ----------
function strategyName(id: string): string {
  return ({ stripe: '条带', checker: '棋盘', contour: '轮廓' } as Record<string, string>)[id] ?? id;
}

function legendScale(): HTMLElement {
  const bar = h('div', { class: 'legend-bar' });
  bar.style.background = 'linear-gradient(90deg,#080610,#560c40,#be2a28,#f0781e,#facd46,#fffce6)';
  return h('span', { class: 'lg-item legend-scale' }, bar, h('span', { class: 'legend-ticks' }, '预热 → tOver'));
}
function readout(label: string, value: string, tone?: 'red' | 'orange' | 'green'): HTMLElement {
  return h('div', { class: `layer-readout-item${tone ? ' tone-' + tone : ''}` },
    h('div', { class: 'lr-value' }, value), h('div', { class: 'lr-label' }, label));
}
function sumCard(label: string, value: string, sub?: string, tone?: 'red' | 'orange' | 'green' | 'cyan'): HTMLElement {
  return h('div', { class: `stat-card${tone ? ' tone-' + tone : ''}` },
    h('div', { class: 'stat-value' }, value), h('div', { class: 'stat-label' }, label), sub ? h('div', { class: 'stat-sub' }, sub) : null);
}
function riskWord(r: number): string { return r >= 70 ? '高风险' : r >= 40 ? '中等风险' : '低风险'; }
