// 聚焦闭环冒烟：应用内导航（保留会话）→ 完整推演 → 缺陷页 → 事件跳转 → 摆放对比 → 工艺库
import puppeteer from 'puppeteer-core';
import { mkdirSync } from 'node:fs';

const BASE = 'http://127.0.0.1:4175/#/';
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
mkdirSync('scripts/shots', { recursive: true });

const browser = await puppeteer.launch({
  executablePath: CHROME, headless: true, protocolTimeout: 300000,
  args: ['--no-sandbox', '--disable-gpu', '--disable-gpu-sandbox', '--window-size=1600,1000'],
});
const page = await browser.newPage();
await page.setViewport({ width: 1600, height: 1000 });
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push((e.stack || String(e)).slice(0, 600)));
page.on('console', (m) => { if (m.type() === 'error') console.log('  CONSOLE.ERR:', m.text().slice(0, 300)); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clickNav = async (label) => {
  const h = await page.evaluateHandle((t) => [...document.querySelectorAll('.nav-btn')].find((e) => e.textContent.includes(t)), label);
  const el = h.asElement(); if (!el) throw new Error('nav not found ' + label);
  await el.click(); await sleep(800);
};
const clickBtn = async (text) => {
  const h = await page.evaluateHandle((t) => [...document.querySelectorAll('button')].find((e) => e.textContent.includes(t) && !e.disabled), text);
  const el = h.asElement(); if (!el) throw new Error('button not found/enabled: ' + text);
  await el.click();
};

try {
  await page.goto(BASE + 'parts', { waitUntil: 'networkidle0' });
  await sleep(1500);
  await clickNav('热仿真');
  await sleep(1500);
  // 完整推演（默认支架推荐 950 层）
  console.log('[sim] start run…');
  await clickBtn('开始逐层推演');
  await page.waitForFunction(() => [...document.querySelectorAll('.badge')].some((e) => e.textContent.includes('结果哈希')), { timeout: 240000 });
  await sleep(2000);
  const finalProgress = await page.$eval('#run-pct', (e) => e.textContent).catch(() => '?');
  const hash = await page.evaluate(() => [...document.querySelectorAll('.badge')].map((e) => e.textContent).find((t) => t.includes('结果哈希')));
  console.log(`[sim] done pct=${finalProgress} ${hash}`);
  await page.screenshot({ path: 'scripts/shots/s2-01-sim-done.png' });

  // 缺陷页（应用内导航，会话保留）
  await clickNav('缺陷预警');
  await sleep(2500);
  const risk = await page.$eval('.risk-ring-num', (e) => e.textContent).catch(() => 'N/A');
  const events = await page.$$eval('.event-row', (e) => e.length);
  const maps = await page.$$eval('.defect-map-wrap canvas', (e) => e.length);
  const advice = await page.$$eval('ul li', (e) => e.length);
  console.log(`[defects] risk=${risk} events=${events} maps=${maps} adviceItems=${advice}`);
  await page.screenshot({ path: 'scripts/shots/s2-02-defects.png' });
  if (risk === 'N/A' || maps < 3) throw new Error('缺陷页未渲染结果');

  // 点击第一个事件 → 跳仿真并定位层
  if (events > 0) {
    await page.click('.event-row');
    await sleep(2000);
    const route = await page.evaluate(() => location.hash);
    const layerLabel = await page.$eval('.layer-scrub .mono', (e) => e.textContent).catch(() => '?');
    console.log(`[event-jump] hash=${route} layer=${layerLabel}`);
    await page.screenshot({ path: 'scripts/shots/s2-03-event-jump.png' });
  }

  // 摆放页 → 方案对比
  await clickNav('摆放');
  await sleep(2000);
  console.log('[placement] run compare…');
  await clickBtn('运行方案对比');
  await page.waitForFunction(() => document.querySelectorAll('.table-wrap table.data tbody tr').length >= 2, { timeout: 240000 });
  await sleep(1500);
  const cmpRows = await page.$$eval('.table-wrap table.data tbody tr', (e) => e.length);
  const barCanvases = await page.$$eval('.grid.grid-3 canvas', (e) => e.length);
  console.log(`[compare] rows=${cmpRows} barCharts=${barCanvases}`);
  await page.screenshot({ path: 'scripts/shots/s2-04-compare.png', fullPage: true });

  // 工艺库保存
  await clickNav('工艺库');
  await sleep(1200);
  await clickBtn('保存当前配置到工艺库');
  await sleep(1800);
  const recipeCards = await page.$$eval('.library-grid .grid .card, .library-grid article', (e) => e.length);
  console.log(`[library] recipeCards=${recipeCards}`);
  await page.screenshot({ path: 'scripts/shots/s2-05-library.png' });

  console.log('\nSMOKE2 OK; pageErrors=', pageErrors.length);
  pageErrors.forEach((e) => console.log('STACK:', e.slice(0, 400)));
  if (pageErrors.length) process.exitCode = 1;
} catch (e) {
  console.error('SMOKE2 FAILED:', e.message);
  await page.screenshot({ path: 'scripts/shots/s2-error.png' }).catch(() => {});
  pageErrors.forEach((e) => console.log('STACK:', e.slice(0, 500)));
  process.exitCode = 1;
} finally {
  await browser.close();
}
