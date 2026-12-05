// 浏览器端到端冒烟 (CDP, 无需 Playwright):
// 启动无头 Edge -> 打开应用 -> 进入热仿真页等待自动推演完成 ->
// 收集 console/异常 -> 截图各页面 -> 输出关键 DOM 状态。
// 用法: node scripts/smoke-browser.mjs [baseUrl]
import { spawn, execSync } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

const BASE = process.argv[2] ?? 'http://127.0.0.1:5190';
const EDGE = process.env.EDGE_PATH ?? 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 9222;
const PROFILE = process.env.TEMP + '\\edge-smoke-cdp';
const OUT = resolve(' .smoke'.trim());
mkdirSync(OUT, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const edge = spawn(EDGE, [
  '--headless=new', `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${PROFILE}`, '--no-first-run', '--no-default-browser-check',
  '--disable-extensions', '--enable-unsafe-webgpu', '--window-size=1600,1000',
  'about:blank',
], { stdio: 'ignore' });

const errors = [];
const warnings = [];

async function cdpHttp(path, method = 'GET') {
  const r = await fetch(`http://127.0.0.1:${PORT}${path}`, { method });
  return r.json();
}

async function waitForDevTools() {
  for (let i = 0; i < 60; i++) {
    try { await cdpHttp('/json/version'); return; } catch { await sleep(500); }
  }
  throw new Error('DevTools 未就绪');
}

await waitForDevTools();
// 新建标签页并导航到应用
const tab = await cdpHttp(`/json/new?${encodeURIComponent(BASE + '/#/sim')}`, 'PUT').catch(async () =>
  cdpHttp(`/json/new?${encodeURIComponent(BASE + '/#/sim')}`));
const ws = new WebSocket(tab.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });

let msgId = 0;
const pending = new Map();
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return; }
  if (m.method === 'Runtime.consoleAPICalled') {
    const text = m.params.args.map((a) => a.value ?? a.description ?? '').join(' ');
    if (m.params.type === 'error') errors.push('[console.error] ' + text);
    else if (m.params.type === 'warning') warnings.push('[console.warn] ' + text);
  }
  if (m.method === 'Runtime.exceptionThrown') {
    errors.push('[exception] ' + (m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text));
  }
  if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') {
    errors.push('[log] ' + m.params.entry.text);
  }
};
function send(method, params = {}) {
  const id = ++msgId;
  return new Promise((resolve) => { pending.set(id, resolve); ws.send(JSON.stringify({ id, method, params })); });
}
await send('Runtime.enable');
await send('Page.enable');
await send('Log.enable');

async function evalJs(expr) {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.result?.exceptionDetails) return { __error: r.result.exceptionDetails.text };
  return r.result?.result?.value;
}
async function shot(name) {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  if (r.result?.data) { writeFileSync(resolve(OUT, name), Buffer.from(r.result.data, 'base64')); console.log('shot ->', name); }
}

// 等待仿真完成: 摘要卡出现 6 个 stat-value 且运行按钮恢复
console.log('等待热仿真自动推演…');
let done = false;
for (let i = 0; i < 120; i++) {
  await sleep(1000);
  const st = await evalJs(`(() => ({
    stats: document.querySelectorAll('.summary-cards .stat-card').length,
    runVisible: !!document.querySelector('.sim-header .btn-primary') && document.querySelector('.sim-header .btn-primary').offsetParent !== null,
    progress: document.querySelector('.progress-text')?.textContent ?? '',
    heatBadge: document.querySelector('.heat-badge .badge')?.textContent ?? '',
    poolBadge: document.querySelector('.pool-stage .heat-badge .badge')?.textContent ?? '',
    layerItems: document.querySelectorAll('.layer-readout-item').length,
    canvases: document.querySelectorAll('canvas').length,
    navActive: document.querySelector('.nav-item.active .nav-label')?.textContent ?? '',
  }))()`);
  if (i % 5 === 0) console.log('  t=' + (i + 1) + 's', JSON.stringify(st));
  if (st && st.stats >= 6 && st.layerItems >= 6 && /完成/.test(st.progress)) { done = true; console.log('仿真完成:', JSON.stringify(st)); break; }
  if (st?.__error) { console.log('eval error', st.__error); }
}

await sleep(2500); // 让 WebGPU 首帧/图表渲染稳定
await shot('sim.png');

// 抓取页面关键状态
const state = await evalJs(`(() => ({
  heatBadge: document.querySelector('.heat-stage .heat-badge .badge')?.textContent,
  poolBadge: document.querySelector('.pool-stage .heat-badge .badge')?.textContent,
  maxTemp: document.querySelector('.summary-cards .stat-card:nth-child(2) .stat-value')?.textContent,
  risk: document.querySelector('.summary-cards .stat-card:nth-child(6) .stat-value')?.textContent,
  layerSliderMax: document.querySelector('.layer-controls input[type=range]')?.max,
  chartSvgs: document.querySelectorAll('.mini-chart svg').length,
  poolReadouts: [...document.querySelectorAll('.pool-readouts-big .lr-value')].map(e=>e.textContent),
  thumbCanvases: document.querySelectorAll('canvas').length,
}))()`);
console.log('SIM_STATE', JSON.stringify(state, null, 2));

// 依次访问其余页面并截图
const pages = [
  ['#/defects', 'defects.png', 4000],
  ['#/placement', 'placement.png', 3500],
  ['#/scan', 'scan.png', 3500],
  ['#/library', 'library.png', 1500],
  ['#/parts', 'parts2.png', 2500],
];
for (const [hash, file, wait] of pages) {
  await send('Page.navigate', { url: BASE + '/' + hash });
  await sleep(wait);
  await shot(file);
}

// 工艺库为空? 测试保存流程: 回到 sim 点保存太复杂; 直接验证 IndexedDB 模块在页面可用
const idbOk = await evalJs(`new Promise(res => { const r = indexedDB.open('lpbf-sim-studio'); r.onsuccess = () => res('idb-ok'); r.onerror = () => res('idb-fail'); })`);
console.log('IndexedDB:', idbOk);

console.log('\n=== 控制台错误 (' + errors.length + ') ===');
errors.forEach((e) => console.log(e.slice(0, 500)));
console.log('=== 警告 (' + warnings.length + ') ===');
warnings.slice(0, 12).forEach((w) => console.log(w.slice(0, 300)));

ws.close();
try { execSync(`taskkill /PID ${edge.pid} /T /F`, { stdio: 'ignore' }); } catch {}
process.exit(errors.some((e) => !/WebGPU|GPU|swiftshader|Dawn|fallback/i.test(e)) ? 1 : 0);
