// 工艺卡导出：生成自包含、可打印的 HTML 工艺卡与 JSON
import type { RunSummary, SchemeMetric } from './types';
import type { AppState } from '../ui/store';
import { MATERIALS, getMaterial, volumetricEnergyDensity } from './materials';
import { downloadText } from './util';

export interface CardData {
  state: AppState;
  partName: string;
  partDims: string;
  triCount?: number;
  run?: RunSummary | null;
  compare?: SchemeMetric[] | null;
  determinism?: { equal: boolean; hashA: string; hashB: string } | null;
}

function esc(s: unknown): string {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!) as string);
}

export function buildProcessCardHtml(d: CardData): string {
  const { state: s } = d;
  const m = getMaterial(s.params.materialId);
  const ved = volumetricEnergyDensity(s.params, m);
  const now = new Date();
  const dateStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  const cardId = `LPBF-${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}-${Math.floor(Math.random() * 9000 + 1000)}`;
  const p = s.params;
  const run = d.run;
  const riskColor = run ? (run.riskScore >= 70 ? '#c0392b' : run.riskScore >= 45 ? '#d68910' : '#1e8449') : '#555';

  const strategyName = p.strategy === 'stripe' ? '条带扫描' : p.strategy === 'chess' ? '棋盘扫描' : '轮廓扫描';
  const supportName = s.support.type === 'none' ? '无支撑' : s.support.type === 'pillar' ? '柱状支撑' : s.support.type === 'grid' ? '网格支撑' : '块状支撑';

  const paramRows: [string, string][] = [
    ['材料', `${m.name}（${m.id}）`],
    ['激光功率', `${p.power} W`],
    ['扫描速度', `${p.speed} mm/s`],
    ['层厚', `${p.layerThickness} mm`],
    ['扫描间距', `${p.hatchSpacing} mm`],
    ['扫描策略', strategyName],
    ['条带宽度 / 棋盘岛尺寸', `${p.stripeWidth} / ${p.chessSize} mm`],
    ['轮廓道数 / 内偏', `${p.contourPasses} 道 / ${p.contourOffset} mm`],
    ['层间旋转角', `${p.layerRotation}°`],
    ['激光吸收率', `${(p.efficiency > 0 ? p.efficiency : m.absorptivity) * 100 | 0}%`],
    ['基板预热', `${p.preheat > 0 ? p.preheat : m.defaultPreheat} °C`],
    ['层间铺粉时间', `${p.recoatTime} s`],
    ['体能量密度 VED', `${ved.toFixed(1)} J/mm³（推荐 ${m.vedOpt}，窗口 ${m.vedMin}–${m.vedMax}）`],
    ['仿真网格', `${s.grid}×${s.grid} / 工作台 ${s.plateSize} mm`],
  ];
  const placeRows: [string, string][] = [
    ['摆放方案', s.placement.name || '自定义'],
    ['旋转 X / Y / Z', `${s.placement.rotX}° / ${s.placement.rotY}° / ${s.placement.rotZ}°`],
    ['工作台平移 X / Y', `${s.placement.tx} / ${s.placement.ty} mm`],
    ['支撑', `${supportName}（间距 ${s.support.spacing} mm，宽 ${s.support.width} mm）`],
  ];

  const resultBlock = run ? `
    <table class="kv">
      <tr><th>推演层数</th><td>${run.layers} 层</td><th>计算耗时</th><td>${(run.totalComputeMs / 1000).toFixed(1)} s</td></tr>
      <tr><th>全域最高温</th><td>${run.maxTAll} °C</td><th>最大温度梯度</th><td>${run.maxGradAll} °C/mm</td></tr>
      <tr><th>过热层数</th><td>${run.overLayers}</td><th>未熔合层数</th><td>${run.lofLayers}</td></tr>
      <tr><th>综合风险评分</th><td style="color:${riskColor};font-weight:700">${run.riskScore} / 100</td><th>结果哈希</th><td class="mono">${run.hash}</td></tr>
    </table>
    <p class="note">确定性校验：同参数重复推演哈希${d.determinism?.equal ? `一致（${esc(d.determinism.hashA)} == ${esc(d.determinism.hashB)}）` : '未执行/不一致'}。</p>
  ` : '<p class="note">尚未执行热仿真，本卡仅包含工艺设定。</p>';

  const compareBlock = d.compare && d.compare.length > 1 ? `
    <h3>摆放方案对比</h3>
    <table class="grid">
      <thead><tr><th>方案</th><th>层数</th><th>最高温 °C</th><th>最大梯度 °C/mm</th><th>过热层</th><th>未熔合格层</th><th>风险</th><th>哈希</th></tr></thead>
      <tbody>
        ${d.compare.map((c) => `<tr>
          <td>${esc(c.schemeName)}</td><td>${c.layers}</td><td>${c.maxT}</td><td>${c.maxGrad}</td>
          <td>${c.overLayers}</td><td>${c.lofCellsTotal}</td>
          <td><b style="color:${c.riskScore >= 70 ? '#c0392b' : c.riskScore >= 45 ? '#d68910' : '#1e8449'}">${c.riskScore}</b></td>
          <td class="mono">${c.hash}</td></tr>`).join('')}
      </tbody>
    </table>` : '';

  const advices: string[] = [];
  if (run) {
    if (run.riskScore >= 70 || run.overLayers > run.layers * 0.3) advices.push('热累积/过热风险高：建议降低激光功率或提高扫描速度、增大层间冷却，薄壁区改用轮廓+小能量并加强支撑散热。');
    if (run.lofLayers > run.layers * 0.3) advices.push('未熔合风险高：建议提高体能量密度（增功率/降速度/减小扫描间距或层厚），检查条带/棋盘搭接率。');
    if (run.maxGradAll > 300) advices.push(`最大梯度 ${run.maxGradAll} °C/mm 偏高：翘曲/开裂风险大，建议调整摆放方向（降低悬垂与长扫描道）、增加支撑或预热基板。`);
    if (ved > m.vedMax) advices.push(`VED ${ved.toFixed(1)} 超出 ${m.id} 推荐上限 ${m.vedMax}，易匙孔/过热。`);
    if (ved < m.vedMin) advices.push(`VED ${ved.toFixed(1)} 低于 ${m.id} 推荐下限 ${m.vedMin}，易未熔合。`);
    if (advices.length === 0) advices.push('当前参数组合在降阶模型中处于可控区间，建议按工艺卡执行首件并结合熔池监控验证。');
  } else {
    advices.push('执行逐层热仿真后，系统将给出过热/未熔合预警与参数建议。');
  }

  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>工艺卡 ${cardId}</title>
  <style>
    * { box-sizing: border-box; }
    body { font-family: "Microsoft YaHei", "PingFang SC", system-ui, sans-serif; color: #1a2233; margin: 0; background: #eef1f6; padding: 24px; }
    .sheet { max-width: 900px; margin: 0 auto; background: #fff; padding: 40px 48px; box-shadow: 0 4px 24px rgba(20,40,80,.12); border-radius: 6px; }
    .top { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 3px solid #1f5fa8; padding-bottom: 16px; margin-bottom: 20px; }
    .top h1 { font-size: 22px; margin: 0 0 6px; color: #163a6b; }
    .top .sub { color: #5a6b85; font-size: 12px; }
    .card-id { text-align: right; font-size: 12px; color: #5a6b85; }
    .card-id b { font-size: 15px; color: #163a6b; }
    h2 { font-size: 15px; color: #163a6b; border-left: 4px solid #1f5fa8; padding-left: 8px; margin: 24px 0 10px; }
    h3 { font-size: 14px; color: #163a6b; margin: 18px 0 8px; }
    table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
    .kv th, .kv td, .grid th, .grid td { border: 1px solid #d4dce8; padding: 7px 10px; text-align: left; }
    .kv th { background: #f2f6fc; width: 18%; color: #33455f; font-weight: 600; }
    .grid th { background: #1f5fa8; color: #fff; font-weight: 600; }
    .grid td { text-align: center; }
    .grid td:first-child { text-align: left; }
    .mono { font-family: Consolas, monospace; font-size: 11.5px; }
    .note { font-size: 12px; color: #5a6b85; margin: 8px 0; }
    ul.adv { margin: 6px 0; padding-left: 20px; }
    ul.adv li { font-size: 12.5px; margin: 5px 0; line-height: 1.6; }
    .sign { display: flex; justify-content: space-between; margin-top: 36px; font-size: 12.5px; color: #33455f; }
    .sign div { border-top: 1px solid #9aa8bd; padding-top: 8px; width: 28%; text-align: center; }
    .foot { margin-top: 28px; border-top: 1px dashed #c3cddc; padding-top: 10px; font-size: 11px; color: #8494ab; }
    @media print { body { background: #fff; padding: 0; } .sheet { box-shadow: none; padding: 12mm; } }
  </style></head>
  <body><div class="sheet">
    <div class="top">
      <div><h1>激光选区熔化（LPBF）工艺卡</h1><div class="sub">熔池与层间温度仿真系统 · 降阶热模型预测 · 数据供工艺预判</div></div>
      <div class="card-id"><b>${cardId}</b><br/>生成时间 ${dateStr}</div>
    </div>
    <h2>一、零件信息</h2>
    <table class="kv">
      <tr><th>零件名称</th><td>${esc(d.partName)}</td><th>几何尺寸</th><td>${esc(d.partDims)}</td></tr>
      <tr><th>三角面数</th><td>${d.triCount ?? '—'}</td><th>切片层厚</th><td>${p.layerThickness} mm</td></tr>
    </table>
    <h2>二、摆放与支撑</h2>
    <table class="kv">${placeRows.map(([k, v]) => `<tr><th>${k}</th><td colspan="3">${esc(v)}</td></tr>`).join('')}</table>
    <h2>三、工艺参数</h2>
    <table class="kv">${paramRows.map(([k, v]) => `<tr><th>${k}</th><td colspan="3">${esc(v)}</td></tr>`).join('')}</table>
    <h2>四、热仿真结果</h2>
    ${resultBlock}
    ${compareBlock}
    <h2>五、预警与工艺建议</h2>
    <ul class="adv">${advices.map((a) => `<li>${esc(a)}</li>`).join('')}</ul>
    <div class="sign"><div>工艺工程师</div><div>仿真复核</div><div>批准</div></div>
    <div class="foot">本工艺卡由 LPBF 仿真系统基于确定性降阶热传导 + Rosenthal 熔池模型生成；同参数重复推演结果哈希一致。实际生产请以设备参数、熔池监控与首件检测为准。材料库：${MATERIALS.map((x) => x.name).join('、')}。</div>
  </div></body></html>`;
}

export function exportProcessCardHtml(d: CardData): void {
  const html = buildProcessCardHtml(d);
  const name = d.partName.replace(/[\\/:*?"<>|\s]+/g, '_');
  downloadText(`LPBF工艺卡_${name}_${Date.now()}.html`, html, 'text/html');
}

export function exportRecipeJson(state: AppState, run?: RunSummary | null): void {
  const payload = {
    kind: 'lpbf-recipe', version: 1, exportedAt: new Date().toISOString(),
    partId: state.partId, customPartName: state.customName,
    placement: state.placement, support: state.support, params: state.params,
    grid: state.grid, plateSize: state.plateSize, schemes: state.schemes,
    run: run ? { hash: run.hash, maxTAll: run.maxTAll, maxGradAll: run.maxGradAll, riskScore: run.riskScore, layers: run.layers } : null,
  };
  downloadText(`LPBF工艺方案_${state.partId}_${Date.now()}.json`, JSON.stringify(payload, null, 2), 'application/json');
}
