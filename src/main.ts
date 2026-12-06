import './styles.css';
import { h, clear } from './ui/dom';
import { ROUTES, currentRoute, navigate, type RouteId } from './ui/nav';
import { store } from './ui/store';
import { webgpuAvailable } from './render/heat-view';
import { mountParts } from './ui/pages/parts';
import { mountPlacement } from './ui/pages/placement';
import { mountStrategy } from './ui/pages/strategy';
import { mountSimulation } from './ui/pages/simulation';
import { mountDefects } from './ui/pages/defects';
import { mountLibrary } from './ui/pages/library';

const app = document.getElementById('app')!;

// Toast 容器
const toastWrap = h('div', { id: 'toast-wrap' });
document.body.appendChild(toastWrap);

// GPU 状态胶囊
const gpuDot = h('span', { class: 'gpu-dot' });
const gpuText = h('span', {}, 'GPU 检测中…');
const gpuPill = h('div', { class: 'gpu-pill', title: '温度场与熔池使用 WebGPU 渲染，不可用时自动回退 Canvas2D' }, gpuDot, gpuText);

// 导航按钮
const navButtons = {} as Record<RouteId, HTMLButtonElement>;
for (const r of ROUTES) {
  const b = h('button', { class: 'nav-btn', onclick: () => navigate(r.hash) },
    h('span', { class: 'nav-ico' }, r.icon), r.label) as HTMLButtonElement;
  navButtons[r.id] = b;
}

const brand = h('div', { class: 'brand', onclick: () => navigate('#/parts'), title: '返回零件库' },
  h('div', { class: 'brand-logo' }, '🔥'),
  h('div', {},
    h('div', { class: 'brand-title' }, 'LPBF 熔池与层间温度仿真'),
    h('div', { class: 'brand-sub' }, 'SELECTIVE LASER MELTING · TYPE SCRIPT + WE BGPU'.replace('WE BGPU', 'WEBGPU'))));

const topbar = h('header', { class: 'topbar' },
  brand,
  h('nav', { class: 'nav' }, ...ROUTES.map((r) => navButtons[r.id])),
  h('div', { class: 'top-status' }, gpuPill));

const pageHost = h('main', { class: 'page', id: 'page-host' });
const footer = h('div', { class: 'footer-note' },
  '确定性降阶热模型 · 同参数同结果（哈希可校验）· 1000 层推演秒级完成 · 数据仅存本地 IndexedDB');

app.append(topbar, pageHost, footer);

const pageMounts: Record<RouteId, (root: HTMLElement) => () => void> = {
  parts: mountParts,
  placement: mountPlacement,
  strategy: mountStrategy,
  sim: mountSimulation,
  defects: mountDefects,
  library: mountLibrary,
};

let cleanup: (() => void) | null = null;

function renderRoute(): void {
  const route = currentRoute();
  for (const r of ROUTES) navButtons[r.id].classList.toggle('active', r.id === route);
  if (cleanup) { try { cleanup(); } catch (e) { console.error('page cleanup error', e); } cleanup = null; }
  clear(pageHost);
  try {
    cleanup = pageMounts[route](pageHost);
  } catch (e) {
    console.error('page mount error', e);
    pageHost.appendChild(h('div', { class: 'card' }, h('div', { class: 'card-body' },
      h('h2', {}, '页面挂载失败'), h('p', { class: 'muted' }, String((e as Error)?.stack ?? e)))));
  }
}

window.addEventListener('hashchange', renderRoute);
if (!location.hash) location.hash = '#/parts';
renderRoute();

// WebGPU 能力检测（不阻塞 UI）
void webgpuAvailable().then((ok) => {
  gpuDot.className = `gpu-dot ${ok ? 'ok' : 'fallback'}`;
  gpuText.textContent = ok ? 'WebGPU 渲染已启用' : 'Canvas2D 渲染回退';
  store.update({ gpu: ok ? 'webgpu' : 'canvas2d' });
});
