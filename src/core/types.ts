// ============================================================
// LPBF 仿真系统 — 核心类型定义
// 所有仿真内核模块只依赖这些纯数据类型, 不接触 DOM / WebGPU,
// 因此同一套内核可在浏览器主线程、Web Worker 与 Node 脚本中运行。
// ============================================================

/** 三维点 (mm) */
export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/** 二维点 (mm, 切片平面 XY) */
export interface Vec2 {
  x: number;
  y: number;
}

/**
 * 三角网格数据: positions 为扁平数组, 每 9 个 float 构成一个三角形
 * (v0.xyz, v1.xyz, v2.xyz), 单位 mm。
 */
export interface MeshData {
  id: string;
  name: string;
  /** 扁平三角形顶点, 长度 = 三角形数 * 9 */
  tris: Float32Array;
}

export interface Bounds {
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
}

// ------------------------------------------------------------
// 摆放方案
// ------------------------------------------------------------

export type SupportType = 'line' | 'grid' | 'block';

export interface PlacementConfig {
  /** 绕 X 轴倾角 (度): 控制零件前后倾倒 */
  rotX: number;
  /** 绕 Y 轴倾角 (度): 控制零件左右倾倒 */
  rotY: number;
  /** 绕 Z 轴旋转 (度): 零件在基板平面内的朝向 */
  rotZ: number;
  /** 是否生成支撑 */
  supportEnabled: boolean;
  /** 支撑形式: 线支撑 / 网格支撑 / 块状支撑 */
  supportType: SupportType;
  /** 支撑间距 (mm) */
  supportSpacing: number;
  /** 支撑柱/墙厚度 (mm) */
  supportWidth: number;
  /** 悬垂临界角 (度, 与基板平面夹角小于该值的朝下区域加支撑) */
  supportAngle: number;
  /** 支撑采样密度 0..1 */
  supportDensity: number;
}

export const DEFAULT_PLACEMENT: PlacementConfig = {
  rotX: 0,
  rotY: 0,
  rotZ: 0,
  supportEnabled: true,
  supportType: 'line',
  supportSpacing: 6,
  supportWidth: 0.9,
  supportAngle: 45,
  supportDensity: 0.8,
};

// ------------------------------------------------------------
// 扫描策略与工艺参数
// ------------------------------------------------------------

export type StrategyId = 'stripe' | 'checker' | 'contour';

export interface ScanConfig {
  /** 扫描策略 */
  strategy: StrategyId;
  /** 激光功率 W */
  power: number;
  /** 扫描速度 mm/s */
  speed: number;
  /** 名义层厚 mm */
  layerThickness: number;
  /** 填充间距 ( Hatch spacing ) mm */
  hatchSpacing: number;
  /** 基准扫描角 (度) */
  hatchAngle: number;
  /** 层间扫描角旋转 (度/层), 0 表示不旋转 */
  layerRotation: number;
  /** 条带宽度 mm (stripe) */
  stripeWidth: number;
  /** 棋盘岛尺寸 mm (checker) */
  islandSize: number;
  /** 轮廓道数 (contour) */
  contourCount: number;
  /** 轮廓内偏量 mm */
  contourOffset: number;
  /** 轮廓策略是否附带内部填充 */
  contourFill: boolean;
  /** 基板/预热温度 °C */
  preheat: number;
  /** 热场网格目标分辨率 (最长边细胞数) */
  gridQuality: number;
  /** 每层扩散松弛迭代次数 */
  diffusionIters: number;
}

export const DEFAULT_SCAN: ScanConfig = {
  strategy: 'stripe',
  power: 280,
  speed: 1000,
  layerThickness: 0.04,
  hatchSpacing: 0.12,
  hatchAngle: 0,
  layerRotation: 67,
  stripeWidth: 8,
  islandSize: 6,
  contourCount: 2,
  contourOffset: 0.06,
  contourFill: true,
  preheat: 120,
  gridQuality: 96,
  diffusionIters: 22,
};

// ------------------------------------------------------------
// 材料
// ------------------------------------------------------------

export interface MaterialPreset {
  id: string;
  name: string;
  /** 密度 kg/m^3 */
  density: number;
  /** 比热容 J/(kg·K) */
  cp: number;
  /** 导热系数 W/(m·K) */
  k: number;
  /** 熔点 (液相线附近) °C */
  tm: number;
  /** 沸点/汽化温度 °C */
  tv: number;
  /** 过热预警阈值 °C (接近匙孔/过烧) */
  tOver: number;
  /** 默认预热 °C */
  preheat: number;
  /** 推荐工艺 (填入扫描配置) */
  recommended: Pick<ScanConfig, 'power' | 'speed' | 'layerThickness' | 'hatchSpacing'>;
  /** UI 主题色 */
  color: string;
  description: string;
}

