// options/equalizer.js — de-esser, presence, warmth and low-pass.

const EQ_SLIDERS = ["eqEnabled", "deEssDb", "deEssHz", "presenceDb", "presenceHz", "warmthDb", "warmthHz", "lowpassHz"];

function readEq(state) {
  state.settings.eq = {
    enabled: $("eqEnabled").checked,
    deEssDb: Number($("deEssDb").value),
    deEssHz: Number($("deEssHz").value),
    presenceDb: Number($("presenceDb").value),
    presenceHz: Number($("presenceHz").value),
    warmthDb: Number($("warmthDb").value),
    warmthHz: Number($("warmthHz").value),
    lowpassHz: Number($("lowpassHz").value),
    graphic: state.settings.eq.graphic,
  };
}

(window.IrttsOptionGroups = window.IrttsOptionGroups || []).push({
  id: "equalizer",
  load(state) {
    const eq = state.settings.eq;
    $("eqEnabled").checked = eq.enabled;
    $("deEssDb").value = eq.deEssDb;
    $("deEssHz").value = eq.deEssHz;
    $("presenceDb").value = eq.presenceDb;
    $("presenceHz").value = eq.presenceHz;
    $("warmthDb").value = eq.warmthDb;
    $("warmthHz").value = eq.warmthHz;
    $("lowpassHz").value = String(eq.lowpassHz);
  },
  init(state) {
    for (const id of EQ_SLIDERS) {
      $(id).addEventListener("input", () => {
        readEq(state);
        state.refreshOutputs();
        state.audio.setEq(state.settings.eq);
      });
      $(id).addEventListener("change", async () => {
        readEq(state);
        state.refreshOutputs();
        state.audio.setEq(state.settings.eq);
        await state.save();
      });
    }
  },
  refresh(state) {
    const eq = state.settings.eq;
    $("deEssDbOut").textContent = `${eq.deEssDb} dB`;
    $("deEssHzOut").textContent = `${eq.deEssHz} Hz`;
    $("presenceDbOut").textContent = `${eq.presenceDb > 0 ? "+" : ""}${eq.presenceDb} dB`;
    $("presenceHzOut").textContent = `${eq.presenceHz} Hz`;
    $("warmthDbOut").textContent = `${eq.warmthDb > 0 ? "+" : ""}${eq.warmthDb} dB`;
    $("warmthHzOut").textContent = `${eq.warmthHz} Hz`;
  },
});
