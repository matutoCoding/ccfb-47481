import { h, card, button, badge, toast, clear, stat } from '../dom';
import { store } from '../store';
import { navigate } from '../nav';
import { simClient, type LayerMsg } from '../../sim/client';
import { session } from '../session';
import { getBuiltinMesh, getTestPart } from '../../core/parts';
import { applyPlacement, computeBounds } from '../../core/geometry';
import { buildLayerScan, layerCountFor } from '../../core/scan';
import { getMaterial, resolvePreheat, volumetricEnergyDensity } from '../../core/materials';
import { computeMeltPool } from '../../core/thermal';
import { createHeatView, type HeatView } from '../../render/heat-view';
import { createPoolView, type PoolView } from '../../render/pool-view';
import { drawScanPath } from '../../render/path-canvas';
import { drawLineChart } from '../../render/charts';
import { exportProcessCardHtml } from '../../core/card';
import { formatTime } from '../dom';
import type { LayerStats, RunSummary, SimJobConfig } from '../../core/types';

export function mountSimulation(root: HTMLElement): () => void {
  let mounted = true;
  const p = store.state.params;
  const material = getMaterial(p.materialId);
  const part = getTestPart(store.state.partId);

  // ---------- 视图 ----------
  const heatCanvas = h('canvas') as HTMLCanvasElement;
  const heatWrap = h('div', { class: 'heat-wrap' }, heatCanvas);
  const legend = h('div', {},
    h('div', { class: 'legend' }, h('span', {}, '低'), h('div', { class: 'legend-bar' }), h('span', {}, '高')),
    h('div', { class: 'legend-labels', style: 'margin-top:4px' },
      h('span', {}, `${Math.min(20, resolvePreheat(p, material))}°C`),
      h('span', { style: 'color:#7df0ff' }, `熔点 ${material.meltTemp}°C`),
      h('span', {}, `${Math.round(material.overheatTemp * 1.15)}°C`)));
  const heatTab = h('div', {}, heatWrap, legend);

  const poolCanvas = h('canvas') as HTMLCanvasElement;
  const poolWrap = h('div', { class: 'pool-wrap' }, poolCanvas);
  const pathMini = h('canvas', { style: 'width:100%;height:150px;display:block;border-radius:8px;margin-top:10px' }) as HTMLCanvasElement;
  const poolTab = h('div', {}, poolWrap, pathMini,
    h('div', { class: 'muted', style: 'font-size:12px;margin-top:8px' }, '熔池为 Rosenthal 移动点热源解析模型（WebGPU 片元实时计算）；激光沿当前层扫描路径运动，可调节播放速度。'));

  const defectToggleWrap = h('div', { style: 'display:flex;gap:10px;justify-content:center;flex-wrap:wrap' },
    button('显示缺陷叠加', () => { heatShowDefects = true; switchView('defect'); }, 'danger'),
    button('关闭叠加', () => { heatShowDefects = false; switchView('heat'); }, 'ghost'));
  const defectTab = h('div', { class: 'empty-state' },
    h('span', { class: 'es-ico' }, '⚠️'),
    h('div', {}, '缺陷叠加在温度场上红色标注：亮红=过热（峰值超阈值），深红斜纹=未熔合（粗场峰值低于熔点系数）。'),
    h('div', { style: 'margin-top:14px' }, defectToggleWrap));

  const viewTabs = h('div', { class: 'seg', style: 'margin-bottom:12px' },
    h('button', { class: 'active', onclick: () => switchView('heat') }, '🌡️ 温度场'),
    h('button', { onclick: () => switchView('pool') }, '🔥 熔池特写'),
    h('button', { onclick: () => switchView('defect') }, '⚠️ 缺陷叠加'));
  const viewStage = h('div', {}, heatTab, poolTab, defectTab);
  poolTab.hidden = true; defectTab.hidden = true;
  defectTab.style.padding = '24px 12px';

  let heatView: HeatView | null = null;
  let poolView: PoolView | null = null;
  let heatShowDefects = false;
  let currentView: 'heat' | 'pool' | 'defect' = 'heat';

  createHeatView(heatCanvas).then((v) => { if (!mounted) { v.destroy(); return; } heatView = v; pushHeat(); });
  createPoolView(poolCanvas).then((v) => { if (!mounted) { v.destroy(); return; } poolView = v; });

  function switchView(v: 'heat' | 'pool' | 'defect'): void {
    currentView = v;
    viewTabs.querySelectorAll('button').forEach((b, i) => b.classList.toggle('active', ['heat', 'pool', 'defect'][i] === v));
    heatTab.hidden = v === 'pool';
    poolTab.hidden = v !== 'pool';
    defectTab.hidden = v !== 'defect';
    if (v === 'defect') { heatShowDefects = true; heatTab.hidden = false; pushHeat(); }
    else if (v === 'heat') { heatShowDefects = false; pushHeat(); }
    if (v === 'pool') startPlayback();
    else stopPlayback();
  }

  // ---------- 层数据 ----------
  const N = store.state.grid;
  const meshPlaced = currentPlacedMesh();
  const expectedLayers = computeExpectedLayers();
  let statsList: LayerStats[] = [];
  const fields: (Float32Array | null)[] = new Array(expectedLayers).fill(null);
  const flagArr: (Uint8Array | null)[] = new Array(expectedLayers).fill(null);
  let currentLayer = 0;
  let follow = true;
  let summary: RunSummary | null = null;

  function currentPlacedMesh() {
    const base = store.state.partId === 'custom' ? store.state.customMesh! : getBuiltinMesh(store.state.partId);
    return applyPlacement(base, store.state.placement);
  }
  function computeExpectedLayers(): number {
    const b = computeBounds(meshPlaced);
    return layerCountFor(b, store.state.params.layerThickness);
  }

  const layerSlider = h('input', { type: 'range', min: '0', max: String(Math.max(0, expectedLayers - 1)), value: '0' }) as HTMLInputElement;
  const layerLabel = h('span', { class: 'mono', style: 'font-size:12.5px;color:var(--accent);min-width:150px;text-align:right' }, '第 1 层');
  layerSlider.addEventListener('input', () => {
    follow = false; currentLayer = parseInt(layerSlider.value, 10); pushHeat(); restartPlayback(); updateLayerStats();
  });

  // ---------- 右侧统计 ----------
  const curMaxT = stat('本层最高温', '—', '°C', 'accent');
  const curGrad = stat('本层最大梯度', '—', '°C/mm', 'warn');
  const curOver = stat('过热格', '0', '红色', 'err');
  const curLof = stat('未熔合格', '0', '深红', 'err');
  const pool = computeMeltPool(p, material);
  const ved = volumetricEnergyDensity(p, material);
  const poolStat = h('div', { class: 'kv-list' },
    h('dt', {}, '熔池长度 L'), h('dd', {}, `${pool.length.toFixed(2)} mm`),
    h('dt', {}, '熔池宽度 W'), h('dd', {}, `${pool.width.toFixed(2)} mm`),
    h('dt', {}, '熔深 D（估）'), h('dd', {}, `${pool.depth.toFixed(2)} mm`),
    h('dt', {}, '熔池峰温（估）'), h('dd', {}, `${pool.peakT.toFixed(0)} °C`),
    h('dt', {}, '体能量密度'), h('dd', {}, `${ved.toFixed(1)} J/mm³`),
    h('dt', {}, '仿真网格'), h('dd', { id: 'grid-dd' }, `${N}×${N}`));
  const trendCanvas = h('canvas', { style: 'width:100%;height:180px' }) as HTMLCanvasElement;
  const trendGradCanvas = h('canvas', { style: 'width:100%;height:120px;margin-top:8px' }) as HTMLCanvasElement;
  const runTime = stat('推演墙钟', '0.0 s', '', 'ok');
  const hashBadge = h('div', {});
  const benchBadge = h('div', {});
  const verifyBox = h('div', {});
  const logBox = h('div', { class: 'log-box' });
  function log(msg: string, kind: '' | 'log-ok' | 'log-err' | 'log-warn' = ''): void {
    const line = h('div', { class: kind }, `[${new Date().toLocaleTimeString()}] ${msg}`);
    logBox.appendChild(line);
    logBox.scrollTop = logBox.scrollHeight;
  }

  function updateTrend(): void {
    if (statsList.length < 2) return;
    drawLineChart(trendCanvas, [{ name: 'maxT', color: '#f87171', values: statsList.map((s) => s.maxT) }], { unit: '°C' });
    drawLineChart(trendGradCanvas, [{ name: 'grad', color: '#fbbf24', values: statsList.map((s) => s.maxGrad) }], { unit: '°C/mm' });
  }

  function pushHeat(): void {
    if (!heatView) return;
    const Gn = store.state.grid;
    const T = fields[currentLayer];
    if (!T || T.length !== Gn * Gn) {
      // 尚无该层数据（或网格精度已切换）：用预热场占位
      const placeholder = new Float32Array(Gn * Gn).fill(resolvePreheat(p, material));
      heatView.setData(placeholder, Gn, undefined, { tMin: 20, tMax: material.overheatTemp * 1.15, tMelt: material.meltTemp, showDefects: heatShowDefects });
      return;
    }
    heatView.setData(T, Gn, flagArr[currentLayer] ?? undefined, {
      tMin: Math.min(20, resolvePreheat(p, material)), tMax: material.overheatTemp * 1.15,
      tMelt: material.meltTemp, showDefects: heatShowDefects,
    });
  }

  function updateLayerStats(): void {
    const st = statsList[currentLayer];
    const setVal = (el: HTMLElement, v: string) => { (el.querySelector('.stat-value') as HTMLElement).textContent = v; };
    if (!st) {
      setVal(curMaxT, '—'); setVal(curGrad, '—');
      setVal(curOver, '0'); setVal(curLof, '0');
      return;
    }
    setVal(curMaxT, st.maxT.toFixed(0));
    setVal(curGrad, st.maxGrad.toFixed(0));
    setVal(curOver, String(st.overCells));
    setVal(curLof, String(st.lofCells));
    layerLabel.textContent = `第 ${currentLayer + 1} / ${Math.max(expectedLayers, statsList.length)} 层`;
  }

  // ---------- 熔池播放 ----------
  let playPath: ReturnType<typeof buildLayerScan> | null = null;
  let playCache = new Map<number, ReturnType<typeof buildLayerScan>>();
  let playSeg = 0;
  let playT = 0;
  let playSpeed = 1;
  let playing = false;
  let playRaf = 0;
  let lastFrame = 0;
  let pathRedrawAcc = 0;

  function getPlayPath(layerIdx: number) {
    let pp = playCache.get(layerIdx);
    if (!pp) {
      pp = buildLayerScan(meshPlaced, layerIdx, store.state.params, store.state.plateSize);
      if (playCache.size > 12) playCache.delete(playCache.keys().next().value as number);
      playCache.set(layerIdx, pp);
    }
    return pp;
  }
  function restartPlayback(): void {
    playPath = getPlayPath(currentLayer);
    playSeg = 0; playT = 0;
  }
  function startPlayback(): void {
    restartPlayback();
    playing = true;
    lastFrame = performance.now();
    cancelAnimationFrame(playRaf);
    playRaf = requestAnimationFrame(playTick);
  }
  function stopPlayback(): void { playing = false; cancelAnimationFrame(playRaf); }
  function playTick(now: number): void {
    if (!mounted || !playing || !playPath) return;
    const dt = Math.min(0.05, (now - lastFrame) / 1000);
    lastFrame = now;
    const segs = playPath.segments;
    if (segs.length === 0) { playRaf = requestAnimationFrame(playTick); return; }
    // 约 12s 播完一层（×速度）
    const segAdvance = (segs.length / 12) * playSpeed * dt;
    playT += segAdvance;
    while (playT >= 1 && playSeg < segs.length - 1) { playT -= 1; playSeg++; }
    if (playSeg >= segs.length - 1) { playSeg = segs.length - 1; playT = 1; }
    const seg = segs[playSeg];
    const x = seg.x1 + (seg.x2 - seg.x1) * playT;
    const y = seg.y1 + (seg.y2 - seg.y1) * playT;
    const angle = Math.atan2(seg.y2 - seg.y1, seg.x2 - seg.x1);
    poolView?.render({ laserX: x, laserY: y, angle, params: store.state.params, material, time: now / 1000 });
    pathRedrawAcc += dt;
    if (pathRedrawAcc > 0.05) {
      pathRedrawAcc = 0;
      drawScanPath(pathMini, playPath, { plateSize: store.state.plateSize, laser: { x, y, angle } });
    }
    playRaf = requestAnimationFrame(playTick);
  }

  // ---------- 运行控制 ----------
  let runHandle: { promise: Promise<RunSummary>; cancel: () => void } | null = null;
  let runStart = 0;
  let timerInt: ReturnType<typeof setInterval> | null = null;
  const runBtn = button('▶ 开始逐层推演', () => void startRun(), 'primary');
  const stopBtn = button('⏹ 停止', () => { runHandle?.cancel(); log('已请求停止（当前层完成后退出）', 'log-warn'); }, 'danger', true);
  const verifyBtn = button('🔁 同参数一致性校验', () => void runVerify(), 'ghost');
  const benchBtn = button('⏱ 1000 层性能基准', () => void runBench(), 'accent');
  const cardBtn = button('📄 导出工艺卡', () => {
    if (!session.lastRun) { toast('请先执行一次热仿真', 'err'); return; }
    exportProcessCardHtml({
      state: store.state, partName: part?.name ?? store.state.customName ?? '自定义零件',
      partDims: (() => { const b = computeBounds(meshPlaced); return `${b.size.x.toFixed(1)}×${b.size.y.toFixed(1)}×${b.size.z.toFixed(1)} mm`; })(),
      triCount: (store.state.partId === 'custom' ? store.state.customMesh!.indices.length : getBuiltinMesh(store.state.partId).indices.length) / 3,
      run: session.lastRun, compare: session.lastCompare, determinism: session.determinism,
    });
    toast('工艺卡 HTML 已导出', 'ok');
  }, 'ghost');

  const progressWrap = h('div', {},
    h('div', { style: 'display:flex;justify-content:space-between;font-size:12px;color:var(--fg-dim);margin-bottom:6px' },
      h('span', { id: 'run-stage' }, '就绪'), h('span', { class: 'mono', id: 'run-pct' }, '0%')),
    h('div', { class: 'progress' }, h('div', { class: 'progress-bar', id: 'run-bar' })));

  function buildConfig(): SimJobConfig {
    return {
      jobId: `run_${Date.now()}`,
      partName: part?.name ?? store.state.customName ?? '自定义零件',
      partSource: store.state.partId === 'custom'
        ? { kind: 'custom', mesh: store.state.customMesh! }
        : { kind: 'builtin', id: store.state.partId },
      placement: store.state.placement,
      params: store.state.params,
      support: store.state.support,
      grid: store.state.grid,
      plateSize: store.state.plateSize,
      emitFields: true,
    };
  }

  async function startRun(): Promise<void> {
    if (runHandle) return;
    // 重置
    statsList = []; fields.length = 0; flagArr.length = 0;
    fields.push(...new Array(expectedLayers).fill(null)); flagArr.push(...new Array(expectedLayers).fill(null));
    currentLayer = 0; follow = true; summary = null; session.lastRun = null;
    clear(logBox);
    clear(hashBadge);
    log(`开始推演：${part?.name ?? '自定义件'} / ${store.state.params.materialId} / ${store.state.params.strategy} / P${store.state.params.power} v${store.state.params.speed} h${store.state.params.hatchSpacing} t${store.state.params.layerThickness} / N=${store.state.grid}`);
    runBtn.disabled = true; stopBtn.disabled = false;
    runStart = performance.now();
    timerInt = setInterval(() => {
      if (!mounted) return;
      (runTime.querySelector('.stat-value') as HTMLElement).textContent = `${((performance.now() - runStart) / 1000).toFixed(1)} s`;
    }, 200);
    const cfg = buildConfig();
    runHandle = simClient.run(cfg, store.state.partId === 'custom' ? store.state.customMesh : undefined, onLayer);
    try {
      const sum = await runHandle.promise;
      summary = sum; session.lastRun = sum;
      if (!mounted) return;
      log(`推演完成：${sum.layers} 层，引擎耗时 ${(sum.totalComputeMs / 1000).toFixed(2)}s，哈希 ${sum.hash}`, 'log-ok');
      log(`最高温 ${sum.maxTAll}°C · 最大梯度 ${sum.maxGradAll}°C/mm · 风险 ${sum.riskScore}`, sum.riskScore >= 70 ? 'log-err' : 'log-ok');
      hashBadge.appendChild(badge(`结果哈希 ${sum.hash}`, 'info'));
      layerSlider.max = String(Math.max(0, sum.layers - 1));
      if (follow) { currentLayer = sum.layers - 1; layerSlider.value = String(currentLayer); }
      updateTrend(); updateLayerStats(); pushHeat();
      toast(`推演完成（${sum.layers} 层，${(sum.totalComputeMs / 1000).toFixed(1)}s，哈希 ${sum.hash}）`, 'ok', 5000);
    } catch (e) {
      log(`推演失败：${(e as Error).message}`, 'log-err');
      toast(`推演失败：${(e as Error).message}`, 'err', 5000);
    } finally {
      runHandle = null;
      runBtn.disabled = false; stopBtn.disabled = true;
      if (timerInt) clearInterval(timerInt);
      (document.getElementById('run-stage') as HTMLElement)!.textContent = '完成';
      (document.getElementById('run-pct') as HTMLElement)!.textContent = '100%';
      (document.getElementById('run-bar') as HTMLElement)!.style.width = '100%';
    }
  }

  function onLayer(m: LayerMsg): void {
    statsList[m.index] = m.stats;
    if (m.T) fields[m.index] = m.T;
    if (m.flags) flagArr[m.index] = m.flags;
    const done = m.index + 1;
    const pct = Math.min(100, (done / Math.max(1, expectedLayers)) * 100);
    const bar = document.getElementById('run-bar');
    if (bar) bar.style.width = `${pct}%`;
    const pctEl = document.getElementById('run-pct');
    if (pctEl) pctEl.textContent = `${pct.toFixed(0)}%`;
    const stage = document.getElementById('run-stage');
    if (stage) stage.textContent = `第 ${done} 层 · 峰值 ${m.stats.maxT}°C`;
    if (follow && mounted) {
      currentLayer = m.index;
      layerSlider.value = String(currentLayer);
      if (currentView === 'heat' || currentView === 'defect') pushHeat();
      updateLayerStats();
      if (done % 50 === 0) { updateTrend(); log(`已完成 ${done}/${expectedLayers} 层，当前 maxT=${m.stats.maxT}°C`); }
    }
  }

  async function runVerify(): Promise<void> {
    verifyBtn.disabled = true;
    log('一致性校验：同参数连续推演两次并比对哈希…', 'log-warn');
    try {
      const cfg = buildConfig();
      const r = await simClient.verify(cfg, store.state.partId === 'custom' ? store.state.customMesh : undefined);
      session.determinism = r;
      clear(verifyBox);
      verifyBox.appendChild(h('div', { class: 'scheme-chip' },
        h('span', { class: `badge ${r.equal ? 'badge-ok' : 'badge-err'}` }, r.equal ? '✓ 结果一致' : '✗ 不一致'),
        h('span', { class: 'mono', style: 'font-size:11.5px' }, `${r.hashA} == ${r.hashB} · ${r.layers}层 · ${formatTime(r.msA)} / ${formatTime(r.msB)}`)));
      log(`一致性校验 ${r.equal ? 'PASS' : 'FAIL'}：${r.hashA} vs ${r.hashB}（${formatTime(r.msA)} / ${formatTime(r.msB)}）`, r.equal ? 'log-ok' : 'log-err');
      toast(r.equal ? '同参数结果完全一致（哈希相同）' : '一致性校验失败', r.equal ? 'ok' : 'err', 5000);
    } catch (e) {
      toast(`校验失败：${(e as Error).message}`, 'err');
    } finally { verifyBtn.disabled = false; }
  }

  async function runBench(): Promise<void> {
    benchBtn.disabled = true;
    clear(benchBadge);
    benchBadge.appendChild(h('div', { class: 'scheme-chip' }, h('span', { class: 'spin' }), h('span', {}, '1000 层基准推演中…')));
    log('性能基准：燃烧室环 1000 层 / 条带 / N=96…', 'log-warn');
    const t0 = performance.now();
    try {
      const r = await simClient.benchmark();
      session.benchmark = r;
      const pass = r.wallMs < 180000;
      clear(benchBadge);
      benchBadge.appendChild(h('div', { class: 'scheme-chip' },
        badge(pass ? '✓ < 3 分钟' : '✗ 超预算', pass ? 'ok' : 'err'),
        h('span', { class: 'mono', style: 'font-size:12px' }, `1000 层墙钟 ${(r.wallMs / 1000).toFixed(2)}s（引擎 ${(r.engineMs / 1000).toFixed(2)}s）哈希 ${r.hash}`)));
      log(`基准完成：1000 层 ${(r.wallMs / 1000).toFixed(2)}s（预算 180s）${pass ? 'PASS' : 'FAIL'}`, pass ? 'log-ok' : 'log-err');
      toast(`1000 层推演 ${(r.wallMs / 1000).toFixed(1)}s，${pass ? '满足三分钟要求' : '超出预算'}`, pass ? 'ok' : 'err', 5000);
    } catch (e) {
      clear(benchBadge);
      benchBadge.appendChild(badge('基准失败', 'err'));
      log(`基准失败：${(e as Error).message}`, 'log-err');
    } finally { benchBtn.disabled = false; void t0; }
  }

  // ---------- 组装布局 ----------
  const leftPanel = card('推演控制',
    h('div', { class: 'kv-list', style: 'margin-bottom:12px' },
      h('dt', {}, '零件'), h('dd', {}, part?.name ?? store.state.customName ?? '自定义'),
      h('dt', {}, '策略'), h('dd', {}, { stripe: '条带', chess: '棋盘', contour: '轮廓' }[p.strategy]),
      h('dt', {}, '工艺'), h('dd', {}, `${p.power}W / ${p.speed}mm/s / t${p.layerThickness}`),
      h('dt', {}, '材料'), h('dd', {}, material.name)),
    h('div', { class: 'field' }, h('span', { class: 'field-label' }, '热网格精度'),
      h('div', { class: 'seg' },
        ...([64, 96, 128] as const).map((g) => h('button', { class: store.state.grid === g ? 'active' : '', onclick: () => {
          store.update({ grid: g });
          const dd = document.getElementById('grid-dd'); if (dd) dd.textContent = `${g}×${g}`;
          toast(`网格切换为 ${g}×${g}（新推演生效）`, 'info');
        } }, `${g}`)))),
    h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap' }, runBtn, stopBtn),
    h('div', { style: 'height:10px' }), progressWrap,
    h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;margin-top:12px' }, verifyBtn, benchBtn, cardBtn),
    h('div', { style: 'height:12px' }), hashBadge, benchBadge, verifyBox);

  const centerPanel = card('逐层温度场与熔池实时视图',
    viewTabs, viewStage,
    h('div', { class: 'layer-scrub', style: 'margin-top:14px' },
      h('button', { class: 'btn btn-ghost btn-sm', onclick: () => { follow = false; currentLayer = Math.max(0, currentLayer - 1); layerSlider.value = String(currentLayer); pushHeat(); restartPlayback(); updateLayerStats(); } }, '◀ 层'),
      layerSlider, layerLabel,
      h('button', { class: 'btn btn-ghost btn-sm', onclick: () => { follow = false; currentLayer = Math.min(statsList.length - 1 || expectedLayers - 1, currentLayer + 1); layerSlider.value = String(currentLayer); pushHeat(); restartPlayback(); updateLayerStats(); } }, '层 ▶')),
    h('div', { style: 'display:flex;gap:8px;align-items:center;margin-top:10px;flex-wrap:wrap' },
      h('span', { class: 'muted', style: 'font-size:12px' }, '播放速度'),
      ...[0.5, 1, 2, 4].map((sp) => h('button', { class: `btn btn-sm ${playSpeed === sp ? 'btn-primary' : 'btn-ghost'}`, onclick: () => { playSpeed = sp; } }, `${sp}×`)),
      button('▶ 播放熔池', () => { if (currentView !== 'pool') switchView('pool'); else startPlayback(); }, 'ghost'),
      button('⏸ 暂停', () => stopPlayback(), 'ghost')));

  const rightPanel = card('实时数据与趋势',
    h('div', { class: 'stat-grid' }, curMaxT, curGrad, curOver, curLof, runTime),
    h('div', { class: 'section-title' }, '熔池与能量'), poolStat,
    h('div', { class: 'section-title' }, '逐层峰值温度'), trendCanvas,
    h('div', { class: 'section-title' }, '逐层最大梯度'), trendGradCanvas,
    h('div', { class: 'section-title' }, '运行日志'), logBox);

  root.appendChild(h('div', { class: 'page-head' },
    h('div', {}, h('h1', {}, '热仿真 · 逐层温度场与熔池'),
      h('p', {}, '确定性降阶热传导（显式有限差分 + 高斯热源 + 层间累积）与自写熔池模型；Worker 后台推演，1000 层约 5–15 秒。同参数结果哈希一致。')),
    h('div', { class: 'page-actions' }, button('← 扫描策略', () => navigate('#/strategy'), 'ghost'), button('缺陷预警页 →', () => navigate('#/defects'), 'primary'))));
  root.appendChild(h('div', { class: 'layout-sim' }, leftPanel, centerPanel, rightPanel));

  // 初始绘制占位趋势空图
  requestAnimationFrame(() => { pushHeat(); drawScanPath(pathMini, null); });
  log('仿真页就绪。选择参数后点击「开始逐层推演」。');
  if (session.lastRun) {
    summary = session.lastRun;
    statsList = summary.stats;
    layerSlider.max = String(summary.layers - 1);
    updateTrend(); updateLayerStats();
    log(`已载入上次推演结果：${summary.layers} 层，哈希 ${summary.hash}`, 'log-ok');
    if (session.focusLayer != null) {
      currentLayer = Math.max(0, Math.min(summary.layers - 1, session.focusLayer - 1));
      layerSlider.value = String(currentLayer);
      follow = false;
      updateLayerStats();
      // 历史场未保留时用占位，用户可在该层重新推演查看
    }
    session.focusLayer = null;
  }

  return () => {
    mounted = false;
    stopPlayback();
    cancelAnimationFrame(playRaf);
    if (timerInt) clearInterval(timerInt);
    runHandle?.cancel();
    heatView?.destroy();
    poolView?.destroy();
  };
}
