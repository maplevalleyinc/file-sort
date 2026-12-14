// The PDF engine is loaded on demand so the documents grid (part of the
// always-loaded shell) does not pull the PDF.js graph into the initial
// bundle; it only downloads once a thumbnail actually needs rendering.
type PdfEngineModule =
  typeof import("@/components/pdf-editor/engine/pdf-engine");
let pdfEnginePromise: Promise<PdfEngineModule> | null = null;
function loadPdfEngine(): Promise<PdfEngineModule> {
  pdfEnginePromise ??= import("@/components/pdf-editor/engine/pdf-engine");
  return pdfEnginePromise;
}

/**
 * Two-tier first-page thumbnail cache for the documents grid.
 *
 * Mobile browsers cannot display PDFs inside iframes, so tiles render a real
 * image instead: fetch the PDF once, rasterize page 1 with PDF.js, and keep
 * the resulting object URL keyed by file + revision. Rendering is
 * concurrency-capped so a folder full of scans cannot saturate the CPU or
 * memory of a phone, and the in-memory cache is size-capped with oldest-first
 * eviction (revoking object URLs as entries fall out).
 *
 * Rendered blobs are additionally persisted in IndexedDB keyed by the same
 * file@revision identity, so relaunching the app repaints tiles from disk
 * instead of re-downloading whole PDFs and re-rasterizing them — the largest
 * repeat-visit cost on phones. Persistence is strictly best-effort: any
 * IndexedDB failure (private browsing, quota, corruption) silently falls back
 * to the render path. A revision change produces a new key, so stale rows are
 * never served; they simply age out via the LRU prune.
 */

const THUMBNAIL_WIDTH = 480;
const MAX_CONCURRENT_RENDERS = 2;
const MAX_CACHED_THUMBNAILS = 80;
const MAX_PERSISTED_THUMBNAILS = 300;
const THUMBNAIL_DB_NAME = "docmanager-thumbnails";
const THUMBNAIL_DB_VERSION = 1;
const THUMBNAIL_STORE = "thumbnails";

type CacheEntry = {
  promise: Promise<string>;
  url: string | null;
};

type PersistedThumbnail = {
  key: string;
  blob: Blob;
  lastUsedAt: number;
};

// Map iteration order doubles as recency order: hits re-insert their key.
const thumbnailCache = new Map<string, CacheEntry>();

let activeRenders = 0;
const renderWaiters: Array<() => void> = [];

async function acquireRenderSlot(): Promise<void> {
  if (activeRenders < MAX_CONCURRENT_RENDERS) {
    activeRenders += 1;
    return;
  }
  await new Promise<void>((resolve) => renderWaiters.push(resolve));
}

function releaseRenderSlot(): void {
  const next = renderWaiters.shift();
  if (next) {
    next();
  } else {
    activeRenders -= 1;
  }
}

let thumbnailDbPromise: Promise<IDBDatabase | null> | null = null;

