import type { MeshData, Vec2 } from './types';
import {
  boxMesh, circlePoints, cylinderMesh, extrudeProfile, loftMesh, mergeMeshes, rectPoints,
} from './geometry';

export interface TestPart {
  id: string;
  name: string;
  en: string;
  category: string;
  story: string;
  tags: string[];
  build: () => MeshData;
  /** 推荐默认工艺 */
  recommend: { materialId: string; strategy: 'stripe' | 'chess' | 'contour'; power: number; speed: number; hatch: number; lt: number };
  /** 摆放对比预设 */
  orientationPresets: { name: string; rotX: number; rotY: number; rotZ: number; tx: number; ty: number; support: 'none' | 'pillar' | 'grid' | 'block' }[];
}

const cache = new Map<string, MeshData>();

function buildBracket(): MeshData {
  // 底座法兰 72×48×6，4 个安装孔
  const baseOutline = rectPoints(72, 48);
  const baseHoles = [
    circlePoints(3.4, 24, -28, -17), circlePoints(3.4, 24, 28, -17),
    circlePoints(3.4, 24, -28, 17), circlePoints(3.4, 24, 28, 17),
  ];
  const base = extrudeProfile(baseOutline, baseHoles, 0, 6, { name: 'bracket-base' });
  // 立式腹板（XZ 剖面沿 Y 挤出，厚 10，位于 y=-19..-9），带 Ø20 减重窗
  const webProfile: Vec2[] = [
    { x: -36, y: 6 }, { x: 36, y: 6 }, { x: 36, y: 38 }, { x: -36, y: 38 },
  ];
  const windowHole = [circlePoints(10, 32, 0, 22)];
  const web = extrudeProfile(webProfile, windowHole, -19, -9, { axis: 'y', name: 'bracket-web' });
  // 两块三角加强筋（YZ 三角剖面沿 X 挤出，厚 4）
  const gussetProfile: Vec2[] = [
    { x: -19, y: 6 }, { x: -9, y: 6 }, { x: -9, y: 24 },
  ];
  const gL = extrudeProfile(gussetProfile, [], -2, 2, { axis: 'x', origin: { x: -24, y: 0, z: 0 }, name: 'gusset-L' });
  const gR = extrudeProfile(gussetProfile, [], -2, 2, { axis: 'x', origin: { x: 24, y: 0, z: 0 }, name: 'gusset-R' });
  return mergeMeshes([base, web, gL, gR], '航空支架 AeroBracket');
}

function buildBlade(): MeshData {
  const root = boxMesh(0, 0, 4, 26, 20, 8, 'blade-root');
  // 扭转翼型放样：14 个截面，弦长/厚度/扭角逐层变化
  const rings: { z: number; pts: Vec2[] }[] = [];
  const N = 22;
  const sections = 14;
  for (let s = 0; s < sections; s++) {
    const t = s / (sections - 1);
    const z = 8 + t * 46;
    const chord = 34 - t * 14;
    const thick = 7.5 - t * 4;
    const twist = ((20 - t * 32) * Math.PI) / 180; // +20° -> -12°
    const pts: Vec2[] = [];
    for (let i = 0; i < N; i++) {
      const a = (i / N) * Math.PI * 2;
      const lx = Math.cos(a) * chord * 0.5;
      const ly = Math.sin(a) * thick * 0.5 * (0.75 + 0.25 * Math.abs(Math.sin(a)));
      pts.push({
        x: lx * Math.cos(twist) - ly * Math.sin(twist),
        y: lx * Math.sin(twist) + ly * Math.cos(twist) + t * 2,
      });
    }
    rings.push({ z, pts });
  }
  const blade = loftMesh(rings, 'turbine-blade');
  return mergeMeshes([root, blade], '涡轮叶片 TurbineBlade');
}

function buildRing(): MeshData {
  // 燃烧室环：底法兰 + 薄壁筒，总高 40mm（层厚 0.04 => 恰好 1000 层，性能基准件）
  const flange = cylinderMesh(0, 0, 2.5, 37, 5, 56, { rInner: 27.5, name: 'ring-flange' });
  const tube = cylinderMesh(0, 0, 22.5, 30, 35, 64, { rInner: 27.5, name: 'ring-tube' });
  return mergeMeshes([flange, tube], '燃烧室环 CombustorRing');
}

function buildSink(): MeshData {
  const base = boxMesh(0, 0, 2, 64, 42, 4, 'sink-base');
  const parts: MeshData[] = [base];
  for (let i = 0; i < 9; i++) {
    const x = -24 + i * 6;
    parts.push(boxMesh(x, 0, 15, 1.4, 36, 22, `fin-${i}`));
  }
  return mergeMeshes(parts, '散热格栅 HeatSink');
}

function buildDogbone(): MeshData {
  // ASTM 狗骨拉伸试样：总长 84，夹持宽 22，标距宽 10，厚 4，夹持端 Ø6 孔
  const outline: Vec2[] = [
    { x: -42, y: -11 }, { x: -26, y: -11 }, { x: -22, y: -9 }, { x: -19, y: -6.5 },
    { x: -16, y: -5 }, { x: 16, y: -5 }, { x: 19, y: -6.5 }, { x: 22, y: -9 },
    { x: 26, y: -11 }, { x: 42, y: -11 }, { x: 42, y: 11 }, { x: 26, y: 11 },
    { x: 22, y: 9 }, { x: 19, y: 6.5 }, { x: 16, y: 5 }, { x: -16, y: 5 },
    { x: -19, y: 6.5 }, { x: -22, y: 9 }, { x: -26, y: 11 }, { x: -42, y: 11 },
  ];
  const holes = [circlePoints(3, 20, -34, 0), circlePoints(3, 20, 34, 0)];
  const body = extrudeProfile(outline, holes, 0, 4, { name: 'dogbone' });
  return body;
}

