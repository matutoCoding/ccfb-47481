// ============================================================
// 工艺卡导出: 生成自包含 HTML 工艺卡 (含参数、仿真结论、缩略图),
// 通过 Blob 下载; 也支持导出 JSON 方案。
// ============================================================

import type { RecipeRecord } from '../core/types';

function esc(s: string | number | undefined): string {
  return String(s ?? '').replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);
}

function fmtDate(ts: number): string {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function riskColor(risk: number): string {
  if (risk >= 70) return '#e5484d';
  if (risk >= 40) return '#f5a524';
  return '#2fbf71';
}

/** 生成工艺卡 HTML 字符串 */
export function buildProcessCardHTML(r: RecipeRecord): string {
  const s = r.scan, p = r.placement;
  const strategyName = { stripe: '条带扫描', checker: '棋盘扫描', contour: '轮廓扫描' }[s.strategy];
  const supportName = { line: '线支撑', grid: '网格支撑', block: '块状支撑' }[p.supportType];
  const thumb = r.thumb ? `<img class="thumb" src="${r.thumb}" alt="温度场缩略图" />` : '';
  const riskC = riskColor(r.warpRisk);

  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"/>
<title>工艺卡 - ${esc(r.name)}</title>
<style>
  * { box-sizing: border-box; }
  body { font-family: "Microsoft YaHei", "PingFang SC", Arial, sans-serif; color: #1a2332; margin: 0; background: #e9edf3; }
  .page { max-width: 880px; margin: 24px auto; background: #fff; padding: 40px 48px; box-shadow: 0 4px 24px rgba(20,40,80,.12); }
  h1 { font-size: 24px; margin: 0 0 4px; letter-spacing: 2px; }
  .sub { color: #5b6b82; font-size: 13px; margin-bottom: 20px; border-bottom: 3px solid #0e7fa8; padding-bottom: 12px; }
  .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 20px; }
  h2 { font-size: 15px; color: #0e7fa8; border-left: 4px solid #0e7fa8; padding-left: 8px; margin: 22px 0 10px; }
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  td, th { border: 1px solid #d4dce8; padding: 7px 10px; text-align: left; }
  th { background: #f2f6fb; width: 38%; font-weight: 600; color: #33415c; }
  .metrics { display: flex; gap: 12px; flex-wrap: wrap; margin: 8px 0; }
  .metric { flex: 1; min-width: 120px; border: 1px solid #d4dce8; border-radius: 8px; padding: 10px 12px; background: #fafcff; }
  .metric .v { font-size: 20px; font-weight: 700; }
  .metric .k { font-size: 12px; color: #66788f; }
  .risk { color: #fff; background: ${riskC}; border-radius: 6px; padding: 2px 10px; font-weight: 700; }
  .thumb { width: 100%; max-width: 420px; border: 1px solid #d4dce8; border-radius: 8px; margin-top: 8px; }
  .note { white-space: pre-wrap; background: #fff8ec; border: 1px solid #f0ddb0; border-radius: 8px; padding: 10px 14px; font-size: 13px; line-height: 1.7; }
  .foot { margin-top: 28px; padding-top: 12px; border-top: 1px solid #d4dce8; color: #8a97ab; font-size: 11px; display: flex; justify-content: space-between; }
  .actions { margin: 18px 0; text-align: right; }
  button { background: #0e7fa8; color: #fff; border: 0; border-radius: 6px; padding: 9px 22px; font-size: 14px; cursor: pointer; }
  @media print { body { background: #fff; } .page { box-shadow: none; margin: 0; max-width: none; } .actions { display: none; } }
</style></head>
<body>
<div class="page">
  <div class="actions"><button onclick="window.print()">打印 / 另存 PDF</button></div>
  <h1>激光选区熔化 (LPBF) 工艺卡</h1>
  <div class="sub">LPBF SIM STUDIO · 确定性热仿真生成 · 指纹 ${esc(r.checksum.slice(0, 12))}</div>

  <div class="grid">
    <div>
      <h2>零件与材料</h2>
      <table>
        <tr><th>方案名称</th><td>${esc(r.name)}</td></tr>
        <tr><th>零件</th><td>${esc(r.partName)} <span style="color:#8a97ab">(${esc(r.partId)})</span></td></tr>
        <tr><th>材料</th><td>${esc(r.materialName)}</td></tr>
        <tr><th>导出时间</th><td>${fmtDate(r.createdAt)}</td></tr>
      </table>
      <h2>摆放与支撑</h2>
      <table>
        <tr><th>旋转 X / Y / Z</th><td>${p.rotX}° / ${p.rotY}° / ${p.rotZ}°</td></tr>
        <tr><th>支撑</th><td>${p.supportEnabled ? `${supportName} · 间距 ${p.supportSpacing}mm · 厚 ${p.supportWidth}mm · 临界角 ${p.supportAngle}°` : '无支撑'}</td></tr>
      </table>
    </div>
    <div>
      <h2>扫描工艺参数</h2>
      <table>
        <tr><th>扫描策略</th><td>${strategyName}</td></tr>
        <tr><th>激光功率</th><td>${s.power} W</td></tr>
        <tr><th>扫描速度</th><td>${s.speed} mm/s</td></tr>
        <tr><th>层厚</th><td>${(s.layerThickness * 1000).toFixed(0)} µm (${s.layerThickness} mm)</td></tr>
        <tr><th>填充间距</th><td>${s.hatchSpacing} mm</td></tr>
        <tr><th>扫描角 / 层间旋转</th><td>${s.hatchAngle}° / ${s.layerRotation}°</td></tr>
        <tr><th>条带宽度 / 岛尺寸</th><td>${s.stripeWidth} mm / ${s.islandSize} mm</td></tr>
        <tr><th>轮廓道数 / 内偏</th><td>${s.contourCount} 道 / ${s.contourOffset} mm${s.strategy === 'contour' ? (s.contourFill ? ' · 含填充' : ' · 仅轮廓') : ''}</td></tr>
        <tr><th>预热温度</th><td>${s.preheat} °C</td></tr>
      </table>
    </div>
  </div>

  <h2>仿真结论 (同参数确定性复现)</h2>
  <div class="metrics">
    <div class="metric"><div class="v">${r.layerCount}</div><div class="k">推演层数</div></div>
    <div class="metric"><div class="v">${r.maxTempAll.toFixed(0)} °C</div><div class="k">最高温度</div></div>
    <div class="metric"><div class="v">${r.maxGradAll.toFixed(1)} K/mm</div><div class="k">最大温度梯度</div></div>
    <div class="metric"><div class="v" style="color:#e5484d">${r.totalOverCells}</div><div class="k">过热细胞层累计</div></div>
    <div class="metric"><div class="v" style="color:#f5a524">${r.totalLofCells}</div><div class="k">未熔合细胞层累计</div></div>
    <div class="metric"><div class="v"><span class="risk">风险 ${r.warpRisk}</span></div><div class="k">综合成型风险 0-100</div></div>
  </div>
  ${thumb}
  <h2>工艺备注 / 预警说明</h2>
  <div class="note">${esc(r.note || '（无备注）')}</div>

  <div class="foot">
    <span>本工艺卡由 LPBF SIM STUDIO 简化热模型生成, 用于工艺前评估与方案对比, 不替代正式工艺认证与试验验证。</span>
    <span>指纹 ${esc(r.checksum)}</span>
  </div>
</div>
</body></html>`;
}

/** 触发浏览器下载文本文件 */
export function downloadText(filename: string, content: string, mime = 'text/html'): void {
  const blob = new Blob([content], { type: `${mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export function exportProcessCard(rec: RecipeRecord): void {
  const safe = rec.name.replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 40) || 'process-card';
  downloadText(`工艺卡_${safe}.html`, buildProcessCardHTML(rec), 'text/html');
}

export function exportRecipeJSON(rec: RecipeRecord): void {
  const safe = rec.name.replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 40) || 'recipe';
  downloadText(`工艺方案_${safe}.json`, JSON.stringify(rec, null, 2), 'application/json');
}
