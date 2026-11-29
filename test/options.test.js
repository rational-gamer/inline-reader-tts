// The options page: its group modules run in one context against a minimal DOM,
// with the browser API stubbed. The emphasis is on what a saved change does to the
// audio cache, which is the part a user cannot see and cannot check by hand.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.join(__dirname, "..");
const OPTION_SCRIPTS = ["dom.js", "help.js", "storage.js", "encoding.js", "playback.js", "equalizer.js", "presets.js"];

class FakeElement {
  constructor(tag = "div") {
    this.tagName = tag.toUpperCase();
    this.id = "";
    this.className = "";
    this.textContent = "";
    this.value = "";
    this.checked = false;
    this.disabled = false;
    this.hidden = false;
    this.children = [];
    this.listeners = {};
    this.attributes = {};
    this.options = [];
  }
  addEventListener(type, fn) {
    (this.listeners[type] = this.listeners[type] || []).push(fn);
  }
  dispatch(type, event = {}) {
    const event_ = { target: this, preventDefault() {}, stopPropagation() {}, ...event };
    return Promise.all((this.listeners[type] || []).map((fn) => fn(event_)));
  }
  append(...nodes) {
    this.children.push(...nodes);
  }
  replaceChildren(...nodes) {
    this.children = nodes;
    if (this.tagName === "SELECT") this.options = nodes;
  }
  setAttribute(name, value) {
    this.attributes[name] = String(value);
  }
  getAttribute(name) {
    return this.attributes[name];
  }
  querySelector() {
    return null;
  }
  querySelectorAll() {
    return [];
  }
}

function createDom() {
  const elements = new Map();
  const document = {
    getElementById(id) {
      return elements.get(id) || null;
    },
    createElement(tag) {
      return new FakeElement(tag);
    },
    createElementNS(_ns, tag) {
      return new FakeElement(tag);
    },
    querySelectorAll() {
      return [];
    },
    querySelector() {
      return null;
    },
    addEventListener() {},
    removeEventListener() {},
    body: new FakeElement("body"),
  };
  return { document, elements };
}

// Loads the option modules in one context. Returns the context plus the recorded
// browser traffic, so a test can assert what the page saved and what it asked the
// background for.
function loadOptions({ settings, cacheInfo, cacheClear } = {}) {
  const { document, elements } = createDom();
  const html = fs.readFileSync(path.join(ROOT, "options.html"), "utf8");
  for (const match of html.matchAll(/\bid="([^"]+)"/g)) {
    if (!elements.has(match[1])) elements.set(match[1], new FakeElement("div"));
  }

  const sent = [];
  const saved = [];
  const deleted = [];
  const context = vm.createContext({
    console,
    document,
    Option: class {
      constructor(label, value) {
        this.label = label;
        this.value = String(value);
      }
    },
    crypto: { randomUUID: () => "uuid-1" },
    navigator: { storage: { estimate: () => Promise.resolve({ usage: 12e6 }) } },
    caches: { delete: (name) => { deleted.push(name); return Promise.resolve(true); } },
    browser: {
      runtime: {
        sendMessage: (msg) => {
          sent.push(msg);
          if (msg.type === "TTS_CACHE_INFO") return Promise.resolve(cacheInfo || { entries: 0, bytes: 0, maxBytes: 200e6 });
          if (msg.type === "TTS_CACHE_CLEAR" && cacheClear) return cacheClear(msg);
          return Promise.resolve(undefined);
        },
        onMessage: { addListener() {} },
      },
      storage: {
        local: {
          set: (value) => {
            saved.push(value);
            return Promise.resolve();
          },
        },
      },
    },
    IrttsAudioOutput: class {
      setLevel() {}
      setEq() {}
    },
    IRTTS_MODEL_CACHE: "irtts-models",
  });
  context.window = context;
  context.globalThis = context;

  Object.assign(context, require("../settings.js"));
  for (const file of OPTION_SCRIPTS) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, "options", file), "utf8"), context, { filename: `options/${file}` });
  }

  const state = {
    settings: context.irttsNormalizeSettings(settings),
    engines: [{ id: "google", label: "Google Translate" }],
    presets: [],
    schema: [],
    values: {},
    audio: new context.IrttsAudioOutput(),
    statuses: [],
  };
  state.save = () => {
    saved.push({ [context.IRTTS_SETTINGS_KEY]: state.settings });
    return Promise.resolve();
  };
  state.setStatus = (text) => state.statuses.push(text);
  state.refreshOutputs = () => {
    for (const group of context.IrttsOptionGroups) group.refresh?.(state);
  };

  return { context, state, elements, sent, saved, deleted };
}

