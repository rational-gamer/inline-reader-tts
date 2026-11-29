// options/storage.js — downloaded models and cached audio.

async function showStorageUsage() {
  try {
    const { usage } = await navigator.storage.estimate();
    $("storage").textContent = `Space used by the extension: ${Math.round(usage / 1e6)} MB.`;
  } catch (e) {
    $("storage").textContent = "";
  }
}

async function showAudioCache() {
  try {
    const { entries, bytes, maxBytes } = await browser.runtime.sendMessage({ type: "TTS_CACHE_INFO" });
    $("audioCache").textContent = `Cached audio: ${entries} segment(s), ${Math.round(bytes / 1e6)} MB (limit ${Math.round(maxBytes / 1e6)} MB).`;
  } catch (err) {
    $("audioCache").textContent = "";
  }
}

(window.IrttsOptionGroups = window.IrttsOptionGroups || []).push({
  id: "storage",
  init(state) {
    $("clearCache").addEventListener("click", async () => {
      await caches.delete(IRTTS_MODEL_CACHE);
      state.setStatus("Models deleted: they will be downloaded again when needed.");
      showStorageUsage();
    });

    $("clearAudioCache").addEventListener("click", async () => {
      try {
        await browser.runtime.sendMessage({ type: "TTS_CACHE_CLEAR" });
        await showAudioCache();
        state.setStatus("Cached audio deleted.");
      } catch (err) {
        state.setStatus(`Could not delete cached audio: ${err.message}`);
      }
    });
  },
});
