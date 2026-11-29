// End-to-end background pipeline: drives the real message handlers of background.js
// with stubbed browser APIs and a fake TTS engine, against the real codec, cache and muxer.
const { test, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { pathToFileURL } = require("node:url");

// 1. IndexedDB, as test/cache.test.js does.
const { indexedDB, IDBKeyRange } = require("fake-indexeddb");
globalThis.indexedDB = indexedDB;
globalThis.IDBKeyRange = IDBKeyRange;

// 2. Browser API stub. Unknown namespaces resolve to a recording noop so a load-time
//    access that the harness did not anticipate is visible instead of throwing.
const browserCalls = [];
const noop = () => Promise.resolve();
let storedSettings = null;
const browserStub = {
  runtime: {
    onMessage: { addListener(fn) { listener = fn; } },
    getURL: (p) => pathToFileURL(path.join(__dirname, "..", p)).href,
    sendMessage: () => Promise.resolve(),
    openOptionsPage: () => Promise.resolve(),
  },
  storage: {
    local: {
      get: () => Promise.resolve(storedSettings ? { irttsSettings: storedSettings } : {}),
      set: () => Promise.resolve(),
    },
    onChanged: { addListener() {} },
  },
  action: { onClicked: { addListener() {} } },
  tabs: { sendMessage: () => Promise.resolve(), query: () => Promise.resolve([]), onRemoved: { addListener() {} } },
};
let listener = null;
globalThis.browser = new Proxy(browserStub, {
  get(target, prop) {
    if (prop in target) return target[prop];
    browserCalls.push(String(prop));
    return new Proxy(noop, { get: () => noop, apply: () => Promise.resolve() });
  },
});

// 3. Engine stubs, installed before background.js instantiates them at load.
function sine(amplitude, sampleRate, seconds) {
  const count = Math.max(1, Math.round(seconds * sampleRate));
  const samples = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const t = i / sampleRate;
    samples[i] = amplitude * Math.sin(2 * Math.PI * 220 * t) * (0.6 + 0.4 * Math.sin(2 * Math.PI * 3 * t));
  }
  return samples;
}

globalThis.TtsEngine = class {};

function fakeEngine(id, label) {
  return class {
    constructor() {
      this.id = id;
      this.label = label;
      this.description = `${label} (test stub)`;
    }
    async resolveOptions() { return {}; }
    async listVoices() { return [{ id: "v", label: "v" }]; }
    async optionSchema() { return []; }
    async unload() {}
    async render(text, { lang, paragraphEnd }) {
      void lang;
      void paragraphEnd;
      return { samples: sine(0.5, 24000, text.length * 0.02), sampleRate: 24000 };
    }
  };
}

globalThis.GoogleTranslateEngine = fakeEngine("google", "Google Translate");
globalThis.PiperEngine = fakeEngine("piper", "Piper");
globalThis.SupertonicEngine = fakeEngine("supertonic", "Supertonic");

// 4. Classic scripts share globals in Node only through explicit assignment.
//    settings.js has no module.exports, so its real source is evaluated to obtain the
//    top-level bindings instead of duplicating them here.
const settingsExports = require("../settings.js");
const settingsSource = fs.readFileSync(path.join(__dirname, "../settings.js"), "utf8");
const settingsBindings = new Function(
  `${settingsSource}\nreturn { IRTTS_DEFAULT_SETTINGS, IRTTS_GRAPHIC_FREQUENCIES, IRTTS_GRAPHIC_Q, IRTTS_GRAPHIC_RANGE, irttsLoadSettings, irttsVoiceKey, irttsNormalizeSettings };`,
)();
for (const name of Object.keys(settingsBindings)) {
  globalThis[name] = settingsExports[name] || settingsBindings[name];
}

Object.assign(
  globalThis,
  require("../synthesis/encoding.js"),
  require("../equalizer/eq.js"),
  require("../export/track-export/mp4-muxer.js"),
  require("../synthesis/cache.js"),
  require("../export/track-export/index.js"),
);

// The service files are classic scripts without module.exports: their real source is
// evaluated to obtain the top-level bindings, as for settings.js above.
function loadClassic(relative, names) {
  const source = fs.readFileSync(path.join(__dirname, "..", relative), "utf8");
  Object.assign(globalThis, new Function(`${source}\nreturn { ${names.join(", ")} };`)());
}

loadClassic("synthesis/service.js", ["enqueueSynthesis", "enqueueOpus", "decodeSegment", "listEngines", "getEngine"]);
loadClassic("export/service.js", ["exportMp4"]);

require("../background.js");

// 5. Call the captured listener directly, as the runtime would.
const sendAs = (sender, msg) => listener(msg, typeof sender === "string" ? { url: sender } : sender);
const send = (msg) => sendAs("test://page", msg);

const clear = () => send({ type: "TTS_CACHE_CLEAR" });

beforeEach(() => {
  storedSettings = null;
  return clear();
});
afterEach(clear);

