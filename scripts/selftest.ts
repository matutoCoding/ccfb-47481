/* 核心自检：几何/切片/路径/熔池/STL 往返/确定性。npm run test:core */
import assert from 'node:assert';
import { TEST_PARTS, getBuiltinMesh } from '../src/core/parts';
import { applyPlacement, computeBounds, parseSTL, meshToSTLBinary, sliceMesh, stitchLoops } from '../src/core/geometry';
import { buildLayerScan, previewLayerScan } from '../src/core/scan';
import { runEngine, computeMeltPool } from '../src/core/thermal';
import { DEFAULT_PARAMS, getMaterial } from '../src/core/materials';
import type { SupportConfig } from '../src/core/types';

let passed = 0;
const ok = (name: string, cond: boolean, extra = ''): void => {
  assert.ok(cond, `${name} 失败 ${extra}`);
  console.log(`  PASS  ${name} ${extra}`);
  passed++;
};

console.log('1) 五个测试零件构建与尺寸');
for (const p of TEST_PARTS) {
  const m = getBuiltinMesh(p.id);
  const b = computeBounds(m);
  ok(`零件 ${p.id}`, m.indices.length > 0 && b.size.z > 0, `tris=${m.indices.length / 3}`);
}

console.log('2) STL 二进制往返');
{
  const m = getBuiltinMesh('dogbone');
  const buf = meshToSTLBinary(m);
  const m2 = parseSTL(buf, 'roundtrip');
  ok('STL 三角面数一致', m2.indices.length === m.indices.length, `${m.indices.length / 3} == ${m2.indices.length / 3}`);
}

console.log('3) 切层与环缝合（燃烧室环第 1 层）');
{
  const mesh = applyPlacement(getBuiltinMesh('combustor-ring'), { rotX: 0, rotY: 0, rotZ: 0, tx: 0, ty: 0 });
  const seg = sliceMesh(mesh, 0.02);
  ok('切片产出线段', seg.length / 4 > 50, `segments=${seg.length / 4}`);
  const loops = stitchLoops(seg);
  ok('缝合出 2 个环（外/内）', loops.length === 2 && loops.every((l) => l.closed), `loops=${loops.length}`);
}

console.log('4) 三种扫描策略路径');
{
  const mesh = getBuiltinMesh('aero-bracket');
  for (const strat of ['stripe', 'chess', 'contour'] as const) {
    const params = { ...DEFAULT_PARAMS, strategy: strat };
    const path = buildLayerScan(mesh, 10, params, 120);
    ok(`策略 ${strat} 路径非空`, path.segments.length > 10, `segments=${path.vectorCount} len=${path.totalLength.toFixed(0)}`);
  }
  // 支撑：侧立 90° 支架存在悬垂，柱状支撑应生成 kind=4 段
  const rotated = applyPlacement(getBuiltinMesh('aero-bracket'), { rotX: 90, rotY: 0, rotZ: 0, tx: 0, ty: 0 });
  const supPath = previewLayerScan(rotated, 200, { ...DEFAULT_PARAMS, strategy: 'stripe' }, 120,
    { type: 'pillar', spacing: 4, width: 0.8 } as SupportConfig);
  ok('旋转悬垂件生成支撑路径(kind=4)', supPath.segments.some((s) => s.kind === 4), `supportLen=${supPath.supportLength.toFixed(0)}`);
  // 直立件无悬垂 → 无支撑锚点（正确行为）
  const upright = previewLayerScan(getBuiltinMesh('heat-sink'), 5, { ...DEFAULT_PARAMS, strategy: 'chess' }, 120,
    { type: 'pillar', spacing: 4, width: 0.8 } as SupportConfig);
  ok('直立散热格栅不误生成支撑', upright.supportLength === 0, `supportLen=${upright.supportLength.toFixed(0)}`);
}

console.log('5) 熔池模型量纲合理');
{
  const pool = computeMeltPool(DEFAULT_PARAMS, getMaterial('316L'));
  ok('熔池尺寸为正且在 LPBF 量级', pool.length > 0.2 && pool.width > 0.05 && pool.depth >= 0,
    `L=${pool.length.toFixed(2)} W=${pool.width.toFixed(2)} D=${pool.depth.toFixed(2)}`);
}

console.log('6) 确定性：狗骨 100 层双跑哈希一致');
{
  const mesh = applyPlacement(getBuiltinMesh('dogbone'), { rotX: 0, rotY: 0, rotZ: 0, tx: 0, ty: 0 });
  const params = { ...DEFAULT_PARAMS };
  const sup: SupportConfig = { type: 'none', spacing: 4, width: 0.8 };
  const r1 = runEngine({ jobId: 't1', partName: 'dog', mesh, params, support: sup, grid: 72, plateSize: 120, emitFields: false });
  const r2 = runEngine({ jobId: 't2', partName: 'dog', mesh, params, support: sup, grid: 72, plateSize: 120, emitFields: false });
  ok('哈希一致', r1.hash === r2.hash, `${r1.hash} == ${r2.hash}`);
  const sig = (r: typeof r1) => r.stats.map((s) => [s.maxT, s.meanT, s.maxGrad, s.p95Grad, s.meltCells, s.overCells, s.lofCells, s.maskCells, s.scanLength, s.hash].join(','));
  ok('逐层确定性字段一致', JSON.stringify(sig(r1)) === JSON.stringify(sig(r2)));
  ok('100 层快速完成(<30s)', r1.totalComputeMs < 30000, `${(r1.totalComputeMs / 1000).toFixed(1)}s`);
}

console.log(`\nSELFTEST ALL PASS (${passed} checks)`);