// ------------------------------------------------------------
// 仿真结果
// ------------------------------------------------------------

/** 单层指标 */
export interface LayerMetrics {
  layer: number;
  /** 该层实际层厚 mm */
  dz: number;
  z: number;
  /** 该层达到的最高温度 °C (层峰值场最大值) */
  maxT: number;
  /** 零件区域平均峰值温度 °C */
  meanT: number;
  /** 最大温度梯度 K/mm */
  maxGrad: number;
  /** 过热细胞数 */
  overheatCells: number;
  /** 未熔合细胞数 */
  lofCells: number;
  /** 达到熔点细胞数 */
  fusedCells: number;
  /** 零件区域细胞数 */
  partCells: number;
  /** 该层扫描路径总长度 mm */
  pathLength: number;
  /** 该层激光作用时间 s (路径长/速度) */
  scanTime: number;
  /** 该层翘曲代理指标 0..1 */
  warpIndex: number;
}

/** 单条扫描路径 (扁平 xy 点列) */
export interface ScanPath {
  /** 扁平坐标 [x0,y0,x1,y1,...] mm */
  pts: Float32Array;
  /** 0=填充 hatch 1=轮廓 contour 2=支撑 support */
  kind: 0 | 1 | 2;
}

export interface LayerPaths {
  paths: ScanPath[];
  totalLength: number;
}

export interface SimResult {
  /** 结果指纹 (增量 FNV, 覆盖全部层峰值场+缺陷+指标) — 同参数必须相同 */
  checksum: string;
  /** 输入配置指纹 (零件几何哈希 + 摆放 + 扫描 + 材料) */
  configFingerprint: string;
  partId: string;
  partName: string;
  materialId: string;
  placement: PlacementConfig;
  scan: ScanConfig;
  layerCount: number;
  /** 热网格 */
  nx: number;
  ny: number;
  dx: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  zMax: number;
  /** 每层指标 */
  layers: LayerMetrics[];
  /** 每层峰值温度场 (nx*ny, °C), 仅 keepFrames 时保留 */
  frames: Float32Array[] | null;
  /** 每层缺陷位掩码 (1=过热 2=未熔合 3=两者), 仅 keepFrames 时保留 */
  flags: Uint8Array[] | null;
  /** 跨层累计过热/未熔合次数 (Uint16, nx*ny) */
  overAccum: Uint16Array;
  lofAccum: Uint16Array;
  /** 是否曾经触发 (0/1) */
  everOver: Uint8Array;
  everLof: Uint8Array;
  maxTempAll: number;
  maxGradAll: number;
  totalOverCells: number;
  totalLofCells: number;
  /** 综合成型风险 0..100 */
  warpRisk: number;
  /** 风险分项 */
  riskComponents: {
    gradient: number;
    overheat: number;
    lof: number;
    overhang: number;
    accumulation: number;
  };
  /** 摆放/支撑分析 */
  placementAnalysis: PlacementAnalysis;
  /** 纯内核计算耗时 ms (不含 UI 等待) */
  elapsedMs: number;
  /** 实际使用的层厚 mm */
  effectiveLayerThickness: number;
}

export interface PlacementAnalysis {
  /** 旋转后包围盒 mm */
  bounds: Bounds;
  /** 平均层截面面积 mm² */
  avgLayerArea: number;
  /** 最大层截面面积 mm² */
  maxLayerArea: number;
  /** 最小层截面面积 mm² */
  minLayerArea: number;
  /** 朝下悬垂面积估计 mm² */
  overhangArea: number;
  /** 支撑数量 (柱/墙单元) */
  supportCount: number;
  /** 支撑体积估计 mm³ */
  supportVolume: number;
  /** 悬垂风险分 0..1 */
  overhangScore: number;
  /** 摆放方案的固有热质/梯度倾向说明 */
  footprintArea: number;
}

/** 对比方案中的一项 */
export interface CompareItem {
  label: string;
  placement: PlacementConfig;
  result: SimResult;
}

/** 工艺库记录 (IndexedDB) */
export interface RecipeRecord {
  id: string;
  name: string;
  note: string;
  createdAt: number;
  partId: string;
  partName: string;
  materialId: string;
  materialName: string;
  placement: PlacementConfig;
  scan: ScanConfig;
  configFingerprint: string;
  checksum: string;
  layerCount: number;
  maxTempAll: number;
  maxGradAll: number;
  warpRisk: number;
  totalOverCells: number;
  totalLofCells: number;
  elapsedMs: number;
  /** 工艺卡缩略图 dataURL (可选) */
  thumb?: string;
}
