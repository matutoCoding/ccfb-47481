import { h, card, button, badge, toast, modal, clear } from '../dom';
import { store } from '../store';
import { TEST_PARTS, getBuiltinMesh } from '../../core/parts';
import { computeBounds, meshToSTLBinary, parseSTL } from '../../core/geometry';
import { MeshViewer } from '../../render/canvas3d';
import { saveCustomPart, listCustomParts, deleteCustomPart, type CustomPartRecord } from '../../core/db';
import { downloadArrayBuffer } from '../../core/util';
import { navigate } from '../nav';
import type { MeshData } from '../../core/types';

export function mountParts(root: HTMLElement): () => void {
  const viewers: MeshViewer[] = [];
  const cleanups: (() => void)[] = [];

  const head = h('div', { class: 'page-head' },
    h('div', {},
      h('h1', {}, '零件库 · STL 导入与自动切层'),
      h('p', {}, '内置 5 个自研航空测试零件（参数化建模，可导出 STL）；支持导入二进制/ASCII STL，自动计算尺寸与切层层数。点击零件即可带入摆放与工艺。')),
    h('div', { class: 'page-actions' },
      button('📥 导入 STL', () => fileInput.click(), 'primary')));

  const fileInput = h('input', { type: 'file', accept: '.stl,model/stl', style: 'display:none',
    on: { change: () => { const f = (fileInput as HTMLInputElement).files?.[0]; if (f) void importStl(f); } } }) as HTMLInputElement;

  const drop = h('div', { class: 'drop-zone' },
    h('span', { class: 'dz-ico' }, '📄'),
    h('div', {}, '拖拽 STL 文件到此处，或点击「导入 STL」'),
    h('div', { class: 'faint', style: 'font-size:11.5px;margin-top:6px' }, '支持二进制 STL 与 ASCII STL；单位按 mm 解释'));
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('drag'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('drag'));
  drop.addEventListener('drop', (e) => {
    e.preventDefault(); drop.classList.remove('drag');
    const f = e.dataTransfer?.files?.[0];
    if (f && /\.stl$/i.test(f.name)) void importStl(f);
    else toast('请拖入 .stl 文件', 'err');
  });
  drop.addEventListener('click', () => fileInput.click());

  const builtGrid = h('div', { class: 'part-grid' });
  const customSection = h('div', {});

  root.append(head, fileInput, drop, h('div', { class: 'section-title' }, '自研测试零件（5）'), builtGrid, customSection);

  for (const p of TEST_PARTS) {
    const mesh = getBuiltinMesh(p.id);
    const b = computeBounds(mesh);
    const layers = Math.ceil(b.size.z / p.recommend.lt - 1e-9);
    const thumb = h('div', { class: 'part-thumb' });
    const canvas = h('canvas') as HTMLCanvasElement;
    thumb.appendChild(canvas);
    const badges = h('div', { class: 'part-badges' }, badge(p.category, 'info'), ...p.tags.slice(0, 2).map((t) => badge(t, 'muted')));
    thumb.appendChild(badges);
    const viewer = new MeshViewer(canvas, mesh, { autoRotate: true, color: partColor(p.id), plateSize: 120 });
    viewers.push(viewer);

    const applyBtn = button('应用并摆放 →', () => {
      store.selectBuiltinPart(p.id);
      toast(`已选择「${p.name}」并载入推荐工艺`, 'ok');
      navigate('#/placement');
    }, 'primary', false);
    const previewBtn = button('3D 预览', () => openPreview(p.id, mesh, p.name, p.story, viewers));
    const stlBtn = button('STL', () => {
      downloadArrayBuffer(`${p.id}_${p.name}.stl`, meshToSTLBinary(mesh), 'model/stl');
      toast('STL 已导出', 'ok');
    }, 'ghost', false);

    const cardEl = h('article', { class: 'part-card' },
      thumb,
      h('div', { class: 'part-body' },
        h('div', { class: 'part-name' }, p.name, h('span', { class: 'part-en' }, p.en)),
        h('div', { class: 'part-story' }, p.story),
        h('div', { class: 'part-meta' },
          badge(`${(mesh.indices.length / 3) | 0} 三角面`, 'muted'),
          badge(`${b.size.x.toFixed(0)}×${b.size.y.toFixed(0)}×${b.size.z.toFixed(0)} mm`, 'muted'),
          badge(`≈${layers} 层@${p.recommend.lt}`, 'muted')),
        h('div', { class: 'part-actions' }, applyBtn, previewBtn, stlBtn)));
    cardEl.addEventListener('dblclick', () => { store.selectBuiltinPart(p.id); navigate('#/placement'); });
    builtGrid.appendChild(cardEl);
  }

  async function importStl(f: File): Promise<void> {
    try {
      const buf = await f.arrayBuffer();
      const mesh: MeshData = parseSTL(buf, f.name.replace(/\.stl$/i, ''));
      if (mesh.indices.length < 3) throw new Error('未解析到有效三角面');
      const b = computeBounds(mesh);
      if (!Number.isFinite(b.size.z) || b.size.z <= 0) throw new Error('网格尺寸异常');
      const rec = await saveCustomPart({
        name: mesh.name || f.name, mesh: { name: mesh.name, positions: mesh.positions, indices: mesh.indices },
        stl: buf, triCount: mesh.indices.length / 3, size: { x: b.size.x, y: b.size.y, z: b.size.z },
      });
      store.selectCustomPart(rec.id, rec.name, mesh);
      toast(`STL「${rec.name}」导入成功：${(rec.triCount | 0)} 面，${b.size.x.toFixed(1)}×${b.size.y.toFixed(1)}×${b.size.z.toFixed(1)} mm`, 'ok', 5000);
      renderCustom();
      navigate('#/placement');
    } catch (e) {
      toast(`STL 导入失败：${(e as Error).message}`, 'err', 5000);
    }
  }

  async function renderCustom(): Promise<void> {
    clear(customSection);
    const parts = await listCustomParts();
    if (parts.length === 0) return;
    customSection.appendChild(h('div', { class: 'section-title' }, `已导入零件（IndexedDB · ${parts.length}）`));
    const grid = h('div', { class: 'part-grid' });
    for (const rec of parts) {
      const thumb = h('div', { class: 'part-thumb' });
      const canvas = h('canvas') as HTMLCanvasElement;
      thumb.appendChild(canvas);
      const viewer = new MeshViewer(canvas, rec.mesh as MeshData, { autoRotate: true, color: '#7dd3fc' });
      viewers.push(viewer);
      const b = rec.size;
      const useBtn = button('使用此件 →', () => { store.selectCustomPart(rec.id, rec.name, rec.mesh as MeshData); navigate('#/placement'); }, 'primary');
      const delBtn = button('删除', async () => {
        await deleteCustomPart(rec.id);
        toast('已删除自定义零件', 'info');
        renderCustom();
      }, 'danger');
      const cardEl = h('article', { class: 'part-card' },
        thumb,
        h('div', { class: 'part-body' },
          h('div', { class: 'part-name' }, rec.name, h('span', { class: 'part-en' }, 'IMPORTED')),
          h('div', { class: 'part-meta' },
            badge(`${rec.triCount | 0} 面`, 'muted'),
            badge(`${b.x.toFixed(0)}×${b.y.toFixed(0)}×${b.z.toFixed(0)} mm`, 'muted')),
          h('div', { class: 'part-actions' }, useBtn, delBtn)));
      grid.appendChild(cardEl);
    }
    customSection.appendChild(grid);
  }
  void renderCustom();

  return () => { viewers.forEach((v) => v.destroy()); cleanups.forEach((fn) => fn()); };
}

