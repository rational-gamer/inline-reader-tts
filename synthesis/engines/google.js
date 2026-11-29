// Google Translate TTS (unofficial endpoint, max 200 characters per request).
const GOOGLE_TTS_MAX_CHARS = 200;
const GOOGLE_TTS_LANGS = [
  "af", "ar", "bg", "bn", "bs", "ca", "cs", "cy", "da", "de", "el", "en", "eo", "es", "et",
  "fi", "fr", "gu", "hi", "hr", "hu", "hy", "id", "is", "it", "ja", "jw", "km", "kn", "ko",
  "la", "lv", "mk", "ml", "mr", "my", "ne", "nl", "no", "pl", "pt", "ro", "ru", "si", "sk",
  "sq", "sr", "su", "sv", "sw", "ta", "te", "th", "tl", "tr", "uk", "ur", "vi", "zh-CN", "zh-TW",
];

class GoogleTranslateEngine extends TtsEngine {
  constructor() {
    super({
      id: "google",
      label: "Google Translate (online)",
      description: "Google voices through the Google Translate service. Requires Internet: the text read is sent to Google.",
      nativeRate: false,
    });
  }

  async listVoices() {
    const names = new Intl.DisplayNames(["en"], { type: "language" });
    const voices = GOOGLE_TTS_LANGS.map((code) => ({ id: code, lang: code, label: `${names.of(code)} (${code})` }));
    voices.sort((a, b) => a.label.localeCompare(b.label, "en"));
    return [{ id: "auto", label: "Automatic (page language)" }, ...voices];
  }

  async engineOptions() {
    return [{
      key: "ttsspeed", group: "advanced", label: "Server-side speed (ttsspeed)", type: "range",
      min: 0.1, max: 1, step: 0.05, default: 1, format: "number",
      hint: "Undocumented Google parameter (1 = normal). Prefer the reading rate above.",
    }];
  }

  async synthesize(text, { voice, lang, ttsspeed = 1 }) {
    const tl = voice && voice !== "auto" ? voice : googleLang(lang);
    // The endpoint answers HTTP 400 above 200 characters, so a chunk is fetched in pieces.
    const pieces = irttsSplitByChars(text, GOOGLE_TTS_MAX_CHARS);
    const parts = [];
    let sampleRate = 24000;
    for (const piece of pieces) {
      const pcm = await this.fetchPiece(piece, tl, ttsspeed);
      sampleRate = pcm.sampleRate;
      parts.push(pcm.samples);
    }
    return { samples: concatFloat32(parts), sampleRate };
  }

  async fetchPiece(text, tl, ttsspeed) {
    const url = "https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob"
      + `&tl=${encodeURIComponent(tl)}&q=${encodeURIComponent(text)}`
      + (ttsspeed !== 1 ? `&ttsspeed=${encodeURIComponent(ttsspeed)}` : "");
    const res = await fetch(url, { credentials: "omit" });
    if (!res.ok) throw new Error(`Google TTS: HTTP ${res.status}`);
    return decodeAudio(await res.arrayBuffer());
  }
}

function googleLang(lang) {
  const [base, region = ""] = String(lang || "").toLowerCase().split(/[-_]/);
  if (base === "zh") return /^(tw|hk|mo|hant)$/.test(region) ? "zh-TW" : "zh-CN";
  return GOOGLE_TTS_LANGS.includes(base) ? base : "en";
}
