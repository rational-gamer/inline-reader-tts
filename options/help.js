// options/help.js — the (?) bubbles: a short text plus a link to the reference.

const DOCS_URL = "https://github.com/rational-gamer/inline-reader-tts/blob/main/docs/settings.md";

const HELP = {
  engine: ["The synthesis engine. Google Translate is online; Piper and Supertonic run locally after a one-time model download.", "engine"],
  voice: ["The voice used by the selected engine. Voices are stored per engine.", "voice"],
  volume: ["Output volume applied after synthesis, from 0 to 100 %.", "volume"],
  gain: ["Digital amplification in dB. Above 0 dB a limiter prevents clipping; +6 to +12 dB is the useful range.", "gain"],
  eqEnabled: ["Turns the playback equalizer on or off. The MP4 export follows this switch when 'Apply the equalizer when exporting' is on.", "eq-enabled"],
  deEssDb: ["High-shelf cut above the de-esser frequency. It is the main control against harsh sibilants: start at -4 dB, go to -8 dB for a strong effect.", "eq-deess"],
  deEssHz: ["Corner frequency of the de-esser shelf. Lower it (4-5 kHz) to tame 's' and 'sh', raise it (7-8 kHz) to keep more air.", "eq-deess-frequency"],
  presenceDb: ["Bell around the presence frequency. A small boost (+1 to +3 dB) restores intelligibility lost to the de-esser; a cut softens the voice.", "eq-presence"],
  presenceHz: ["Center of the presence bell. 2-3 kHz adds clarity, 4-6 kHz adds bite.", "eq-presence-frequency"],
  warmthDb: ["Low shelf around the warmth frequency. A small boost (+1 to +3 dB) compensates for a thin or harsh voice.", "eq-warmth"],
  warmthHz: ["Corner of the warmth shelf. 150-250 Hz adds body; above 300 Hz it muddies the voice.", "eq-warmth-frequency"],
  lowpassHz: ["Low-pass cutoff. Off keeps the full band; 10-12 kHz removes the top octave where sibilance lives, at the cost of some air.", "eq-lowpass"],
  eqGraph: ["Seven peaking bands from 125 Hz to 8 kHz. Drag a point to cut or boost its band; a point can be grabbed within 28 px of its handle. Beyond the first and last point the curve keeps the slope of the last segment, so a cut at 8 kHz stays cut above it. The curve is the combined response of every band, de-esser, presence, warmth and low-pass included.", "eq-graphic"],
  codec: ["Opus compresses the cached segments and the export. PCM stores uncompressed 16-bit samples: no compression artifacts at all, but roughly 96 kB/s.", "encoding-codec"],
  bitrate: ["Opus target bitrate for mono 48 kHz. 128 kbit/s is the default; 96-128 kbit/s removes most sibilance artifacts.", "encoding-bitrate"],
  frameMs: ["Opus frame duration. 20 ms is the standard compromise; 40-60 ms saves a little space, 10 ms reduces latency.", "encoding-frame-size"],
  application: ["Encoder tuning. Audio keeps the full-band signal; VoIP optimizes for low delay and speech, with a narrower band.", "encoding-application"],
  complexity: ["Encoder search effort from 0 to 10. Higher values encode better at the same bitrate but use more CPU.", "encoding-complexity"],
  vbr: ["Variable bitrate spends more bits on complex passages. Constant bitrate gives a predictable size.", "encoding-vbr"],
  bandwidth: ["Highest Opus band. Fullband keeps everything up to 20 kHz; Wideband (16 kHz) already removes most sibilance energy.", "encoding-bandwidth"],
  exportEq: ["Re-encodes the exported MP4 through the equalizer instead of copying the cached packets. The export always uses Opus.", "export-eq"],
};

let helpSeq = 0;

function closeHelp(except) {
  for (const popover of document.querySelectorAll(".help-popover")) {
    if (popover === except) continue;
    popover.hidden = true;
    const button = document.querySelector(`[aria-controls="${popover.id}"]`);
    if (button) button.setAttribute("aria-expanded", "false");
  }
}

function toggleHelp(button, popover) {
  const open = popover.hidden;
  closeHelp(popover);
  popover.hidden = !open;
  button.setAttribute("aria-expanded", String(open));
}

function makeHelp(text, anchor) {
  const id = `help-${++helpSeq}`;
  const button = document.createElement("button");
  button.type = "button";
  button.className = "help";
  button.textContent = "?";
  button.title = "More about this setting";
  button.setAttribute("aria-label", "More about this setting");
  button.setAttribute("aria-expanded", "false");
  button.setAttribute("aria-controls", id);
  const popover = document.createElement("div");
  popover.className = "help-popover";
  popover.id = id;
  popover.hidden = true;
  const paragraph = document.createElement("p");
  paragraph.textContent = text;
  const link = document.createElement("a");
  link.href = `${DOCS_URL}#${anchor}`;
  link.target = "_blank";
  link.rel = "noreferrer";
  link.textContent = "Full documentation";
  popover.append(paragraph, link);
  button.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    toggleHelp(button, popover);
  });
  return { button, popover };
}

function attachHelp(controlId, text, anchor) {
  const control = $(controlId);
  if (!control) return;
  const field = control.closest(".field") || control.parentElement;
  const label = field.querySelector(`label[for="${controlId}"]`) || control.closest("label");
  if (!label) return;
  const { button, popover } = makeHelp(text, anchor);
  label.append(button);
  field.append(popover);
}

function attachAllHelp() {
  for (const [id, [text, anchor]] of Object.entries(HELP)) attachHelp(id, text, anchor);
}

(window.IrttsOptionGroups = window.IrttsOptionGroups || []).push({
  id: "help",
  init() {
    document.addEventListener("click", () => closeHelp());
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") closeHelp();
    });
  },
});
