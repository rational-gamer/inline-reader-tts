// TTS engine abstraction (runs in the background page).
// Every engine turns text into mono PCM; playback, volume and gain are handled
// by IrttsAudioOutput on the page side.

/**
 * @typedef {{ samples: Float32Array, sampleRate: number }} Pcm
 * @typedef {{ label: string, loaded: number, total: number }} Progress
 * @typedef {{ voice: string, lang: string, rate: number, paragraphEnd?: boolean, onProgress?: (p: Progress) => void, [option: string]: any }} SynthesisOptions
 * @typedef {{ key: string, group: "rate"|"rhythm"|"expressivity"|"speaker"|"advanced", label: string,
 *   type: "range"|"select", default: number|string, min?: number, max?: number, step?: number,
 *   format?: "rate"|"seconds"|"semitones"|"percent"|"number", choices?: { id: number|string, label: string }[], hint?: string, help?: string }} EngineOption
 */

// Options valid for every engine (applied around the synthesis).
const IRTTS_COMMON_OPTIONS = Object.freeze([
  {
    key: "rate", group: "rate", label: "Rate", type: "range", min: 0.5, max: 2.5, step: 0.05, default: 1, format: "rate",
    help: "Reading speed. Engines with a native rate apply it during synthesis; the others use a pitch-preserving time stretch.",
  },
  {
    key: "sentencePause", group: "rhythm", label: "Pause between sentences", type: "range", min: 0, max: 2, step: 0.05, default: 0, format: "seconds",
    help: "Silence inserted between sentences inside a chunk. 0 keeps the engine's own punctuation timing.",
  },
  {
    key: "paragraphPause", group: "rhythm", label: "Pause between paragraphs", type: "range", min: 0, max: 3, step: 0.05, default: 0, format: "seconds",
    help: "Silence appended when a chunk ends a paragraph. 0 leaves the pause to the author's punctuation.",
  },
  {
    key: "pitch", group: "expressivity", label: "Voice pitch", type: "range", min: -12, max: 12, step: 0.5, default: 0, format: "semitones",
    hint: "Applied after synthesis: beyond ±4 semitones, the voice starts to sound artificial.",
    help: "Shifts the voice in semitones without changing its speed. Small values (±1 to ±3) sound natural; beyond ±4 the voice becomes artificial.",
  },
]);

class TtsEngine {
  constructor({ id, label, description, nativeRate }) {
    this.id = id;
    this.label = label;
    this.description = description;
    // false → the rate is applied afterwards by time-stretching (pitch preserved).
    this.nativeRate = nativeRate;
  }

  /** @returns {Promise<{ id: string, label: string, lang?: string }[]>} */
  async listVoices() {
    return [];
  }

  /** Engine-specific options, possibly depending on the voice. @returns {Promise<EngineOption[]>} */
  async engineOptions(voice) {
    return [];
  }

  /** @returns {Promise<EngineOption[]>} */
  async optionSchema(voice) {
    return [...IRTTS_COMMON_OPTIONS, ...(await this.engineOptions(voice))];
  }

  /** Stored values completed with the defaults of the voice. */
  async resolveOptions(voice, stored) {
    const values = stored || {};
    const schema = await this.optionSchema(voice);
    return Object.fromEntries(schema.map((o) => [o.key, o.key in values ? values[o.key] : o.default]));
  }

  /** @returns {Promise<Pcm>} */
  async synthesize(text, options) {
    throw new Error(`${this.id}: synthesize() not implemented`);
  }

  /** Frees models held in memory. */
  async unload() {}

  /** @param {SynthesisOptions} options @returns {Promise<Pcm>} */
  async render(text, options) {
    const { sentencePause = 0, paragraphPause = 0, paragraphEnd = false } = options;
    const sentences = sentencePause > 0 ? splitSentences(text) : [text];
    const parts = [];
    let sampleRate = 24000;
    for (let i = 0; i < sentences.length; i++) {
      const pcm = this.adjust(await this.synthesize(sentences[i], options), options);
      sampleRate = pcm.sampleRate;
      parts.push(pcm.samples);
      if (i < sentences.length - 1) parts.push(silence(sentencePause, sampleRate));
    }
    // A chunk may stop mid-sentence (long sentence split between words): no pause then.
    const tail = paragraphEnd ? paragraphPause : IRTTS_PAUSE_END.test(text.trim()) ? sentencePause : 0;
    if (tail > 0) parts.push(silence(tail, sampleRate));
    return { samples: concatFloat32(parts), sampleRate };
  }

  /** Rate (when not native) and pitch, both applied without changing the other. */
  adjust(pcm, { rate = 1, pitch = 0 }) {
    const factor = Math.pow(2, pitch / 12);
    const stretched = timeStretch(pcm, (this.nativeRate ? 1 : rate) / factor);
    return factor === 1 ? stretched : resample(stretched, factor);
  }
}

