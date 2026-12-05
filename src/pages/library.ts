// ============================================================
// 页面 6: 工艺库 — IndexedDB 持久化的工艺方案记录,
// 支持载入参数、导出工艺卡 HTML / JSON、删除。
// ============================================================

import { h, card, badge, toast, confirmDialog, modal } from '../ui/dom';
import { listRecipes, deleteRecipe } from '../db/library';
import { exportProcessCard, exportRecipeJSON } from '../export/card';
import { store } from '../state';
import type { RecipeRecord } from '../core/types';

export function mountLibrary(root: HTMLElement): () => void {
  root.innerHTML = '';
  let recipes: RecipeRecord[] = [];

  const header = h('div', { class: 'page-header' },
    h('div', {},
      h('h1', {}, '工艺库'),
      h('p', { class: 'page-desc' }, '工艺方案与仿真结论保存在浏览器 IndexedDB, 刷新/重启不丢失; 可随时载入参数、导出工艺卡交付车间。'),
    ),
    h('div', { class: 'header-actions' },
      h('button', { class: 'btn btn-primary', onClick: () => store.navigate('sim') }, '去仿真并保存'),
      h('button', { class: 'btn btn-ghost', onClick: () => void reload() }, '刷新'),
    ),
  );

  const listHost = h('div', { class: 'recipe-list' });
  const countBadge = badge('加载中…', 'gray');
  const headCard = card('已保存工艺方案', h('div', { class: 'recipe-head' }, countBadge), listHost);

  root.append(header, headCard);

  async function reload() {
    try {
      recipes = await listRecipes();
      countBadge.textContent = `${recipes.length} 条记录`;
      countBadge.className = 'badge badge-cyan';
      render();
    } catch (e) {
      listHost.innerHTML = '';
      listHost.append(h('div', { class: 'empty-state' }, '读取 IndexedDB 失败: ' + (e as Error).message));
    }
  }

  function render() {
    listHost.innerHTML = '';
    if (recipes.length === 0) {
      listHost.append(h('div', { class: 'empty-state big' },
        h('div', { class: 'empty-icon' }, '🗂'),
        h('p', {}, '工艺库为空。在热仿真页完成推演后点击「保存到工艺库」, 或导出工艺卡。'),
        h('button', { class: 'btn btn-primary', onClick: () => store.navigate('sim') }, '前往热仿真'),
      ));
      return;
    }
    for (const r of recipes) listHost.appendChild(renderRecipe(r));
  }

  function renderRecipe(r: RecipeRecord): HTMLElement {
    const strategyName = { stripe: '条带', checker: '棋盘', contour: '轮廓' }[r.scan.strategy];
    const riskTone = r.warpRisk >= 70 ? 'red' : r.warpRisk >= 40 ? 'orange' : 'green';
    const date = new Date(r.createdAt);
    const dateStr = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;

    const thumb = r.thumb
      ? h('img', { class: 'recipe-thumb', src: r.thumb, alt: '温度场缩略图' })
      : h('div', { class: 'recipe-thumb recipe-thumb-empty' }, '无缩略图');

    const loadBtn = h('button', {
      class: 'btn btn-primary btn-sm',
      onClick: () => {
        store.loadRecipe(r);
        toast(`已载入「${r.name}」参数到扫描策略页`, 'ok');
      },
    }, '载入方案');
    const cardBtn = h('button', { class: 'btn btn-secondary btn-sm', onClick: () => exportProcessCard(r) }, '导出工艺卡');
    const jsonBtn = h('button', { class: 'btn btn-ghost btn-sm', onClick: () => exportRecipeJSON(r) }, 'JSON');
    const delBtn = h('button', {
      class: 'btn btn-ghost btn-sm btn-danger-text',
      onClick: async () => {
        if (await confirmDialog(`删除工艺方案「${r.name}」? 此操作不可撤销。`, '删除工艺记录')) {
          await deleteRecipe(r.id);
          toast('已删除', 'ok');
          await reload();
        }
      },
    }, '删除');
    const detailBtn = h('button', {
      class: 'btn btn-ghost btn-sm',
      onClick: () => showDetail(r),
    }, '详情');

    return h('article', { class: 'recipe-card' },
      thumb,
      h('div', { class: 'recipe-main' },
        h('div', { class: 'recipe-title-row' },
          h('h3', {}, r.name),
          badge(`风险 ${r.warpRisk}`, riskTone),
        ),
        h('div', { class: 'recipe-tags' },
          badge(r.partName, 'cyan'), badge(r.materialName, 'purple'), badge(strategyName, 'gray'),
          badge(`摆放 ${r.placement.rotX}/${r.placement.rotY}/${r.placement.rotZ}°`, 'gray'),
          r.placement.supportEnabled ? badge('含支撑', 'orange') : badge('无支撑', 'gray'),
        ),
        h('div', { class: 'recipe-params' },
          `P ${r.scan.power}W · v ${r.scan.speed}mm/s · 层厚 ${(r.scan.layerThickness * 1000).toFixed(0)}µm · h ${r.scan.hatchSpacing}mm`,
        ),
        h('div', { class: 'recipe-metrics' },
          h('span', {}, `层数 ${r.layerCount}`),
          h('span', {}, `最高温 ${r.maxTempAll.toFixed(0)}°C`),
          h('span', {}, `梯度 ${r.maxGradAll.toFixed(1)}`),
          h('span', { class: 'metric-red' }, `过热 ${r.totalOverCells}`),
          h('span', { class: 'metric-orange' }, `未熔合 ${r.totalLofCells}`),
          h('span', { class: 'recipe-checksum', title: r.checksum }, `指纹 ${r.checksum.slice(0, 10)}`),
        ),
        r.note ? h('p', { class: 'recipe-note' }, r.note) : null,
        h('div', { class: 'recipe-date' }, dateStr),
      ),
      h('div', { class: 'recipe-actions' }, detailBtn, loadBtn, cardBtn, jsonBtn, delBtn),
    );
  }

  function showDetail(r: RecipeRecord): void {
    const row = (k: string, v: string) => h('tr', {}, h('th', {}, k), h('td', {}, v));
    const body = h('div', {},
      h('table', { class: 'data-table' }, h('tbody', {},
        row('方案名称', r.name), row('备注', r.note || '—'),
        row('零件', `${r.partName} (${r.partId})`), row('材料', r.materialName),
        row('摆放 X/Y/Z', `${r.placement.rotX}° / ${r.placement.rotY}° / ${r.placement.rotZ}°`),
        row('支撑', r.placement.supportEnabled ? `${r.placement.supportType} · 间距 ${r.placement.supportSpacing}mm · 厚 ${r.placement.supportWidth}mm` : '无'),
        row('策略', r.scan.strategy),
        row('功率/速度', `${r.scan.power} W / ${r.scan.speed} mm/s`),
        row('层厚/间距', `${r.scan.layerThickness} mm / ${r.scan.hatchSpacing} mm`),
        row('扫描角/旋转', `${r.scan.hatchAngle}° / ${r.scan.layerRotation}°`),
        row('条带/岛/轮廓', `${r.scan.stripeWidth}mm / ${r.scan.islandSize}mm / ${r.scan.contourCount}道`),
        row('预热/网格', `${r.scan.preheat}°C / ${r.scan.gridQuality}`),
        row('层数/耗时', `${r.layerCount} 层 / ${r.elapsedMs} ms`),
        row('最高温/梯度', `${r.maxTempAll.toFixed(1)}°C / ${r.maxGradAll.toFixed(2)} K/mm`),
        row('缺陷累计', `过热 ${r.totalOverCells} · 未熔合 ${r.totalLofCells}`),
        row('配置指纹', r.configFingerprint), row('结果指纹', r.checksum),
      )),
    );
    modal({
      title: `工艺方案详情 — ${r.name}`,
      body, width: 640,
      actions: [
        { label: '关闭', onClick: (m) => m.close() },
        { label: '导出工艺卡', kind: 'primary', onClick: (m) => { exportProcessCard(r); m.close(); } },
      ],
    });
  }

  void reload();
  return () => { /* 无全局资源 */ };
}
