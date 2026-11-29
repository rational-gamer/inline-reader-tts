// Supertonic 3 (Supertone, OpenRAIL-M weights), run locally with onnxruntime-web.
// Inference ported from supertone-inc/supertonic web/helper.js (MIT).
const SUPERTONIC_HF = "https://huggingface.co/supertone-oss-archive/supertonic-3/resolve/aafc6e32416a594460b32413efc49d7fe4ce6d46/";
const SUPERTONIC_MODELS = ["duration_predictor", "text_encoder", "vector_estimator", "vocoder"];
const SUPERTONIC_VOICES = ["F1", "F2", "F3", "F4", "F5", "M1", "M2", "M3", "M4", "M5"];
const SUPERTONIC_LANGS = [
  "en", "ko", "ja", "ar", "bg", "cs", "da", "de", "el", "es", "et", "fi", "fr", "hi", "hr", "hu",
  "id", "it", "lt", "lv", "nl", "pl", "pt", "ro", "ru", "sk", "sl", "sv", "tr", "uk", "vi",
];
const SUPERTONIC_STEPS = 5;

class SupertonicEngine extends TtsEngine {
  constructor() {
    super({
      id: "supertonic",
      label: "Supertonic 3 (local, offline)",
      description: "Multilingual neural model (31 languages) running on the device. One-time download of about 400 MB; memory-hungry on mobile.",
      nativeRate: true,
    });
    this.model = null;
    this.styles = new Map();
  }

  async listVoices() {
    return SUPERTONIC_VOICES.map((id) => ({
      id,
      label: `${id.startsWith("F") ? "Female voice" : "Male voice"} ${id.slice(1)}`,
    }));
  }

  async engineOptions() {
    const names = new Intl.DisplayNames(["en"], { type: "language" });
    return [
      {
        key: "steps", group: "advanced", label: "Denoising steps", type: "range",
        min: 1, max: 20, step: 1, default: SUPERTONIC_STEPS, format: "number",
        hint: "More steps = better quality but slower synthesis.",
      },
      {
        key: "language", group: "advanced", label: "Language", type: "select", default: "auto",
        choices: [
          { id: "auto", label: "Automatic (page language)" },
          ...SUPERTONIC_LANGS.map((code) => ({ id: code, label: `${names.of(code)} (${code})` })),
        ],
      },
      {
        key: "blendVoice", group: "advanced", label: "Blend with voice", type: "select", default: "",
        choices: [{ id: "", label: "None" }, ...(await this.listVoices())],
        hint: "Experimental: interpolates the styles of both voices.",
      },
      {
        key: "blendAmount", group: "advanced", label: "Blended voice share", type: "range",
        min: 0, max: 1, step: 0.05, default: 0.5, format: "percent",
      },
    ];
  }

  async loadModel(onProgress) {
    if (this.model) return this.model;
    const cfg = await fetchJsonCached(SUPERTONIC_HF + "onnx/tts.json");
    const indexer = await fetchJsonCached(SUPERTONIC_HF + "onnx/unicode_indexer.json");
    const sessions = {};
    try {
      for (const name of SUPERTONIC_MODELS) {
        const bytes = await fetchCached(`${SUPERTONIC_HF}onnx/${name}.onnx`, onProgress, `Downloading Supertonic (${name})`);
        sessions[name] = await createOrtSession(bytes);
      }
    } catch (err) {
      await Promise.all(Object.values(sessions).map((s) => s.release()));
      throw err;
    }
    this.model = { cfg, indexer, ...sessions };
    return this.model;
  }

  async unload() {
    const model = this.model;
    this.model = null;
    this.styles.clear();
    if (model) await Promise.all(SUPERTONIC_MODELS.map((name) => model[name].release()));
  }

  async loadStyle(voice) {
    if (!SUPERTONIC_VOICES.includes(voice)) throw new Error(`Unknown Supertonic voice: ${voice}`);
    if (!this.styles.has(voice)) {
      const raw = await fetchJsonCached(`${SUPERTONIC_HF}voice_styles/${voice}.json`);
      const tensor = (s) => new ort.Tensor("float32", Float32Array.from(s.data.flat(Infinity)), s.dims);
      this.styles.set(voice, { ttl: tensor(raw.style_ttl), dp: tensor(raw.style_dp) });
    }
    return this.styles.get(voice);
  }

  async getStyle(voice, blendVoice, blendAmount) {
    const base = await this.loadStyle(voice);
    if (!blendVoice || blendVoice === voice || !(blendAmount > 0)) return base;
    const other = await this.loadStyle(blendVoice);
    const mix = (a, b) => new ort.Tensor("float32", a.data.map((v, i) => v + (b.data[i] - v) * blendAmount), a.dims);
    return { ttl: mix(base.ttl, other.ttl), dp: mix(base.dp, other.dp) };
  }