export const TEST_PARTS: TestPart[] = [
  {
    id: 'aero-bracket',
    name: '航空支架',
    en: 'Aero Bracket',
    category: '结构承力件',
    story: '同一支架平放与侧立，层截面、扫描长度和热累积完全不同——正是“换个方向就翘曲开裂”的典型件。含法兰孔、减重窗与加强筋。',
    tags: ['摆放敏感', '含孔/筋', '翘曲对比'],
    build: buildBracket,
    recommend: { materialId: 'Ti6Al4V', strategy: 'stripe', power: 185, speed: 1000, hatch: 0.12, lt: 0.04 },
    orientationPresets: [
      { name: '平放（法兰贴板）', rotX: 0, rotY: 0, rotZ: 0, tx: 0, ty: 0, support: 'none' },
      { name: '斜置 45°', rotX: 45, rotY: 0, rotZ: 0, tx: 0, ty: 0, support: 'pillar' },
      { name: '侧立 90°', rotX: 90, rotY: 0, rotZ: 0, tx: 0, ty: 0, support: 'grid' },
    ],
  },
  {
    id: 'turbine-blade',
    name: '涡轮叶片',
    en: 'Turbine Blade',
    category: '航空发动机',
    story: '扭转翼型逐层旋转、弦长收缩，轮廓扫描与层间 67° 旋转策略的最佳展示件；薄壁缘板易过热。',
    tags: ['扭转曲面', '轮廓策略', '层间旋转'],
    build: buildBlade,
    recommend: { materialId: 'In718', strategy: 'contour', power: 190, speed: 750, hatch: 0.1, lt: 0.03 },
    orientationPresets: [
      { name: '叶根朝下（常规）', rotX: 0, rotY: 0, rotZ: 0, tx: 0, ty: 0, support: 'none' },
      { name: '叶尖倾斜 30°', rotX: 30, rotY: 0, rotZ: 15, tx: 0, ty: 0, support: 'pillar' },
    ],
  },
  {
    id: 'combustor-ring',
    name: '燃烧室环',
    en: 'Combustor Ring',
    category: '薄壁环件',
    story: 'Ø60 薄壁筒 + 底法兰，总高 40mm：层厚 0.04 恰好 1000 层，是三分钟性能基准件；薄壁热累积易过热，轮廓策略首选。',
    tags: ['1000层基准', '薄壁', '过热'],
    build: buildRing,
    recommend: { materialId: '316L', strategy: 'contour', power: 210, speed: 850, hatch: 0.12, lt: 0.04 },
    orientationPresets: [
      { name: '直立（轴线 Z）', rotX: 0, rotY: 0, rotZ: 0, tx: 0, ty: 0, support: 'none' },
      { name: '横放（轴线 Y）', rotX: 90, rotY: 0, rotZ: 0, tx: 0, ty: 0, support: 'block' },
    ],
  },
  {
    id: 'heat-sink',
    name: '散热格栅',
    en: 'Heat Sink Fins',
    category: '薄壁格栅',
    story: '9 片 1.4mm 薄鳍片，扫描间距/能量不足时鳍片根部极易未熔合；棋盘策略可均衡岛间热累积。',
    tags: ['薄鳍片', '未熔合', '棋盘策略'],
    build: buildSink,
    recommend: { materialId: 'AlSi10Mg', strategy: 'chess', power: 200, speed: 1400, hatch: 0.12, lt: 0.04 },
    orientationPresets: [
      { name: '鳍片直立', rotX: 0, rotY: 0, rotZ: 0, tx: 0, ty: 0, support: 'none' },
      { name: '格栅侧卧', rotX: 90, rotY: 0, rotZ: 0, tx: 0, ty: 0, support: 'pillar' },
    ],
  },
  {
    id: 'dogbone',
    name: '拉伸试样',
    en: 'Dogbone Coupon',
    category: '力学试片',
    story: '标准狗骨试样，仅 100 层、几何简单，用于同参数一致性校验与工艺卡流程的快速回归。',
    tags: ['快速回归', '一致性校验', '标准试样'],
    build: buildDogbone,
    recommend: { materialId: '316L', strategy: 'stripe', power: 200, speed: 800, hatch: 0.12, lt: 0.04 },
    orientationPresets: [
      { name: '平铺', rotX: 0, rotY: 0, rotZ: 0, tx: 0, ty: 0, support: 'none' },
    ],
  },
];

export function getTestPart(id: string): TestPart | undefined {
  return TEST_PARTS.find((p) => p.id === id);
}

export function getBuiltinMesh(id: string): MeshData {
  const hit = cache.get(id);
  if (hit) return hit;
  const part = getTestPart(id);
  if (!part) throw new Error(`未知内置零件: ${id}`);
  const mesh = part.build();
  cache.set(id, mesh);
  return mesh;
}