const OPUS = (text, overrides = {}) => ({
  type: "TTS_SYNTHESIZE_OPUS",
  text,
  lang: "en",
  paragraphEnd: true,
  generation: 0,
  ...overrides,
});

test("TTS_SYNTHESIZE_OPUS encodes a 48 kHz Opus segment", async () => {
  const result = await send(OPUS("Hello world."));

  assert.equal(result.sampleRate, 48000);
  assert.ok(result.sampleCount > 0, `sampleCount ${result.sampleCount}`);
  assert.ok(result.preSkip > 0, `preSkip ${result.preSkip}`);
  assert.equal(result.cached, false);
  assert.match(result.key, /^[0-9a-f]{64}$/);
  // The encoded audio stays in the cache: the response only carries its metadata.
  assert.equal(result.data, undefined);
  const decoded = await send({ type: "TTS_DECODE_SEGMENT", key: result.key });
  assert.equal(decoded.samples.length, result.sampleCount);
});

test("the second identical request is served from the persistent cache", async () => {
  const first = await send(OPUS("Hello world."));
  const second = await send(OPUS("Hello world."));

  assert.equal(second.cached, true);
  assert.equal(second.key, first.key);
  assert.equal(second.sampleCount, first.sampleCount);
  assert.equal(second.preSkip, first.preSkip);

  const decoded = await send({ type: "TTS_DECODE_SEGMENT", key: second.key });
  assert.equal(decoded.samples.length, first.sampleCount);
  assert.ok(decoded.samples.some((value) => value !== 0), "the cached audio is not silence");
});

test("a different text yields a different cache key", async () => {
  const first = await send(OPUS("Hello world."));
  const other = await send(OPUS("Hello world, again."));

  assert.notEqual(other.key, first.key);
  assert.equal(other.cached, false);
});

test("TTS_DECODE_SEGMENT decodes the cached segment", async () => {
  const encoded = await send(OPUS("Hello world."));
  const decoded = await send({ type: "TTS_DECODE_SEGMENT", key: encoded.key });

  assert.equal(decoded.sampleCount, encoded.sampleCount);
  assert.equal(decoded.sampleRate, 48000);
  assert.ok(decoded.samples instanceof Int16Array);
  assert.equal(decoded.samples.length, encoded.sampleCount);

  await assert.rejects(
    send({ type: "TTS_DECODE_SEGMENT", key: "0".repeat(64) }),
    /segment not cached/,
  );
});

test("TTS_EXPORT_MP4 muxes two segments into a decodable file", async (t) => {
  const first = await send(OPUS("Hello world."));
  const second = await send(OPUS("A second, longer sentence for the export."));
  const { bytes } = await send({ type: "TTS_EXPORT_MP4", keys: [first.key, second.key] });

  assert.ok(bytes instanceof Uint8Array);
  assert.equal(Buffer.from(bytes.subarray(4, 8)).toString("latin1"), "ftyp");

  const file = path.join(os.tmpdir(), `irtts-pipeline-${process.pid}.mp4`);
  fs.writeFileSync(file, bytes);
  t.after(() => fs.rmSync(file, { force: true }));

  const probe = spawnSync("ffprobe", ["-v", "error", "-show_streams", "-show_format", "-of", "json", file], { encoding: "utf8" });
  if (probe.error && probe.error.code === "ENOENT") {
    t.skip("ffprobe not on PATH");
    return;
  }
  assert.equal(probe.status, 0, probe.stderr);
  const info = JSON.parse(probe.stdout);
  const audio = info.streams.filter((stream) => stream.codec_name === "opus");
  assert.equal(audio.length, 1);
  assert.equal(Number(audio[0].sample_rate), 48000);
  assert.equal(audio[0].channels, 1);
  // The chapter track is a second, text-only stream.
  assert.equal(info.streams.length, 2);
  assert.equal(info.streams.filter((stream) => stream.codec_type === "audio").length, 1);
  const expected = (first.sampleCount + second.sampleCount) / 48000;
  const duration = Number(info.format.duration);
  assert.ok(Math.abs(duration - expected) <= 0.15, `duration ${duration} vs ${expected}`);

  const decode = spawnSync("ffmpeg", ["-v", "error", "-i", file, "-f", "null", "-"], { encoding: "utf8" });
  assert.equal(decode.status, 0, decode.stderr);
  assert.equal(decode.stderr, "");

  await assert.rejects(
    send({ type: "TTS_EXPORT_MP4", keys: [first.key, "0".repeat(64)] }),
    /segment not cached/,
  );
});

test("TTS_CACHE_INFO counts entries and TTS_CACHE_CLEAR empties them", async () => {
  await send(OPUS("Hello world."));
  await send(OPUS("A second, longer sentence for the export."));

  const stats = await send({ type: "TTS_CACHE_INFO" });
  assert.ok(stats.entries >= 2, `entries ${stats.entries}`);
  assert.ok(stats.bytes > 0, `bytes ${stats.bytes}`);

  await send({ type: "TTS_CACHE_CLEAR" });
  const cleared = await send({ type: "TTS_CACHE_INFO" });
  assert.equal(cleared.entries, 0);
  assert.equal(cleared.bytes, 0);

  const again = await send(OPUS("Hello world."));
  assert.equal(again.cached, false);
});