  async synthesize(text, { voice, lang, rate, steps = SUPERTONIC_STEPS, language = "auto", blendVoice, blendAmount, onProgress }) {
    const m = await this.loadModel(onProgress);
    const style = await this.getStyle(voice, blendVoice, blendAmount);
    const totalSteps = Math.max(1, Math.round(steps));

    const processed = supertonicPreprocess(text, supertonicLang(language !== "auto" ? language : lang));
    // Iterate code points, not UTF-16 units: an astral character is one id, not two surrogates.
    const codePoints = Array.from(processed, (ch) => ch.codePointAt(0));
    const ids = new BigInt64Array(codePoints.length);
    for (let i = 0; i < codePoints.length; i++) {
      ids[i] = BigInt(codePoints[i] < m.indexer.length ? m.indexer[codePoints[i]] : -1);
    }
    const textIds = new ort.Tensor("int64", ids, [1, ids.length]);
    const textMask = new ort.Tensor("float32", new Float32Array(ids.length).fill(1), [1, 1, ids.length]);

    const { duration } = await m.duration_predictor.run({ text_ids: textIds, style_dp: style.dp, text_mask: textMask });
    const seconds = duration.data[0] / rate;
    const { text_emb } = await m.text_encoder.run({ text_ids: textIds, style_ttl: style.ttl, text_mask: textMask });

    const { sample_rate: sampleRate, base_chunk_size } = m.cfg.ae;
    const { chunk_compress_factor, latent_dim } = m.cfg.ttl;
    const wavLength = Math.floor(seconds * sampleRate);
    const latentLength = Math.max(1, Math.ceil(wavLength / (base_chunk_size * chunk_compress_factor)));
    const latentDim = latent_dim * chunk_compress_factor;
    const latentMask = new ort.Tensor("float32", new Float32Array(latentLength).fill(1), [1, 1, latentLength]);
    const totalStep = new ort.Tensor("float32", Float32Array.of(totalSteps), [1]);

    // Flow-matching: start from noise and denoise in totalSteps steps.
    let latent = gaussianNoise(latentDim * latentLength);
    for (let step = 0; step < totalSteps; step++) {
      const { denoised_latent } = await m.vector_estimator.run({
        noisy_latent: new ort.Tensor("float32", latent, [1, latentDim, latentLength]),
        text_emb,
        style_ttl: style.ttl,
        latent_mask: latentMask,
        text_mask: textMask,
        current_step: new ort.Tensor("float32", Float32Array.of(step), [1]),
        total_step: totalStep,
      });
      latent = denoised_latent.data;
    }

    const { wav_tts } = await m.vocoder.run({ latent: new ort.Tensor("float32", latent, [1, latentDim, latentLength]) });
    return { samples: wav_tts.data.slice(0, wavLength), sampleRate };
  }
}

function supertonicLang(lang) {
  const base = String(lang || "").toLowerCase().split(/[-_]/)[0];
  return SUPERTONIC_LANGS.includes(base) ? base : "na";
}

function supertonicPreprocess(text, lang) {
  const replacements = {
    "–": "-", "‑": "-", "—": "-", "_": " ",
    "\u201C": '"', "\u201D": '"', "\u2018": "'", "\u2019": "'", "´": "'", "`": "'",
    "[": " ", "]": " ", "|": " ", "/": " ", "#": " ", "→": " ", "←": " ",
  };
  let t = text.normalize("NFKD")
    .replace(/[\u{1F600}-\u{1F64F}\u{1F300}-\u{1F5FF}\u{1F680}-\u{1F6FF}\u{1F700}-\u{1F77F}\u{1F780}-\u{1F7FF}\u{1F800}-\u{1F8FF}\u{1F900}-\u{1F9FF}\u{1FA00}-\u{1FA6F}\u{1FA70}-\u{1FAFF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}\u{1F1E6}-\u{1F1FF}]+/gu, "");
  for (const [from, to] of Object.entries(replacements)) t = t.replaceAll(from, to);
  t = t.replace(/[♥☆♡©\\]/g, "")
    .replace(/ ([,.!?;:'])/g, "$1")
    .replace(/"{2,}/g, '"')
    .replace(/'{2,}/g, "'")
    .replace(/\s+/g, " ")
    .trim();
  if (!/[.!?;:,'"')\]}...。」』】〉》›»]$/.test(t)) t += ".";
  return `<${lang}>${t}</${lang}>`;
}

function gaussianNoise(length) {
  const out = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    const u1 = Math.max(0.0001, Math.random());
    out[i] = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * Math.random());
  }
  return out;
}
