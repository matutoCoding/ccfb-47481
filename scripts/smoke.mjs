// 端到端冒烟：真实 Chrome 加载 dist，走查六个页面 + 1000层基准 + 一次完整推演 + 工艺库保存
// 运行：node scripts/smoke.mjs（需先 vite preview --port 4175）
import puppeteer from 'puppeteer-core';
import { mkdirSync } from 'node:fs';

const BASE = 'http://127.0.0.1:4175/#/';
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
mkdirSync('scripts/shots', { recursive: true });

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  protocolTimeout: 240000,
  args: [
    '--no-sandbox',
    '--disable-gpu',
    '--disable-gpu-sandbox',
    '--window-size=1600,1000',
  ],
});
const page = await browser.newPage();
await page.setViewport({ width: 1600, height: 1000 });

const consoleErrors = [];
const pageErrors = [];
page.on('console', (msg) => {
  if (msg.type() === 'error') consoleErrors.push(msg.text().slice(0, 500));
});
page.on('pageerror', (e) => pageErrors.push(String(e).slice(0, 800)));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clickByText = async (text, within = 'button') => {
  const handle = await page.evaluateHandle((t, sel) => {
    const els = [...document.querySelectorAll(sel)];
    return els.find((e) => e.textContent.includes(t));
  }, text, within);
  const el = handle.asElement();
  if (!el) throw new Error(`未找到按钮: ${text}`);
  await el.click();
};
const bodyText = () => page.evaluate(() => document.body.innerText);

