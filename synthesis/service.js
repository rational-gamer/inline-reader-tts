// synthesis/service.js — engine registry, serialized synthesis and segment decoding.
// Runs in the background page: the WASM/ONNX engines need an extension page.

const ENGINES = Object.fromEntries(
  [new GoogleTranslateEngine(), new PiperEngine(), new SupertonicEngine()].map((e) => [e.id, e])
);

let activeEngine = null;
let queue = Promise.resolve();
const latestGeneration = new Map();

function getEngine(id) {
  return ENGINES[id] || ENGINES[IRTTS_DEFAULT_SETTINGS.engine];
}

function listEngines() {
  return Object.values(ENGINES).map(({ id, label, description }) => ({ id, label, description }));
}

// Generation counters are per document, not per tab: a navigation keeps the tab id
// but restarts the content script's session at 0, so a tab-scoped key would make
// every request of the new page look stale and abort it. The document is identified
// by the pageId the content script generates, because sender.documentId only exists
// from Firefox 153 and the manifest allows 140.
function requesterKey(sender, pageId) {
  const document = pageId || sender.documentId || sender.url || "";
  return sender.tab ? `tab:${sender.tab.id}:${document}` : `page:${document}`;
}

browser.tabs.onRemoved.addListener((tabId) => {
  const prefix = `tab:${tabId}:`;
  for (const key of latestGeneration.keys()) {
    if (key.startsWith(prefix)) latestGeneration.delete(key);
  }
});

// ONNX sessions must not run concurrently, so requests are serialized.
// Requests from an older generation (user skipped/stopped) are dropped before running.
function enqueue(job, { generation, pageId }, sender) {
  const requester = requesterKey(sender, String(pageId || ""));
  if (!(latestGeneration.get(requester) >= generation)) latestGeneration.set(requester, generation);
  const task = queue.then(() => {
    if (generation < latestGeneration.get(requester)) throw new Error("aborted");
    return job();
  });
  queue = task.catch(() => {});
  return task;
}

function enqueueSynthesis({ text, lang, paragraphEnd = false, generation = 0, pageId = "" }, sender) {
  return enqueue(
    () => synthesize(String(text), String(lang || ""), Boolean(paragraphEnd), progressReporter(sender)),
    { generation, pageId },
    sender,
  );
}

async function synthesize(text, lang, paragraphEnd, onProgress) {
  const settings = await irttsLoadSettings();
  const engine = getEngine(settings.engine);
  if (activeEngine && activeEngine !== engine) await activeEngine.unload();
  activeEngine = engine;
  const voice = settings.voices[engine.id];
  const options = await engine.resolveOptions(voice, settings.voiceOptions[irttsVoiceKey(engine.id, voice)]);
  return engine.render(text, { ...options, voice, lang, paragraphEnd, onProgress });
}

// Same serialization and generation abort as enqueueSynthesis, for the compressed cache path.
function enqueueOpus({ text, lang, paragraphEnd = false, generation = 0, pageId = "" }, sender) {
  return enqueue(
    () => synthesizeOpus(String(text), String(lang || ""), Boolean(paragraphEnd), String(pageId || "")),
    { generation, pageId },
    sender,
  );
}

async function synthesizeOpus(text, lang, paragraphEnd, pageId) {
  const settings = await irttsLoadSettings();
  const engine = getEngine(settings.engine);
  const voice = settings.voices[engine.id];
  const options = await engine.resolveOptions(voice, settings.voiceOptions[irttsVoiceKey(engine.id, voice)]);
  const key = await irttsCacheKey({
    v: 2,
    engine: engine.id,
    voice,
    options,
    encoding: settings.encoding,
    lang,
    paragraphEnd: Boolean(paragraphEnd),
    text: text.replace(/\s+/g, " ").trim(),
  });

  const cached = await irttsCacheGet(key);
  if (cached) {
    return {
      key,
      sampleCount: cached.sampleCount,
      preSkip: cached.preSkip,
      sampleRate: IRTTS_CODEC.sampleRate,
      codec: cached.codec || "opus",
      cached: true,
    };
  }

  if (activeEngine && activeEngine !== engine) await activeEngine.unload();
  activeEngine = engine;
  const pcm = await engine.render(text, { ...options, voice, lang, paragraphEnd });
  const encoded = await irttsEncodeSegment(
    irttsResampleTo(pcm.samples, pcm.sampleRate, IRTTS_CODEC.sampleRate),
    settings.encoding,
  );
  const record = {
    key,
    ...encoded,
    sampleRate: IRTTS_CODEC.sampleRate,
    pageId,
    meta: { engine: engine.id, voice, lang, paragraphEnd: Boolean(paragraphEnd) },
  };
  try {
    await irttsCachePut(record);
  } catch (err) {
    // A full or unavailable cache must not fail the request.
    console.warn("Inline Reader TTS: could not cache the segment.", err);
  }
  return {
    key,
    sampleCount: encoded.sampleCount,
    preSkip: encoded.preSkip,
    sampleRate: IRTTS_CODEC.sampleRate,
    codec: encoded.codec,
    cached: false,
  };
}

async function decodeSegment({ key }) {
  const record = await irttsCacheGet(key);
  if (!record) throw new Error("segment not cached");
  const samples = await irttsDecodeSegment(record);
  return { samples, sampleCount: record.sampleCount, sampleRate: IRTTS_CODEC.sampleRate };
}

function progressReporter(sender) {
  let lastStep = -1;
  return ({ label, loaded, total }) => {
    const step = total ? Math.floor((loaded * 100) / total) : Math.floor(loaded / 1e6);
    if (step === lastStep) return;
    lastStep = step;
    const msg = {
      type: "TTS_PROGRESS",
      text: total ? `${label}: ${step}%` : `${label}... ${step} MB`,
    };
    const sent = sender.tab
      ? browser.tabs.sendMessage(sender.tab.id, msg)
      : browser.runtime.sendMessage(msg);
    sent.catch(() => {});
  };
}
