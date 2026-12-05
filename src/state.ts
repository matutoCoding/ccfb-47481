// ============================================================
// 应用全局状态: 配置 (localStorage 持久化)、零件注册表
// (内置件从 public/parts/*.stl 经真实 STL 管线加载, 失败回退
//  程序化网格; 用户导入 STL 入会)、仿真/对比编排、工艺库动作。
// ============================================================

import type {
  CompareItem, MeshData, PlacementConfig, RecipeRecord, ScanConfig, SimResult,
} from './core/types';
import { DEFAULT_PLACEMENT, DEFAULT_SCAN } from './core/types';
import { TEST_PARTS, getTestPart } from './core/testParts';
import { getMaterial } from './core/materials';
import { parseSTL } from './core/stl';
import { prepareBuild, type PreparedBuild } from './core/build';
import { runSimulationAsync, SimCancelled } from './core/thermal';
import { saveRecipe as idbSaveRecipe, newRecipeId } from './db/library';

export type Route = 'parts' | 'placement' | 'scan' | 'sim' | 'defects' | 'library';

export interface PartEntry {
  id: string;
  name: string;
  category: string;
  story: string;
  suggestedAngle: number;
  materialId: string;
  mesh: MeshData;
  source: 'builtin-stl' | 'procedural' | 'user';
}

export interface Progress { done: number; total: number; lastMaxT?: number; }

export interface DeterminismReport {
  ok: boolean;
  checksumA: string;
  checksumB: string;
  elapsedMs: number;
  note: string;
}

export interface AppState {
  route: Route;
  parts: PartEntry[];
  partsReady: boolean;
  webgpu: boolean;
  partId: string;
  materialId: string;
  placement: PlacementConfig;
  scan: ScanConfig;
  sim: SimResult | null;
  simRunning: boolean;
  progress: Progress | null;
  cancelFlag: boolean;
  compare: CompareItem[] | null;
  compareRunning: boolean;
  compareProgress: { index: number; total: number; label: string } | null;
  compareCancel: boolean;
  selectedLayer: number;
  determinism: DeterminismReport | null;
  determinismRunning: boolean;
  importedVersion: number;
}

const STORAGE_KEY = 'lpbf-studio-config-v1';

type Listener = () => void;

class Store {
  state: AppState;
  private listeners = new Set<Listener>();
  private preparedCache: { key: string; value: PreparedBuild } | null = null;

  constructor() {
    const persisted = this.loadPersisted();
    const mat = getMaterial(persisted.materialId ?? 'ti64');
    this.state = {
      route: (location.hash.replace('#/', '') as Route) || 'parts',
      parts: [],
      partsReady: false,
      webgpu: typeof navigator !== 'undefined' && !!(navigator as Navigator & { gpu?: unknown }).gpu,
      partId: persisted.partId ?? 'part-bracket',
      materialId: persisted.materialId ?? 'ti64',
      placement: { ...DEFAULT_PLACEMENT, ...(persisted.placement ?? {}) },
      scan: persisted.scan ?? { ...DEFAULT_SCAN, ...mat.recommended },
      sim: null,
      simRunning: false,
      progress: null,
      cancelFlag: false,
      compare: null,
      compareRunning: false,
      compareProgress: null,
      compareCancel: false,
      selectedLayer: 0,
      determinism: null,
      determinismRunning: false,
      importedVersion: 0,
    };
    if (!['parts', 'placement', 'scan', 'sim', 'defects', 'library'].includes(this.state.route)) {
      this.state.route = 'parts';
    }
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit(): void {
    for (const fn of this.listeners) fn();
  }

  set(patch: Partial<AppState>): void {
    Object.assign(this.state, patch);
    this.emit();
  }

  private loadPersisted(): Partial<{ partId: string; materialId: string; placement: PlacementConfig; scan: ScanConfig }> {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return {};
      return JSON.parse(raw);
    } catch {
      return {};
    }
  }