// Enders that earn a sentence pause: the same class as the chunker's
// IRTTS_SENTENCE_END — ASCII, ellipsis, Arabic and CJK, with the closing quotes
// and brackets that may follow them.
const IRTTS_PAUSE_END = /[.!?…。！؟؛]["'»“”‘’)\]]*$/u;

function splitSentences(text) {
  // ASCII, ellipsis and Arabic enders split on the following whitespace; CJK
  // enders are written without a space, so they split unconditionally.
  return text.split(/(?<=[.!?…؟؛][“”‘’"')\]]*)\s+|(?<=[。！？…])/u).filter((s) => s.trim());
}

function silence(seconds, sampleRate) {
  return new Float32Array(Math.round(seconds * sampleRate));
}

/** Linear resampling: factor > 1 shortens the sound and raises its pitch. */
function resample({ samples, sampleRate }, factor) {
  const out = new Float32Array(Math.floor(samples.length / factor));
  for (let i = 0; i < out.length; i++) {
    const pos = i * factor;
    const j = Math.floor(pos);
    const next = j + 1 < samples.length ? samples[j + 1] : samples[j];
    out[i] = samples[j] + (next - samples[j]) * (pos - j);
  }
  return { samples: out, sampleRate };
}

/** Downloads a file once and keeps it in the Cache API (models work offline afterwards). */
async function fetchCached(url, onProgress, label) {
  const cache = await caches.open(IRTTS_MODEL_CACHE);
  const hit = await cache.match(url);
  if (hit) return hit.arrayBuffer();

  const res = await fetch(url, { credentials: "omit" });
  if (!res.ok) throw new Error(`Download failed (HTTP ${res.status}): ${url}`);
  const total = Number(res.headers.get("Content-Length")) || 0;
  const reader = res.body.getReader();
  const parts = [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    loaded += value.length;
    if (onProgress) onProgress({ label, loaded, total });
  }
  const blob = new Blob(parts);
  await cache.put(url, new Response(blob));
  return blob.arrayBuffer();
}

async function fetchJsonCached(url) {
  return JSON.parse(new TextDecoder().decode(await fetchCached(url)));
}

/** Decodes MP3/OGG/WAV bytes to mono PCM. */
async function decodeAudio(bytes, sampleRate = 24000) {
  const ctx = new OfflineAudioContext(1, 1, sampleRate);
  const buffer = await ctx.decodeAudioData(bytes);
  return { samples: buffer.getChannelData(0), sampleRate: buffer.sampleRate };
}

function concatFloat32(parts) {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

function createOrtSession(bytes) {
  // Extension pages are not cross-origin isolated: no SharedArrayBuffer, so single-threaded WASM.
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.wasmPaths = browser.runtime.getURL("lib/ort/");
  return ort.InferenceSession.create(new Uint8Array(bytes), {
    executionProviders: ["wasm"],
    graphOptimizationLevel: "all",
  });
}

/** WSOLA time-stretch: changes speed without changing pitch. */
function timeStretch({ samples, sampleRate }, rate) {
  if (!rate || Math.abs(rate - 1) < 0.01) return { samples, sampleRate };

  const frame = Math.round(sampleRate * 0.03) & ~1;
  const hop = frame / 2;
  const tolerance = Math.round(sampleRate * 0.008);
  const win = new Float32Array(frame);
  for (let i = 0; i < frame; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / frame);

  const outLength = Math.floor(samples.length / rate);
  const out = new Float32Array(outLength + frame);
  let prev = 0;

  for (let outPos = 0; outPos < outLength; outPos += hop) {
    let pos = Math.round(outPos * rate);
    const natural = prev + hop;
    if (outPos > 0 && natural + hop <= samples.length) {
      // Pick the frame whose start best matches how the previous frame continues.
      let best = pos;
      let bestScore = -Infinity;
      const from = Math.max(0, pos - tolerance);
      const to = Math.min(samples.length - frame, pos + tolerance);
      for (let cand = from; cand <= to; cand += 2) {
        let score = 0;
        for (let i = 0; i < hop; i += 4) score += samples[cand + i] * samples[natural + i];
        if (score > bestScore) {
          bestScore = score;
          best = cand;
        }
      }
      pos = best;
    }
    if (pos + frame > samples.length) break;
    for (let i = 0; i < frame; i++) out[outPos + i] += samples[pos + i] * win[i];
    prev = pos;
  }
  return { samples: out.subarray(0, outLength), sampleRate };
}

if (typeof module !== "undefined") {
  module.exports = { TtsEngine, splitSentences, IRTTS_PAUSE_END, concatFloat32, timeStretch };
}
