// IndexedDB cache of compressed audio segments, evicted least recently used first.
const IRTTS_CACHE_DB = "irtts-audio-v1";
const IRTTS_CACHE_STORE = "segments";
const IRTTS_CACHE_MAX_BYTES = 200e6;
// A hit rewrites the record, audio included, only once it is this old, so
// repeated reads of the same segment stay read-only.
const IRTTS_CACHE_TOUCH_MS = 1000;

let irttsCacheMaxBytes = IRTTS_CACHE_MAX_BYTES;
let irttsCacheDb = null;
let irttsCacheWarned = false;
// { entries, bytes } kept in memory so a put does not rescan the whole store.
let irttsCacheTotals = null;

function irttsCacheSetMaxBytes(bytes) {
  irttsCacheMaxBytes = bytes;
}

// Private mode or a blocked upgrade: degrade to no cache instead of failing the request.
function irttsCacheUnavailable(err) {
  if (!irttsCacheWarned) {
    irttsCacheWarned = true;
    console.warn("Inline Reader TTS: audio cache unavailable.", err);
  }
  return null;
}

function irttsCacheRequest(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

// Resolves with the value of run() once the transaction completes.
function irttsCacheTransaction(db, mode, run) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IRTTS_CACHE_STORE, mode);
    let pending;
    tx.oncomplete = () => Promise.resolve(pending).then(resolve, reject);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error("transaction aborted"));
    try {
      pending = run(tx.objectStore(IRTTS_CACHE_STORE));
    } catch (err) {
      pending = Promise.reject(err);
      try {
        tx.abort();
      } catch (e) {
        // Already finished: nothing to abort.
      }
    }
  });
}

async function irttsCacheKey(parts) {
  const bytes = new TextEncoder().encode(JSON.stringify(parts));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

function irttsCacheOpen() {
  if (!irttsCacheDb) {
    irttsCacheDb = new Promise((resolve) => {
      let request;
      try {
        request = indexedDB.open(IRTTS_CACHE_DB, 1);
      } catch (err) {
        resolve(irttsCacheUnavailable(err));
        return;
      }
      request.onupgradeneeded = () => {
        const db = request.result;
        if (db.objectStoreNames.contains(IRTTS_CACHE_STORE)) return;
        const store = db.createObjectStore(IRTTS_CACHE_STORE, { keyPath: "key" });
        store.createIndex("lastUsed", "lastUsed");
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(irttsCacheUnavailable(request.error));
      request.onblocked = () => resolve(irttsCacheUnavailable(new Error("cache database blocked")));
    });
  }
  return irttsCacheDb;
}

function irttsCacheCount(db) {
  return irttsCacheTransaction(db, "readonly", (store) => new Promise((resolve, reject) => {
    let entries = 0;
    let bytes = 0;
    const request = store.openCursor();
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) {
        resolve({ entries, bytes });
        return;
      }
      entries++;
      bytes += cursor.value.size || 0;
      cursor.continue();
    };
  }));
}

async function irttsCacheTotalsFor(db) {
  if (!irttsCacheTotals) irttsCacheTotals = await irttsCacheCount(db);
  return irttsCacheTotals;
}

async function irttsCacheGet(key) {
  const db = await irttsCacheOpen();
  if (!db) return null;
  let record = null;
  try {
    await irttsCacheTransaction(db, "readwrite", (store) => new Promise((resolve, reject) => {
      const request = store.get(key);
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        record = request.result || null;
        if (!record) {
          resolve(null);
          return;
        }
        const now = Date.now();
        if (now - (record.lastUsed || 0) < IRTTS_CACHE_TOUCH_MS) {
          resolve(record);
          return;
        }
        record.lastUsed = now;
        const touch = store.put(record);
        touch.onerror = () => resolve(record);
        touch.onsuccess = () => resolve(record);
      };
    }));
    return record;
  } catch (err) {
    if (record) return record;
    return irttsCacheUnavailable(err);
  }
}