  persistConfig(): void {
    const { partId, materialId, placement, scan } = this.state;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ partId, materialId, placement, scan }));
    } catch { /* 存储不可用时忽略 */ }
  }

  updatePlacement(patch: Partial<PlacementConfig>): void {
    this.state.placement = { ...this.state.placement, ...patch };
    this.preparedCache = null;
    this.persistConfig();
    this.emit();
  }

  updateScan(patch: Partial<ScanConfig>): void {
    this.state.scan = { ...this.state.scan, ...patch };
    this.persistConfig();
    this.emit();
  }

  selectPart(id: string): void {
    this.state.partId = id;
    this.state.selectedLayer = 0;
    this.preparedCache = null;
    this.persistConfig();
    this.emit();
  }

  selectMaterial(id: string, applyRecommended = false): void {
    this.state.materialId = id;
    if (applyRecommended) {
      this.state.scan = { ...this.state.scan, ...getMaterial(id).recommended };
    }
    this.persistConfig();
    this.emit();
  }

  navigate(route: Route): void {
    this.state.route = route;
    if (location.hash !== `#/${route}`) location.hash = `#/${route}`;
    this.emit();
  }

  currentPart(): PartEntry {
    return this.state.parts.find((p) => p.id === this.state.partId) ?? this.state.parts[0];
  }

  currentMaterial() {
    return getMaterial(this.state.materialId);
  }

  /** 当前零件+摆放的 PreparedBuild (带缓存, 配置变更自动失效) */
  getPrepared(): PreparedBuild {
    const part = this.currentPart();
    const key = part.id + '|' + JSON.stringify(this.state.placement);
    if (this.preparedCache && this.preparedCache.key === key) return this.preparedCache.value;
    const value = prepareBuild(part.mesh, this.state.placement);
    this.preparedCache = { key, value };
    return value;
  }

  /** 启动时加载五个内置 STL (走真实解析管线), 失败回退程序化网格 */
  async initParts(): Promise<void> {
    const entries: PartEntry[] = [];
    const base = import.meta.env.BASE_URL || '/';
    await Promise.all(TEST_PARTS.map(async (def) => {
      let mesh: MeshData | null = null;
      let source: PartEntry['source'] = 'procedural';
      try {
        const url = `${base}parts/${def.id}.stl`;
        const resp = await fetch(url);
        if (resp.ok) {
          const buf = await resp.arrayBuffer();
          mesh = parseSTL(buf, def.id, def.name);
          source = 'builtin-stl';
        }
      } catch {
        mesh = null;
      }
      if (!mesh) {
        mesh = getTestPart(def.id);
        source = 'procedural';
      }
      entries.push({
        id: def.id, name: def.name, category: def.category, story: def.story,
        suggestedAngle: def.suggestedAngle, materialId: def.materialId, mesh, source,
      });
    }));
    // 保持已导入的用户零件
    const userParts = this.state.parts.filter((p) => p.source === 'user');
    this.state.parts = [...entries, ...userParts];
    this.state.partsReady = true;
    this.emit();
  }

  async addImportedSTL(file: File): Promise<PartEntry> {
    const buf = await file.arrayBuffer();
    const mesh = parseSTL(buf, `user-${Date.now()}`, file.name.replace(/\.stl$/i, ''));
    const entry: PartEntry = {
      id: mesh.id, name: mesh.name, category: '用户导入', story: '通过 STL 导入的自定义零件, 已自动切层。',
      suggestedAngle: 0, materialId: this.state.materialId, mesh, source: 'user',
    };
    this.state.parts = [...this.state.parts, entry];
    this.state.importedVersion++;
    this.state.partId = entry.id;
    this.preparedCache = null;
    this.emit();
    return entry;
  }

  removeUserPart(id: string): void {
    this.state.parts = this.state.parts.filter((p) => p.id !== id || p.source !== 'user');
    if (this.state.partId === id) this.state.partId = 'part-bracket';
    this.preparedCache = null;
    this.emit();
  }

  /** 运行当前配置的逐层仿真 (异步, 可取消, 带进度) */
  async runSim(): Promise<SimResult | null> {
    if (this.state.simRunning) return null;
    const part = this.currentPart();
    const material = this.currentMaterial();
    this.state.simRunning = true;
    this.state.cancelFlag = false;
    this.state.progress = { done: 0, total: 1 };
    this.emit();
    const t0 = performance.now();
    try {
      const result = await runSimulationAsync(
        {
          part: part.mesh,
          material,
          placement: { ...this.state.placement },
          scan: { ...this.state.scan },
          partId: part.id,
          partName: part.name,
          keepFrames: true,
        },
        (done, total, last) => {
          this.state.progress = { done, total, lastMaxT: last?.maxT };
          this.emit();
        },
        () => this.state.cancelFlag,
      );
      this.state.sim = result;
      // 默认定位到最高温层
      let best = 0;
      result.layers.forEach((m, i) => { if (m.maxT > (result.layers[best]?.maxT ?? -Infinity)) best = i; });
      this.state.selectedLayer = best;
      this.state.progress = null;
      this.state.simRunning = false;
      this.emit();
      return result;
    } catch (e) {
      this.state.simRunning = false;
      this.state.progress = null;
      this.emit();
      if (!(e instanceof SimCancelled)) throw e;
      return null;
    } finally {
      void t0;
    }
  }

  cancelSim(): void {
    this.state.cancelFlag = true;
  }

  /** 一致性校验: 同配置连续两次完整推演, 比对指纹 */
  async runDeterminismCheck(): Promise<DeterminismReport> {
    if (this.state.determinismRunning || this.state.simRunning) {
      return this.state.determinism ?? { ok: false, checksumA: '', checksumB: '', elapsedMs: 0, note: '已有任务在运行' };
    }
    const part = this.currentPart();
    const material = this.currentMaterial();
    this.state.determinismRunning = true;
    this.state.determinism = null;
    this.emit();
    const t0 = performance.now();
    const runOnce = async (): Promise<SimResult> =>
      runSimulationAsync(
        {
          part: part.mesh, material,
          placement: { ...this.state.placement }, scan: { ...this.state.scan },
          keepFrames: true,
        },
        (done, total) => {
          this.state.progress = { done, total };
          this.emit();
        },
        () => false,
      );
    try {
      const a = await runOnce();
      const b = await runOnce();
      const ok = a.checksum === b.checksum;
      const report: DeterminismReport = {
        ok,
        checksumA: a.checksum,
        checksumB: b.checksum,
        elapsedMs: Math.round(performance.now() - t0),
        note: ok ? `两次 ${a.layerCount} 层推演指纹完全一致 (含每层温度场哈希)` : '两次指纹不一致!',
      };
      this.state.determinism = report;
      this.state.determinismRunning = false;
      this.state.progress = null;
      this.emit();
      return report;
    } catch (e) {
      this.state.determinismRunning = false;
      this.state.progress = null;
      this.emit();
      throw e;
    }
  }

  /** 摆放方案对比: 5 个角度, 同扫描/材料/支撑设置 */
  async runCompare(): Promise<CompareItem[]> {
    if (this.state.compareRunning) return this.state.compare ?? [];
    const part = this.currentPart();
    const material = this.currentMaterial();
    const angles = [0, 15, 30, 45, 90];
    this.state.compareRunning = true;
    this.state.compareCancel = false;
    this.state.compare = [];
    this.emit();
    const items: CompareItem[] = [];
    try {
      for (let i = 0; i < angles.length; i++) {
        if (this.state.compareCancel) break;
        const ang = angles[i];
        this.state.compareProgress = { index: i, total: angles.length, label: `${ang}°` };
        this.emit();
        const placement: PlacementConfig = { ...this.state.placement, rotX: 0, rotY: ang, rotZ: 0 };
        const result = await runSimulationAsync(
          { part: part.mesh, material, placement, scan: { ...this.state.scan }, keepFrames: false },
          () => undefined,
          () => this.state.compareCancel,
        );
        items.push({ label: `${ang}°`, placement, result });
        this.state.compare = [...items];
        this.emit();
      }
      this.state.compareRunning = false;
      this.state.compareProgress = null;
      this.emit();
      return items;
    } catch (e) {
      this.state.compareRunning = false;
      this.state.compareProgress = null;
      this.emit();
      throw e;
    }
  }

  cancelCompare(): void {
    this.state.compareCancel = true;
  }

  /** 从当前仿真结果保存工艺库记录 */
  async saveCurrentRecipe(name: string, note: string, thumb?: string): Promise<RecipeRecord> {
    const sim = this.state.sim;
    const part = this.currentPart();
    const mat = this.currentMaterial();
    const rec: RecipeRecord = {
      id: newRecipeId(),
      name: name || `${part.name}-${this.state.scan.strategy}-${this.state.placement.rotY}°`,
      note,
      createdAt: Date.now(),
      partId: part.id,
      partName: part.name,
      materialId: mat.id,
      materialName: mat.name,
      placement: { ...this.state.placement },
      scan: { ...this.state.scan },
      configFingerprint: sim?.configFingerprint ?? '',
      checksum: sim?.checksum ?? '',
      layerCount: sim?.layerCount ?? 0,
      maxTempAll: sim?.maxTempAll ?? 0,
      maxGradAll: sim?.maxGradAll ?? 0,
      warpRisk: sim?.warpRisk ?? 0,
      totalOverCells: sim?.totalOverCells ?? 0,
      totalLofCells: sim?.totalLofCells ?? 0,
      elapsedMs: sim?.elapsedMs ?? 0,
      thumb,
    };
    await idbSaveRecipe(rec);
    return rec;
  }

  /** 载入工艺记录到当前配置 */
  loadRecipe(rec: RecipeRecord): void {
    this.state.materialId = rec.materialId;
    this.state.placement = { ...rec.placement };
    this.state.scan = { ...rec.scan };
    this.state.sim = null;
    this.state.selectedLayer = 0;
    this.preparedCache = null;
    if (this.state.parts.some((p) => p.id === rec.partId)) this.state.partId = rec.partId;
    this.persistConfig();
    this.navigate('scan');
  }
}

export const store = new Store();
