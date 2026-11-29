// Global settings shared by the background page, the content script and the options page.
const IRTTS_SETTINGS_KEY = "irttsSettings";
const IRTTS_PRESETS_KEY = "irttsPresets";
const IRTTS_MODEL_CACHE = "irtts-models-v1";

const IRTTS_ENCODING_CODECS = Object.freeze(["opus", "pcm"]);
const IRTTS_ENCODING_BITRATES = Object.freeze([24, 32, 40, 48, 64, 96, 128]);
const IRTTS_ENCODING_FRAMES = Object.freeze([10, 20, 40, 60]);
const IRTTS_ENCODING_APPLICATIONS = Object.freeze(["audio", "voip"]);
const IRTTS_ENCODING_BANDWIDTHS = Object.freeze([
  "narrowband", "mediumband", "wideband", "superwideband", "fullband",
]);
const IRTTS_EQ_LOWPASS = Object.freeze([0, 6000, 8000, 10000, 12000, 14000, 16000, 18000]);
const IRTTS_GRAPHIC_FREQUENCIES = Object.freeze([125, 250, 500, 1000, 2000, 4000, 8000]);
const IRTTS_GRAPHIC_Q = 0.5;
const IRTTS_GRAPHIC_RANGE = 12;

const IRTTS_DEFAULT_SETTINGS = Object.freeze({
  engine: "google",
  voices: Object.freeze({ google: "auto", piper: "fr_FR-siwis-medium", supertonic: "F1" }),
  // "engine:voice" → { optionKey: value } ; absent = the engine's default values.
  voiceOptions: Object.freeze({}),
  volume: 1,
  gainDb: 0,
  // Playback equalizer: a high-shelf de-esser, a presence bell, a warmth shelf,
  // an 8-band graphic equalizer and an optional low-pass. Gains are in dB,
  // frequencies in Hz.
  eq: Object.freeze({
    enabled: true,
    deEssDb: -6,
    deEssHz: 5000,
    presenceDb: 2,
    presenceHz: 3000,
    warmthDb: 1,
    warmthHz: 200,
    lowpassHz: 0,
    graphic: Object.freeze([0, 0, 0, 0, 0, -2, -5]),
  }),
  // Segment encoding. "pcm" stores uncompressed 16-bit samples in the cache;
  // exports are always Opus, re-encoded when needed.
  encoding: Object.freeze({
    codec: "opus",
    bitrateKbps: 128,
    frameMs: 20,
    application: "audio",
    complexity: 10,
    vbr: true,
    bandwidth: "fullband",
  }),
  export: Object.freeze({ applyEq: true }),
});

