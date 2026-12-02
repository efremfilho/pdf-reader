/**
 * Local-only browser session recovery store (IndexedDB) to protect against
 * accidental Reset clicks or browser reloads without sending anything off-device.
 *
 * - Stores ONLY the latest active PDF bytes (capped at 50 MB) + reading position
 *   (`sentenceIndex`, `pageNumber`, `analyzerMode`) in `indexedDB` (`pdf-reader-session`).
 * - Calling `clearSessionSnapshot()` deletes the entire IndexedDB database so
 *   explicitly closing/forgetting a document leaves zero document bytes in storage.
 */

import type { LayoutAnalyzerMode } from '../core/types.ts';

const DB_NAME = 'pdf-reader-session';
const STORE_NAME = 'snapshot';
const SNAPSHOT_KEY = 'latest';
const MAX_PERSIST_PDF_BYTES = 50 * 1024 * 1024; // 50 MB safety cap

export interface SavedSessionSnapshot {
  name: string;
  size: number;
  pdfBytes: ArrayBuffer;
  sentenceIndex: number;
  totalSentences: number;
  pageNumber: number;
  totalPages: number;
  analyzerMode: LayoutAnalyzerMode;
  savedAt: number;
}

export interface SavedSessionMeta {
  name: string;
  size: number;
  sentenceIndex: number;
  totalSentences: number;
  pageNumber: number;
  totalPages: number;
  analyzerMode: LayoutAnalyzerMode;
  savedAt: number;
}

function hasIndexedDb(): boolean {
  return typeof indexedDB !== 'undefined' && typeof indexedDB.open === 'function';
}

async function databaseExists(): Promise<boolean> {
  if (!hasIndexedDb()) return false;
  if (typeof indexedDB.databases === 'function') {
    try {
      const dbs = await indexedDB.databases();
      return dbs.some((d) => d.name === DB_NAME);
    } catch {
      return false;
    }
  }
  return true;
}

function openSessionDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Failed to open session recovery DB'));
  });
}

export async function saveSessionSnapshot(snapshot: SavedSessionSnapshot): Promise<boolean> {
  if (!hasIndexedDb()) return false;
  if (snapshot.pdfBytes.byteLength === 0 || snapshot.pdfBytes.byteLength > MAX_PERSIST_PDF_BYTES) {
    return false;
  }
  let db: IDBDatabase | null = null;
  try {
    db = await openSessionDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db!.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(snapshot, SNAPSHOT_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Failed to persist session snapshot'));
    });
    return true;
  } catch {
    return false;
  } finally {
    db?.close();
  }
}

export async function updateSessionProgress(patch: {
  name: string;
  size: number;
  sentenceIndex: number;
  totalSentences: number;
  pageNumber: number;
  totalPages: number;
}): Promise<void> {
  if (!(await databaseExists())) return;
  let db: IDBDatabase | null = null;
  try {
    db = await openSessionDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db!.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const getReq = store.get(SNAPSHOT_KEY);
      getReq.onsuccess = () => {
        const existing = getReq.result as SavedSessionSnapshot | undefined;
        if (existing && existing.name === patch.name && existing.size === patch.size) {
          store.put(
            {
              ...existing,
              sentenceIndex: patch.sentenceIndex,
              totalSentences: patch.totalSentences,
              pageNumber: patch.pageNumber,
              totalPages: patch.totalPages,
              savedAt: Date.now(),
            } satisfies SavedSessionSnapshot,
            SNAPSHOT_KEY,
          );
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Failed to update session progress'));
    });
  } catch {
    // ignore background persistence failures
  } finally {
    db?.close();
  }
}

export async function loadSessionSnapshot(): Promise<SavedSessionSnapshot | null> {
  if (!(await databaseExists())) return null;
  let db: IDBDatabase | null = null;
  try {
    db = await openSessionDb();
    return await new Promise<SavedSessionSnapshot | null>((resolve) => {
      const tx = db!.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(SNAPSHOT_KEY);
      req.onsuccess = () => {
        const res = req.result as SavedSessionSnapshot | undefined;
        resolve(res && res.pdfBytes && res.name ? res : null);
      };
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

export async function clearSessionSnapshot(): Promise<void> {
  if (!hasIndexedDb()) return;
  await new Promise<void>((resolve) => {
    try {
      const req = indexedDB.deleteDatabase(DB_NAME);
      req.onsuccess = () => resolve();
      req.onerror = () => resolve();
      req.onblocked = () => resolve();
    } catch {
      resolve();
    }
  });
}

export function extractSessionMeta(snapshot: SavedSessionSnapshot): SavedSessionMeta {
  return {
    name: snapshot.name,
    size: snapshot.size,
    sentenceIndex: snapshot.sentenceIndex,
    totalSentences: snapshot.totalSentences,
    pageNumber: snapshot.pageNumber,
    totalPages: snapshot.totalPages,
    analyzerMode: snapshot.analyzerMode,
    savedAt: snapshot.savedAt,
  };
}
