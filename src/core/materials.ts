// ============================================================
// 材料库 — 金属 LPBF 常用合金的热物性与推荐工艺窗口
// 数值为工程典型值 (用于简化热模型标定, 非材料认证数据)
// ============================================================

import type { MaterialPreset } from './types';

export const MATERIALS: MaterialPreset[] = [
  {
    id: 'ti64',
    name: 'TC4 / Ti-6Al-4V',
    density: 4430,
    cp: 560,
    k: 7.2,
    tm: 1660,
    tv: 3300,
    tOver: 2650,
    preheat: 120,
    recommended: { power: 300, speed: 1100, layerThickness: 0.04, hatchSpacing: 0.12 },
    color: '#7dd3fc',
    description: '航空结构件主力钛合金, 比强度高, 对热梯度与残余应力敏感',
  },
  {
    id: 'alsi10mg',
    name: 'AlSi10Mg',
    density: 2670,
    cp: 900,
    k: 110,
    tm: 590,
    tv: 2470,
    tOver: 1150,
    preheat: 150,
    recommended: { power: 370, speed: 1300, layerThickness: 0.03, hatchSpacing: 0.15 },
    color: '#fcd34d',
    description: '轻量化铝合金, 导热快、熔池易宽, 需较高功率与预热',
  },
  {
    id: '316l',
    name: '316L 不锈钢',
    density: 7980,
    cp: 500,
    k: 15,
    tm: 1400,
    tv: 3000,
    tOver: 2350,
    preheat: 100,
    recommended: { power: 240, speed: 900, layerThickness: 0.04, hatchSpacing: 0.11 },
    color: '#a5b4fc',
    description: '通用不锈钢, 焊接性好, 航空夹具与管路常用',
  },
  {
    id: 'in718',
    name: 'Inconel 718',
    density: 8190,
    cp: 435,
    k: 11.4,
    tm: 1336,
    tv: 2900,
    tOver: 2250,
    preheat: 120,
    recommended: { power: 285, speed: 1000, layerThickness: 0.04, hatchSpacing: 0.11 },
    color: '#f0abfc',
    description: '高温合金, 发动机热端部件, 易产生热裂纹, 需严控梯度',
  },
  {
    id: 'tc11',
    name: 'TC11 钛合金',
    density: 4480,
    cp: 540,
    k: 6.5,
    tm: 1630,
    tv: 3300,
    tOver: 2600,
    preheat: 140,
    recommended: { power: 310, speed: 1050, layerThickness: 0.04, hatchSpacing: 0.12 },
    color: '#6ee7b7',
    description: '航空发动机压气机盘/叶片用 α+β 钛合金, 同件变向翘曲倾向显著',
  },
];

export function getMaterial(id: string): MaterialPreset {
  return MATERIALS.find((m) => m.id === id) ?? MATERIALS[0];
}
