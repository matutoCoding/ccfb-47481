// 性能基准 + 标定扫描:
//  - 五个零件默认参数全流程计时 (含切片/路径/热求解)
//  - 悬臂梁 ~1000 层压力测试, 要求 1000 层 < 180s (目标远低于此)
//  - 功率/速度/层厚/网格分辨率扫描, 输出峰值温度与缺陷, 用于标定
// 运行: npm run bench
import { getTestPart, TEST_PARTS } from '../src/core/testParts';
import { getMaterial } from '../src/core/materials';
import { DEFAULT_SCAN, DEFAULT_PLACEMENT } from '../src/core/types';
import { runSimulation } from '../src/core/thermal';

function timeIt<T>(label: string, fn: () => T): T {
  const t0 = performance.now();
  const r = fn();
  const ms = performance.now() - t0;
  console.log(`  ${label.padEnd(46)} ${ms.toFixed(0).padStart(7)} ms`);
  return r;
}

console.log('=== 五零件默认配置 (条带策略, 含支撑, keepFrames=false) ===');
for (const def of TEST_PARTS) {
  const part = getTestPart(def.id);
  const mat = getMaterial(def.materialId);
  const scan = { ...DEFAULT_SCAN, ...mat.recommended, strategy: 'stripe' as const, gridQuality: 96 };
  const place = { ...DEFAULT_PLACEMENT, supportEnabled: true };
  const r = timeIt(`${def.name} (${mat.name})`, () =>
    runSimulation({ part, material: mat, placement: place, scan, keepFrames: false }));
  console.log(`    层数=${String(r.layerCount).padStart(5)} 网格=${r.nx}x${r.ny}  maxT=${r.maxTempAll.toFixed(0).padStart(5)}°C  grad=${r.maxGradAll.toFixed(1).padStart(7)}  Over=${String(r.totalOverCells).padStart(6)}  LoF=${String(r.totalLofCells).padStart(6)}  风险=${r.warpRisk}`);
}

console.log('\n=== 1000 层压力测试 (悬臂梁 / IN718 / 层厚 0.0416 -> 1000 层) ===');
{
  const part = getTestPart('part-cantilever');
  const mat = getMaterial('in718');
  const scan = { ...DEFAULT_SCAN, ...mat.recommended, layerThickness: 0.0416, gridQuality: 96 };
  const place = { ...DEFAULT_PLACEMENT, supportEnabled: false };
  const r = timeIt('1000 层完整推演 (同步内核)', () =>
    runSimulation({ part, material: mat, placement: place, scan, keepFrames: false }));
  const perLayer = r.elapsedMs / r.layerCount;
  console.log(`    实际层数=${r.layerCount}  每层=${perLayer.toFixed(2)}ms  外推 1000 层=${(perLayer * 1000 / 1000).toFixed(1)}s`);
  console.log(`    maxT=${r.maxTempAll.toFixed(0)}°C  maxGrad=${r.maxGradAll.toFixed(1)} K/mm  Over=${r.totalOverCells} LoF=${r.totalLofCells}  风险=${r.warpRisk}`);
  const budgetMs = 180_000;
  console.log(`    三分钟预算 180000ms: ${r.elapsedMs < budgetMs ? '✅ 达标 (余量 ' + ((budgetMs - r.elapsedMs) / 1000).toFixed(1) + 's)' : '❌ 超时'}`);
}

console.log('\n=== 标定扫描: 支架 / Ti64 / 无支撑 / 64 网格 / 0.06 层厚 ===');
{
  const part = getTestPart('part-bracket');
  const mat = getMaterial('ti64');
  const place = { ...DEFAULT_PLACEMENT, supportEnabled: false };
  const base = { ...DEFAULT_SCAN, gridQuality: 64, layerThickness: 0.06 };
  const sweep = (key: 'power' | 'speed' | 'hatchSpacing' | 'layerThickness', values: number[]) => {
    console.log(`  -- ${key} --`);
    for (const v of values) {
      const r = runSimulation({ part, material: mat, placement: place, scan: { ...base, [key]: v } });
      console.log(`    ${key}=${String(v).padStart(7)} 层=${String(r.layerCount).padStart(4)} maxT=${r.maxTempAll.toFixed(0).padStart(5)} meanLate=${r.layers.slice(-1).reduce((s, m) => s + m.meanT, 0).toFixed(0).padStart(5)} grad=${r.maxGradAll.toFixed(1).padStart(7)} Over=${String(r.totalOverCells).padStart(5)} LoF=${String(r.totalLofCells).padStart(5)}`);
    }
  };
  sweep('power', [160, 220, 280, 340, 400]);
  sweep('speed', [600, 900, 1200, 1600]);
  sweep('hatchSpacing', [0.08, 0.12, 0.16, 0.22]);
  sweep('layerThickness', [0.03, 0.04, 0.06, 0.09]);

  console.log('  -- 策略对比 (同参数) --');
  for (const strategy of ['stripe', 'checker', 'contour'] as const) {
    const r = runSimulation({ part, material: mat, placement: place, scan: { ...base, strategy } });
    console.log(`    ${strategy.padEnd(9)} maxT=${r.maxTempAll.toFixed(0).padStart(5)} grad=${r.maxGradAll.toFixed(1).padStart(7)} Over=${r.totalOverCells} LoF=${r.totalLofCells} 路径总长=${r.layers.reduce((s, m) => s + m.pathLength, 0).toFixed(0)}mm`);
  }
}

console.log('\nbench done.');