function partColor(id: string): string {
  switch (id) {
    case 'aero-bracket': return '#9fb4c7';
    case 'turbine-blade': return '#c9b8a3';
    case 'combustor-ring': return '#b8c4d4';
    case 'heat-sink': return '#8fd0c9';
    default: return '#a9b8d8';
  }
}

function openPreview(partId: string, mesh: MeshData, name: string, story: string, viewers: MeshViewer[]): void {
  const wrap = h('div', {});
  const canvas = h('canvas', { style: 'width:100%;height:420px;display:block;border-radius:10px' }) as HTMLCanvasElement;
  wrap.appendChild(canvas);
  wrap.appendChild(h('p', { class: 'muted', style: 'font-size:12.5px;margin:10px 0' }, story));
  const b = computeBounds(mesh);
  wrap.appendChild(h('div', { class: 'part-meta' },
    badge(`${(mesh.indices.length / 3) | 0} 三角面`, 'info'),
    badge(`尺寸 ${b.size.x.toFixed(1)} × ${b.size.y.toFixed(1)} × ${b.size.z.toFixed(1)} mm`, 'muted'),
    badge(`包围盒中心 (${b.center.x.toFixed(1)}, ${b.center.y.toFixed(1)}, ${b.center.z.toFixed(1)})`, 'muted')));
  const mh = modal(`3D 预览 · ${name}`, wrap, { wide: true });
  const v = new MeshViewer(canvas, mesh, { autoRotate: true, color: partColor(partId) });
  viewers.push(v);
  const oldClose = mh.close;
  mh.close = () => { v.destroy(); oldClose(); };
}
