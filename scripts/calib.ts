// 标定扫描: 选择 SOURCE_CALIB 使五个零件在推荐参数下
// 峰值温度落在材料熔点~过热阈值之间, 缺陷率低; 极端参数仍能触发预警。
// 运行: npx tsx scripts/calib.ts
import { TEST_PARTS, getTestPart } from '../src/core/testParts';
import { getMaterial } from '../src/core/materials';
import { DEFAULT_SCAN, DEFAULT_PLACEMENT } from '../src/core/types';
import { runSimulation } from '../src/core/thermal';

const gains = [0.07, 0.1, 0.14, 0.18];
for (const gain of gains) {
  console.log(`\n================ calibGain = ${gain} ================`);
  for (const def of TEST_PARTS) {
    const part = getTestPart(def.id);
    const mat = getMaterial(def.materialId);
    const scan = { ...DEFAULT_SCAN, ...mat.recommended, gridQuality: 80 };
    const place = { ...DEFAULT_PLACEMENT, supportEnabled: true };
    const r = runSimulation({ part, material: mat, placement: place, scan, keepFrames: false, calibGain: gain });
    const cellLayers = r.layers.reduce((s, m) => s + m.partCells, 0);
    const overR = (r.totalOverCells / cellLayers) * 100;
    const lofR = (r.totalLofCells / cellLayers) * 100;
    const lateMean = r.layers.slice(-10).reduce((s, m) => s + m.meanT, 0) / 10;
    console.log(
      `${def.name.padEnd(10)} ${mat.id.padEnd(6)} L=${String(r.layerCount).padStart(4)} ` +
      `maxT=${r.maxTempAll.toFixed(0).padStart(5)} (tm=${mat.tm},tOver=${mat.tOver}) ` +
      `lateMean=${lateMean.toFixed(0).padStart(5)} grad=${r.maxGradAll.toFixed(0).padStart(4)} ` +
      `Over%=${overR.toFixed(2).padStart(6)} LoF%=${lofR.toFixed(2).padStart(6)} risk=${r.warpRisk}`,
    );
  }
}

// 选定 gain=0.016 后验证极端工况分离度
console.log('\n================ gain=0.016 工况分离度 (支架/Ti64) ================');
{
  const part = getTestPart('part-bracket');
  const mat = getMaterial('ti64');
  const place = { ...DEFAULT_PLACEMENT, supportEnabled: false };
  const base = { ...DEFAULT_SCAN, gridQuality: 64, layerThickness: 0.06 };
  const cases: Array<[string, typeof base]> = [
    ['推荐', { ...base, ...mat.recommended, layerThickness: 0.06 }],
    ['低能(冷)', { ...base, power: 120, speed: 1800, hatchSpacing: 0.22 }],
    ['高能(热)', { ...base, power: 420, speed: 600, hatchSpacing: 0.08 }],
    ['轮廓无填充', { ...base, strategy: 'contour' as const, contourFill: false }],
    ['棋盘', { ...base, strategy: 'checker' as const }],
  ];
  for (const [label, scan] of cases) {
    const r = runSimulation({ part, material: mat, placement: place, scan, calibGain: 0.1 });
    const cellLayers = r.layers.reduce((s, m) => s + m.partCells, 0);
    console.log(`${label.padEnd(12)} maxT=${r.maxTempAll.toFixed(0).padStart(5)} Over%=${((r.totalOverCells / cellLayers) * 100).toFixed(2).padStart(6)} LoF%=${((r.totalLofCells / cellLayers) * 100).toFixed(2).padStart(6)} grad=${r.maxGradAll.toFixed(0)} risk=${r.warpRisk}`);
  }
}
