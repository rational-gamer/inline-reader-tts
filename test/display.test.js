// content.js is an IIFE with a shadow-DOM player: it is loaded here with a stub
// document and window, to check the display-refresh wiring a backgrounded Android
// page relies on. The player itself is not exercised.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.join(__dirname, "..");
const settings = require("../settings.js");

function loadContent() {
  const listeners = { document: {}, window: {} };
  const record = (bucket) => (type, fn) => {
    (bucket[type] = bucket[type] || []).push(fn);
  };
  const element = () => ({
    style: { setProperty() {} },
    dataset: {},
    classList: { add() {}, remove() {}, toggle() {} },
    children: [],
    setAttribute() {},
    removeAttribute() {},
    append() {},
    appendChild() {},
    replaceChildren() {},
    addEventListener() {},
    removeEventListener() {},
    querySelector: () => null,
    querySelectorAll: () => [],
  });

  const document = {
    visibilityState: "hidden",
    documentElement: { lang: "en" },
    body: element(),
    addEventListener: record(listeners.document),
    removeEventListener() {},
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: element,
    createRange: () => ({ setStart() {}, collapse() {}, insertNode() {} }),
    createTreeWalker: () => ({ nextNode: () => null }),
  };

  const window = {
    __irttsInjected: false,
    addEventListener: record(listeners.window),
    removeEventListener() {},
  };

  const messages = [];
  const context = vm.createContext({
    console,
    window,
    document,
    navigator: { language: "en" },
    crypto: { randomUUID: () => "page-1" },
    setInterval,
    clearInterval,
    setTimeout,
    clearTimeout,
    IrttsAudioOutput: class {
      setLevel() {}
      setEq() {}
      unlock() {}
      ready() {
        return Promise.resolve(true);
      }
      stop() {}
      pause() {}
      resume() {}
      position() {
        return 0;
      }
      play() {
        return Promise.resolve(true);
      }
    },
    IRTTS_DEFAULT_SETTINGS: settings.IRTTS_DEFAULT_SETTINGS,
    irttsNormalizeSettings: settings.irttsNormalizeSettings,
    irttsLoadSettings: () => Promise.resolve(settings.irttsNormalizeSettings()),
    irttsVoiceKey: settings.irttsVoiceKey,
    irttsCacheInvalidatingChange: settings.irttsCacheInvalidatingChange,
    browser: {
      runtime: {
        sendMessage: (msg) => {
          messages.push(msg);
          return Promise.resolve(undefined);
        },
        onMessage: { addListener: record(listeners.window) },
      },
      storage: { onChanged: { addListener() {} } },
    },
  });
  context.globalThis = context;

  vm.runInContext(fs.readFileSync(path.join(ROOT, "content.js"), "utf8"), context, { filename: "content.js" });
  return { listeners, messages };
}

test("content.js refreshes the player when the page becomes visible again", () => {
  const { listeners } = loadContent();
  assert.equal((listeners.document.visibilitychange || []).length, 1, "one visibilitychange listener");
  assert.ok((listeners.window.pageshow || []).length >= 1, "a pageshow listener for the back/forward cache");
});

test("a visibility change while the player is closed touches nothing", () => {
  const { listeners } = loadContent();
  const [onVisibility] = listeners.document.visibilitychange;
  assert.doesNotThrow(() => onVisibility({ type: "visibilitychange" }));
});

test("a pageshow restore while the player is closed touches nothing", () => {
  const { listeners } = loadContent();
  const [onPageShow] = listeners.window.pageshow;
  assert.doesNotThrow(() => onPageShow({ type: "pageshow", persisted: true }));
});
