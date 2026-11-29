// options/index.js — bootstrap: loads the settings, then hands them to every group.
// Each group file registers itself in window.IrttsOptionGroups with optional
// load(state), init(state) and refresh(state) hooks.

const state = {
  settings: irttsNormalizeSettings(),
  engines: [],
  presets: [],
  schema: [],
  values: {},
  audio: new IrttsAudioOutput(),
};

state.save = () => irttsSaveSettings(state.settings);
state.setStatus = (text) => {
  $("status").textContent = text;
};
state.refreshOutputs = () => {
  for (const group of window.IrttsOptionGroups) group.refresh?.(state);
};

async function init() {
  state.settings = await irttsLoadSettings();
  state.presets = await irttsLoadPresets();
  state.engines = await browser.runtime.sendMessage({ type: "TTS_LIST_ENGINES" });

  for (const group of window.IrttsOptionGroups) group.load?.(state);
  attachAllHelp();
  for (const group of window.IrttsOptionGroups) group.init?.(state);

  state.refreshOutputs();
  state.audio.setLevel(state.settings.volume, state.settings.gainDb);
  state.audio.setEq(state.settings.eq);
  showStorageUsage();
  showAudioCache();
  await refreshVoices(state);
}

browser.runtime.onMessage.addListener((msg) => {
  if (msg && msg.type === "TTS_PROGRESS") state.setStatus(msg.text);
});

init().catch((err) => state.setStatus(`Error: ${err.message}`));
