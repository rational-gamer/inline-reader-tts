// options/test.js — synthesizes the sample text and plays it through the equalizer.

let testGeneration = 0;

(window.IrttsOptionGroups = window.IrttsOptionGroups || []).push({
  id: "test",
  init(state) {
    $("test").addEventListener("click", async () => {
      state.audio.unlock();
      state.audio.stop();
      const generation = ++testGeneration;
      const text = $("sample").value.trim();
      if (!text) return;
      state.setStatus("Synthesizing...");
      try {
        const pcm = await browser.runtime.sendMessage({ type: "TTS_SYNTHESIZE", text, lang: "en", generation });
        if (generation !== testGeneration) return;
        state.setStatus("");
        await state.audio.play(pcm);
        showStorageUsage();
        showAudioCache();
      } catch (err) {
        if (generation === testGeneration) state.setStatus(`Error: ${err.message}`);
      }
    });

    $("stopTest").addEventListener("click", () => {
      testGeneration++;
      state.audio.stop();
      state.setStatus("");
    });
  },
});
