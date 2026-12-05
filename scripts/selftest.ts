// 内核自检:
//  1) 五个零件切片在若干层都能得到非空掩膜与路径
//  2) 同参数连续两次仿真 checksum 完全一致 (确定性铁律)
//  3) 关键参数趋势正确 (功率↑ -> 最高温↑; 速度↑ -> 最高温↓)
//  4) 摆放方向确实改变最高梯度
// 运行: npm run selftest
import { TEST_PARTS, getTestPart } from '../src/core/testParts';
import { parseSTL } from '../src/core/stl';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { MATERIALS, getMaterial } from '../src/core/materials';
import { DEFAULT_SCAN, DEFAULT_PLACEMENT } from '../src/core/types';
import { prepareBuild, pathsForLayer } from '../src/core/build';
import { sliceMeshAtZ } from '../src/core/slicer';
import { runSimulation, computeMeltPool } from '../src/core/thermal';

let failures = 0;
const ok = (cond: boolean, msg: string) => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}`);
  if (!cond) failures++;
};

// ---- 1) STL 往返: 生成的 public STL 可被解析 ----
console.log('\n[1] STL 文件解析与切片');
for (const def of TEST_PARTS) {
  const stlPath = resolve('public/parts', `${def.id}.stl`);
  let parsed;
  try {
    const buf = readFileSync(stlPath);
    parsed = parseSTL(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer, def.id, def.name);
  } catch (e) {
    console.log(`  (跳过 ${def.id}: ${(e as Error).message}; 请先 npm run gen-parts)`);
    continue;
  }
  ok(parsed.tris.length === def.build().tris.length, `${def.name} STL 三角形数一致 (${parsed.tris.length / 9})`);

  const prepared = prepareBuild(parsed, { ...DEFAULT_PLACEMENT, supportEnabled: false });
  const zMax = prepared.bounds.maxZ;
  let nonEmpty = 0;
  let pathOk = 0;
  const layers = 12;
  for (let l = 0; l < layers; l++) {
    const z = ((l + 0.5) / layers) * zMax;
    const seg = sliceMeshAtZ(prepared.placedTris, z);
    if (seg.length >= 4) nonEmpty++;
    const lp = pathsForLayer(prepared, { ...DEFAULT_SCAN, layerThickness: zMax / 200 }, l, 200);
    if (lp.paths.length > 0) pathOk++;
  }
  ok(nonEmpty >= layers - 2, `${def.name} 抽样 ${layers} 层切片非空 (${nonEmpty}/${layers}), zMax=${zMax.toFixed(1)}mm`);
  ok(pathOk >= layers - 2, `${def.name} 扫描路径生成 (${pathOk}/${layers} 层有路径)`);
}

// ---- 2) 确定性: 同参数两次运行指纹一致, 且帧字节一致 ----
console.log('\n[2] 确定性 (同参数结果必须一致)');
{
  const part = getTestPart('part-cantilever');
  const mat = getMaterial('in718');
  const scan = { ...DEFAULT_SCAN, gridQuality: 72 };
  const place = { ...DEFAULT_PLACEMENT, supportEnabled: true };
  const r1 = runSimulation({ part, material: mat, placement: place, scan, keepFrames: true });
  const r2 = runSimulation({ part, material: mat, placement: place, scan, keepFrames: true });
  ok(r1.checksum === r2.checksum, `两次运行 checksum 一致 (${r1.checksum})`);
  let framesSame = r1.frames!.length === r2.frames!.length;
  if (framesSame) {
    for (let i = 0; i < r1.frames!.length; i++) {
      const a = r1.frames![i], b = r2.frames![i];
      for (let k = 0; k < a.length; k++) if (a[k] !== b[k]) { framesSame = false; break; }
      if (!framesSame) break;
    }
  }
  ok(framesSame, `全部 ${r1.frames!.length} 层峰值场逐浮点一致`);
  console.log(`    层数=${r1.layerCount}  耗时=${r1.elapsedMs}ms  maxT=${r1.maxTempAll.toFixed(0)}°C  maxGrad=${r1.maxGradAll.toFixed(1)} K/mm  风险=${r1.warpRisk}`);
}

// ---- 3) 参数趋势 ----
console.log('\n[3] 参数响应趋势');
{
  const part = getTestPart('part-bracket');
  const mat = getMaterial('ti64');
  const base = { ...DEFAULT_SCAN, gridQuality: 64, layerThickness: 0.06 };
  const place = { ...DEFAULT_PLACEMENT, supportEnabled: false };
  const lowP = runSimulation({ part, material: mat, placement: place, scan: { ...base, power: 180 } });
  const highP = runSimulation({ part, material: mat, placement: place, scan: { ...base, power: 360 } });
  ok(highP.maxTempAll > lowP.maxTempAll * 1.15, `功率 180->360W 最高温上升 (${lowP.maxTempAll.toFixed(0)} -> ${highP.maxTempAll.toFixed(0)})`);

  const slowV = runSimulation({ part, material: mat, placement: place, scan: { ...base, speed: 700 } });
  const fastV = runSimulation({ part, material: mat, placement: place, scan: { ...base, speed: 1600 } });
  ok(slowV.maxTempAll > fastV.maxTempAll * 1.15, `速度 700->1600 最高温下降 (${slowV.maxTempAll.toFixed(0)} -> ${fastV.maxTempAll.toFixed(0)})`);

  const fineH = runSimulation({ part, material: mat, placement: place, scan: { ...base, hatchSpacing: 0.09 } });
  const coarseH = runSimulation({ part, material: mat, placement: place, scan: { ...base, hatchSpacing: 0.2 } });
  ok(fineH.maxTempAll > coarseH.maxTempAll, `密间距 0.09 比疏 0.2 热输入更高 (${fineH.maxTempAll.toFixed(0)} vs ${coarseH.maxTempAll.toFixed(0)})`);

  // 极端低能 -> 未熔合应明显; 极端高能 -> 过热应出现
  const cold = runSimulation({ part, material: mat, placement: place, scan: { ...base, power: 120, speed: 1800, hatchSpacing: 0.22 } });
  const hot = runSimulation({ part, material: mat, placement: place, scan: { ...base, power: 420, speed: 600, hatchSpacing: 0.08 } });
  ok(cold.totalLofCells > 200, `低能参数触发大量未熔合 (LoF 细胞层累计=${cold.totalLofCells})`);
  ok(hot.totalOverCells > 50, `高能参数触发过热 (Over 细胞层累计=${hot.totalOverCells})`);
  console.log(`    冷态: LoF=${cold.totalLofCells} Over=${cold.totalOverCells} maxT=${cold.maxTempAll.toFixed(0)}`);
  console.log(`    热态: LoF=${hot.totalLofCells} Over=${hot.totalOverCells} maxT=${hot.maxTempAll.toFixed(0)}`);
}

// ---- 4) 摆放方向对比 ----
console.log('\n[4] 摆放方向敏感性 (同参数)');
{
  const part = getTestPart('part-cantilever');
  const mat = getMaterial('in718');
  const scan = { ...DEFAULT_SCAN, gridQuality: 72, layerThickness: 0.05 };
  const schemes: Array<[string, number, number]> = [
    ['平放 0°', 0, 0], ['倾斜 35°', 0, 35], ['竖放 90°', 90, 0],
  ];
  for (const [label, rx, ry] of schemes) {
    const r = runSimulation({
      part, material: mat, scan,
      placement: { ...DEFAULT_PLACEMENT, rotX: rx, rotY: ry, supportEnabled: false },
    });
    console.log(`    ${label.padEnd(8)} 层数=${String(r.layerCount).padStart(4)} maxT=${r.maxTempAll.toFixed(0).padStart(5)}°C maxGrad=${r.maxGradAll.toFixed(1).padStart(7)} K/mm 风险=${String(r.warpRisk).padStart(3)} 悬垂面积=${r.placementAnalysis.overhangArea.toFixed(0)}`);
  }
  const r0 = runSimulation({ part, material: mat, scan, placement: { ...DEFAULT_PLACEMENT, rotX: 0, rotY: 0, supportEnabled: false } });
  const r90 = runSimulation({ part, material: mat, scan, placement: { ...DEFAULT_PLACEMENT, rotX: 90, rotY: 0, supportEnabled: false } });
  ok(Math.abs(r0.maxGradAll - r90.maxGradAll) > 1 || r0.layerCount !== r90.layerCount, '不同方向产生不同梯度/层数');
  ok(r0.checksum !== r90.checksum, '不同方向指纹不同 (几何/路径不同)');
}

// ---- 5) 熔池解析模型合理性 ----
console.log('\n[5] Rosenthal 熔池尺寸');
for (const m of MATERIALS) {
  const pool = computeMeltPool(m, { ...DEFAULT_SCAN, ...m.recommended });
  console.log(`    ${m.name.padEnd(16)} 池长=${pool.length.toFixed(3)}mm 宽=${pool.width.toFixed(3)}mm 深=${pool.depth.toFixed(3)}mm α=${pool.alpha.toFixed(2)} mm²/s`);
  ok(pool.length > 0.1 && pool.length < 5, `${m.name} 熔池长度在合理区间 (${pool.length.toFixed(2)}mm)`);
}

console.log(`\n${failures === 0 ? '✅ 自检全部通过' : `❌ ${failures} 项失败`}`);
process.exit(failures === 0 ? 0 : 1);
