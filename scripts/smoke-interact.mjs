// 交互冒烟 (CDP): 摆放页运行五方案对比 -> 截图/校验;
// 仿真页完成后保存工艺方案 -> 工艺库页校验记录。
// 用法: node scripts/smoke-interact.mjs [baseUrl]
import { spawn, execSync } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

const BASE = process.argv[2] ?? 'http://127.0.0.1:5190';
const EDGE = process.env.EDGE_PATH ?? 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 9223;
const PROFILE = process.env.TEMP + '\\edge-smoke-cdp2';
const OUT = resolve('.smoke');
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const edge = spawn(EDGE, [
  '--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`,
  '--no-first-run', '--no-default-browser-check', '--disable-extensions',
  '--enable-unsafe-webgpu', '--window-size=1600,1100', 'about:blank',
], { stdio: 'ignore' });

const errors = [];
async function http(path, method = 'GET') {
  const r = await fetch(`http://127.0.0.1:${PORT}${path}`, { method });
  return r.json();
}
for (let i = 0; i < 60; i++) { try { await http('/json/version'); break; } catch { await sleep(500); } }

const tab = await http(`/json/new?${encodeURIComponent(BASE + '/#/placement')}`, 'PUT').catch(() =>
  http(`/json/new?${encodeURIComponent(BASE + '/#/placement')}`));
const ws = new WebSocket(tab.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
let id = 0; const pending = new Map();
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return; }
  if (m.method === 'Runtime.exceptionThrown') errors.push('[exception] ' + (m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text));
  if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error' && !/favicon/i.test(m.params.entry.text)) errors.push('[log] ' + m.params.entry.text);
};
const send = (method, params = {}) => new Promise((resolve) => { const mid = ++id; pending.set(mid, resolve); ws.send(JSON.stringify({ id: mid, method, params })); });
await send('Runtime.enable'); await send('Page.enable'); await send('Log.enable');
async function evalJs(expr) {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.result?.exceptionDetails) return { __error: r.result.exceptionDetails.text };
  return r.result?.result?.value;
}
async function shot(name) {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  if (r.result?.data) { writeFileSync(resolve(OUT, name), Buffer.from(r.result.data, 'base64')); console.log('shot ->', name); }
}
const waitFor = async (fn, timeoutMs, label) => {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const v = await fn();
    if (v) return v;
    await sleep(1000);
  }
  throw new Error('等待超时: ' + label);
};

// ---- 1) 摆放对比 ----
console.log('等待摆放页…');
await waitFor(() => evalJs(`!!document.querySelector('.preset-bar') && document.querySelectorAll('.nav-item').length === 6`), 30000, 'placement page');
console.log('点击运行五方案对比…');
await evalJs(`document.querySelector('.compare-toolbar .btn-primary').click()`);
await waitFor(() => evalJs(`document.querySelectorAll('.compare-table-host table tbody tr, .data-table tbody tr').length >= 5`), 180000, 'compare rows');
await sleep(1500);
const cmpState = await evalJs(`(() => ({
  rows: [...document.querySelectorAll('.compare-card .data-table tbody tr, .card .data-table tbody tr')].slice(-5).map(tr => [...tr.querySelectorAll('td')].slice(0,6).map(td => td.textContent.trim())),
  chart: document.querySelectorAll('.compare-chart-wrap svg').length,
  recommend: document.querySelector('.recommend-banner')?.textContent?.trim() ?? '',
  status: document.querySelector('.compare-status')?.textContent ?? '',
}))()`);
console.log('COMPARE', JSON.stringify(cmpState, null, 2));
await shot('placement-compare.png');

// ---- 2) 仿真 + 保存工艺库 ----
console.log('进入热仿真页 (自动推演)…');
await send('Page.navigate', { url: BASE + '/#/sim' });
await waitFor(() => evalJs(`document.querySelectorAll('.summary-cards .stat-card').length >= 6 && /完成/.test(document.querySelector('.progress-text')?.textContent ?? '')`), 120000, 'sim done');
await sleep(2000);
console.log('打开保存弹窗…');
await evalJs(`[...document.querySelectorAll('.action-row .btn')].find(b => b.textContent.includes('保存到工艺库'))?.click()`);
await waitFor(() => evalJs(`!!document.querySelector('.modal-box .modal-input')`), 10000, 'save modal');
await evalJs(`(() => { const i = document.querySelector('.modal-box .modal-input'); i.value = '冒烟测试-支架方案'; i.dispatchEvent(new Event('input', {bubbles:true})); const t = document.querySelector('.modal-box .modal-textarea'); t.value = 'CDP 交互冒烟自动保存'; })()`);
await sleep(300);
await evalJs(`[...document.querySelectorAll('.modal-actions .btn')].find(b => b.textContent.trim() === '保存')?.click()`);
await waitFor(() => evalJs(`!document.querySelector('.modal-overlay')`), 15000, 'modal closed');
await sleep(1500);

console.log('进入工艺库…');
await send('Page.navigate', { url: BASE + '/#/library' });
await waitFor(() => evalJs(`document.querySelectorAll('.recipe-card').length >= 1`), 30000, 'recipe list');
await sleep(1000);
const libState = await evalJs(`(() => ({
  count: document.querySelectorAll('.recipe-card').length,
  name: document.querySelector('.recipe-card h3')?.textContent ?? '',
  tags: [...document.querySelectorAll('.recipe-card .recipe-tags .badge')].map(b => b.textContent),
  hasThumb: !!document.querySelector('.recipe-thumb img'),
  idb: 'ok',
}))()`);
console.log('LIBRARY', JSON.stringify(libState, null, 2));
await shot('library-saved.png');

// 缺陷页也截一张 (sim 结果在同一 JS 上下文? Page.navigate hash 不刷新 → store.sim 保留)
await send('Page.navigate', { url: BASE + '/#/defects' });
await sleep(2500);
await shot('defects-after.png');

console.log('\n交互错误:', errors.length);
errors.forEach((e) => console.log(e.slice(0, 400)));
ws.close();
try { execSync(`taskkill /PID ${edge.pid} /T /F`, { stdio: 'ignore' }); } catch {}
const ok = cmpState?.rows?.length >= 5 && libState?.count >= 1 && libState?.name === '冒烟测试-支架方案' && errors.length === 0;
console.log(ok ? '\n✅ 交互冒烟通过' : '\n❌ 交互冒烟有问题');
process.exit(ok ? 0 : 1);
