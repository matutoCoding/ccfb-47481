// 核心类型定义 —— LPBF 仿真系统
// 所有坐标单位：毫米(mm)，温度：摄氏度(°C)，功率 W，速度 mm/s

/** 三角网格（STL 同构）：positions 为 xyz 交错顶点，indices 为三角形索引 */
export interface MeshData {
  id?: string;
  name: string;
  positions: Float32Array;
  indices: Uint32Array;
}

export interface Vec2 {
  x: number;
  y: number;
}

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/** 摆放方案：欧拉角(度，XYZ 顺序) + 板上平移(mm) */
export interface Placement {
  name: string;
  rotX: number; // 绕 X 轴倾斜
  rotY: number;
  rotZ: number; // 绕 Z 轴整体转向
  tx: number; // 工作台 X 平移
  ty: number; // 工作台 Y 平移
}

export type SupportType = 'none' | 'pillar' | 'grid' | 'block';

export interface SupportConfig {
  type: SupportType;
  spacing: number; // 支撑间距 mm（密度）
  width: number; // 支撑柱/壁宽度 mm
}

export type StrategyKind = 'stripe' | 'chess' | 'contour';

/** 工艺参数（激光 + 扫描策略 + 材料） */
export interface ProcessParams {
  materialId: string;
  power: number; // 激光功率 W
  speed: number; // 扫描速度 mm/s
  layerThickness: number; // 层厚 mm
  hatchSpacing: number; // 扫描间距 mm
  strategy: StrategyKind;
  stripeWidth: number; // 条带宽度 mm
  chessSize: number; // 棋盘岛尺寸 mm
  contourPasses: number; // 轮廓扫描道数
  contourOffset: number; // 轮廓内偏 mm/道
  layerRotation: number; // 层间图案旋转角(度)
  contourForInfill: boolean; // 条带/棋盘是否先扫轮廓
  recoatTime: number; // 层间铺粉/等待时间 s
  preheat: number; // 基板预热温度 °C（覆盖材料默认）
  efficiency: number; // 激光吸收率 0..1
}

export interface MaterialProps {
  id: string;
  name: string;
  density: number; // kg/m^3
  conductivity: number; // W/(m·K)
  cp: number; // J/(kg·K)
  meltTemp: number; // °C 熔点
  overheatTemp: number; // °C 过热/匙孔预警阈值
  boilTemp: number; // °C 沸点
  alpha: number; // mm^2/s 热扩散率 = k/(rho cp)*1e6
  vedMin: number; // J/mm^3 最低体能量密度
  vedOpt: number; // 推荐
  vedMax: number; // 最高
  defaultPreheat: number; // °C
  absorptivity: number; // 默认吸收率
  color: string;
}

export type ScanKind = 0 | 1 | 2 | 3 | 4;
// 0=轮廓 1=普通填充 2=条带 3=棋盘 4=支撑

export interface ScanSegment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  kind: ScanKind;
  group: number; // 条带/棋盘岛/轮廓道/支撑锚点 分组
}

export interface LayerScanPath {
  layer: number;
  z: number;
  segments: ScanSegment[];
  totalLength: number; // mm（激光开启长度）
  vectorCount: number;
  scanTime: number; // s = totalLength / speed（轮廓/支撑同速近似）
  contourLength: number;
  infillLength: number;
  supportLength: number;
}

/** 单层切片几何：平面 z 与三角网格求交得到的边界线段（扁平 [x1,y1,x2,y2,...]） */
export interface SliceLayer {
  z: number;
  segments: Float64Array;
}

export interface LayerStats {
  layer: number;
  z: number;
  maxT: number;
  meanT: number;
  maxGrad: number; // °C/mm
  p95Grad: number;
  meltCells: number;
  overCells: number;
  lofCells: number;
  maskCells: number;
  scanLength: number;
  scanTime: number;
  computeMs: number;
  hash: number;
}

export interface DefectEvent {
  layer: number;
  x: number; // mm 板坐标
  y: number;
  type: 'overheat' | 'lof' | 'gradient';
  severity: 'warning' | 'critical';
  value: number;
  threshold: number;
  message: string;
}

export interface RunSummary {
  jobId: string;
  partName: string;
  layers: number;
  grid: number;
  plateSize: number;
  totalComputeMs: number;
  hash: string;
  stats: LayerStats[];
  overMap: Float32Array; // 每格过热层数计数
  lofMap: Float32Array; // 每格未熔合层数计数
  peakMap: Float32Array; // 跨层最高温
  gradMap: Float32Array; // 跨层最大梯度
  maskAll: Uint8Array; // 任一层出现过的占据
  events: DefectEvent[];
  maxTAll: number;
  maxGradAll: number;
  overLayers: number;
  lofLayers: number;
  riskScore: number; // 0..100
  ved: number;
  finishedAt: number;
}

export interface LayerField {
  layer: number;
  T: Float32Array; // 层末温度场
  peak: Float32Array; // 层内峰值场
  mask: Uint8Array;
  over: Uint8Array;
  lof: Uint8Array;
}

export interface SimJobConfig {
  jobId: string;
  partName?: string;
  partSource: { kind: 'builtin'; id: string } | { kind: 'custom'; mesh: MeshData };
  placement: Placement;
  params: ProcessParams;
  support: SupportConfig;
  grid: number;
  plateSize: number;
  emitFields: boolean;
  /** 仅基准测试用：强制层数（通过层厚反算） */
  forceLayers?: number;
}

export interface SchemeEntry {
  id: string;
  name: string;
  placement: Placement;
  support: SupportConfig;
}

export interface SchemeMetric {
  schemeId: string;
  schemeName: string;
  layers: number;
  maxT: number;
  maxGrad: number;
  overLayers: number;
  lofCellsTotal: number;
  riskScore: number;
  computeMs: number;
  hash: string;
  ved: number;
}
