// 全局应用状态 + localStorage 持久化
import { DEFAULT_PARAMS } from '../core/materials';
import { TEST_PARTS } from '../core/parts';
import type { MeshData, Placement, ProcessParams, SchemeEntry, SupportConfig } from '../core/types';

export interface AppState {
  partId: string; // 内置 id 或 'custom'
  customPartId?: string;
  customMesh?: MeshData;
  customName?: string;
  placement: Placement;
  support: SupportConfig;
  params: ProcessParams;
  grid: number;
  plateSize: number;
  schemes: SchemeEntry[];
  activeSchemeId: string;
  gpu: 'pending' | 'webgpu' | 'canvas2d';
}

const STORAGE_KEY = 'lpbf-sim-state-v2';

function presetSchemes(partId: string): SchemeEntry[] {
  const p = TEST_PARTS.find((x) => x.id === partId);
  if (!p) return [];
  return p.orientationPresets.map((o, i) => ({
    id: `${partId}-preset-${i}`,
    name: o.name,
    placement: { name: o.name, rotX: o.rotX, rotY: o.rotY, rotZ: o.rotZ, tx: o.tx, ty: o.ty },
    support: { type: o.support, spacing: 4, width: 0.8 },
  }));
}

function defaultState(): AppState {
  const p = TEST_PARTS[0]; // 航空支架（摆放故事主角）
  const schemes = presetSchemes(p.id);
  const rec = p.recommend;
  return {
    partId: p.id,
    placement: { ...schemes[0].placement },
    support: { ...schemes[0].support },
    params: {
      ...DEFAULT_PARAMS,
      materialId: rec.materialId,
      strategy: rec.strategy,
      power: rec.power,
      speed: rec.speed,
      hatchSpacing: rec.hatch,
      layerThickness: rec.lt,
    },
    grid: 96,
    plateSize: 120,
    schemes,
    activeSchemeId: schemes[0].id,
    gpu: 'pending',
  };
}

function load(): AppState {
  const base = defaultState();
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return base;
    const saved = JSON.parse(raw) as Partial<AppState>;
    return {
      ...base,
      ...saved,
      params: { ...base.params, ...(saved.params ?? {}) },
      placement: { ...base.placement, ...(saved.placement ?? {}) },
      support: { ...base.support, ...(saved.support ?? {}) },
      gpu: 'pending',
      customMesh: undefined, // 网格不持久化
    };
  } catch {
    return base;
  }
}

type Listener = () => void;

class Store {
  state: AppState = load();
  private listeners = new Set<Listener>();
  private saveTimer: ReturnType<typeof setTimeout> | null = null;

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(): void {
    this.listeners.forEach((fn) => fn());
  }

  private persist(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      const s = this.state;
      const plain = {
        partId: s.partId, customPartId: s.customPartId, customName: s.customName,
        placement: s.placement, support: s.support, params: s.params,
        grid: s.grid, plateSize: s.plateSize, schemes: s.schemes, activeSchemeId: s.activeSchemeId,
      };
      try { localStorage.setItem(STORAGE_KEY, JSON.stringify(plain)); } catch { /* 存储满等忽略 */ }
    }, 250);
  }

  update(patch: Partial<AppState>): void {
    Object.assign(this.state, patch);
    this.persist();
    this.emit();
  }

  setParams(patch: Partial<ProcessParams>): void {
    this.state.params = { ...this.state.params, ...patch };
    this.persist();
    this.emit();
  }

  setPlacement(patch: Partial<Placement>): void {
    this.state.placement = { ...this.state.placement, ...patch };
    this.persist();
    this.emit();
  }

  setSupport(patch: Partial<SupportConfig>): void {
    this.state.support = { ...this.state.support, ...patch };
    this.persist();
    this.emit();
  }

  /** 选择内置零件：切换零件并应用其推荐工艺与摆放预设 */
  selectBuiltinPart(partId: string): void {
    const p = TEST_PARTS.find((x) => x.id === partId);
    if (!p) return;
    const schemes = presetSchemes(partId);
    const rec = p.recommend;
    this.state = {
      ...this.state,
      partId,
      customMesh: undefined,
      customPartId: undefined,
      customName: undefined,
      schemes,
      activeSchemeId: schemes[0]?.id ?? '',
      placement: schemes[0] ? { ...schemes[0].placement } : { name: '当前', rotX: 0, rotY: 0, rotZ: 0, tx: 0, ty: 0 },
      support: schemes[0] ? { ...schemes[0].support } : { type: 'none', spacing: 4, width: 0.8 },
      params: {
        ...this.state.params,
        materialId: rec.materialId, strategy: rec.strategy, power: rec.power, speed: rec.speed,
        hatchSpacing: rec.hatch, layerThickness: rec.lt,
      },
    };
    this.persist();
    this.emit();
  }

  selectCustomPart(id: string, name: string, mesh: MeshData): void {
    this.state = {
      ...this.state,
      partId: 'custom',
      customPartId: id,
      customName: name,
      customMesh: mesh,
      schemes: [{
        id: 'custom-default', name: '导入件默认摆放',
        placement: { name: '默认', rotX: 0, rotY: 0, rotZ: 0, tx: 0, ty: 0 },
        support: { type: 'none', spacing: 4, width: 0.8 },
      }],
      activeSchemeId: 'custom-default',
      placement: { name: '默认', rotX: 0, rotY: 0, rotZ: 0, tx: 0, ty: 0 },
      support: { type: 'none', spacing: 4, width: 0.8 },
    };
    this.persist();
    this.emit();
  }

  currentMesh(): MeshData | undefined {
    if (this.state.partId === 'custom') return this.state.customMesh;
    return undefined; // 内置零件由 worker / 渲染端通过 getBuiltinMesh 获取
  }

  upsertScheme(s: SchemeEntry): void {
    const i = this.state.schemes.findIndex((x) => x.id === s.id);
    if (i >= 0) this.state.schemes[i] = s;
    else this.state.schemes.push(s);
    this.state.activeSchemeId = s.id;
    this.state.placement = { ...s.placement };
    this.state.support = { ...s.support };
    this.persist();
    this.emit();
  }

  deleteScheme(id: string): void {
    this.state.schemes = this.state.schemes.filter((s) => s.id !== id);
    if (this.state.activeSchemeId === id) {
      const first = this.state.schemes[0];
      this.state.activeSchemeId = first?.id ?? '';
      if (first) { this.state.placement = { ...first.placement }; this.state.support = { ...first.support }; }
    }
    this.persist();
    this.emit();
  }

  applyScheme(s: SchemeEntry): void {
    this.state.activeSchemeId = s.id;
    this.state.placement = { ...s.placement };
    this.state.support = { ...s.support };
    this.persist();
    this.emit();
  }
}

export const store = new Store();
