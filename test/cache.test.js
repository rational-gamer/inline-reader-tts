// IndexedDB audio cache tests, run against fake-indexeddb.
const { test } = require("node:test");
const assert = require("node:assert/strict");

const { indexedDB, IDBKeyRange } = require("fake-indexeddb");
globalThis.indexedDB = indexedDB;
globalThis.IDBKeyRange = IDBKeyRange;

const {
  IRTTS_CACHE_MAX_BYTES,
  irttsCacheSetMaxBytes,
  irttsCacheKey,
  irttsCacheGet,
  irttsCachePut,
  irttsCacheStats,
  irttsCacheClear,
  irttsCachePurge,
  irttsCacheEvict,
} = require("../synthesis/cache.js");

// A hit only rewrites the record once lastUsed is older than the touch threshold.
const tick = (ms = 1100) => new Promise((resolve) => setTimeout(resolve, ms));

function segment(key, size, overrides = {}) {
  return {
    key,
    data: new Uint8Array(1),
    sizes: new Uint16Array(1),
    preSkip: 312,
    sampleCount: 960,
    sampleRate: 48000,
    size,
    ...overrides,
  };
}

test("put and get round trip the typed arrays", async () => {
  await irttsCacheClear();
  await irttsCachePut({
    key: "round-trip",
    data: Uint8Array.from([1, 2, 3, 250]),
    sizes: Uint16Array.from([2, 2]),
    preSkip: 312,
    sampleCount: 960,
    sampleRate: 48000,
    meta: { engine: "test" },
  });

  const record = await irttsCacheGet("round-trip");
  assert.ok(record);
  assert.ok(record.data instanceof Uint8Array);
  assert.deepEqual(Array.from(record.data), [1, 2, 3, 250]);
  assert.ok(record.sizes instanceof Uint16Array);
  assert.deepEqual(Array.from(record.sizes), [2, 2]);
  assert.equal(record.preSkip, 312);
  assert.equal(record.sampleCount, 960);
  assert.equal(record.sampleRate, 48000);
  assert.equal(record.meta.engine, "test");
  assert.equal(record.size, 8);
  assert.equal(await irttsCacheGet("missing"), null);
});

test("cache key is stable and follows the option values", async () => {
  const parts = { v: 1, engine: "piper", voice: "en", options: { rate: 1 }, lang: "en", paragraphEnd: false, text: "hello" };
  const first = await irttsCacheKey(parts);
  const same = await irttsCacheKey({ ...parts, options: { rate: 1 } });
  const changed = await irttsCacheKey({ ...parts, options: { rate: 1.1 } });

  assert.match(first, /^[0-9a-f]{64}$/);
  assert.equal(first, same);
  assert.notEqual(first, changed);
});

test("stats count entries and summed bytes", async () => {
  await irttsCacheClear();
  await irttsCachePut({ ...segment("a", undefined), data: new Uint8Array(10), sizes: new Uint16Array(2) });
  await irttsCachePut({ ...segment("b", undefined), data: new Uint8Array(20), sizes: new Uint16Array(4) });

  const stats = await irttsCacheStats();
  assert.equal(stats.entries, 2);
  assert.equal(stats.bytes, 14 + 28);
  assert.equal(stats.maxBytes, IRTTS_CACHE_MAX_BYTES);
});

test("eviction drops the least recently used entries until the total fits", async () => {
  await irttsCacheClear();
  irttsCacheSetMaxBytes(1e9);
  await irttsCachePut(segment("old", 100));
  await tick();
  await irttsCachePut(segment("middle", 100));
  await tick();
  await irttsCachePut(segment("new", 100));
  await tick();
  await irttsCacheGet("old");

  irttsCacheSetMaxBytes(250);
  const stats = await irttsCacheEvict();
  assert.equal(stats.entries, 2);
  assert.equal(stats.bytes, 200);
  assert.equal(stats.maxBytes, 250);
  assert.ok(await irttsCacheGet("old"));
  assert.ok(await irttsCacheGet("new"));
  assert.equal(await irttsCacheGet("middle"), null);
  irttsCacheSetMaxBytes(IRTTS_CACHE_MAX_BYTES);
});

test("purge keeps the current page and drops the other pages once they are old", async () => {
  await irttsCacheClear();
  await irttsCachePut(segment("mine", 100, { pageId: "page-a" }));
  await irttsCachePut(segment("other", 100, { pageId: "page-b" }));

  const kept = await irttsCachePurge({ pageId: "page-a", maxAgeMs: 15 * 60 * 1000 });
  assert.equal(kept.removed, 0);
  assert.equal(kept.entries, 2);

  const purged = await irttsCachePurge({ pageId: "page-a", maxAgeMs: 0 });
  assert.equal(purged.removed, 1);
  assert.equal(purged.entries, 1);
  assert.equal(purged.bytes, 100);
  assert.ok(await irttsCacheGet("mine"));
  assert.equal(await irttsCacheGet("other"), null);
});

test("clear empties the store", async () => {
  await irttsCacheClear();
  await irttsCachePut(segment("gone", 100));

  assert.deepEqual(await irttsCacheClear(), { entries: 0, bytes: 0 });
  const stats = await irttsCacheStats();
  assert.equal(stats.entries, 0);
  assert.equal(stats.bytes, 0);
});