function openThumbnailDb(): Promise<IDBDatabase | null> {
  thumbnailDbPromise ??= new Promise((resolve) => {
    try {
      if (typeof indexedDB === "undefined") {
        resolve(null);
        return;
      }
      const request = indexedDB.open(THUMBNAIL_DB_NAME, THUMBNAIL_DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(THUMBNAIL_STORE)) {
          const store = db.createObjectStore(THUMBNAIL_STORE, {
            keyPath: "key",
          });
          store.createIndex("lastUsedAt", "lastUsedAt");
        }
      };
      request.onsuccess = () => {
        const db = request.result;
        // If a future version bump ever happens in another tab, close so the
        // upgrade there is not blocked forever.
        db.onversionchange = () => db.close();
        resolve(db);
      };
      request.onerror = () => resolve(null);
      request.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return thumbnailDbPromise;
}

async function readPersistedThumbnail(key: string): Promise<Blob | null> {
  const db = await openThumbnailDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(THUMBNAIL_STORE, "readwrite");
      tx.onerror = () => resolve(null);
      tx.onabort = () => resolve(null);
      const store = tx.objectStore(THUMBNAIL_STORE);
      const request = store.get(key);
      request.onsuccess = () => {
        const row = request.result as PersistedThumbnail | undefined;
        if (row && row.blob instanceof Blob) {
          // Touch recency so frequently viewed folders survive the prune.
          try {
            store.put({ ...row, lastUsedAt: Date.now() });
          } catch {
            // Recency touch is optional; the read result still stands.
          }
          resolve(row.blob);
        } else {
          resolve(null);
        }
      };
      request.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function persistThumbnail(key: string, blob: Blob): void {
  void (async () => {
    const db = await openThumbnailDb();
    if (!db) return;
    try {
      const tx = db.transaction(THUMBNAIL_STORE, "readwrite");
      tx.onerror = () => undefined;
      tx.onabort = () => undefined;
      const store = tx.objectStore(THUMBNAIL_STORE);
      store.put({ key, blob, lastUsedAt: Date.now() } satisfies PersistedThumbnail);
      const countRequest = store.count();
      countRequest.onsuccess = () => {
        let excess = countRequest.result - MAX_PERSISTED_THUMBNAILS;
        if (excess <= 0) return;
        const cursorRequest = store.index("lastUsedAt").openCursor();
        cursorRequest.onsuccess = () => {
          const cursor = cursorRequest.result;
          if (!cursor || excess <= 0) return;
          cursor.delete();
          excess -= 1;
          cursor.continue();
        };
        cursorRequest.onerror = () => undefined;
      };
      countRequest.onerror = () => undefined;
    } catch {
      // Persistence is best-effort; the in-memory cache already has the URL.
    }
  })();
}

function evictOverflow(): void {
  while (thumbnailCache.size > MAX_CACHED_THUMBNAILS) {
    const oldestKey = thumbnailCache.keys().next().value;
    if (oldestKey === undefined) break;
    const entry = thumbnailCache.get(oldestKey);
    thumbnailCache.delete(oldestKey);
    if (!entry) continue;
    if (entry.url) {
      URL.revokeObjectURL(entry.url);
    } else {
      // Still rendering: revoke once it settles so the URL never leaks.
      void entry.promise
        .then((url) => URL.revokeObjectURL(url))
        .catch(() => undefined);
    }
  }
}

// how many pages each PDF has, noted while its thumbnail is drawn
function rememberPages(key: string, blob: Blob) {
  const n = (blob as Blob & { pages?: number }).pages;
  if (n) try { localStorage.setItem("dm:pages:" + key, String(n)); } catch { /* not important */ }
}
export function cachedPageCount(fileId: string, revision: string | null): number | null {
  try { const v = localStorage.getItem(`dm:pages:${fileId}@${revision ?? "current"}`); return v ? +v : null; } catch { return null; }
}

export function getPdfThumbnail(
  fileId: string,
  revision: string | null,
  previewUrl: string,
): Promise<string> {
  const key = `${fileId}@${revision ?? "current"}`;
  // A null revision cannot prove which content version an image belongs to,
  // so those thumbnails live only in the session cache — persisting them
  // could serve an obsolete page across launches after the file changes.
  const persistable = revision !== null;
  const existing = thumbnailCache.get(key);
  if (existing) {
    thumbnailCache.delete(key);
    thumbnailCache.set(key, existing);
    return existing.promise;
  }

  const entry: CacheEntry = { promise: Promise.resolve(""), url: null };
  entry.promise = (async () => {
    try {
      // Disk first: a persisted thumbnail skips the PDF download, the engine
      // download, and the render slot entirely.
      const persisted = persistable ? await readPersistedThumbnail(key) : null;
      if (persisted) {
        const url = URL.createObjectURL(persisted);
        entry.url = url;
        return url;
      }
      await acquireRenderSlot();
      try {
        const { fetchPdfBytes, renderPdfFirstPageBlob } = await loadPdfEngine();
        const bytes = await fetchPdfBytes(previewUrl);
        const blob = await renderPdfFirstPageBlob(bytes, THUMBNAIL_WIDTH);
        rememberPages(key, blob);
        if (persistable) {
          persistThumbnail(key, blob);
        }
        const url = URL.createObjectURL(blob);
        entry.url = url;
        return url;
      } finally {
        releaseRenderSlot();
      }
    } catch (error) {
      // Drop failed entries so a later scroll-past can retry.
      if (thumbnailCache.get(key) === entry) {
        thumbnailCache.delete(key);
      }
      throw error;
    }
  })();
  thumbnailCache.set(key, entry);
  evictOverflow();
  return entry.promise;
}

export function getLocalPdfThumbnail(
  fileId: string,
  revision: string,
  file: File,
): Promise<string> {
  const key = `local:${fileId}@${revision}`;
  const existing = thumbnailCache.get(key);
  if (existing) {
    thumbnailCache.delete(key);
    thumbnailCache.set(key, existing);
    return existing.promise;
  }

  const entry: CacheEntry = { promise: Promise.resolve(""), url: null };
  entry.promise = (async () => {
    try {
      // Local bytes are already on this machine, but rasterizing still costs
      // CPU — reuse the persisted render when the file is unchanged.
      const persisted = await readPersistedThumbnail(key);
      if (persisted) {
        const url = URL.createObjectURL(persisted);
        entry.url = url;
        return url;
      }
      await acquireRenderSlot();
      try {
        const { renderPdfFirstPageBlob } = await loadPdfEngine();
        const bytes = new Uint8Array(await file.arrayBuffer());
        const blob = await renderPdfFirstPageBlob(bytes, THUMBNAIL_WIDTH);
        persistThumbnail(key, blob);
        const url = URL.createObjectURL(blob);
        entry.url = url;
        return url;
      } finally {
        releaseRenderSlot();
      }
    } catch (error) {
      if (thumbnailCache.get(key) === entry) {
        thumbnailCache.delete(key);
      }
      throw error;
    }
  })();
  thumbnailCache.set(key, entry);
  evictOverflow();
  return entry.promise;
}
