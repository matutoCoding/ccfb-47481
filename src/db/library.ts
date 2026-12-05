// ============================================================
// 工艺库: IndexedDB 持久化 (RecipeRecord)。
// 纯 Promise 封装, 浏览器环境使用; Node 脚本不引用本模块。
// ============================================================

import type { RecipeRecord } from '../core/types';

const DB_NAME = 'lpbf-sim-studio';
const DB_VERSION = 1;
const STORE = 'recipes';

let dbPromise: Promise<IDBDatabase> | null = null;

function openDB(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        const store = db.createObjectStore(STORE, { keyPath: 'id' });
        store.createIndex('createdAt', 'createdAt');
        store.createIndex('partId', 'partId');
        store.createIndex('materialId', 'materialId');
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function tx<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDB().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const t = db.transaction(STORE, mode);
        const req = fn(t.objectStore(STORE));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      }),
  );
}

export async function saveRecipe(rec: RecipeRecord): Promise<void> {
  await tx('readwrite', (s) => s.put(rec));
}

export async function listRecipes(): Promise<RecipeRecord[]> {
  const all = await tx<RecipeRecord[]>('readonly', (s) => s.getAll() as IDBRequest<RecipeRecord[]>);
  return all.sort((a, b) => b.createdAt - a.createdAt);
}

export async function deleteRecipe(id: string): Promise<void> {
  await tx('readwrite', (s) => s.delete(id));
}

export async function countRecipes(): Promise<number> {
  return tx<number>('readonly', (s) => s.count());
}

/** 生成工艺记录 id (确定性无关, 仅应用层标识) */
export function newRecipeId(): string {
  return 'rcp-' + Date.now().toString(36) + '-' + Math.floor(Math.random() * 1e6).toString(36);
}
