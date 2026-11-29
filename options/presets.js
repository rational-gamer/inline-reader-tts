// options/presets.js — saved presets of the engine-specific options.

function defaultPresetName(state) {
  const engine = state.engines.find((e) => e.id === state.settings.engine);
  const engineName = engine ? engine.label.replace(/\s*\(.*\)$/, "") : state.settings.engine;
  const date = new Date().toLocaleString("en-US", { dateStyle: "short", timeStyle: "short" });
  return `${engineName} · ${currentVoice(state)} · ${date}`;
}

function refreshPresets(state, selected = $("presets").value) {
  const items = state.presets
    .filter((p) => p.engine === state.settings.engine)
    .map((p) => ({ id: p.id, label: p.name }));
  fillSelect($("presets"), items.length ? items : [{ id: "", label: "No saved preset" }], selected);
  $("restorePreset").disabled = !items.length;
  $("deletePreset").disabled = !items.length;
  $("presetName").value = defaultPresetName(state);
}

(window.IrttsOptionGroups = window.IrttsOptionGroups || []).push({
  id: "presets",
  init(state) {
    $("savePreset").addEventListener("click", async () => {
      if (!state.schema.length) return;
      const preset = {
        id: crypto.randomUUID(),
        name: $("presetName").value.trim() || defaultPresetName(state),
        engine: state.settings.engine,
        voice: currentVoice(state),
        options: { ...state.values },
        savedAt: new Date().toISOString(),
      };
      state.presets = [...state.presets, preset];
      await irttsSavePresets(state.presets);
      refreshPresets(state, preset.id);
      state.setStatus(`Preset "${preset.name}" saved.`);
    });

    // A preset may come from another voice of the engine: only options valid for this voice are kept.
    $("restorePreset").addEventListener("click", async () => {
      const preset = state.presets.find((p) => p.id === $("presets").value);
      if (!preset || !state.schema.length) return;
      const restored = defaults(state);
      for (const opt of state.schema) {
        const v = preset.options[opt.key];
        if (opt.type === "select" ? opt.choices.some((c) => c.id === v) : typeof v === "number") {
          restored[opt.key] = opt.type === "select" ? v : Math.min(opt.max, Math.max(opt.min, v));
        }
      }
      state.settings.voiceOptions = { ...state.settings.voiceOptions, [currentKey(state)]: restored };
      await state.save();
      await refreshOptions(state);
      state.setStatus(`Preset "${preset.name}" restored.`);
    });

    $("deletePreset").addEventListener("click", async () => {
      const preset = state.presets.find((p) => p.id === $("presets").value);
      if (!preset) return;
      state.presets = state.presets.filter((p) => p !== preset);
      await irttsSavePresets(state.presets);
      refreshPresets(state);
      state.setStatus(`Preset "${preset.name}" deleted.`);
    });

    $("resetOptions").addEventListener("click", async () => {
      const { [currentKey(state)]: _removed, ...others } = state.settings.voiceOptions;
      state.settings.voiceOptions = others;
      await state.save();
      await refreshOptions(state);
      state.setStatus("Default values restored for this voice.");
    });
  },
});
