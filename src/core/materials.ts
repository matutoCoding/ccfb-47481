import type { MaterialProps, ProcessParams } from './types';

// 常用 LPBF 材料热物理参数（室温典型值，用于降阶热模型标定）
export const MATERIALS: MaterialProps[] = [
  {
    id: '316L',
    name: '316L 不锈钢',
    density: 7980,
    conductivity: 15,
    cp: 500,
    meltTemp: 1425,
    overheatTemp: 2650,
    boilTemp: 3080,
    alpha: 3.76, // mm^2/s = 15/(7980*500)*1e6
    vedMin: 30,
    vedOpt: 55,
    vedMax: 110,
    defaultPreheat: 120,
    absorptivity: 0.38,
    color: '#9fb4c7',
  },
  {
    id: 'Ti6Al4V',
    name: 'TC4 钛合金',
    density: 4430,
    conductivity: 7.2,
    cp: 560,
    meltTemp: 1660,
    overheatTemp: 2800,
    boilTemp: 3330,
    alpha: 2.9,
    vedMin: 34,
    vedOpt: 60,
    vedMax: 120,
    defaultPreheat: 200,
    absorptivity: 0.42,
    color: '#c9b8a3',
  },
  {
    id: 'AlSi10Mg',
    name: 'AlSi10Mg 铝合金',
    density: 2670,
    conductivity: 150,
    cp: 900,
    meltTemp: 590,
    overheatTemp: 1750,
    boilTemp: 2470,
    alpha: 62.4,
    vedMin: 22,
    vedOpt: 42,
    vedMax: 85,
    defaultPreheat: 150,
    absorptivity: 0.32,
    color: '#b9c4cc',
  },
  {
    id: 'In718',
    name: 'Inconel 718 高温合金',
    density: 8190,
    conductivity: 11.4,
    cp: 435,
    meltTemp: 1336,
    overheatTemp: 2550,
    boilTemp: 3000,
    alpha: 3.2,
    vedMin: 32,
    vedOpt: 58,
    vedMax: 115,
    defaultPreheat: 180,
    absorptivity: 0.4,
    color: '#a89f91',
  },
];

export function getMaterial(id: string): MaterialProps {
  return MATERIALS.find((m) => m.id === id) ?? MATERIALS[0];
}

/** 体能量密度 VED = P / (v · h · t)，单位 J/mm^3（各长度均为 mm） */
export function volumetricEnergyDensity(p: ProcessParams, m: MaterialProps): number {
  const h = Math.max(p.hatchSpacing, 1e-6);
  const t = Math.max(p.layerThickness, 1e-6);
  return p.power / (p.speed * h * t);
}

export const DEFAULT_PARAMS: ProcessParams = {
  materialId: '316L',
  power: 200,
  speed: 800,
  layerThickness: 0.04,
  hatchSpacing: 0.12,
  strategy: 'stripe',
  stripeWidth: 6,
  chessSize: 5,
  contourPasses: 2,
  contourOffset: 0.08,
  layerRotation: 67,
  contourForInfill: true,
  recoatTime: 10,
  preheat: 0, // 0 => 用材料默认
  efficiency: 0, // 0 => 用材料吸收率
};

export function resolvePreheat(p: ProcessParams, m: MaterialProps): number {
  return p.preheat > 0 ? p.preheat : m.defaultPreheat;
}

export function resolveEfficiency(p: ProcessParams, m: MaterialProps): number {
  return p.efficiency > 0 ? p.efficiency : m.absorptivity;
}