try {
  // 1. 零件页
  await page.goto(BASE + 'parts', { waitUntil: 'networkidle0', timeout: 60000 });
  await sleep(2500);
  const navCount = await page.$$eval('.nav-btn', (e) => e.length);
  const partCards = await page.$$eval('.part-card', (e) => e.length);
  const gpuText = await page.$eval('.gpu-pill', (e) => e.textContent.trim());
  console.log(`[parts] nav=${navCount} partCards=${partCards} gpu="${gpuText}"`);
  await page.screenshot({ path: 'scripts/shots/01-parts.png' });
  if (navCount !== 6) throw new Error('导航按钮数量不为 6');
  if (partCards < 5) throw new Error(`零件卡片不足 5 个: ${partCards}`);

  // 2. 摆放页
  await page.goto(BASE + 'placement', { waitUntil: 'networkidle0' });
  await sleep(2000);
  const schemeChips = await page.$$eval('.scheme-chip', (e) => e.length);
  const viewerCanvas = await page.$('canvas');
  console.log(`[placement] schemeChips=${schemeChips} canvas=${!!viewerCanvas}`);
  await page.screenshot({ path: 'scripts/shots/02-placement.png' });
  if (schemeChips < 1) throw new Error('方案列表为空');

  // 3. 策略页（路径预览渲染）
  await page.goto(BASE + 'strategy', { waitUntil: 'networkidle0' });
  await sleep(2500);
  const pathStats = await page.$eval('.path-wrap', (e) => e.textContent.includes('扫描段数'));
  const vedText = await page.evaluate(() => document.body.innerText.match(/[\d.]+ J\/mm³/)?.[0]);
  console.log(`[strategy] pathStats=${pathStats} ved=${vedText}`);
  await page.screenshot({ path: 'scripts/shots/03-strategy.png' });

  // 4. 热仿真页 + 1000 层基准
  await page.goto(BASE + 'sim', { waitUntil: 'networkidle0' });
  await sleep(2000);
  await page.screenshot({ path: 'scripts/shots/04-sim-init.png' });
  console.log('[sim] 点击 1000 层性能基准…');
  await clickByText('1000 层性能基准');
  await page.waitForFunction(() => document.body.innerText.includes('1000 层墙钟'), { timeout: 180000 });
  await sleep(500);
  const benchLine = await page.evaluate(() => {
    const m = document.body.innerText.match(/1000 层墙钟[\s\S]{0,120}/);
    return m ? m[0].replace(/\n/g, ' ') : 'NOT FOUND';
  });
  console.log(`[benchmark] ${benchLine.slice(0, 160)}`);
  await page.screenshot({ path: 'scripts/shots/05-benchmark.png' });

  // 5. 完整推演（默认支架推荐 950 层，Worker 流式）
  console.log('[sim] 点击 开始逐层推演…');
  await clickByText('开始逐层推演');
  await page.waitForFunction(() => document.body.innerText.includes('结果哈希'), { timeout: 240000 });
  await sleep(1500);
  const runInfo = await page.evaluate(() => {
    const txt = document.body.innerText;
    const hash = txt.match(/结果哈希\s*([0-9a-f]{8})/)?.[1];
    const logDone = txt.match(/推演完成：(\d+) 层，引擎耗时 ([\d.]+)s，哈希 ([0-9a-f]+)/);
    const maxT = document.querySelectorAll('.stat-value')[0]?.textContent;
    return { hash, logDone: logDone?.slice(0, 4), maxT };
  });
  console.log(`[run] ${JSON.stringify(runInfo)}`);
  await page.screenshot({ path: 'scripts/shots/06-sim-done.png', fullPage: false });

  // 6. 熔池特写 tab
  await clickByText('熔池特写', '.tab-btn,button');
  await sleep(2500);
  await page.screenshot({ path: 'scripts/shots/07-pool.png' });

  // 7. 缺陷页
  await page.goto(BASE + 'defects', { waitUntil: 'networkidle0' });
  await sleep(2500);
  const riskNum = await page.$eval('.risk-ring-num', (e) => e.textContent).catch(() => 'N/A');
  const eventRows = await page.$$eval('.event-row', (e) => e.length);
  const maps = await page.$$eval('.defect-map-wrap canvas', (e) => e.length);
  console.log(`[defects] risk=${riskNum} events=${eventRows} maps=${maps}`);
  await page.screenshot({ path: 'scripts/shots/08-defects.png' });

  // 8. 工艺库：保存当前方案
  await page.goto(BASE + 'library', { waitUntil: 'networkidle0' });
  await sleep(1200);
  const before = await page.$$eval('.recipe-card, .card article, .grid .card', (e) => e.length);
  await clickByText('保存当前配置到工艺库');
  await sleep(1500);
  const recipeCount = await page.evaluate(async () => {
    const dbs = await indexedDB.databases();
    return dbs.map((d) => d.name);
  });
  const recipeText = await bodyText();
  const hasRecipe = recipeText.includes('我的工艺') || recipeText.includes('方案已保存');
  console.log(`[library] dbs=${JSON.stringify(recipeCount)} hasSaveFeedback=${hasRecipe}`);
  await page.screenshot({ path: 'scripts/shots/09-library.png' });

  // 9. 零件页 STL 导入流程（用内置件导出的 STL 不方便取；跳过文件上传，验证拖拽区存在）
  await page.goto(BASE + 'parts', { waitUntil: 'networkidle0' });
  const dropZone = await page.$('.drop-zone');
  console.log(`[parts] dropZone=${!!dropZone}`);

  console.log('\n==== SMOKE RESULT ====');
  console.log('consoleErrors:', consoleErrors.length);
  consoleErrors.slice(0, 15).forEach((e) => console.log('  CONSOLE.ERROR:', e));
  console.log('pageErrors:', pageErrors.length);
  pageErrors.slice(0, 10).forEach((e) => console.log('  PAGEERROR:', e));
  if (pageErrors.length > 0) process.exitCode = 1;
  console.log('SMOKE OK');
} catch (e) {
  console.error('SMOKE FAILED:', e);
  await page.screenshot({ path: 'scripts/shots/error.png' }).catch(() => {});
  console.log('consoleErrors:', consoleErrors.slice(0, 20));
  console.log('pageErrors:', pageErrors);
  process.exitCode = 1;
} finally {
  await browser.close();
}
