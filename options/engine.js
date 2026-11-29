// options/engine.js — engine and voice selection, and the engine-specific options.

const OPTION_GROUPS = [
  ["rate", "Reading speed"],
  ["rhythm", "Pauses and rhythm"],
  ["expressivity", "Intonation and expressiveness"],
  ["speaker", "Speaker"],
];

let voicesRequest = 0;
let optionsRequest = 0;

function currentVoice(state) {
  return state.settings.voices[state.settings.engine];
}

function currentKey(state) {
  return irttsVoiceKey(state.settings.engine, currentVoice(state));
}

function defaults(state) {
  return Object.fromEntries(state.schema.map((o) => [o.key, o.default]));
}

function formatValue(opt, v) {
  switch (opt.format) {
    case "rate": return `${v.toFixed(2)}×`;
    case "seconds": return `${v.toFixed(2)} s`;
    case "percent": return `${Math.round(v * 100)} %`;
    case "semitones": return v === 0 ? "normal" : `${v > 0 ? "+" : ""}${v} semitone${Math.abs(v) > 1 ? "s" : ""}`;
    default: return String(Math.round(v * 1000) / 1000);
  }
}

function saveValues(state) {
  state.settings.voiceOptions = { ...state.settings.voiceOptions, [currentKey(state)]: { ...state.values } };
  return state.save();
}

function buildControl(state, opt) {
  const field = document.createElement("div");
  field.className = "field";
  const label = document.createElement("label");
  label.htmlFor = `opt-${opt.key}`;
  label.textContent = opt.label;
  let input;
  if (opt.type === "select") {
    input = document.createElement("select");
    fillSelect(input, opt.choices, state.values[opt.key]);
    input.addEventListener("change", () => {
      state.values[opt.key] = typeof opt.default === "number" ? Number(input.value) : input.value;
    });
  } else {
    input = document.createElement("input");
    Object.assign(input, { type: "range", min: opt.min, max: opt.max, step: opt.step, value: state.values[opt.key] });
    const output = document.createElement("output");
    output.textContent = formatValue(opt, state.values[opt.key]);
    label.append(output);
    input.addEventListener("input", () => {
      state.values[opt.key] = Number(input.value);
      output.textContent = formatValue(opt, state.values[opt.key]);
    });
  }
  input.id = `opt-${opt.key}`;
  input.addEventListener("change", () => saveValues(state));
  const nodes = [label, input];
  if (opt.hint) {
    const hint = document.createElement("p");
    hint.className = "hint";
    hint.textContent = opt.hint;
    nodes.push(hint);
  }
  const { button, popover } = makeHelp(opt.help || opt.hint || opt.label, `option-${opt.key}`);
  label.append(button);
  nodes.push(popover);
  field.append(...nodes);
  return field;
}

function clearOptions(state) {
  optionsRequest++;
  state.schema = [];
  $("engineOptions").replaceChildren();
  $("advancedOptions").replaceChildren();
  $("advanced").hidden = true;
}

async function refreshOptions(state) {
  clearOptions(state);
  const request = optionsRequest;
  refreshPresets(state);
  if (!currentVoice(state)) return;

  let result;
  try {
    result = await browser.runtime.sendMessage({
      type: "TTS_OPTION_SCHEMA",
      engine: state.settings.engine,
      voice: currentVoice(state),
    });
  } catch (err) {
    if (request === optionsRequest) state.setStatus(`Options unavailable: ${err.message}`);
    return;
  }
  if (request !== optionsRequest) return;
  state.schema = result;
  const stored = state.settings.voiceOptions[currentKey(state)] || {};
  state.values = Object.fromEntries(
    state.schema.map((o) => [o.key, o.key in stored ? stored[o.key] : o.default]),
  );

  const main = [];
  for (const [group, title] of OPTION_GROUPS) {
    const options = state.schema.filter((o) => o.group === group);
    if (!options.length) continue;
    const heading = document.createElement("h3");
    heading.textContent = title;
    main.push(heading, ...options.map((opt) => buildControl(state, opt)));
  }
  $("engineOptions").replaceChildren(...main);
  const advanced = state.schema.filter((o) => o.group === "advanced");
  $("advancedOptions").replaceChildren(...advanced.map((opt) => buildControl(state, opt)));
  $("advanced").hidden = !advanced.length;
}

async function refreshVoices(state) {
  const request = ++voicesRequest;
  const engineId = state.settings.engine;
  const engine = state.engines.find((e) => e.id === engineId);
  $("engineDescription").textContent = engine ? engine.description : "";
  clearOptions(state);
  $("voice").disabled = true;
  fillSelect($("voice"), [{ id: "", label: "Loading..." }], "");

  try {
    const voices = await browser.runtime.sendMessage({ type: "TTS_LIST_VOICES", engine: engineId });
    if (request !== voicesRequest) return;
    const userLang = navigator.language.slice(0, 2).toLowerCase();
    const rank = (v) => (v.lang && v.lang.toLowerCase().startsWith(userLang) ? 0 : 1);
    voices.sort((a, b) => (a.id === "auto" ? -1 : b.id === "auto" ? 1 : rank(a) - rank(b)));
    fillSelect($("voice"), voices, state.settings.voices[engineId]);
    $("voice").disabled = false;
    if ($("voice").value !== state.settings.voices[engineId]) {
      state.settings.voices = { ...state.settings.voices, [engineId]: $("voice").value };
      await state.save();
    }
    await refreshOptions(state);
  } catch (err) {
    if (request !== voicesRequest) return;
    fillSelect($("voice"), [{ id: "", label: "List unavailable" }], "");
    state.setStatus(`Could not load voices: ${err.message}`);
  }
}

(window.IrttsOptionGroups = window.IrttsOptionGroups || []).push({
  id: "engine",
  load(state) {
    fillSelect($("engine"), state.engines, state.settings.engine);
  },
  init(state) {
    $("engine").addEventListener("change", async () => {
      state.settings.engine = $("engine").value;
      await state.save();
      refreshVoices(state);
    });
    $("voice").addEventListener("change", async () => {
      state.settings.voices = { ...state.settings.voices, [state.settings.engine]: $("voice").value };
      await state.save();
      refreshOptions(state);
    });
  },
});
