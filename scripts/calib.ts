/* 增益/阈值标定：npm run calib（esbuild 打包后 node 运行） */
import { getBuiltinMesh } from '../src/core/parts';
import { applyPlacement } from '../src/core/geometry';
import { runEngine, overheatThreshold } from '../src/core/thermal';
import { DEFAULT_PARAMS, getMaterial } from '../src/core/materials';
import type { ProcessParams, SupportConfig } from '../src/core/types';

const mesh = applyPlacement(getBuiltinMesh('combustor-ring'), { rotX: 0, rotY: 0, rotZ: 0, tx: 0, ty: 0 });
const sup: SupportConfig = { type: 'none', spacing: 4, width: 0.8 };

function run(label: string, over: Partial<ProcessParams>, gain?: number, N = 96, maxLayers = 160) {
  const params: ProcessParams = { ...DEFAULT_PARAMS, strategy: 'stripe', ...over };
  const m = getMaterial(params.materialId);
  const r = runEngine({
    jobId: 'calib', partName: 'ring', mesh, params, support: sup, grid: N, plateSize: 120,
    maxLayers, heatGain: gain, emitFields: false,
  });
  console.log(
    `${label.padEnd(30)} g=${String(gain ?? 95).padStart(4)} N=${N} L=${String(r.layers).padStart(3)} ` +
    `maxT=${String(r.maxTAll).padStart(7)} (过阈值${Math.round(overheatThreshold(m))}) grad=${String(r.maxGradAll).padStart(6)} ` +
    `overL=${String(r.overLayers).padStart(3)} lofL=${String(r.lofLayers).padStart(3)} risk=${r.riskScore} ${(r.totalComputeMs / 1000).toFixed(1)}s`,
  );
  return r;
}

console.log('--- 增益扫描（默认 316L 200/800/h0.12/t0.04, 前160层）---');
for (const g of [55, 70, 85, 95, 110, 130]) run('default', {}, g);

console.log('\n--- 工况分离（gain=95, 前160层, N=96）---');
run('默认 200/800', {}, 95);
run('热 320/500/h0.10/t0.05', { power: 320, speed: 500, hatchSpacing: 0.1, layerThickness: 0.05 }, 95);
run('冷 120/1600/h0.20/t0.06', { power: 120, speed: 1600, hatchSpacing: 0.2, layerThickness: 0.06 }, 95);
run('中能 240/900/h0.12', { power: 240, speed: 900 }, 95);
run('低能密距 160/1200/h0.08', { power: 160, speed: 1200, hatchSpacing: 0.08 }, 95);

console.log('\n--- 材料差异（gain=95, 默认各材料推荐参数, 前160层）---');
run('Ti6Al4V 220/900/h0.11', { materialId: 'Ti6Al4V', power: 220, speed: 900, hatchSpacing: 0.11 }, 95);
run('AlSi10Mg 260/1100/h0.10', { materialId: 'AlSi10Mg', power: 260, speed: 1100, hatchSpacing: 0.1, layerThickness: 0.03 }, 95);
run('In718 190/750/h0.10', { materialId: 'In718', strategy: 'contour', power: 190, speed: 750, hatchSpacing: 0.1, layerThickness: 0.03 }, 95);

console.log('\n--- 网格分辨率（gain=95 默认, 前160层）---');
run('N=64', {}, 95, 64);
run('N=96', {}, 95, 96);
run('N=128', {}, 95, 128);
console.log('CALIB DONE');
