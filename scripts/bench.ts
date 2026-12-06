/* 核心引擎基准 + 确定性自检（Node 运行：npm run bench） */
import { TEST_PARTS, getBuiltinMesh } from '../src/core/parts';
import { applyPlacement, computeBounds } from '../src/core/geometry';
import { computeMeltPool, runEngine } from '../src/core/thermal';
import { DEFAULT_PARAMS, getMaterial } from '../src/core/materials';
import { buildLayerScan } from '../src/core/scan';
import type { ProcessParams, SupportConfig } from '../src/core/types';

const line = (t: string): void => console.log(t);

function paramsFromRec(rec: { materialId: string; strategy: ProcessParams['strategy']; power: number; speed: number; hatch: number; lt: number }): ProcessParams {
  return {
    ...DEFAULT_PARAMS,
    materialId: rec.materialId, strategy: rec.strategy, power: rec.power, speed: rec.speed,
    hatchSpacing: rec.hatch, layerThickness: rec.lt,
  };
}

function runPart(partId: string, placement: { rotX: number; rotY: number; rotZ: number; tx: number; ty: number },
  params: ProcessParams, support: SupportConfig, N = 96) {
  const mesh = applyPlacement(getBuiltinMesh(partId), placement);
  return runEngine({ jobId: 'bench', partName: partId, mesh, params, support, grid: N, plateSize: 120, emitFields: false });
}

line('================ 零件几何 ================');
for (const p of TEST_PARTS) {
  const m = getBuiltinMesh(p.id);
  const b = computeBounds(m);
  line(`${p.id.padEnd(16)} tris=${String(m.indices.length / 3).padStart(6)} 尺寸=${b.size.x.toFixed(1)}×${b.size.y.toFixed(1)}×${b.size.z.toFixed(1)}mm 推荐层厚${p.recommend.lt}→${Math.ceil(b.size.z / p.recommend.lt - 1e-9)}层`);
}

line('\n================ 扫描路径抽查（燃烧室环 第1层，新缝合器） ================');
{
  const mesh = applyPlacement(getBuiltinMesh('combustor-ring'), { rotX: 0, rotY: 0, rotZ: 0, tx: 0, ty: 0 });
  for (const strat of ['stripe', 'chess', 'contour'] as const) {
    const params = { ...DEFAULT_PARAMS, strategy: strat };
    const path = buildLayerScan(mesh, 0, params, 120);
    line(`${strat.padEnd(8)} 段数=${String(path.vectorCount).padStart(5)} 总长=${path.totalLength.toFixed(0)}mm 轮廓${path.contourLength.toFixed(0)}/填充${path.infillLength.toFixed(0)}`);
  }
}

line('\n================ 确定性双跑（环 / stripe / 1000层 / N=96） ================');
const cfg1 = { ...DEFAULT_PARAMS, strategy: 'stripe' as const };
const tA = performance.now();
const r1 = runPart('combustor-ring', { rotX: 0, rotY: 0, rotZ: 0, tx: 0, ty: 0 }, cfg1, { type: 'none', spacing: 4, width: 0.8 });
const tB = performance.now();
const r2 = runPart('combustor-ring', { rotX: 0, rotY: 0, rotZ: 0, tx: 0, ty: 0 }, cfg1, { type: 'none', spacing: 4, width: 0.8 });
const tC = performance.now();
line(`第1次 ${((tB - tA) / 1000).toFixed(2)}s hash=${r1.hash} maxT=${r1.maxTAll} grad=${r1.maxGradAll} 风险=${r1.riskScore} over层=${r1.overLayers} lof层=${r1.lofLayers}`);
line(`第2次 ${((tC - tB) / 1000).toFixed(2)}s hash=${r2.hash}`);
line(`哈希一致: ${r1.hash === r2.hash ? 'PASS ✓' : 'FAIL ✗'}；逐层统计一致: ${r1.stats.map((s) => s.hash).join() === r2.stats.map((s) => s.hash).join() ? 'PASS ✓' : 'FAIL ✗'}`);

