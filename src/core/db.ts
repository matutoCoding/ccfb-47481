// IndexedDB 工艺库 / 自定义零件存储（原生 Promise 封装，无依赖）

const DB_NAME = 'lpbf-sim-db';
const DB_VERSION = 1;
export const STORE_RECIPES = 'recipes';
export const STORE_PARTS = 'parts';
export const STORE_RUNS = 'runs';

export interface RecipeRecord {
  id: string;
  name: string;
  createdAt: number;
  partId: string; // 内置零件 id 或 'custom:<partId>'
  partName: string;
  placement: unknown;
  support: unknown;
  params: unknown;
  grid: number;
  plateSize: number;
  note?: string;
  /** 最近一次推演摘要（可选，用于工艺卡/库列表展示） */
  lastMetric?: { maxT: number; maxGrad: number; riskScore: number; hash: string; layers: number };
}

export interface CustomPartRecord {
  id: string;
  name: string;
  createdAt: number;
  mesh: { name: string; positions: Float32Array; indices: Uint32Array };
  stl?: ArrayBuffer;
  triCount: number;
  size: { x: number; y: number; z: number };
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openDB(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_RECIPES)) db.createObjectStore(STORE_RECIPES, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(STORE_PARTS)) db.createObjectStore(STORE_PARTS, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(STORE_RUNS)) db.createObjectStore(STORE_RUNS, { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function tx<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDB().then((db) => new Promise<T>((resolve, reject) => {
    const t = db.transaction(store, mode);
    const req = fn(t.objectStore(store));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }));
}

export function idbPut<T>(store: string, value: T): Promise<void> {
  return tx(store, 'readwrite', (s) => s.put(value as never)).then(() => undefined);
}

export function idbGetAll<T>(store: string): Promise<T[]> {
  return tx(store, 'readonly', (s) => s.getAll() as IDBRequest<T[]>);
}

export function idbDelete(store: string, id: string): Promise<void> {
  return tx(store, 'readwrite', (s) => s.delete(id)).then(() => undefined);
}

export function uid(prefix = 'id'): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.floor(Math.random() * 1e6).toString(36)}`;
}

export async function saveRecipe(r: Omit<RecipeRecord, 'id' | 'createdAt'> & { id?: string }): Promise<RecipeRecord> {
  const rec: RecipeRecord = { ...r, id: r.id ?? uid('recipe'), createdAt: Date.now() } as RecipeRecord;
  await idbPut(STORE_RECIPES, rec);
  return rec;
}

export function listRecipes(): Promise<RecipeRecord[]> {
  return idbGetAll<RecipeRecord>(STORE_RECIPES).then((rs) => rs.sort((a, b) => b.createdAt - a.createdAt));
}

export function deleteRecipe(id: string): Promise<void> {
  return idbDelete(STORE_RECIPES, id);
}

export async function saveCustomPart(p: Omit<CustomPartRecord, 'id' | 'createdAt'> & { id?: string }): Promise<CustomPartRecord> {
  const rec: CustomPartRecord = { ...p, id: p.id ?? uid('part'), createdAt: Date.now() };
  await idbPut(STORE_PARTS, rec);
  return rec;
}

export function listCustomParts(): Promise<CustomPartRecord[]> {
  return idbGetAll<CustomPartRecord>(STORE_PARTS).then((rs) => rs.sort((a, b) => b.createdAt - a.createdAt));
}

export function getCustomPart(id: string): Promise<CustomPartRecord | undefined> {
  return idbGetAll<CustomPartRecord>(STORE_PARTS).then((rs) => rs.find((r) => r.id === id));
}

export function deleteCustomPart(id: string): Promise<void> {
  return idbDelete(STORE_PARTS, id);
}
