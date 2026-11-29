// options/playback.js — volume and amplification.

function readPlayback(state) {
  state.settings.volume = Number($("volume").value) / 100;
  state.settings.gainDb = Number($("gain").value);
}

(window.IrttsOptionGroups = window.IrttsOptionGroups || []).push({
  id: "playback",
  load(state) {
    $("volume").value = Math.round(state.settings.volume * 100);
    $("gain").value = state.settings.gainDb;
  },
  init(state) {
    for (const id of ["volume", "gain"]) {
      $(id).addEventListener("input", () => {
        readPlayback(state);
        state.refreshOutputs();
        state.audio.setLevel(state.settings.volume, state.settings.gainDb);
      });
      $(id).addEventListener("change", () => state.save());
    }
  },
  refresh(state) {
    $("volumeOut").textContent = `${Math.round(state.settings.volume * 100)} %`;
    $("gainOut").textContent = state.settings.gainDb > 0
      ? `+${state.settings.gainDb} dB (×${Math.pow(10, state.settings.gainDb / 20).toFixed(1)})`
      : "none";
  },
});