line('\n================ 五个零件推荐工艺 全量推演（N=96） ================');
for (const p of TEST_PARTS) {
  const params = paramsFromRec(p.recommend);
  const pres = p.orientationPresets[0];
  const support: SupportConfig = pres.support === 'none' ? { type: 'none', spacing: 4, width: 0.8 } : { type: pres.support, spacing: 4, width: 0.8 };
  const t0 = performance.now();
  const r = runPart(p.id, pres, params, support, 96);
  const t1 = performance.now();
  const overCells = r.overMap.reduce((a, b) => a + b, 0);
  const lofCells = r.lofMap.reduce((a, b) => a + b, 0);
  line(`${p.name.padEnd(8)} [${params.materialId}/${params.strategy.padEnd(7)} P${params.power} v${params.speed} h${params.hatchSpacing} t${params.layerThickness}] ` +
    `层=${String(r.layers).padStart(4)} 墙钟=${((t1 - t0) / 1000).toFixed(1)}s maxT=${String(r.maxTAll).padStart(7)} grad=${String(r.maxGradAll).padStart(6)} ` +
    `over格层=${String(Math.round(overCells)).padStart(6)} lof格层=${String(Math.round(lofCells)).padStart(6)} 风险=${String(r.riskScore).padStart(3)} hash=${r.hash}`);
}

line('\n================ 1000层性能基准（环 / 推荐 contour 210/850） ================');
{
  const params = paramsFromRec(TEST_PARTS[2].recommend);
  const t0 = performance.now();
  const r = runPart('combustor-ring', { rotX: 0, rotY: 0, rotZ: 0, tx: 0, ty: 0 }, params, { type: 'none', spacing: 4, width: 0.8 }, 96);
  const t1 = performance.now();
  line(`contour 1000层墙钟 ${((t1 - t0) / 1000).toFixed(2)}s（预算180s） hash=${r.hash} maxT=${r.maxTAll} 风险=${r.riskScore} over格层=${Math.round(r.overMap.reduce((a, b) => a + b, 0))} lof格层=${Math.round(r.lofMap.reduce((a, b) => a + b, 0))}`);
}

line('\n================ 参数极端工况分离度（环 stripe, N=96） ================');
const sweep: [string, Partial<ProcessParams>][] = [
  ['默认 200/800/h0.12/t0.04', {}],
  ['热 320W/500/h0.10/t0.05', { power: 320, speed: 500, hatchSpacing: 0.1, layerThickness: 0.05 }],
  ['冷 120W/1600/h0.20/t0.06', { power: 120, speed: 1600, hatchSpacing: 0.2, layerThickness: 0.06 }],
  ['过密高能 300/600/h0.08', { power: 300, speed: 600, hatchSpacing: 0.08 }],
];
for (const [label, over] of sweep) {
  const params = { ...cfg1, ...over };
  const r = runPart('combustor-ring', { rotX: 0, rotY: 0, rotZ: 0, tx: 0, ty: 0 }, params, { type: 'none', spacing: 4, width: 0.8 }, 96);
  line(`${label.padEnd(32)} 层=${String(r.layers).padStart(4)} maxT=${String(r.maxTAll).padStart(7)} grad=${String(r.maxGradAll).padStart(6)} ` +
    `over层=${String(r.overLayers).padStart(4)} lof层=${String(r.lofLayers).padStart(4)} 风险=${String(r.riskScore).padStart(3)} ${(r.totalComputeMs / 1000).toFixed(1)}s`);
}

line('\n================ 摆放对比（支架 三方案 + 支撑，N=96） ================');
const bracket = TEST_PARTS[0];
for (const p of bracket.orientationPresets) {
  const support: SupportConfig = p.support === 'none' ? { type: 'none', spacing: 4, width: 0.8 } : { type: p.support, spacing: 4, width: 0.8 };
  const params = paramsFromRec(bracket.recommend);
  const t0 = performance.now();
  const r = runPart('aero-bracket', { rotX: p.rotX, rotY: p.rotY, rotZ: p.rotZ, tx: p.tx, ty: p.ty }, params, support, 96);
  const t1 = performance.now();
  line(`${p.name.padEnd(20)} 层=${String(r.layers).padStart(4)} 墙钟=${((t1 - t0) / 1000).toFixed(1)}s maxT=${String(r.maxTAll).padStart(7)} grad=${String(r.maxGradAll).padStart(6)} ` +
    `over层=${String(r.overLayers).padStart(4)} lof层=${String(r.lofLayers).padStart(4)} 风险=${String(r.riskScore).padStart(3)} hash=${r.hash}`);
}

line('\n================ 熔池解析模型（默认参数） ================');
for (const mid of ['316L', 'Ti6Al4V', 'AlSi10Mg', 'In718']) {
  const params = { ...DEFAULT_PARAMS, materialId: mid };
  const pool = computeMeltPool(params, getMaterial(mid));
  line(`${mid.padEnd(10)} 峰估≈${pool.peakT.toFixed(0)}°C L=${pool.length.toFixed(2)} W=${pool.width.toFixed(2)} D=${pool.depth.toFixed(2)}mm 轮廓点=${pool.contour.length}`);
}
line('\nBENCH DONE');
