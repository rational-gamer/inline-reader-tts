// background.js — event page router.
// - Toolbar click: show/hide the in-page player.
// - Dispatches the messages to the synthesis, export and cache components.

browser.action.onClicked.addListener(async (tab) => {
  if (!tab || !tab.id) return;
  try {
    await browser.tabs.sendMessage(tab.id, { type: "TTS_TOGGLE_PLAYER" });
  } catch (err) {
    // The content script is not loaded yet on this page
    // (e.g. an internal about: page, or the script not injected yet): ignore.
    console.warn("Inline Reader TTS: could not reach the page.", err);
  }
});

browser.runtime.onMessage.addListener((msg, sender) => {
  switch (msg && msg.type) {
    case "TTS_SYNTHESIZE":
      return enqueueSynthesis(msg, sender);
    case "TTS_SYNTHESIZE_OPUS":
      return enqueueOpus(msg, sender);
    case "TTS_DECODE_SEGMENT":
      return decodeSegment(msg);
    case "TTS_EXPORT_MP4":
      return exportMp4(msg);
    case "TTS_CACHE_INFO":
      return irttsCacheStats();
    case "TTS_CACHE_CLEAR":
      return irttsCacheClear();
    case "TTS_CACHE_PURGE":
      return irttsCachePurge({ pageId: String(msg.pageId || ""), maxAgeMs: Number(msg.maxAgeMs) || 0 });
    case "TTS_LIST_ENGINES":
      return Promise.resolve(listEngines());
    case "TTS_LIST_VOICES":
      return getEngine(msg.engine).listVoices();
    case "TTS_OPTION_SCHEMA":
      return getEngine(msg.engine).optionSchema(msg.voice);
    case "TTS_OPEN_OPTIONS":
      return browser.runtime.openOptionsPage();
    case "TTS_PING":
      return Promise.resolve(true);
  }
  return undefined;
});
