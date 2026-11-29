// Piper (rhasspy) VITS voices, run locally with onnxruntime-web.
// Text → phonemes uses the espeak-ng WASM build shipped in lib/piper/.
const PIPER_HF = "https://huggingface.co/rhasspy/piper-voices/resolve/main/";

class PiperEngine extends TtsEngine {
  constructor() {
    super({
      id: "piper",
      label: "Piper (local, offline)",
      description: "Neural voices running on the device. Each voice is downloaded once (≈ 20 to 110 MB), then works offline.",
      nativeRate: true,
    });
    this.catalog = null;
    this.model = null;
    this.phonemizer = null;
  }

  getCatalog() {
    if (!this.catalog) {
      this.catalog = fetchJsonCached(PIPER_HF + "voices.json").catch((err) => {
        this.catalog = null;
        throw err;
      });
    }
    return this.catalog;
  }

  async listVoices() {
    const catalog = await this.getCatalog();
    return Object.values(catalog).map((v) => {
      const onnx = Object.entries(v.files).find(([path]) => path.endsWith(".onnx"));
      const size = onnx ? ` · ${Math.round(onnx[1].size_bytes / 1e6)} MB` : "";
      return {
        id: v.key,
        lang: v.language.code.replace("_", "-"),
        label: `${v.language.name_native} (${v.language.country_english}) — ${v.name}, ${v.quality}${size}`,
      };
    }).sort((a, b) => a.label.localeCompare(b.label, "en"));
  }

  async getConfig(voiceId) {
    const voice = (await this.getCatalog())[voiceId];
    if (!voice) throw new Error(`Unknown Piper voice: ${voiceId}`);
    const onnxPath = Object.keys(voice.files).find((p) => p.endsWith(".onnx"));
    return { onnxPath, config: await fetchJsonCached(PIPER_HF + onnxPath + ".json") };
  }

  async engineOptions(voiceId) {
    const { config } = await this.getConfig(voiceId);
    const inference = config.inference || {};
    const options = [
      {
        key: "noise_w", group: "rhythm", label: "Rhythm variability (noise_w)", type: "range",
        min: 0, max: 1.5, step: 0.05, default: inference.noise_w ?? 0.8, format: "number",
        hint: "Variation in phoneme duration: low = steady, high = more natural but less stable.",
      },
      {
        key: "noise_scale", group: "expressivity", label: "Expressiveness (noise_scale)", type: "range",
        min: 0, max: 1.5, step: 0.05, default: inference.noise_scale ?? 0.667, format: "number",
        hint: "Variation in intonation: low = monotone, high = livelier but risks artifacts.",
      },
    ];
    if (config.num_speakers > 1) {
      options.push({
        key: "speaker", group: "speaker", label: "Speaker", type: "select", default: 0,
        choices: Object.entries(config.speaker_id_map || {})
          .sort((a, b) => a[1] - b[1])
          .map(([name, id]) => ({ id, label: `${name} (no. ${id})` })),
      });
    }
    return options;
  }

  async loadModel(voiceId, onProgress) {
    if (this.model && this.model.voiceId === voiceId) return this.model;
    await this.unload();

    const { onnxPath, config } = await this.getConfig(voiceId);
    const bytes = await fetchCached(PIPER_HF + onnxPath, onProgress, `Downloading Piper voice ${voiceId}`);
    this.model = { voiceId, config, session: await createOrtSession(bytes) };
    return this.model;
  }

  async unload() {
    const model = this.model;
    this.model = null;
    if (model) await model.session.release();
  }

  getPhonemizer() {
    if (!this.phonemizer) {
      const load = (file) => fetch(browser.runtime.getURL("lib/piper/" + file)).then((r) => r.arrayBuffer());
      this.phonemizer = Promise.all([
        load("piper_phonemize.wasm").then((bytes) => WebAssembly.compile(bytes)),
        load("piper_phonemize.data"),
      ]).then(([wasmModule, data]) => ({ wasmModule, data }));
    }
    return this.phonemizer;
  }

  /** @returns {Promise<number[][]>} phoneme ids, one array per sentence */
  async phonemize(text, espeakVoice) {
    const { wasmModule, data } = await this.getPhonemizer();
    const sentences = [];
    // The Emscripten program runs main() once, so a fresh instance is created per call.
    const module = await createPiperPhonemize({
      print: (line) => {
        try { sentences.push(JSON.parse(line).phoneme_ids); } catch (e) { /* not a result line */ }
      },
      printErr: (line) => console.warn("piper_phonemize:", line),
      instantiateWasm: (imports, receive) => {
        WebAssembly.instantiate(wasmModule, imports).then((instance) => receive(instance, wasmModule));
        return {};
      },
      getPreloadedPackage: () => data,
      locateFile: (file) => browser.runtime.getURL("lib/piper/" + file),
    });
    module.callMain([
      "-l", espeakVoice,
      "--input", JSON.stringify([{ text }]),
      "--espeak_data", "/espeak-ng-data",
    ]);
    return sentences.filter((ids) => Array.isArray(ids) && ids.length);
  }

  async synthesize(text, { voice, rate, noise_scale, noise_w, speaker = 0, onProgress }) {
    const { config, session } = await this.loadModel(voice, onProgress);
    const { length_scale } = config.inference;
    const parts = [];
    for (const ids of await this.phonemize(text, config.espeak.voice)) {
      const feeds = {
        input: new ort.Tensor("int64", BigInt64Array.from(ids, (id) => BigInt(id)), [1, ids.length]),
        input_lengths: new ort.Tensor("int64", BigInt64Array.of(BigInt(ids.length)), [1]),
        scales: new ort.Tensor("float32", Float32Array.of(noise_scale, length_scale / rate, noise_w), [3]),
      };
      if (config.num_speakers > 1) feeds.sid = new ort.Tensor("int64", BigInt64Array.of(BigInt(speaker)), [1]);
      const { output } = await session.run(feeds);
      parts.push(output.data);
    }
    return { samples: concatFloat32(parts), sampleRate: config.audio.sample_rate };
  }
}
