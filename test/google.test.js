// Google Translate engine: every request stays within the 200-character endpoint limit.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const { irttsSplitByChars } = require("../chunker/chunker.js");
globalThis.irttsSplitByChars = irttsSplitByChars;

const read = (file) => fs.readFileSync(path.join(__dirname, "..", file), "utf8");
const base = new Function(`${read("synthesis/engines/base.js")}\nreturn { TtsEngine, concatFloat32 };`)();
globalThis.TtsEngine = base.TtsEngine;
globalThis.concatFloat32 = base.concatFloat32;
globalThis.decodeAudio = async (bytes) => ({ samples: new Float32Array(bytes.byteLength), sampleRate: 24000 });

const { GoogleTranslateEngine } = new Function(
  `${read("synthesis/engines/google.js")}\nreturn { GoogleTranslateEngine };`,
)();

function stubFetch(status = 200, bytes = 100) {
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(url);
    return {
      ok: status >= 200 && status < 300,
      status,
      arrayBuffer: async () => new ArrayBuffer(bytes),
    };
  };
  return calls;
}

const query = (url) => new URL(url).searchParams.get("q");

test("a chunk longer than 200 characters is fetched in pieces", async () => {
  const calls = stubFetch();
  const text = "word ".repeat(80).trim();
  assert.equal(text.length, 399);

  const pcm = await new GoogleTranslateEngine().synthesize(text, { voice: "en", lang: "en" });

  assert.ok(calls.length >= 2, `calls ${calls.length}`);
  for (const url of calls) assert.ok(query(url).length <= 200, `q length ${query(url).length}`);
  assert.equal(calls.map(query).join(" "), text);
  assert.equal(pcm.samples.length, calls.length * 100);
  assert.equal(pcm.sampleRate, 24000);
});

test("a short chunk is a single request", async () => {
  const calls = stubFetch();
  const pcm = await new GoogleTranslateEngine().synthesize("Hello world.", { voice: "auto", lang: "fr-FR" });

  assert.equal(calls.length, 1);
  assert.equal(query(calls[0]), "Hello world.");
  assert.equal(new URL(calls[0]).searchParams.get("tl"), "fr");
  assert.equal(pcm.samples.length, 100);
});

test("an HTTP error is reported with its status", async () => {
  stubFetch(400);
  await assert.rejects(
    new GoogleTranslateEngine().synthesize("Hello world.", { voice: "en", lang: "en" }),
    /Google TTS: HTTP 400/,
  );
});
