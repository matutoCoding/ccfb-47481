// ============================================================
// 页面 1: 零件 — STL 导入 (二进制/ASCII)、五个自研测试零件、
// 网格缩略图、自动切层信息与中层切片预览。
// ============================================================

import { store, type PartEntry } from '../state';
import { h, card, badge, toast, confirmDialog } from '../ui/dom';
import { renderStaticPreview, drawSlice2D } from '../render/preview3d';
import { sliceMeshAtZ } from '../core/slicer';
import { naturalLayerCount } from '../core/build';
import { getMaterial } from '../core/materials';

export function mountParts(root: HTMLElement): () => void {
  root.innerHTML = '';
  const cleanup: Array<() => void> = [];

  const header = h('div', { class: 'page-header' },
    h('div', {},
      h('h1', {}, '零件库'),
      h('p', { class: 'page-desc' }, '导入 STL 零件 (自动识别二进制/ASCII), 系统按当前层厚自动切层; 内置五个航空金属打印测试件, 覆盖支架、叶片、法兰、点阵与悬臂场景。'),
    ),
  );

  // ---- 导入区 ----
  const fileInput = h('input', {
    type: 'file', accept: '.stl,model/stl', style: { display: 'none' },
    on: { change: () => {
      const f = (fileInput as HTMLInputElement).files?.[0];
      if (f) void doImport(f);
      (fileInput as HTMLInputElement).value = '';
    } },
  }) as HTMLInputElement;

  const dropzone = h('div', { class: 'dropzone', tabindex: '0' },
    h('div', { class: 'drop-icon' }, '⬆'),
    h('div', { class: 'drop-title' }, '拖入 STL 文件, 或点击选择'),
    h('div', { class: 'drop-hint' }, '支持二进制 STL 与 ASCII STL · 单位 mm · 导入后可直接摆放/仿真'),
    h('button', {
      class: 'btn btn-primary', type: 'button',
      onClick: () => fileInput.click(),
    }, '选择 STL 文件'),
    fileInput,
  );

  const doImport = async (file: File) => {
    if (!/\.stl$/i.test(file.name)) { toast('请选择 .stl 文件', 'err'); return; }
    try {
      toast(`正在解析 ${file.name} …`, 'info', 1200);
      const entry = await store.addImportedSTL(file);
      toast(`已导入「${entry.name}」: ${(entry.mesh.tris.length / 9).toLocaleString()} 三角形`, 'ok');
      mountParts(root); // 重绘以展示新零件
    } catch (e) {
      toast('STL 解析失败: ' + (e as Error).message, 'err', 4200);
    }
  };

  ['dragover', 'dragenter'].forEach((ev) =>
    dropzone.addEventListener(ev, (e) => { e.preventDefault(); dropzone.classList.add('drag'); }));
  ['dragleave', 'drop'].forEach((ev) =>
    dropzone.addEventListener(ev, (e) => { e.preventDefault(); dropzone.classList.remove('drag'); }));
  dropzone.addEventListener('drop', (e) => {
    const f = (e as DragEvent).dataTransfer?.files?.[0];
    if (f) void doImport(f);
  });
  dropzone.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') fileInput.click();
  });

  // ---- 零件卡片网格 ----
  const grid = h('div', { class: 'part-grid' });

  const renderCard = (p: PartEntry): HTMLElement => {
    const tris = p.mesh.tris;
    let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let i = 0; i < tris.length; i += 3) {
      const x = tris[i], y = tris[i + 1], z = tris[i + 2];
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minY = Math.min(minY, y); maxY = Math.max(maxY, y);
      minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
    }
    const layerCount = naturalLayerCount(maxZ - minZ, store.state.scan.layerThickness);
    const thumb = h('canvas', { class: 'part-thumb' });
    const sliceCanvas = h('canvas', { class: 'part-slice' });

    const sourceBadge = p.source === 'user'
      ? badge('用户 STL', 'purple')
      : p.source === 'builtin-stl' ? badge('STL 文件解析', 'cyan') : badge('程序化网格', 'gray');

    const cardEl = h('article', { class: 'part-card' },
      h('div', { class: 'part-thumb-wrap' }, thumb, h('div', { class: 'part-badges' }, sourceBadge, badge(p.category, 'gray'))),
      h('div', { class: 'part-slice-wrap' }, sliceCanvas, h('span', { class: 'slice-tag' }, `中层切片 · 约 ${layerCount} 层 @ ${(store.state.scan.layerThickness * 1000).toFixed(0)}µm`)),
      h('div', { class: 'part-info' },
        h('h3', {}, p.name),
        h('p', { class: 'part-story' }, p.story),
        h('div', { class: 'part-meta' },
          h('span', {}, `三角面 ${(tris.length / 9).toLocaleString()}`),
          h('span', {}, `尺寸 ${(maxX - minX).toFixed(0)}×${(maxY - minY).toFixed(0)}×${(maxZ - minZ).toFixed(0)} mm`),
          h('span', {}, `推荐材料 ${getMaterial(p.materialId).name.split(' / ')[0]}`),
          h('span', {}, `建议摆放 ${p.suggestedAngle}°`),
        ),
        h('div', { class: 'part-actions' },
          h('button', {
            class: 'btn btn-primary btn-sm',
            onClick: () => { store.selectPart(p.id); store.navigate('placement'); toast(`已选择「${p.name}」, 请调整摆放`, 'ok'); },
          }, '选择并摆放'),
          p.source === 'user' ? h('button', {
            class: 'btn btn-ghost btn-sm btn-danger-text',
            onClick: async () => {
              if (await confirmDialog(`删除导入零件「${p.name}」?`, '删除零件')) {
                store.removeUserPart(p.id);
                mountParts(root);
              }
            },
          }, '删除') : null,
        ),
      ),
    );

    // 异步绘制缩略图与切片 (等待布局)
    requestAnimationFrame(() => {
      renderStaticPreview(thumb, p.mesh.tris);
      const zMid = minZ + (maxZ - minZ) * 0.5;
      const seg = sliceMeshAtZ(p.mesh.tris, zMid);
      drawSlice2D(sliceCanvas, seg);
    });
    return cardEl;
  };

  const renderGrid = () => {
    grid.innerHTML = '';
    for (const p of store.state.parts) grid.appendChild(renderCard(p));
    if (store.state.parts.length === 0) {
      grid.appendChild(h('div', { class: 'empty-state' }, '零件加载中…'));
    }
  };

  const unsub = store.subscribe(() => {
    if (store.state.parts.length !== grid.children.length) renderGrid();
  });
  cleanup.push(unsub);

  root.append(header, dropzone, card('测试零件与导入', grid));
  renderGrid();

  return () => cleanup.forEach((fn) => fn());
}