test("a newer generation aborts the queued synthesis", async () => {
  // A distinct requester keeps this test independent of the generation counters of the others.
  const url = "test://generation";
  const stale = sendAs(url, OPUS("Hello world.", { generation: 5 }));
  const fresh = sendAs(url, OPUS("Hello world.", { generation: 9 }));

  await assert.rejects(stale, /aborted/);
  const result = await fresh;
  assert.equal(result.sampleRate, 48000);
  assert.ok(result.sampleCount > 0);
});

test("a navigation keeps the tab id but restarts the generation", async () => {
  // Same tab, same URL, new document: the content script's session starts again at 0
  // and must not be mistaken for a stale request of the previous page. pageId is what
  // identifies the document, because sender.documentId only exists from Firefox 153.
  const tab = { id: 7 };
  const first = await sendAs({ tab, url: "test://same" }, OPUS("Hello world.", { generation: 4, pageId: "doc-a" }));
  const second = await sendAs({ tab, url: "test://same" }, OPUS("Hello world.", { generation: 0, pageId: "doc-b" }));

  assert.ok(first.sampleCount > 0);
  assert.ok(second.sampleCount > 0);
});

test("TTS_CACHE_PURGE drops another page's segments after the grace period", async () => {
  await sendAs({ url: "test://a", documentId: "page-a" }, OPUS("Hello world.", { pageId: "page-a" }));

  const kept = await send({ type: "TTS_CACHE_PURGE", pageId: "page-b", maxAgeMs: 15 * 60 * 1000 });
  assert.equal(kept.removed, 0);
  assert.equal(kept.entries, 1);

  const own = await send({ type: "TTS_CACHE_PURGE", pageId: "page-a", maxAgeMs: 0 });
  assert.equal(own.removed, 0);

  const purged = await send({ type: "TTS_CACHE_PURGE", pageId: "page-b", maxAgeMs: 0 });
  assert.equal(purged.removed, 1);
  assert.equal((await send({ type: "TTS_CACHE_INFO" })).entries, 0);
});

test("the encoding settings are part of the cache key", async () => {
  const first = await send(OPUS("Hello world."));
  storedSettings = { encoding: { bitrateKbps: 96 } };
  const second = await send(OPUS("Hello world."));

  assert.notEqual(second.key, first.key);
  assert.equal(second.cached, false);
});

test("PCM segments are cached uncompressed and exported as Opus", async (t) => {
  storedSettings = { encoding: { codec: "pcm" } };
  const result = await send(OPUS("Hello world."));
  assert.equal(result.codec, "pcm");

  const decoded = await send({ type: "TTS_DECODE_SEGMENT", key: result.key });
  assert.equal(decoded.samples.length, result.sampleCount);

  const { bytes } = await send({ type: "TTS_EXPORT_MP4", keys: [result.key] });
  const file = path.join(os.tmpdir(), `irtts-pcm-${process.pid}.mp4`);
  fs.writeFileSync(file, bytes);
  t.after(() => fs.rmSync(file, { force: true }));

  const probe = spawnSync("ffprobe", ["-v", "error", "-show_streams", "-of", "json", file], { encoding: "utf8" });
  if (probe.error && probe.error.code === "ENOENT") {
    t.skip("ffprobe not on PATH");
    return;
  }
  assert.equal(probe.status, 0, probe.stderr);
  const info = JSON.parse(probe.stdout);
  assert.equal(info.streams.filter((stream) => stream.codec_name === "opus").length, 1);
});

test("the export applies the equalizer unless disabled", async () => {
  const first = await send(OPUS("Hello world."));
  const withEq = await send({ type: "TTS_EXPORT_MP4", keys: [first.key] });

  storedSettings = { export: { applyEq: false } };
  const withoutEq = await send({ type: "TTS_EXPORT_MP4", keys: [first.key] });

  assert.notDeepEqual(Buffer.from(withEq.bytes), Buffer.from(withoutEq.bytes));
});

test("the graphic equalizer is normalized to seven bands", () => {
  const settings = irttsNormalizeSettings({ eq: { graphic: [1, 2] } });
  assert.equal(settings.eq.graphic.length, 7);
  assert.equal(settings.eq.graphic[0], 1);
  assert.equal(settings.eq.graphic[1], 2);
  assert.equal(settings.eq.graphic[6], IRTTS_DEFAULT_SETTINGS.eq.graphic[6]);
  assert.equal(irttsNormalizeSettings({ eq: { graphic: [99, -99] } }).eq.graphic[0], 12);
  assert.equal(irttsNormalizeSettings({ eq: { graphic: [99, -99] } }).eq.graphic[1], -12);
});

test("the load touched no browser API outside the stub", () => {
  assert.deepEqual(browserCalls, []);
});
