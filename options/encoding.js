// options/encoding.js — segment codec, Opus parameters and the export switch.

const ENCODING_FIELDS = ["bitrate", "frameMs", "application", "complexity", "vbr", "bandwidth", "exportEq"];

function readEncoding(state) {
  state.settings.encoding = {
    codec: $("codec").value,
    bitrateKbps: Number($("bitrate").value),
    frameMs: Number($("frameMs").value),
    application: $("application").value,
    complexity: Number($("complexity").value),
    vbr: $("vbr").checked,
    bandwidth: $("bandwidth").value,
  };
  state.settings.export = { applyEq: $("exportEq").checked };
}

function applyEncodingState(state) {
  const pcm = state.settings.encoding.codec === "pcm";
  for (const id of ["bitrate", "frameMs", "application", "complexity", "vbr", "bandwidth"]) {
    $(id).disabled = pcm;
  }
  $("codecHint").textContent = pcm
    ? "PCM stores uncompressed audio: no compression artifacts, but the cache and the export are much larger."
    : "";
}

(window.IrttsOptionGroups = window.IrttsOptionGroups || []).push({
  id: "encoding",
  load(state) {
    const encoding = state.settings.encoding;
    $("codec").value = encoding.codec;
    fillSelect(
      $("bitrate"),
      IRTTS_ENCODING_BITRATES.map((n) => ({ id: String(n), label: `${n} kbit/s` })),
      encoding.bitrateKbps,
    );
    fillSelect(
      $("frameMs"),
      IRTTS_ENCODING_FRAMES.map((n) => ({ id: String(n), label: `${n} ms` })),
      encoding.frameMs,
    );
    $("application").value = encoding.application;
    $("complexity").value = encoding.complexity;
    $("vbr").checked = encoding.vbr;
    $("bandwidth").value = encoding.bandwidth;
    $("exportEq").checked = state.settings.export.applyEq;
    applyEncodingState(state);
  },
  init(state) {
    $("codec").addEventListener("change", async () => {
      readEncoding(state);
      applyEncodingState(state);
      state.refreshOutputs();
      await state.save();
    });
    for (const id of ENCODING_FIELDS) {
      $(id).addEventListener("input", () => {
        readEncoding(state);
        state.refreshOutputs();
      });
      $(id).addEventListener("change", async () => {
        readEncoding(state);
        state.refreshOutputs();
        await state.save();
      });
    }
  },
  refresh(state) {
    $("complexityOut").textContent = String(state.settings.encoding.complexity);
  },
});
