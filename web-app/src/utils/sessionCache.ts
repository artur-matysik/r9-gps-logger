import type { TrackPoint } from './telemetryParser';

const DB_NAME = 'r9_telemetry_cache';
const DB_VERSION = 2;
const STORE_NAME = 'sessions';

function openDatabase(): Promise<IDBDatabase | null> {
  if (typeof window === 'undefined' || !window.indexedDB) {
    return Promise.resolve(null);
  }

  return new Promise((resolve) => {
    try {
      const request = window.indexedDB.open(DB_NAME, DB_VERSION);

      request.onupgradeneeded = (event) => {
        const db = (event.target as IDBOpenDBRequest).result;
        if (db.objectStoreNames.contains(STORE_NAME)) {
          db.deleteObjectStore(STORE_NAME);
        }
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      };

      request.onsuccess = () => resolve(request.result);
      request.onerror = () => {
        console.warn('Failed to open IndexedDB:', request.error);
        resolve(null);
      };
    } catch (e) {
      console.warn('IndexedDB unavailable:', e);
      resolve(null);
    }
  });
}

export async function getCachedSessionPoints(id: string): Promise<TrackPoint[] | null> {
  const db = await openDatabase();
  if (!db) return null;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(id);

      req.onsuccess = () => {
        if (req.result && Array.isArray(req.result.points)) {
          // Rehydrate Date objects
          const points: TrackPoint[] = req.result.points.map((p: any) => ({
            ...p,
            time: new Date(p.time),
          }));
          resolve(points);
        } else {
          resolve(null);
        }
      };

      req.onerror = () => resolve(null);
    } catch (e) {
      console.warn('Error reading from IndexedDB:', e);
      resolve(null);
    }
  });
}

export async function cacheSessionPoints(id: string, points: TrackPoint[]): Promise<void> {
  const db = await openDatabase();
  if (!db) return;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.put({
        id,
        points: points.map(p => ({
          ...p,
          time: p.time instanceof Date ? p.time.toISOString() : p.time
        })),
        cachedAt: Date.now()
      });

      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch (e) {
      console.warn('Error saving to IndexedDB:', e);
      resolve();
    }
  });
}

export async function invalidateSessionCache(id: string): Promise<void> {
  const db = await openDatabase();
  if (!db) return;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch (e) {
      resolve();
    }
  });
}
