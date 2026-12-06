// Hash 路由导航
export type RouteId = 'parts' | 'placement' | 'strategy' | 'sim' | 'defects' | 'library';

export const ROUTES: { id: RouteId; hash: string; label: string; icon: string }[] = [
  { id: 'parts', hash: '#/parts', label: '零件', icon: '🧊' },
  { id: 'placement', hash: '#/placement', label: '摆放', icon: '🧭' },
  { id: 'strategy', hash: '#/strategy', label: '扫描策略', icon: '〰️' },
  { id: 'sim', hash: '#/sim', label: '热仿真', icon: '🔥' },
  { id: 'defects', hash: '#/defects', label: '缺陷预警', icon: '⚠️' },
  { id: 'library', hash: '#/library', label: '工艺库', icon: '🗄️' },
];

export function currentRoute(): RouteId {
  const h = location.hash.replace(/^#\/?/, '').split('?')[0];
  const found = ROUTES.find((r) => r.id === h);
  return found?.id ?? 'parts';
}

export function navigate(hash: string): void {
  if (location.hash === hash) {
    // 同路由重复导航时强制触发
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  } else {
    location.hash = hash;
  }
  window.scrollTo({ top: 0 });
}
