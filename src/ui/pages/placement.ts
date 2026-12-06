import { h, card, button, badge, toast, sliderField, selectField, textField, clear } from '../dom';
import { store } from '../store';
import { navigate } from '../nav';
import { getBuiltinMesh, getTestPart } from '../../core/parts';
import { applyPlacement, computeBounds } from '../../core/geometry';
import { buildSupportPlan, layerCountFor, type SupportPlan } from '../../core/scan';
import { MeshViewer, type SupportVisual } from '../../render/canvas3d';
import { drawHBars } from '../../render/charts';
import { simClient } from '../../sim/client';
import { session } from '../session';
import { exportProcessCardHtml } from '../../core/card';
import type { SchemeEntry, SupportConfig, SupportType } from '../../core/types';

export function mountPlacement(root: HTMLElement): () => void {
  const s = store.state;
  const part = getTestPart(s.partId);
  const baseMesh = s.partId === 'custom' ? s.customMesh! : getBuiltinMesh(s.partId);

  // ---- 3D 预览 ----
  const previewCanvas = h('canvas', { style: 'width:100%;height:520px;display:block;touch-action:none' }) as HTMLCanvasElement;
  const viewer = new MeshViewer(previewCanvas, currentTransformed(), { autoRotate: false, color: part ? '#9fb4c7' : '#7dd3fc', plateSize: s.plateSize });

  const supportHint = h('div', { class: 'muted', style: 'font-size:12px;margin-top:8px' }, '支撑分析：关闭');
  let supportPlan: SupportPlan | null = null;
  let supportTimer: ReturnType<typeof setTimeout> | null = null;

  function currentTransformed() {
    return applyPlacement(baseMesh, store.state.placement);
  }
  function refreshMesh(): void {
    viewer.updateMesh(currentTransformed());
  }
  function scheduleSupport(): void {
    if (supportTimer) clearTimeout(supportTimer);
    if (store.state.support.type === 'none') {
      supportPlan = null; viewer.updateSupports([]);
      supportHint.textContent = '支撑分析：无支撑';
      return;
    }
    supportHint.textContent = '支撑悬垂分析中…';
    supportTimer = setTimeout(() => {
      const t0 = performance.now();
      const tm = currentTransformed();
      const b = computeBounds(tm);
      const lc = layerCountFor(b, store.state.params.layerThickness);
      supportPlan = buildSupportPlan(tm, lc, store.state.params.layerThickness, store.state.grid, store.state.plateSize, store.state.support);
      const vis: SupportVisual[] = supportPlan.anchors.map((a) => ({ x: a.x, y: a.y, topZ: a.topZ }));
      viewer.updateSupports(vis);
      supportHint.textContent = `支撑规划：${supportPlan.anchors.length} 个锚点（${store.state.support.type}，间距 ${store.state.support.spacing}mm），分析 ${(performance.now() - t0).toFixed(0)}ms`;
    }, 350);
  }
  scheduleSupport();

  // ---- 摆放控件 ----
  const rotX = sliderField({ label: '绕 X 轴倾斜', value: s.placement.rotX, min: -180, max: 180, step: 1, unit: '°', onChange: (v) => { store.setPlacement({ rotX: v }); refreshMesh(); scheduleSupport(); } });
  const rotY = sliderField({ label: '绕 Y 轴倾斜', value: s.placement.rotY, min: -180, max: 180, step: 1, unit: '°', onChange: (v) => { store.setPlacement({ rotY: v }); refreshMesh(); scheduleSupport(); } });
  const rotZ = sliderField({ label: '绕 Z 轴转向', value: s.placement.rotZ, min: 0, max: 360, step: 1, unit: '°', onChange: (v) => { store.setPlacement({ rotZ: v }); refreshMesh(); } });
  const tx = sliderField({ label: '工作台 X 平移', value: s.placement.tx, min: -40, max: 40, step: 0.5, unit: ' mm', onChange: (v) => { store.setPlacement({ tx: v }); refreshMesh(); } });
  const ty = sliderField({ label: '工作台 Y 平移', value: s.placement.ty, min: -40, max: 40, step: 0.5, unit: ' mm', onChange: (v) => { store.setPlacement({ ty: v }); refreshMesh(); } });

  const supportSeg = h('div', { class: 'seg' },
    ...(['none', 'pillar', 'grid', 'block'] as SupportType[]).map((t) => {
      const labels: Record<SupportType, string> = { none: '无', pillar: '柱状', grid: '网格', block: '块状' };
      const b = h('button', { class: store.state.support.type === t ? 'active' : '', onclick: () => {
        store.setSupport({ type: t });
        supportSeg.querySelectorAll('button').forEach((x) => x.classList.remove('active'));
        (b as HTMLButtonElement).classList.add('active');
        spacingField.style.opacity = t === 'none' ? '0.4' : '1';
        scheduleSupport();
      } }, labels[t]) as HTMLButtonElement;
      return b;
    }));
  const spacingField = sliderField({ label: '支撑间距（密度）', value: s.support.spacing, min: 2, max: 8, step: 0.5, unit: ' mm', onChange: (v) => { store.setSupport({ spacing: v }); scheduleSupport(); } });
  const widthField = sliderField({ label: '支撑柱/壁宽度', value: s.support.width, min: 0.4, max: 2, step: 0.1, unit: ' mm', format: (v) => v.toFixed(1), onChange: (v) => store.setSupport({ width: v }) });
  spacingField.style.opacity = store.state.support.type === 'none' ? '0.4' : '1';

  // ---- 方案列表 ----
  const schemeList = h('div', {});
  const selected = new Set<string>(store.state.schemes.map((x) => x.id));
  function renderSchemes(): void {
    clear(schemeList);
    for (const sc of store.state.schemes) {
      const chip = h('div', { class: 'scheme-chip' },
        h('input', { type: 'checkbox', checked: selected.has(sc.id), on: { change: (e) => {
          const on = (e.target as HTMLInputElement).checked;
          if (on) selected.add(sc.id); else selected.delete(sc.id);
        } } }),
        h('div', { class: 'sc-name' }, sc.name, h('div', { class: 'sc-meta' }, `${sc.placement.rotX}°/${sc.placement.rotY}°/${sc.placement.rotZ}° · ${supportLabel(sc.support.type)}`)),
        button('载入', () => { store.applyScheme(sc); syncForm(); refreshMesh(); scheduleSupport(); toast(`已载入方案「${sc.name}」`, 'info'); }, 'ghost', false),
        button('✕', () => { store.deleteScheme(sc.id); selected.delete(sc.id); renderSchemes(); }, 'danger', false));
      schemeList.appendChild(chip);
    }
  }
  renderSchemes();

  const nameInput = textField({ label: '新方案名称', value: '', placeholder: '例如：侧立+网格支撑', onChange: () => undefined });
  const saveSchemeBtn = button('💾 保存当前摆放为方案', () => {
    const name = (nameInput.querySelector('input') as HTMLInputElement).value.trim() || `方案 ${store.state.schemes.length + 1}`;
    const sc: SchemeEntry = { id: `scheme_${Date.now().toString(36)}`, name, placement: { ...store.state.placement, name }, support: { ...store.state.support } };
    store.upsertScheme(sc);
    selected.add(sc.id);
    renderSchemes();
    toast(`方案「${name}」已保存`, 'ok');
  }, 'primary');

  // ---- 对比结果 ----
  const compareResult = h('div', {});
  const compareProgress = h('div', { class: 'progress', style: 'display:none;margin:10px 0' }, h('div', { class: 'progress-bar' }));
  const compareStatus = h('div', { class: 'muted', style: 'font-size:12.5px' }, '勾选 2 个以上方案后运行对比（同参数、同网格，确定性推演）。');

  const runCompareBtn = button('📊 运行方案对比', async () => {
    const jobs = store.state.schemes.filter((x) => selected.has(x.id));
    if (jobs.length < 2) { toast('请至少勾选 2 个方案', 'err'); return; }
    runCompareBtn.disabled = true;
    compareProgress.style.display = 'block';
    (compareProgress.querySelector('.progress-bar') as HTMLElement).style.width = '0%';
    compareStatus.textContent = `正在对比 ${jobs.length} 个方案…`;
    clear(compareResult);
    try {
      const metrics = await simClient.compare(
        {
          partName: part?.name ?? store.state.customName ?? '自定义零件',
          partSource: store.state.partId === 'custom'
            ? { kind: 'custom', mesh: store.state.customMesh! }
            : { kind: 'builtin', id: store.state.partId },
          params: store.state.params, grid: store.state.grid, plateSize: store.state.plateSize, emitFields: false,
        },
        jobs,
        store.state.partId === 'custom' ? store.state.customMesh : undefined,
        (done, total, m) => {
          (compareProgress.querySelector('.progress-bar') as HTMLElement).style.width = `${(done / total) * 100}%`;
          compareStatus.textContent = `已完成 ${done}/${total}：${m.schemeName}（最高温 ${m.maxT}°C，梯度 ${m.maxGrad}）`;
        });
      session.lastCompare = metrics;
      renderCompare(metrics);
      toast('方案对比完成', 'ok');
    } catch (e) {
      toast(`对比失败：${(e as Error).message}`, 'err', 5000);
    } finally {
      runCompareBtn.disabled = false;
      compareProgress.style.display = 'none';
    }
  }, 'accent');

  function renderCompare(metrics: import('../../core/types').SchemeMetric[]): void {
    clear(compareResult);
    const best = metrics.reduce((a, b) => (b.riskScore < a.riskScore ? b : a), metrics[0]);
    const wrap = h('div', {});
    // 表格
    const rows = metrics.map((m) => h('tr', {},
      h('td', {}, m.schemeName, m.schemeId === best.schemeId ? badge('推荐', 'ok') : null),
      h('td', { class: 'mono' }, String(m.layers)),
      h('td', { class: 'mono' }, `${m.maxT}`),
      h('td', { class: 'mono' }, `${m.maxGrad}`),
      h('td', { class: 'mono' }, String(m.overLayers)),
      h('td', { class: 'mono' }, String(m.lofCellsTotal)),
      h('td', {}, badge(String(m.riskScore), m.riskScore >= 70 ? 'err' : m.riskScore >= 45 ? 'warn' : 'ok')),
      h('td', { class: 'mono faint' }, m.hash)));
    const table = h('div', { class: 'table-wrap' }, h('table', { class: 'data' },
      h('thead', {}, h('tr', {}, ...['方案', '层数', '最高温°C', '最大梯度', '过热层', '未熔合格层', '风险', '哈希'].map((t) => h('th', {}, t)))),
      h('tbody', {}, ...rows)));
    wrap.appendChild(table);
    // 图表
    const chartCards = h('div', { class: 'grid grid-3', style: 'margin-top:14px' });
    const mkChart = (title: string, key: 'maxT' | 'maxGrad' | 'riskScore', color: string, unit: string) => {
      const c = h('canvas', { style: 'width:100%;height:auto' }) as HTMLCanvasElement;
      requestAnimationFrame(() => drawHBars(c, metrics.map((m) => ({ label: m.schemeName, value: m[key], display: `${m[key]}${unit}`, color, highlight: m.schemeId === best.schemeId }))));
      return card(title, c);
    };
    chartCards.append(mkChart('最高温对比 (°C)', 'maxT', '#f87171', ''), mkChart('最大梯度对比 (°C/mm)', 'maxGrad', '#fbbf24', ''), mkChart('翘曲/缺陷风险', 'riskScore', '#34d399', ''));
    wrap.appendChild(chartCards);
    wrap.appendChild(h('div', { style: 'display:flex;gap:10px;margin-top:14px;flex-wrap:wrap' },
      button('🔥 用推荐方案进入热仿真', () => {
        const sc = store.state.schemes.find((x) => x.id === best.schemeId);
        if (sc) { store.applyScheme(sc); syncForm(); }
        navigate('#/sim');
      }, 'primary'),
      button('📄 导出对比工艺卡', () => {
        exportProcessCardHtml({ state: store.state, partName: part?.name ?? store.state.customName ?? '自定义零件', partDims: '', run: session.lastRun, compare: metrics, determinism: session.determinism });
        toast('工艺卡 HTML 已导出', 'ok');
      }, 'ghost')));
    compareResult.appendChild(wrap);
  }

  function syncForm(): void {
    // 同步滑块控件显示
    const inputs = root.querySelectorAll<HTMLInputElement>('input[type="range"]');
    const vals = [store.state.placement.rotX, store.state.placement.rotY, store.state.placement.rotZ, store.state.placement.tx, store.state.placement.ty, store.state.support.spacing, store.state.support.width];
    inputs.forEach((inp, i) => { if (vals[i] !== undefined) { inp.value = String(vals[i]); const val = inp.closest('.field')?.querySelector('.slider-val'); if (val) val.textContent = `${vals[i]}${i === 5 || i === 6 ? (i === 6 ? '' : ' mm') : i < 3 ? '°' : ' mm'}`; } });
    supportSeg.querySelectorAll('button').forEach((b, i) => b.classList.toggle('active', ['none', 'pillar', 'grid', 'block'][i] === store.state.support.type));
  }

  // ---- 组装 ----
  const previewCard = card('摆放 3D 预览（当前方案 · 可拖动旋转）', previewCanvas, supportHint);
  const ctrlCard = card('摆放角度与位置', rotX, rotY, rotZ, tx, ty);
  const supportCard = card('支撑设置（悬垂自动识别）', supportSeg, h('div', { style: 'height:10px' }), spacingField, widthField);
  const schemeCard = card('摆放方案管理', schemeList, h('div', { style: 'height:6px' }), nameInput, h('div', { style: 'height:10px' }), saveSchemeBtn);
  const compareCard = card('多方案对比（最高温 / 梯度 / 风险）', compareStatus, compareProgress, compareResult, h('div', { style: 'height:12px' }), runCompareBtn);

  root.appendChild(h('div', { class: 'page-head' },
    h('div', {}, h('h1', {}, '零件摆放 · 方向与支撑'),
      h('p', {}, '同一个件换个摆放方向，层截面、扫描道长度、热累积与梯度完全不同——这正是翘曲开裂的来源。调整角度与支撑，保存方案并运行对比。')),
    h('div', { class: 'page-actions' }, button('← 返回零件库', () => navigate('#/parts'), 'ghost'), button('下一步：扫描策略 →', () => navigate('#/strategy'), 'primary'))));

  root.appendChild(h('div', { class: 'layout-2col' },
    h('div', { style: 'display:flex;flex-direction:column;gap:16px;min-width:0' }, previewCard, compareCard),
    h('div', { style: 'display:flex;flex-direction:column;gap:16px;min-width:0' }, ctrlCard, supportCard, schemeCard)));

  return () => { viewer.destroy(); if (supportTimer) clearTimeout(supportTimer); };
}

function supportLabel(t: SupportType): string {
  return { none: '无支撑', pillar: '柱状', grid: '网格', block: '块状' }[t];
}