function irttsClampNumber(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function irttsPick(value, allowed, fallback) {
  return allowed.includes(value) ? value : fallback;
}

function irttsNormalizeGraphic(stored) {
  const defaults = IRTTS_DEFAULT_SETTINGS.eq.graphic;
  const list = Array.isArray(stored) ? stored : [];
  return IRTTS_GRAPHIC_FREQUENCIES.map((_, i) => irttsClampNumber(
    list[i],
    -IRTTS_GRAPHIC_RANGE,
    IRTTS_GRAPHIC_RANGE,
    defaults[i],
  ));
}

function irttsNormalizeEq(stored) {
  const e = stored || {};
  const d = IRTTS_DEFAULT_SETTINGS.eq;
  const lowpass = irttsClampNumber(e.lowpassHz, 0, 20000, d.lowpassHz);
  return {
    enabled: e.enabled !== false,
    deEssDb: irttsClampNumber(e.deEssDb, -18, 0, d.deEssDb),
    deEssHz: irttsClampNumber(e.deEssHz, 3000, 10000, d.deEssHz),
    presenceDb: irttsClampNumber(e.presenceDb, -9, 9, d.presenceDb),
    presenceHz: irttsClampNumber(e.presenceHz, 1000, 6000, d.presenceHz),
    warmthDb: irttsClampNumber(e.warmthDb, -9, 9, d.warmthDb),
    warmthHz: irttsClampNumber(e.warmthHz, 80, 500, d.warmthHz),
    lowpassHz: IRTTS_EQ_LOWPASS.reduce(
      (best, value) => (Math.abs(value - lowpass) < Math.abs(best - lowpass) ? value : best),
      0,
    ),
    graphic: irttsNormalizeGraphic(e.graphic),
  };
}

function irttsNormalizeEncoding(stored) {
  const e = stored || {};
  const d = IRTTS_DEFAULT_SETTINGS.encoding;
  return {
    codec: irttsPick(e.codec, IRTTS_ENCODING_CODECS, d.codec),
    bitrateKbps: irttsPick(Number(e.bitrateKbps), IRTTS_ENCODING_BITRATES, d.bitrateKbps),
    frameMs: irttsPick(Number(e.frameMs), IRTTS_ENCODING_FRAMES, d.frameMs),
    application: irttsPick(e.application, IRTTS_ENCODING_APPLICATIONS, d.application),
    complexity: Math.round(irttsClampNumber(e.complexity, 0, 10, d.complexity)),
    vbr: e.vbr !== false,
    bandwidth: irttsPick(e.bandwidth, IRTTS_ENCODING_BANDWIDTHS, d.bandwidth),
  };
}

function irttsNormalizeExport(stored) {
  return { applyEq: (stored || {}).applyEq !== false };
}

function irttsNormalizeSettings(stored) {
  const s = stored || {};
  return {
    ...IRTTS_DEFAULT_SETTINGS,
    ...s,
    voices: { ...IRTTS_DEFAULT_SETTINGS.voices, ...(s.voices || {}) },
    voiceOptions: { ...(s.voiceOptions || {}) },
    eq: irttsNormalizeEq(s.eq),
    encoding: irttsNormalizeEncoding(s.encoding),
    export: irttsNormalizeExport(s.export),
  };
}

function irttsVoiceKey(engine, voice) {
  return `${engine}:${voice}`;
}

// The audio cache key covers engine, voice, that voice's options and the encoding
// (synthesis/service.js): a change to any of them makes cached segments stale, and
// the content script clears the cache. Playback settings (volume, gain, equalizer)
// and the export switch are applied at play or export time and never invalidate it.
function irttsCacheInvalidatingChange(prev, next) {
  if (!prev || !next) return false;
  if (prev.engine !== next.engine) return true;
  const voice = (settings) => settings.voices[settings.engine];
  if (voice(prev) !== voice(next)) return true;
  const options = (settings) => JSON.stringify(settings.voiceOptions[irttsVoiceKey(settings.engine, voice(settings))] || null);
  if (options(prev) !== options(next)) return true;
  return JSON.stringify(prev.encoding) !== JSON.stringify(next.encoding);
}

async function irttsLoadSettings() {
  const res = await browser.storage.local.get(IRTTS_SETTINGS_KEY);
  return irttsNormalizeSettings(res[IRTTS_SETTINGS_KEY]);
}

function irttsSaveSettings(settings) {
  return browser.storage.local.set({ [IRTTS_SETTINGS_KEY]: settings });
}

/** @returns {Promise<{ id: string, name: string, engine: string, voice: string, options: object, savedAt: string }[]>} */
async function irttsLoadPresets() {
  const res = await browser.storage.local.get(IRTTS_PRESETS_KEY);
  return Array.isArray(res[IRTTS_PRESETS_KEY]) ? res[IRTTS_PRESETS_KEY] : [];
}

function irttsSavePresets(presets) {
  return browser.storage.local.set({ [IRTTS_PRESETS_KEY]: presets });
}

if (typeof module !== "undefined") {
  module.exports = {
    IRTTS_SETTINGS_KEY,
    IRTTS_PRESETS_KEY,
    IRTTS_MODEL_CACHE,
    IRTTS_ENCODING_CODECS,
    IRTTS_ENCODING_BITRATES,
    IRTTS_ENCODING_FRAMES,
    IRTTS_ENCODING_APPLICATIONS,
    IRTTS_ENCODING_BANDWIDTHS,
    IRTTS_EQ_LOWPASS,
    IRTTS_GRAPHIC_FREQUENCIES,
    IRTTS_GRAPHIC_Q,
    IRTTS_GRAPHIC_RANGE,
    IRTTS_DEFAULT_SETTINGS,
    irttsNormalizeGraphic,
    irttsNormalizeEq,
    irttsNormalizeEncoding,
    irttsNormalizeExport,
    irttsNormalizeSettings,
    irttsVoiceKey,
    irttsCacheInvalidatingChange,
    irttsLoadSettings,
    irttsSaveSettings,
    irttsLoadPresets,
    irttsSavePresets,
  };
}