async function irttsCachePut(record) {
  const db = await irttsCacheOpen();
  if (!db) return null;
  const now = Date.now();
  const data = record.data instanceof Uint8Array ? record.data : new Uint8Array(record.data);
  const sizes = record.sizes instanceof Uint16Array ? record.sizes : Uint16Array.from(record.sizes);
  const entry = {
    key: record.key,
    data,
    sizes,
    preSkip: record.preSkip,
    sampleCount: record.sampleCount,
    sampleRate: record.sampleRate,
    codec: record.codec || "opus",
    pageId: record.pageId || "",
    meta: record.meta || {},
    createdAt: record.createdAt || now,
    lastUsed: now,
    size: typeof record.size === "number" ? record.size : data.byteLength + sizes.byteLength,
  };
  let existed;
  try {
    existed = await irttsCacheTransaction(db, "readwrite", (store) => new Promise((resolve, reject) => {
      const get = store.getKey(entry.key);
      get.onerror = () => reject(get.error);
      get.onsuccess = () => {
        const known = get.result !== undefined;
        const put = store.put(entry);
        put.onerror = () => reject(put.error);
        put.onsuccess = () => resolve(known);
      };
    }));
  } catch (err) {
    irttsCacheTotals = null;
    return irttsCacheUnavailable(err);
  }
  try {
    const totals = await irttsCacheTotalsFor(db);
    if (!existed) {
      totals.entries++;
      totals.bytes += entry.size;
    }
    if (totals.bytes > irttsCacheMaxBytes) await irttsCacheEvict();
  } catch (err) {
    irttsCacheTotals = null;
  }
  return entry;
}

async function irttsCacheStats() {
  const empty = { entries: 0, bytes: 0, maxBytes: irttsCacheMaxBytes };
  const db = await irttsCacheOpen();
  if (!db) return empty;
  try {
    const totals = await irttsCacheTotalsFor(db);
    return { entries: totals.entries, bytes: totals.bytes, maxBytes: irttsCacheMaxBytes };
  } catch (err) {
    irttsCacheTotals = null;
    return irttsCacheUnavailable(err) || empty;
  }
}

async function irttsCacheClear() {
  const empty = { entries: 0, bytes: 0 };
  const db = await irttsCacheOpen();
  if (!db) return empty;
  try {
    await irttsCacheTransaction(db, "readwrite", (store) => irttsCacheRequest(store.clear()));
    irttsCacheTotals = { entries: 0, bytes: 0 };
    return empty;
  } catch (err) {
    irttsCacheTotals = null;
    return irttsCacheUnavailable(err) || empty;
  }
}

// Drops the entries left by other pages once they have been unused for maxAgeMs.
// Entries of the current page are always kept.
async function irttsCachePurge({ pageId = "", maxAgeMs = 0 } = {}) {
  const empty = { entries: 0, bytes: 0, removed: 0 };
  const db = await irttsCacheOpen();
  if (!db) return empty;
  const cutoff = Date.now() - maxAgeMs;
  try {
    const result = await irttsCacheTransaction(db, "readwrite", (store) => new Promise((resolve, reject) => {
      let entries = 0;
      let bytes = 0;
      let removed = 0;
      const request = store.openCursor();
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) {
          resolve({ entries, bytes, removed });
          return;
        }
        const value = cursor.value;
        if (value.pageId !== pageId && (value.lastUsed || 0) < cutoff) {
          removed++;
          cursor.delete();
        } else {
          entries++;
          bytes += value.size || 0;
        }
        cursor.continue();
      };
    }));
    // The scan just counted the whole store: it is the new total.
    irttsCacheTotals = { entries: result.entries, bytes: result.bytes };
    return result;
  } catch (err) {
    irttsCacheTotals = null;
    return irttsCacheUnavailable(err) || empty;
  }
}

async function irttsCacheEvict() {
  const empty = { entries: 0, bytes: 0, maxBytes: irttsCacheMaxBytes };
  const db = await irttsCacheOpen();
  if (!db) return empty;
  try {
    const totals = await irttsCacheTotalsFor(db);
    if (totals.bytes > irttsCacheMaxBytes) {
      await irttsCacheTransaction(db, "readwrite", (store) => new Promise((resolve, reject) => {
        const cursor = store.index("lastUsed").openCursor();
        cursor.onerror = () => reject(cursor.error);
        cursor.onsuccess = () => {
          const lru = cursor.result;
          if (!lru || totals.bytes <= irttsCacheMaxBytes) {
            resolve(null);
            return;
          }
          totals.bytes -= lru.value.size || 0;
          totals.entries--;
          lru.delete();
          lru.continue();
        };
      }));
    }
    return { entries: totals.entries, bytes: totals.bytes, maxBytes: irttsCacheMaxBytes };
  } catch (err) {
    irttsCacheTotals = null;
    return irttsCacheUnavailable(err) || empty;
  }
}

if (typeof module !== "undefined") {
  module.exports = {
    IRTTS_CACHE_DB,
    IRTTS_CACHE_STORE,
    IRTTS_CACHE_MAX_BYTES,
    irttsCacheSetMaxBytes,
    irttsCacheKey,
    irttsCacheOpen,
    irttsCacheGet,
    irttsCachePut,
    irttsCacheStats,
    irttsCacheClear,
    irttsCachePurge,
    irttsCacheEvict,
  };
}
