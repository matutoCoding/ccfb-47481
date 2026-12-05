// ============================================================
// 应用入口: 外壳 (侧边导航 + 顶栏状态) 与哈希路由, 启动时加载
// 五个内置 STL 零件。六个页面模块各自挂载并返回清理函数。
// ============================================================

import './styles.css';
import { h } from './ui/dom';
import { store, type Route } from './state';
import { mountParts } from './pages/parts';
import { mountPlacement } from './pages/placement';
import { mountScan } from './pages/scan';
import { mountSim } from './pages/sim';
import { mountDefects } from './pages/defects';
import { mountLibrary } from './pages/library';
import { toast } from './ui/dom';

const ROUTES: Array<{ route: Route; label: string; icon: string }> = [
  { route: 'parts', label: '零件', icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M12 2 3 7v10l9 5 9-5V7l-9-5Z"/><path d="M3 7l9 5 9-5M12 12v10"/></svg>' },
  { route: 'placement', label: '摆放', icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M4 20h16"/><path d="M7 20V9l5-5 5 5v11"/><path d="M12 4v16"/></svg>' },
  { route: 'scan', label: '扫描策略', icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M3 6h18M3 12h18M3 18h18"/><circle cx="8" cy="6" r="1.6" fill="currentColor"/><circle cx="15" cy="12" r="1.6" fill="currentColor"/><circle cx="10" cy="18" r="1.6" fill="currentColor"/></svg>' },
  { route: 'sim', label: '热仿真', icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M12 3c1 3-2 4-2 7a4 4 0 0 0 8 0c0-2-1-3-2-4 0 2-1 3-2 3 1-3-1-5-2-6Z"/><path d="M5 21h14"/></svg>' },
  { route: 'defects', label: '缺陷预警', icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M12 3 2 20h20L12 3Z"/><path d="M12 10v5M12 18v.5"/></svg>' },
  { route: 'library', label: '工艺库', icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v6c0 1.7 3.6 3 8 3s8-1.3 8-3V5"/><path d="M4 11v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6"/></svg>' },
];

const MOUNTS: Record<Route, (root: HTMLElement) => () => void> = {
  parts: mountParts,
  placement: mountPlacement,
  scan: mountScan,
  sim: mountSim,
  defects: mountDefects,
  library: mountLibrary,
};

const VALID: Route[] = ROUTES.map((r) => r.route);
let pageCleanup: (() => void) | null = null;
let booted = false;

function currentRoute(): Route {
  const r = location.hash.replace('#/', '') as Route;
  return VALID.includes(r) ? r : 'parts';
}

function renderRoute(): void {
  if (!booted) return;
  const route = currentRoute();
  store.state.route = route;
  pageCleanup?.();
  pageCleanup = null;
  const page = document.getElementById('page');
  if (!page) return;
  page.innerHTML = '';
  try {
    pageCleanup = MOUNTS[route](page) ?? null;
  } catch (e) {
    console.error(e);
    page.innerHTML = '';
    page.append(h('div', { class: 'empty-state big' }, '页面渲染出错: ' + (e as Error).message));
  }
  document.querySelectorAll<HTMLAnchorElement>('.nav-item').forEach((a) => {
    a.classList.toggle('active', a.getAttribute('href') === `#/${route}`);
  });
  const titleEl = document.getElementById('topbar-title');
  if (titleEl) titleEl.textContent = ROUTES.find((r) => r.route === route)?.label ?? '';
  window.scrollTo(0, 0);
}

function buildShell(): void {
  const nav = h('nav', { class: 'nav-list' },
    ...ROUTES.map((r) =>
      h('a', { class: 'nav-item', href: `#/${r.route}` },
        h('span', { class: 'nav-icon', html: r.icon }),
        h('span', { class: 'nav-label' }, r.label),
      )),
  );

  const sidebar = h('aside', { class: 'sidebar' },
    h('div', { class: 'brand' },
      h('div', { class: 'brand-mark', html: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M12 2 3 7v10l9 5 9-5V7l-9-5Z"/><path d="M12 12 3 7M12 12l9-5M12 12v10"/></svg>' }),
      h('div', { class: 'brand-text' },
        h('strong', {}, 'LPBF SIM STUDIO'),
        h('span', {}, '激光选区熔化 · 熔池与层间温度仿真'),
      ),
    ),
    nav,
    h('div', { class: 'sidebar-foot' },
      h('div', { class: 'foot-chip' }, '● 确定性内核'),
      h('div', {}, '同参数结果逐位一致'),
      h('div', {}, 'TypeScript · WebGPU · IndexedDB'),
    ),
  );

  const gpuChip = h('span', { class: `chip ${store.state.webgpu ? 'chip-cyan' : 'chip-gray'}` },
    store.state.webgpu ? '◆ WebGPU 可用' : '○ 无 WebGPU (Canvas2D)');
  const detChip = h('span', { class: 'chip chip-green' }, '✓ 确定性仿真');

  const topbar = h('header', { class: 'topbar' },
    h('div', { class: 'topbar-left' }, h('span', { id: 'topbar-title', class: 'topbar-title' }, '零件')),
    h('div', { class: 'topbar-right' }, gpuChip, detChip),
  );

  const page = h('main', { id: 'page', class: 'page' });
  const mainWrap = h('div', { class: 'main-wrap' }, topbar, page);
  const shell = h('div', { id: 'app-shell' }, sidebar, mainWrap);
  document.getElementById('app')?.appendChild(shell);

  window.addEventListener('hashchange', renderRoute);
  window.addEventListener('unhandledrejection', (e) => {
    toast('运行异常: ' + String((e.reason as Error)?.message ?? e.reason), 'err', 5000);
  });
}

async function boot(): Promise<void> {
  buildShell();
  const splash = h('div', { id: 'boot-splash' },
    h('div', { class: 'boot-spinner' }),
    h('div', {}, '正在加载五个测试零件与 STL 切片管线…'),
  );
  document.getElementById('app')?.appendChild(splash);
  try {
    await store.initParts();
  } catch (e) {
    console.error(e);
    toast('零件加载异常, 使用内置网格: ' + (e as Error).message, 'err', 5000);
  }
  splash.remove();
  booted = true;
  if (!location.hash) location.hash = '#/parts';
  renderRoute();
}

void boot();
