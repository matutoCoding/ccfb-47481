// ============================================================
// 构建准备: 零件摆放变换 -> 落板 -> 支撑生成; 以及单层路径复算。
// 热仿真内核与 UI (预览 / 熔池动画) 共用同一套确定性准备逻辑。
// ============================================================

import type { MeshData, PlacementConfig, ScanConfig, Bounds, LayerPaths } from './types';
import { rotateTris, seatOnPlate } from './mathutil';
import { buildSupports, type SupportBuild } from './support';
import { sliceMeshAtZ, buildLayerPaths } from './slicer';

export interface PreparedBuild {
  part: MeshData;
  /** 旋转 + 落板后的零件三角形 (minZ=0, XY 居中) */
  placedTris: Float32Array;
  bounds: Bounds;
  support: SupportBuild;
  supportTris: Float32Array | null;
}

/** 对零件施加摆放方案并生成支撑 */
export function prepareBuild(part: MeshData, placement: PlacementConfig): PreparedBuild {
  const rotated = rotateTris(part.tris, placement.rotX, placement.rotY, placement.rotZ);
  const seated = seatOnPlate(rotated);
  const support = buildSupports(seated.tris, placement);
  return {
    part,
    placedTris: seated.tris,
    bounds: seated.bounds,
    support,
    supportTris: support.mesh ? support.mesh.tris : null,
  };
}

/** 第 l 层 (0-based) 的层中高度 */
export function layerMidZ(zMax: number, layerCount: number, l: number): number {
  const dz = zMax / layerCount;
  return (l + 0.5) * dz;
}

/** 复算某一层的扫描路径 (UI 熔池动画 / 路径预览用, 与内核同函数) */
export function pathsForLayer(
  prepared: PreparedBuild,
  scan: ScanConfig,
  layerIndex: number,
  layerCount: number,
): LayerPaths {
  const z = layerMidZ(prepared.bounds.maxZ, layerCount, layerIndex);
  const segP = sliceMeshAtZ(prepared.placedTris, z);
  const segS = prepared.supportTris ? sliceMeshAtZ(prepared.supportTris, z) : null;
  return buildLayerPaths(segP, scan, layerIndex, segS);
}

/** 自然层数 (按名义层厚) */
export function naturalLayerCount(zMax: number, layerThickness: number): number {
  return Math.max(1, Math.round(zMax / layerThickness));
}
