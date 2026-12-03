import type { LayoutAnalyzerMode, OcrPages, PdfTextItem } from '../core/types.ts';

const DB_NAME = 'pdf-reader-session';
const STORE_NAME = 'snapshot';
const SNAPSHOT_KEY = 'latest';
const FILE_KEY = 'file';
const CURSOR_KEY = 'pdf-reader:cursor';

export interface SavedSessionSnapshot {
  name: string;
  size: number;
  pdfBytes: ArrayBuffer;
  ocrPages?: OcrPages;
  sessionId?: string;
  offsetSec?: number;
  scrollTop?: number;
  autoResume?: boolean;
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

async function writeSession(signal: AbortSignal | undefined, write: (store: IDBObjectStore) => void): Promise<boolean> {
  if (!hasIndexedDb() || signal?.aborted) return false;
  let db: IDBDatabase | null = null;
  try {
    db = await openSessionDb();
    signal?.throwIfAborted();
    await new Promise<void>((resolve, reject) => {
      const tx = db!.transaction(STORE_NAME, 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onabort = tx.onerror = () => reject(tx.error);
      try {
        write(tx.objectStore(STORE_NAME));
      } catch (err) {
        tx.abort();
        reject(err);
      }
    });
    return true;
  } catch {
    return false;
  } finally {
    db?.close();
  }
}

export function saveSessionSnapshot(snapshot: SavedSessionSnapshot, signal?: AbortSignal): Promise<boolean> {
  const { pdfBytes, ocrPages, ...meta } = snapshot;
  return writeSession(signal, store => {
    store.clear();
    store.put(meta, SNAPSHOT_KEY);
    store.put(pdfBytes, FILE_KEY);
    for (const [number, items] of Object.entries(ocrPages ?? {})) {
      store.put({ page: Number(number), items }, Number(number));
    }
  });
}

// Keep one record per completed page. A checkpoint never copies the PDF or rewrites earlier pages.
export function saveSessionOcrPage(sessionId: string, page: number, items: PdfTextItem[], signal: AbortSignal): Promise<boolean> {
  return writeSession(signal, store => {
    const request = store.get(SNAPSHOT_KEY);
    request.onsuccess = () => {
      const previous = request.result as SavedSessionSnapshot | undefined;
      if (!previous || (previous.sessionId ?? previous.name + ':' + previous.size) !== sessionId) return;
      if (previous.pdfBytes) {
        // Migrate a session saved before file bytes and metadata were stored separately.
        const { pdfBytes, ...meta } = previous;
        store.put(pdfBytes, FILE_KEY);
        store.put(meta, SNAPSHOT_KEY);
      }
      store.put({ page, items }, page);
    };
  });
}

type SessionCursor = Pick<SavedSessionSnapshot,
  'sentenceIndex' | 'offsetSec' | 'scrollTop' | 'totalSentences' | 'pageNumber' | 'totalPages' | 'autoResume'
> & { sessionId: string };

// pagehide may be the last event before a reload. Store just the small cursor
// synchronously without copying the original file into another IDB transaction.
export function saveSessionCursor(cursor: SessionCursor, activate = false): void {
  try {
    const previous = localStorage.getItem(CURSOR_KEY);
    const serialized = JSON.stringify(cursor);
    if (serialized === previous) return;
    // An older tab may still be playing after another tab opens a new document.
    if (!activate && JSON.parse(previous ?? 'null')?.sessionId !== cursor.sessionId) return;
    localStorage.setItem(CURSOR_KEY, serialized);
  } catch { /* Local storage may be disabled independently of IndexedDB. */ }
}

function applyCursor(snapshot: SavedSessionSnapshot): SavedSessionSnapshot {
  const sessionId = snapshot.sessionId ?? snapshot.name + ':' + snapshot.size;
  try {
    const cursor = JSON.parse(localStorage.getItem(CURSOR_KEY) ?? 'null') as SessionCursor | null;
    if (cursor?.sessionId === sessionId && Number.isInteger(cursor.sentenceIndex)) {
      return { ...snapshot, ...cursor };
    }
  } catch { /* Older sessions may only have a cursor in IndexedDB. */ }
  return { ...snapshot, sessionId };
}

export async function loadSessionSnapshot(): Promise<SavedSessionSnapshot | null> {
  if (!(await databaseExists())) return null;
  let db: IDBDatabase | null = null;
  try {
    db = await openSessionDb();
    return await new Promise<SavedSessionSnapshot | null>((resolve) => {
      const tx = db!.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const meta = store.get(SNAPSHOT_KEY);
      const file = store.get(FILE_KEY);
      const pages = store.getAll(IDBKeyRange.bound(1, Number.MAX_SAFE_INTEGER));
      tx.oncomplete = () => {
        const saved = meta.result as SavedSessionSnapshot | undefined;
        const pdfBytes = file.result ?? saved?.pdfBytes;
        if (!saved?.name || !pdfBytes) return resolve(null);
        const ocrPages = saved.ocrPages ?? {};
        for (const { page, items } of pages.result) ocrPages[page] = items;
        resolve(applyCursor({ ...saved, pdfBytes, ocrPages }));
      };
      tx.onerror = tx.onabort = () => resolve(null);
    });
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

export async function clearSessionSnapshot(expectedId?: string | null): Promise<void> {
  try {
    const owner = JSON.parse(localStorage.getItem(CURSOR_KEY) ?? 'null')?.sessionId;
    if (expectedId && owner && expectedId !== owner) return;
    localStorage.removeItem(CURSOR_KEY);
  } catch { /* Storage is disabled. */ }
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
