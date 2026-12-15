// Tiny IndexedDB key-value store. Every failure (private mode, blocked storage) reads as a miss.

import { STORE } from "../config";

const open = () =>
  new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(STORE, 1);
    req.onupgradeneeded = () => req.result.createObjectStore("kv");
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

let db: Promise<IDBDatabase> | null = null;

function run<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest): Promise<T | undefined> {
  db ??= open();
  return db
    .then(
      (d) =>
        new Promise<T>((resolve, reject) => {
          const req = fn(d.transaction("kv", mode).objectStore("kv"));
          req.onsuccess = () => resolve(req.result as T);
          req.onerror = () => reject(req.error);
        }),
    )
    .catch(() => undefined);
}

export const cacheGet = <T>(key: string) => run<T>("readonly", (s) => s.get(key));
export const cacheSet = (key: string, value: unknown) => run("readwrite", (s) => s.put(value, key));
