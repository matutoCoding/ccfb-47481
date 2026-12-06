import { h, card, button, badge, toast, clear, textField } from '../dom';
import { store } from '../store';
import { navigate } from '../nav';
import { listRecipes, deleteRecipe, saveRecipe, getCustomPart, type RecipeRecord } from '../../core/db';
import { getTestPart } from '../../core/parts';
import { exportRecipeJson } from '../../core/card';
import type { MeshData, ProcessParams, Placement, SupportConfig } from '../../core/types';

export function mountLibrary(root: HTMLElement): () => void {
  const nameInput = textField({ label: '方案名称', value: `我的工艺_${new Date().toLocaleDateString()}`, onChange: () => undefined });
  const saveCurrentBtn = button('💾 保存当前配置到工艺库', async () => {
    const name = (nameInput.querySelector('input') as HTMLInputElement).value.trim() || '未命名方案';
    await saveRecipe({
      name, partId: store.state.partId,
      partName: store.state.partId === 'custom' ? store.state.customName ?? '自定义零件' : getTestPart(store.state.partId)?.name ?? store.state.partId,
      placement: store.state.placement, support: store.state.support, params: store.state.params,
      grid: store.state.grid, plateSize: store.state.plateSize,
    });
    toast(`方案「${name}」已保存到 IndexedDB`, 'ok');
    renderList();
  }, 'primary');

  const saveCard = card('保存当前工艺配置',
    h('p', { class: 'muted', style: 'margin:0 0 12px;font-size:12.5px' },
      '将当前零件、摆放角度、支撑、激光/扫描参数与网格精度作为工艺方案存入浏览器 IndexedDB，刷新页面不丢失。'),
    nameInput, h('div', { style: 'height:12px' }), saveCurrentBtn);

  const listWrap = h('div', {});
  const countBadge = h('span', {});

  async function renderList(): Promise<void> {
    clear(listWrap);
    const recipes = await listRecipes();
    clear(countBadge);
    countBadge.appendChild(badge(`IndexedDB · ${recipes.length} 个方案`, 'info'));
    if (recipes.length === 0) {
      listWrap.appendChild(h('div', { class: 'empty-state' },
        h('span', { class: 'es-ico' }, '🗄️'),
        h('div', {}, '工艺库还是空的'),
        h('div', { class: 'muted' }, '在策略页调整参数后，或直接在上方保存当前配置。')));
      return;
    }
    const grid = h('div', { class: 'grid grid-2' });
    for (const r of recipes) grid.appendChild(recipeCard(r));
    listWrap.appendChild(grid);
  }

  function recipeCard(r: RecipeRecord): HTMLElement {
    const p = r.params as ProcessParams;
    const pl = r.placement as Placement;
    const sup = r.support as SupportConfig;
    const date = new Date(r.createdAt);
    const dateStr = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
    const strategyName = p.strategy === 'stripe' ? '条带' : p.strategy === 'chess' ? '棋盘' : '轮廓';
    const metric = r.lastMetric;
    const actions = h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;margin-top:10px' },
      button('载入并仿真', () => void loadRecipe(r, true), 'primary', false),
      button('载入配置', () => void loadRecipe(r, false), 'ghost'),
      button('导出 JSON', () => { void loadRecipe(r, false).then(() => exportRecipeJson(store.state)); }, 'ghost'),
      button('删除', async () => { await deleteRecipe(r.id); toast('方案已删除', 'info'); renderList(); }, 'danger'));
    return h('article', { class: 'card', style: 'box-shadow:none' },
      h('div', { class: 'card-body' },
        h('div', { style: 'display:flex;justify-content:space-between;align-items:flex-start;gap:10px' },
          h('div', {}, h('div', { style: 'font-size:15px;font-weight:700' }, r.name),
            h('div', { class: 'muted', style: 'font-size:12px;margin-top:2px' }, `${r.partName} · ${dateStr}`)),
          metric ? badge(`风险 ${metric.riskScore}`, metric.riskScore >= 70 ? 'err' : metric.riskScore >= 45 ? 'warn' : 'ok') : badge('未仿真', 'muted')),
        h('div', { class: 'kv-list', style: 'margin-top:10px' },
          h('dt', {}, '材料/策略'), h('dd', {}, `${p.materialId} · ${strategyName}`),
          h('dt', {}, '激光'), h('dd', {}, `${p.power} W / ${p.speed} mm/s`),
          h('dt', {}, '层厚/间距'), h('dd', {}, `${p.layerThickness} / ${p.hatchSpacing} mm`),
          h('dt', {}, '摆放'), h('dd', {}, `${pl.rotX}°/${pl.rotY}°/${pl.rotZ}°`),
          h('dt', {}, '支撑'), h('dd', {}, sup.type === 'none' ? '无' : `${sup.type} ${sup.spacing}mm`),
          h('dt', {}, '网格'), h('dd', {}, `${r.grid}×${r.grid}`),
          metric ? h('dt', {}, '最近结果') : null,
          metric ? h('dd', { class: 'mono' }, `${metric.layers}层 · maxT ${metric.maxT} · ${metric.hash}`) : null),
        actions));
  }

  async function loadRecipe(r: RecipeRecord, goSim: boolean): Promise<void> {
    try {
      const p = r.params as ProcessParams;
      const pl = r.placement as Placement;
      const sup = r.support as SupportConfig;
      if (r.partId.startsWith('custom:')) {
        const id = r.partId.slice(7);
        const rec = await getCustomPart(id);
        if (rec) store.selectCustomPart(rec.id, rec.name, rec.mesh as unknown as MeshData);
      } else {
        store.selectBuiltinPart(r.partId);
      }
      // 用方案覆盖（selectBuiltinPart 会重置为推荐值）
      store.update({ grid: r.grid, plateSize: r.plateSize ?? 120 });
      store.setParams(p);
      store.setPlacement(pl);
      store.setSupport(sup);
      toast(`已载入方案「${r.name}」`, 'ok');
      if (goSim) navigate('#/sim');
      else navigate('#/strategy');
    } catch (e) {
      toast(`载入失败：${(e as Error).message}`, 'err');
    }
  }

  root.appendChild(h('div', { class: 'page-head' },
    h('div', {}, h('h1', {}, '工艺库 · IndexedDB'),
      h('p', {}, '工艺方案与导入零件持久化在浏览器 IndexedDB 中：可保存当前配置、一键载入、导出 JSON 工艺数据包。工艺卡 HTML 在热仿真页/摆放对比页导出。')),
    h('div', { class: 'page-actions' }, countBadge, button('🔄 刷新', () => void renderList(), 'ghost'))));
  root.appendChild(h('div', { class: 'library-grid' }, saveCard, listWrap));

  void renderList();
  return () => {};
}
