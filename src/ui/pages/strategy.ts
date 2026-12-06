import { h, card, button, badge, toast, sliderField, selectField, textField, clear } from '../dom';
import { store } from '../store';
import { navigate } from '../nav';
import { getBuiltinMesh, getTestPart } from '../../core/parts';
import { applyPlacement, computeBounds } from '../../core/geometry';
import { buildLayerScan, layerCountFor } from '../../core/scan';
import { MATERIALS, getMaterial, volumetricEnergyDensity } from '../../core/materials';
import { drawScanPath, KIND_COLORS, KIND_NAMES } from '../../render/path-canvas';
import { saveRecipe } from '../../core/db';
import type { ProcessParams, StrategyKind } from '../../core/types';

export function mountStrategy(root: HTMLElement): () => void {
  const p0 = store.state.params;
  const part = getTestPart(store.state.partId);

  // ---------- 参数控件（写入 store） ----------
  const materialSel = selectField({
    label: '材料（热物性）', value: p0.materialId,
    options: MATERIALS.map((m) => ({ value: m.id, label: `${m.name} · Tm ${m.meltTemp}°C` })),
    onChange: (v) => { store.setParams({ materialId: v }); updateVed(); schedulePreview(); },
  });

  const strategySeg = h('div', { class: 'seg' },
    ...([['stripe', '条带'], ['chess', '棋盘'], ['contour', '轮廓']] as [StrategyKind, string][]).map(([id, label]) => {
      const b = h('button', { class: p0.strategy === id ? 'active' : '', onclick: () => {
        store.setParams({ strategy: id });
        strategySeg.querySelectorAll('button').forEach((x) => x.classList.remove('active'));
        (b as HTMLButtonElement).classList.add('active');
        stripeCtrl.style.display = id === 'stripe' ? '' : 'none';
        chessCtrl.style.display = id === 'chess' ? '' : 'none';
        contourCtrl.style.display = id === 'contour' ? '' : '';
        infillContourRow.style.display = id === 'contour' ? 'none' : '';
        schedulePreview();
      } }, label) as HTMLButtonElement;
      return b;
    }));

  const power = sliderField({ label: '激光功率 P', value: p0.power, min: 60, max: 400, step: 5, unit: ' W', onChange: (v) => { store.setParams({ power: v }); updateVed(); schedulePreview(); } });
  const speed = sliderField({ label: '扫描速度 v', value: p0.speed, min: 200, max: 2000, step: 10, unit: ' mm/s', onChange: (v) => { store.setParams({ speed: v }); updateVed(); schedulePreview(); } });
  const lt = sliderField({ label: '层厚 t', value: p0.layerThickness, min: 0.02, max: 0.1, step: 0.005, unit: ' mm', format: (v) => v.toFixed(3), onChange: (v) => { store.setParams({ layerThickness: v }); syncLayerRange(); updateVed(); schedulePreview(); } });
  const hatch = sliderField({ label: '扫描间距 h', value: p0.hatchSpacing, min: 0.05, max: 0.3, step: 0.01, unit: ' mm', format: (v) => v.toFixed(2), onChange: (v) => { store.setParams({ hatchSpacing: v }); updateVed(); schedulePreview(); } });
  const stripeW = sliderField({ label: '条带宽度', value: p0.stripeWidth, min: 2, max: 20, step: 0.5, unit: ' mm', onChange: (v) => { store.setParams({ stripeWidth: v }); schedulePreview(); } });
  const chessS = sliderField({ label: '棋盘岛尺寸', value: p0.chessSize, min: 2, max: 15, step: 0.5, unit: ' mm', onChange: (v) => { store.setParams({ chessSize: v }); schedulePreview(); } });
  const contourP = sliderField({ label: '轮廓道数', value: p0.contourPasses, min: 1, max: 4, step: 1, unit: ' 道', onChange: (v) => { store.setParams({ contourPasses: v }); schedulePreview(); } });
  const contourO = sliderField({ label: '轮廓内偏距离', value: p0.contourOffset, min: 0.02, max: 0.3, step: 0.01, unit: ' mm', format: (v) => v.toFixed(2), onChange: (v) => { store.setParams({ contourOffset: v }); schedulePreview(); } });
  const rotation = sliderField({ label: '层间图案旋转角', value: p0.layerRotation, min: 0, max: 90, step: 1, unit: '°', onChange: (v) => { store.setParams({ layerRotation: v }); schedulePreview(); } });
  const recoat = sliderField({ label: '层间铺粉/等待', value: p0.recoatTime, min: 2, max: 30, step: 1, unit: ' s', onChange: (v) => store.setParams({ recoatTime: v }) });
  const preheat = sliderField({ label: '基板预热（0=材料默认）', value: p0.preheat, min: 0, max: 400, step: 10, unit: ' °C', onChange: (v) => store.setParams({ preheat: v }) });
  const eff = sliderField({ label: '激光吸收率（0=材料默认）', value: p0.efficiency, min: 0, max: 0.8, step: 0.01, format: (v) => v === 0 ? '默认' : v.toFixed(2), onChange: (v) => store.setParams({ efficiency: v }) });

  const contourForInfill = h('input', { type: 'checkbox', checked: p0.contourForInfill, on: { change: (e) => { store.setParams({ contourForInfill: (e.target as HTMLInputElement).checked }); schedulePreview(); } } }) as HTMLInputElement;
  const infillContourRow = h('label', { class: 'check-row' }, contourForInfill, '条带/棋盘扫描前先扫轮廓边界');
  const stripeCtrl = h('div', {}, stripeW);
  const chessCtrl = h('div', {}, chessS);
  const contourCtrl = h('div', {}, contourP, contourO);
  if (p0.strategy !== 'stripe') stripeCtrl.style.display = 'none';
  if (p0.strategy !== 'chess') chessCtrl.style.display = 'none';
  if (p0.strategy !== 'contour') contourCtrl.style.display = 'none';
  if (p0.strategy === 'contour') infillContourRow.style.display = 'none';

  // ---------- VED 读数 ----------
  const vedValue = h('span', { class: 'slider-val', style: 'font-size:16px' });
  const vedBadge = h('div', {});
  function updateVed(): void {
    const p = store.state.params;
    const m = getMaterial(p.materialId);
    const ved = volumetricEnergyDensity(p, m);
    vedValue.textContent = `${ved.toFixed(1)} J/mm³`;
    const ok = ved >= m.vedMin && ved <= m.vedMax;
    const tone = ved < m.vedMin ? 'err' : ved > m.vedMax ? 'warn' : 'ok';
    clear(vedBadge);
    vedBadge.appendChild(badge(ok ? `处于 ${m.id} 推荐窗口 ${m.vedMin}–${m.vedMax}` : ved < m.vedMin ? `低于下限 ${m.vedMin}，易未熔合` : `高于上限 ${m.vedMax}，易过热/匙孔`, tone));
  }
  updateVed();

  // ---------- 路径预览 ----------
  const pathCanvas = h('canvas', { style: 'width:100%;height:100%;display:block' }) as HTMLCanvasElement;
  const layerSlider = h('input', { type: 'range', min: '0', max: '0', step: '1', value: '0' }) as HTMLInputElement;
  const layerLabel = h('span', { class: 'mono', style: 'font-size:12.5px;color:var(--accent);min-width:110px;text-align:right' }, '第 1 层');
  const pathStats = h('div', { class: 'stat-grid', style: 'grid-template-columns:repeat(3,1fr)' });
  const legend = h('div', { class: 'part-meta', style: 'margin-top:10px' },
    ...([0, 2, 3, 4].map((k) => h('span', { class: 'badge badge-muted' },
      h('span', { class: 'tag-dot', style: `background:${KIND_COLORS[k as keyof typeof KIND_COLORS]}` }), KIND_NAMES[k as keyof typeof KIND_NAMES]))));

  let layerCount = 1;
  let currentLayer = 0;
  let previewTimer: ReturnType<typeof setTimeout> | null = null;

  function currentMesh() {
    const base = store.state.partId === 'custom' ? store.state.customMesh! : getBuiltinMesh(store.state.partId);
    return applyPlacement(base, store.state.placement);
  }
  function syncLayerRange(): void {
    const b = computeBounds(currentMesh());
    layerCount = layerCountFor(b, store.state.params.layerThickness);
    layerSlider.max = String(layerCount - 1);
    if (currentLayer >= layerCount) currentLayer = layerCount - 1;
    layerSlider.value = String(currentLayer);
  }
  function renderPreview(): void {
    const p = store.state.params;
    const mesh = currentMesh();
    const path = buildLayerScan(mesh, currentLayer, p, store.state.plateSize);
    drawScanPath(pathCanvas, path, { plateSize: store.state.plateSize });
    layerLabel.textContent = `第 ${currentLayer + 1} / ${layerCount} 层 · z=${path.z.toFixed(2)}mm`;
    clear(pathStats);
    pathStats.append(
      statMini('扫描段数', String(path.vectorCount)),
      statMini('总扫描长度', `${path.totalLength.toFixed(0)} mm`),
      statMini('扫描耗时', `${path.scanTime.toFixed(2)} s`),
      statMini('轮廓长度', `${path.contourLength.toFixed(0)} mm`),
      statMini('填充长度', `${path.infillLength.toFixed(0)} mm`),
      statMini('层间旋转', `${p.layerRotation}°`),
    );
  }
  function schedulePreview(): void {
    if (previewTimer) clearTimeout(previewTimer);
    previewTimer = setTimeout(() => { syncLayerRange(); renderPreview(); }, 120);
  }
  syncLayerRange();
  renderPreview();
  layerSlider.addEventListener('input', () => { currentLayer = parseInt(layerSlider.value, 10); renderPreview(); });

  function statMini(label: string, value: string): HTMLElement {
    return h('div', { class: 'stat' }, h('div', { class: 'stat-label' }, label), h('div', { class: 'stat-value', style: 'font-size:15px' }, value));
  }

  // ---------- 保存工艺方案 ----------
  const recipeName = textField({ label: '工艺方案名称', value: `${part?.name ?? '自定义件'}_${strategyLabel(store.state.params.strategy)}_${store.state.params.power}W`, onChange: () => undefined });
  const saveRecipeBtn = button('🗄️ 保存到工艺库（IndexedDB）', async () => {
    const name = (recipeName.querySelector('input') as HTMLInputElement).value.trim() || '未命名方案';
    await saveRecipe({
      name, partId: store.state.partId, partName: part?.name ?? store.state.customName ?? '自定义零件',
      placement: store.state.placement, support: store.state.support, params: store.state.params,
      grid: store.state.grid, plateSize: store.state.plateSize,
    });
    toast(`工艺方案「${name}」已存入 IndexedDB 工艺库`, 'ok', 4000);
  }, 'primary');

  const ctrlCard = card('激光与扫描工艺参数',
    materialSel,
    h('div', { class: 'field' }, h('span', { class: 'field-label' }, '扫描策略'), strategySeg),
    h('div', { class: 'grid grid-2', style: 'gap:0 16px' }, power, speed, lt, hatch),
    h('div', { class: 'field' }, h('div', { class: 'field-head' }, h('span', { class: 'field-label' }, '体能量密度 VED'), vedValue), vedBadge),
    h('div', { class: 'section-title' }, '策略几何'),
    stripeCtrl, chessCtrl, contourCtrl,
    rotation, infillContourRow,
    h('div', { class: 'section-title' }, '热边界'),
    recoat, preheat, eff);

  const previewCard = card('扫描路径预览（当前层 · 按策略着色）',
    h('div', { class: 'path-wrap' }, pathCanvas),
    legend,
    h('div', { class: 'layer-scrub', style: 'margin-top:14px' },
      h('button', { class: 'btn btn-ghost btn-sm', onclick: () => { currentLayer = Math.max(0, currentLayer - 1); layerSlider.value = String(currentLayer); renderPreview(); } }, '◀'),
      layerSlider, layerLabel,
      h('button', { class: 'btn btn-ghost btn-sm', onclick: () => { currentLayer = Math.min(layerCount - 1, currentLayer + 1); layerSlider.value = String(currentLayer); renderPreview(); } }, '▶')),
    h('div', { style: 'height:14px' }), pathStats);

  const saveCard = card('工艺方案', recipeName, h('div', { style: 'height:10px' }), saveRecipeBtn,
    h('p', { class: 'muted', style: 'font-size:12px;margin:12px 0 0' }, '方案保存在浏览器 IndexedDB，可在「工艺库」页面载入、对比与导出工艺卡。'));

  const tipsCard = card('策略说明',
    h('ul', { style: 'margin:0;padding-left:18px;color:var(--fg-dim);font-size:12.5px;line-height:1.9' },
      h('li', {}, h('b', { style: 'color:var(--orange)' }, '条带：'), '将层截面划分为平行条带，逐带蛇形扫描，带间热累积有节奏，适合中等复杂件。'),
      h('li', {}, h('b', { style: 'color:var(--purple)' }, '棋盘：'), '划分岛格并按棋盘奇偶序交替扫描，打散热点、降低残余应力，适合大面积/易翘曲件。'),
      h('li', {}, h('b', { style: 'color:var(--cyan)' }, '轮廓：'), '沿切片边界多道偏置扫描，保证尺寸精度与表面质量，适合薄壁环/叶片缘板。'),
      h('li', {}, '层间旋转 67° 可破坏层间纹理、均衡各向异性。')));

  root.appendChild(h('div', { class: 'page-head' },
    h('div', {}, h('h1', {}, '扫描策略与激光工艺'),
      h('p', {}, '条带 / 棋盘 / 轮廓三种策略均由切片轮廓实时生成矢量路径；功率、速度、层厚、间距直接驱动热仿真与熔池模型。')),
    h('div', { class: 'page-actions' }, button('← 摆放', () => navigate('#/placement'), 'ghost'), button('开始逐层热仿真 →', () => navigate('#/sim'), 'primary'))));

  root.appendChild(h('div', { class: 'layout-2col' },
    h('div', { style: 'display:flex;flex-direction:column;gap:16px;min-width:0' }, previewCard, tipsCard),
    h('div', { style: 'display:flex;flex-direction:column;gap:16px;min-width:0' }, ctrlCard, saveCard)));

  const redraw = () => renderPreview();
  const ro = new ResizeObserver(() => redraw());
  ro.observe(pathCanvas);
  return () => { ro.disconnect(); if (previewTimer) clearTimeout(previewTimer); };
}

function strategyLabel(s: StrategyKind): string {
  return s === 'stripe' ? '条带' : s === 'chess' ? '棋盘' : '轮廓';
}