function boot({ settings, cacheInfo, cacheClear } = {}) {
  const harness = loadOptions({ settings, cacheInfo, cacheClear });
  for (const group of harness.context.IrttsOptionGroups) group.load?.(harness.state);
  for (const group of harness.context.IrttsOptionGroups) group.init?.(harness.state);
  harness.state.refreshOutputs();
  return harness;
}

const lastSaved = (saved) => saved[saved.length - 1][Object.keys(saved[saved.length - 1])[0]];

test("every element id the option modules read exists in options.html", () => {
  const html = fs.readFileSync(path.join(ROOT, "options.html"), "utf8");
  const ids = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
  const missing = [];
  for (const file of OPTION_SCRIPTS) {
    const source = fs.readFileSync(path.join(ROOT, "options", file), "utf8");
    for (const match of source.matchAll(/\$\("([^"]+)"\)/g)) {
      if (!ids.has(match[1])) missing.push(`${file}: ${match[1]}`);
    }
  }
  assert.deepEqual(missing, [], "ids read by the page but absent from options.html");
});

test("the encoding group loads the stored encoding into the controls", () => {
  const { elements, state } = boot({
    settings: { encoding: { codec: "opus", bitrateKbps: 96, frameMs: 40, complexity: 7 } },
  });
  assert.equal(elements.get("codec").value, "opus");
  assert.equal(elements.get("bitrate").value, "96");
  assert.equal(elements.get("frameMs").value, "40");
  assert.equal(elements.get("complexity").value, 7);
  assert.equal(elements.get("bitrate").disabled, false, "Opus parameters stay editable for Opus");
  assert.equal(elements.get("codecHint").textContent, "");
  assert.equal(state.settings.encoding.frameMs, 40);
});

test("switching to PCM disables the Opus parameters and explains why", async () => {
  const { elements, state, saved } = boot({});
  elements.get("codec").value = "pcm";
  await elements.get("codec").dispatch("change");
  for (const id of ["bitrate", "frameMs", "application", "complexity", "vbr", "bandwidth"]) {
    assert.equal(elements.get(id).disabled, true, `${id} disabled for PCM`);
  }
  assert.match(elements.get("codecHint").textContent, /uncompressed/);
  assert.equal(lastSaved(saved).encoding.codec, "pcm");
  assert.equal(state.settings.encoding.codec, "pcm");
});

test("changing the frame size saves it and invalidates the audio cache", async () => {
  const { elements, state, saved, context } = boot({ settings: { encoding: { frameMs: 20 } } });
  const before = context.irttsNormalizeSettings(state.settings);
  elements.get("frameMs").value = "60";
  await elements.get("frameMs").dispatch("change");
  const after = lastSaved(saved);
  assert.equal(after.encoding.frameMs, 60);
  assert.equal(context.irttsCacheInvalidatingChange(before, after), true, "cached segments were encoded at the old frame size");
});

test("changing the volume saves it without invalidating the audio cache", async () => {
  const { elements, state, saved, context } = boot({ settings: { volume: 0.8 } });
  const before = context.irttsNormalizeSettings(state.settings);
  elements.get("volume").value = "40";
  await elements.get("volume").dispatch("input");
  await elements.get("volume").dispatch("change");
  const after = lastSaved(saved);
  assert.equal(after.volume, 0.4);
  assert.equal(elements.get("volumeOut").textContent, "40 %");
  assert.equal(context.irttsCacheInvalidatingChange(before, after), false, "volume is applied at playback");
});

test("changing an equalizer slider saves it without invalidating the audio cache", async () => {
  const { elements, state, saved, context } = boot({ settings: { eq: { deEssDb: -4 } } });
  const before = context.irttsNormalizeSettings(state.settings);
  elements.get("deEssDb").value = "-8";
  await elements.get("deEssDb").dispatch("input");
  await elements.get("deEssDb").dispatch("change");
  const after = lastSaved(saved);
  assert.equal(after.eq.deEssDb, -8);
  assert.equal(elements.get("deEssDbOut").textContent, "-8 dB");
  assert.equal(context.irttsCacheInvalidatingChange(before, after), false, "the equalizer runs at playback and export");
});

test("the clear-audio-cache button empties the cache and refreshes the label", async () => {
  let cleared = 0;
  const { elements, state, sent } = boot({
    cacheInfo: { entries: 12, bytes: 24e6, maxBytes: 200e6 },
    cacheClear: () => {
      cleared++;
      return Promise.resolve({ entries: 0, bytes: 0 });
    },
  });
  await elements.get("clearAudioCache").dispatch("click");
  assert.equal(cleared, 1);
  assert.ok(sent.some((msg) => msg.type === "TTS_CACHE_CLEAR"), "the page asked the background to clear the cache");
  assert.match(state.statuses.at(-1), /Cached audio deleted/);
});

test("a failing cache clear is reported instead of swallowed", async () => {
  const { elements, state } = boot({ cacheClear: () => Promise.reject(new Error("disk on fire")) });
  await elements.get("clearAudioCache").dispatch("click");
  assert.match(state.statuses.at(-1), /Could not delete cached audio: disk on fire/);
});

test("the clear-models button deletes the model cache", async () => {
  const { elements, state, deleted, context } = boot({});
  await elements.get("clearCache").dispatch("click");
  assert.deepEqual(deleted, [context.IRTTS_MODEL_CACHE]);
  assert.match(state.statuses.at(-1), /Models deleted/);
});

test("the cache label reports entries, size and limit", async () => {
  const { elements, context } = boot({ cacheInfo: { entries: 12, bytes: 24e6, maxBytes: 200e6 } });
  await context.showAudioCache();
  assert.equal(elements.get("audioCache").textContent, "Cached audio: 12 segment(s), 24 MB (limit 200 MB).");
});

test("the storage label reports the space used", async () => {
  const { elements, context } = boot({});
  await context.showStorageUsage();
  assert.equal(elements.get("storage").textContent, "Space used by the extension: 12 MB.");
});

test("the cache-invalidating rule follows the cache key", () => {
  const { context } = boot({});
  const base = context.irttsNormalizeSettings({});
  const change = (patch) => context.irttsNormalizeSettings({ ...base, ...patch });

  assert.equal(context.irttsCacheInvalidatingChange(base, change({ engine: "piper" })), true, "engine");
  assert.equal(context.irttsCacheInvalidatingChange(base, change({ voices: { ...base.voices, google: "other" } })), true, "voice");
  assert.equal(
    context.irttsCacheInvalidatingChange(base, change({ voiceOptions: { "google:auto": { rate: 1.2 } } })),
    true,
    "voice options",
  );
  assert.equal(context.irttsCacheInvalidatingChange(base, change({ encoding: { ...base.encoding, bitrateKbps: 64 } })), true, "encoding");

  assert.equal(context.irttsCacheInvalidatingChange(base, change({ volume: 0.3 })), false, "volume");
  assert.equal(context.irttsCacheInvalidatingChange(base, change({ gainDb: 9 })), false, "gain");
  assert.equal(context.irttsCacheInvalidatingChange(base, change({ eq: { ...base.eq, deEssDb: -9 } })), false, "equalizer");
  assert.equal(context.irttsCacheInvalidatingChange(base, change({ export: { applyEq: false } })), false, "export switch");
  assert.equal(context.irttsCacheInvalidatingChange(base, base), false, "no change");
});

test("options of a voice that is not selected do not invalidate the cache", () => {
  const { context } = boot({});
  const base = context.irttsNormalizeSettings({ engine: "google", voices: { google: "default", piper: "a" } });
  const other = context.irttsNormalizeSettings({
    ...base,
    voiceOptions: { ...base.voiceOptions, "piper:a": { rate: 1.5 } },
  });
  assert.equal(context.irttsCacheInvalidatingChange(base, other), false);
});
