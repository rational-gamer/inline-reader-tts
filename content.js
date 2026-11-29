// content.js
// "Inline Reader TTS" extension
// -------------------------------------------------------------
// 1) Finds the main content: the element with the most direct
//    <p> children.
// 2) Builds the ordered list of "reading units" (<p>, subheadings h2-h6 and
//    <li> children of the container) directly in the page's real DOM —
//    no separate view is opened. The page title (h1) is not read.
// 3) Shows a fixed player (media player) at the bottom of the
//    screen, inside a shadow DOM so it does not inherit the site's CSS.
// 4) As soon as the player opens, the whole page is buffered in the
//    background: every chunk is synthesized to Opus by background.js
//    (persistent cache) and played through Web Audio (volume +
//    amplification). A two-colour bar shows buffered vs played,
//    clicking it seeks, and the audio can be exported as MP4.

(() => {
  if (window.__irttsInjected) return;
  window.__irttsInjected = true;

  const SKIPPED_TAGS = new Set([
    "SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "IMG", "SVG", "CANVAS",
    "VIDEO", "AUDIO", "IFRAME", "OBJECT", "BUTTON", "SELECT", "TEXTAREA",
  ]);
  const SAMPLE_RATE = 48000; // Opus output of background.js
  const SAMPLES_PER_WORD = 19200; // rough estimate before anything is buffered
  const KEEPALIVE_MS = 20000;
  // Audio cached by another page is kept this long, so a wrong navigation can be undone.
  const CACHE_GRACE_MS = 15 * 60 * 1000;

  /** ---------- Global state ---------- */
  const state = {
    units: [],          // DOM elements kept, in reading order
    chunks: [],         // { parts: [{ unit, text }], words }: chunks synthesized one by one
    chunkIndex: -1,
    speaking: false,
    paused: false,
    playerOpen: false,
    session: 0,         // incremented on every stop/skip to ignore stale responses
    segments: new Map(), // chunkIndex → { key, sampleCount, preSkip, cached }
    buffering: false,
    bufferGeneration: 0,
    autoplayPending: false,
    settings: IRTTS_DEFAULT_SETTINGS,
    // Identifies this document in the audio cache, so another page's segments can be dropped.
    pageId: crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`,
  };

  const audio = new IrttsAudioOutput();
  const decoded = new Map(); // chunkIndex → Float32Array (current and next chunk only)
  let keepAliveTimer = null;
  let barTimer = null;
  let seeking = false;
  let seekFraction = 0;
  let lastSeekChunk = -1;
  let settingsApplied = false;

  /** ---------- 1. Reader-mode style extraction ---------- */

  function isVisible(el) {
    const style = window.getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden") return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  // All text nodes, including inside <em>, <strong>, <span>, <a>..., excluding scripts/media.
  function textOf(el) {
    const parts = [];
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode: (n) =>
        n.nodeType === Node.ELEMENT_NODE && SKIPPED_TAGS.has(n.nodeName.toUpperCase())
          ? NodeFilter.FILTER_REJECT
          : NodeFilter.FILTER_ACCEPT,
    });
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (n.nodeType === Node.TEXT_NODE) parts.push(n.nodeValue);
      else if (n.nodeName === "BR") parts.push(" ");
    }
    return parts.join("").replace(/\s+/g, " ").trim();
  }

  function isReadable(el) {
    return !el.closest("#irtts-root") && isVisible(el) && textOf(el) !== "";
  }

  // The element with the most readable direct <p> children.
  function findMainContainer() {
    const counts = new Map();
    for (const p of document.querySelectorAll("p")) {
      if (!p.parentElement || !isReadable(p)) continue;
      counts.set(p.parentElement, (counts.get(p.parentElement) || 0) + 1);
    }
    let best = null;
    let bestCount = 0;
    for (const [el, n] of counts) {
      if (n > bestCount) {
        best = el;
        bestCount = n;
      }
    }
    return best;
  }

  // <p>, subheadings (h2-h6) and list <li>, direct children of the container, in document order.
  // h1 is the page title and is never read.
  function contentUnits(container) {
    const units = [];
    for (const el of container.children) {
      if (el.tagName === "P" || /^H[2-6]$/.test(el.tagName)) units.push(el);
      else if (el.tagName === "UL" || el.tagName === "OL") {
        units.push(...Array.from(el.children).filter((li) => li.tagName === "LI"));
      }
    }
    return units.filter(isReadable);
  }

  function extractUnits() {
    const container = findMainContainer();
    if (!container) return [];
    return contentUnits(container);
  }

  /** ---------- 2. Chunking + chunk-start markers ---------- */

  function buildChunks() {
    state.chunks = irttsBuildChunks(state.units.map(textOf));
    insertChunkMarkers();
  }

  function chunkText(index) {
    return state.chunks[index].parts.map((part) => part.text).join(" ");
  }

  // True when the next chunk does not continue the same reading unit.
  function paragraphEnd(index) {
    const chunk = state.chunks[index];
    const next = state.chunks[index + 1];
    return !next || next.parts[0].unit !== chunk.parts[chunk.parts.length - 1].unit;
  }

  // Chunk containing a reading unit: a chunk may span several units.
  function chunkContainingUnit(unitIdx) {
    return irttsChunkForUnit(state.chunks, unitIdx);
  }

  function clearChunkMarkers() {
    const markers = document.querySelectorAll(".irtts-chunk-start");
    if (!markers.length) return;
    markers.forEach((n) => n.remove());
    // insertChunkMarkers splits text nodes; merge them back so repeated
    // open/close cycles do not pile up empty nodes in the page.
    state.units.forEach((el) => el.normalize());
  }

  function isSkipped(node, root) {
    for (let el = node.parentElement; el && el !== root; el = el.parentElement) {
      if (SKIPPED_TAGS.has(el.nodeName.toUpperCase())) return true;
    }
    return false;
  }

  // Text node and offset where `text` starts inside `unit`.
  function textPoint(unit, text) {
    const nodes = [];
    let raw = "";
    const walker = document.createTreeWalker(unit, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => (isSkipped(n, unit) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
    });
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      nodes.push({ node: n, start: raw.length });
      raw += n.nodeValue;
    }
    if (!nodes.length) return null;
    const head = text.split(/\s+/).slice(0, 3)
      .map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      .join("\\s+");
    const match = head ? new RegExp(head).exec(raw) : null;
    const index = match ? match.index : 0;
    let hit = nodes[0];
    for (const entry of nodes) if (entry.start <= index) hit = entry;
    const offset = Math.max(0, Math.min(index - hit.start, hit.node.nodeValue.length));
    return { node: hit.node, offset };
  }

  // One empty marker per chunk start: it is what the player scrolls to.
  function insertChunkMarkers() {
    clearChunkMarkers();
    state.chunks.forEach((chunk, index) => {
      const part = chunk.parts[0];
      const unit = state.units[part.unit];
      if (!unit) return;
      const point = textPoint(unit, part.text);
      if (!point) return;
      const marker = document.createElement("span");
      marker.className = "irtts-chunk-start";
      marker.dataset.chunk = String(index);
      const range = document.createRange();
      range.setStart(point.node, point.offset);
      range.collapse(true);
      range.insertNode(marker);
    });
  }

  function scrollToChunk(index) {
    const marker = document.querySelector(`.irtts-chunk-start[data-chunk="${index}"]`);
    // Align the chunk start with the top of the viewport (minus the marker's
    // scroll-margin-top) instead of centering it: a centered chunk leaves its
    // lower part hidden behind the player bar at the bottom.
    if (marker) marker.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  // Caret range under a screen point, or null when the browser cannot tell.
  function caretRangeAt(x, y) {
    if (document.caretRangeFromPoint) return document.caretRangeFromPoint(x, y);
    if (!document.caretPositionFromPoint) return null;
    const position = document.caretPositionFromPoint(x, y);
    if (!position) return null;
    const range = document.createRange();
    range.setStart(position.offsetNode, position.offset);
    range.collapse(true);
    return range;
  }

  // Chunk whose start precedes the click: a click near the top of a paragraph
  // that a chunk starts inside goes back to the previous chunk.
  function chunkAtPoint(x, y) {
    const markers = Array.from(document.querySelectorAll(".irtts-chunk-start"));
    const caret = markers.length ? caretRangeAt(x, y) : null;
    if (!caret) return -1;
    let found = -1;
    for (const marker of markers) {
      const range = document.createRange();
      range.setStart(marker, 0);
      range.collapse(true);
      if (caret.compareBoundaryPoints(Range.START_TO_START, range) < 0) break;
      found = Number(marker.dataset.chunk);
    }
    return found;
  }

  /** ---------- 3. Player (shadow DOM) ---------- */

  let shadowHost, shadow, ui;

  function buildPlayer() {
    shadowHost = document.createElement("div");
    shadowHost.id = "irtts-root";
    shadowHost.style.all = "initial";
    document.documentElement.appendChild(shadowHost);
    shadow = shadowHost.attachShadow({ mode: "open" });

    const style = document.createElement("style");
    style.textContent = `
      :host { all: initial; }
      .bar {
        position: fixed; left: 0; right: 0; bottom: 0; z-index: 2147483647;
        background: #1a202c; color: #f7fafc;
        font: 14px/1.4 -apple-system, system-ui, sans-serif;
        padding: 10px 12px; box-shadow: 0 -2px 12px rgba(0,0,0,0.35);
        display: flex; flex-direction: column; gap: 8px;
        box-sizing: border-box;
      }
      .row { display: flex; align-items: center; gap: 8px; }
      .row.controls { justify-content: center; }
      button {
        background: #2d3748; color: #fff; border: none; border-radius: 8px;
        width: 40px; height: 40px; font-size: 16px; display: flex;
        align-items: center; justify-content: center; cursor: pointer;
      }
      button.primary { background: #2b6cb0; width: 52px; height: 52px; font-size: 20px; }
      button:active { transform: scale(0.94); }
      button:disabled { opacity: 0.4; }
      .progress { flex: 1; font-size: 12px; color: #cbd5e0; text-align: center; }
      .status { flex: 1; font-size: 12px; color: #fbd38d; text-align: center; }
      .status:empty { display: none; }
      .close { position: absolute; top: 6px; right: 10px; background: none; width: 22px; height: 22px; font-size: 14px; color: #a0aec0; }
      .bar { position: fixed; }
      .seek {
        position: relative; flex: 1; height: 8px; border-radius: 4px;
        background: #2d3748; cursor: pointer; touch-action: none;
        transition: height 0.15s;
      }
      .seek:hover { height: 12px; }
      .seek-buffer {
        position: absolute; left: 0; top: 0; bottom: 0;
        width: var(--buffered, 0%); background: #4a5568; border-radius: 4px;
      }
      .seek-played {
        position: absolute; left: 0; top: 0; bottom: 0;
        width: var(--played, 0%); background: #63b3ed; border-radius: 4px;
      }
      .time {
        font-size: 12px; color: #cbd5e0; text-align: right;
        font-variant-numeric: tabular-nums; white-space: nowrap;
      }
    `;

    const bar = document.createElement("div");
    bar.className = "bar";
    bar.innerHTML = `
      <button class="close" data-action="close" title="Close">✕</button>
      <div class="row">
        <span class="progress" data-el="progress">Click a paragraph to start, or press ▶</span>
      </div>
      <div class="row">
        <div class="seek" data-el="seek" title="Seek to a chunk start">
          <div class="seek-buffer"></div>
          <div class="seek-played"></div>
        </div>
        <span class="time" data-el="time">0:00 / 0:00</span>
      </div>
      <div class="row">
        <span class="status" data-el="status" role="status"></span>
      </div>
      <div class="row controls">
        <button data-action="prev" title="Previous chunk">⏮</button>
        <button class="primary" data-action="playpause" title="Play / Pause">▶</button>
        <button data-action="stop" title="Stop">⏹</button>
        <button data-action="next" title="Next chunk">⏭</button>
        <button data-action="download" title="Download the audio as MP4" disabled>⬇</button>
        <button data-action="settings" title="Settings (engine, voice, rate, volume)">⚙</button>
      </div>
    `;

    shadow.appendChild(style);
    shadow.appendChild(bar);

    ui = {
      bar,
      progress: shadow.querySelector('[data-el="progress"]'),
      status: shadow.querySelector('[data-el="status"]'),
      seek: shadow.querySelector('[data-el="seek"]'),
      time: shadow.querySelector('[data-el="time"]'),
      download: shadow.querySelector('[data-action="download"]'),
    };

    shadow.querySelector('[data-action="playpause"]').addEventListener("click", togglePlayPause);
    shadow.querySelector('[data-action="stop"]').addEventListener("click", stopReading);
    shadow.querySelector('[data-action="prev"]').addEventListener("click", () => jump(-1));
    shadow.querySelector('[data-action="next"]').addEventListener("click", () => jump(1));
    shadow.querySelector('[data-action="download"]').addEventListener("click", downloadAudio);
    shadow.querySelector('[data-action="close"]').addEventListener("click", hidePlayer);
    shadow.querySelector('[data-action="settings"]').addEventListener("click", () => {
      browser.runtime.sendMessage({ type: "TTS_OPEN_OPTIONS" }).catch(() => {});
    });

    ui.seek.addEventListener("pointerdown", onSeekDown);
    ui.seek.addEventListener("pointermove", onSeekMove);
    ui.seek.addEventListener("pointerup", onSeekUp);
    ui.seek.addEventListener("pointercancel", onSeekUp);
  }

  function showPlayer() {
    if (!shadowHost) buildPlayer();
    shadowHost.style.display = "block";
    document.documentElement.classList.add("irtts-player-open");
    state.playerOpen = true;
    if (!state.units.length) refreshUnits();
    if (!state.chunks.length) buildChunks();
    else insertChunkMarkers();
    setUnitsClickable(true);
    updateProgress();
    // Keeps the background page (and the loaded models) alive while the player is open.
    if (!keepAliveTimer) {
      keepAliveTimer = setInterval(() => {
        browser.runtime.sendMessage({ type: "TTS_PING" }).catch(() => {});
      }, KEEPALIVE_MS);
    }
    // Synthesis starts as soon as the player opens, before any play click.
    state.autoplayPending = true;
    // Frees the segments left by pages that are no longer open.
    browser.runtime.sendMessage({
      type: "TTS_CACHE_PURGE",
      pageId: state.pageId,
      maxAgeMs: CACHE_GRACE_MS,
    }).catch(() => {});
    startBuffering();
  }

  function hidePlayer() {
    stopReading();
    state.autoplayPending = false;
    disarmGestureStart();
    state.bufferGeneration++;
    state.buffering = false;
    decoded.clear();
    clearChunkMarkers();
    setUnitsClickable(false);
    if (shadowHost) shadowHost.style.display = "none";
    document.documentElement.classList.remove("irtts-player-open");
    state.playerOpen = false;
    clearInterval(keepAliveTimer);
    keepAliveTimer = null;
  }

  function refreshUnits() {
    state.units = extractUnits();
    state.chunks = [];
    state.units.forEach((el) => {
      el.classList.add("irtts-clickable");
      el.addEventListener("click", onUnitClick);
    });
    updateProgress();
  }

  function setUnitsClickable(on) {
    state.units.forEach((el) => el.classList.toggle("irtts-clickable", on));
  }

  function onUnitClick(e) {
    if (!state.playerOpen) return;
    const idx = state.units.indexOf(e.currentTarget);
    if (idx === -1) return;
    // A link or a control inside the paragraph keeps its own behaviour.
    if (e.target.closest && e.target.closest("a, button, input, select, textarea, [contenteditable]")) return;
    e.preventDefault();
    e.stopPropagation();
    const chunk = chunkAtPoint(e.clientX, e.clientY);
    startReadingFrom(idx, chunk >= 0 ? chunk : undefined);
  }

  function bufferedPercent() {
    if (!state.chunks.length) return 0;
    return Math.round((state.segments.size / state.chunks.length) * 100);
  }

  function updateProgress() {
    if (!ui) return;
    const suffix = ` — buffered ${bufferedPercent()} %`;
    const text = state.chunkIndex === -1
      ? `Ready — ${state.chunks.length} chunk(s) from ${state.units.length} paragraph(s). Tap ▶ or a paragraph.${suffix}`
      : `Chunk ${state.chunkIndex + 1} / ${state.chunks.length}${suffix}`;
    // The bar timer calls this every 200 ms: skip the write when nothing changed.
    if (ui.progress.textContent !== text) ui.progress.textContent = text;
  }

  function setStatus(text) {
    if (ui) ui.status.textContent = text;
  }

  /** ---------- 4. Timeline (buffered vs estimated) ---------- */

  function bufferedSamples() {
    let total = 0;
    for (const segment of state.segments.values()) total += segment.sampleCount;
    return total;
  }

  function estimatedSamplesPerChunk() {
    const buffered = state.segments.size;
    if (buffered > 0) return bufferedSamples() / buffered;
    if (!state.chunks.length) return 0;
    let words = 0;
    for (const chunk of state.chunks) words += chunk.words;
    return (words / state.chunks.length) * SAMPLES_PER_WORD;
  }

  function totalSamples() {
    return irttsChunkTotal(chunkCounts());
  }

  // Sample count of every chunk: measured when buffered, estimated otherwise.
  function chunkCounts() {
    const estimate = estimatedSamplesPerChunk();
    return state.chunks.map((chunk, index) => {
      const segment = state.segments.get(index);
      return segment ? segment.sampleCount : estimate;
    });
  }

  // Cumulative buffered duration before chunk `index`, in seconds.
  function timeOfChunk(index) {
    let samples = 0;
    for (let i = 0; i < index; i++) {
      const segment = state.segments.get(i);
      if (segment) samples += segment.sampleCount;
    }
    return samples / SAMPLE_RATE;
  }

  // Chunk under a position on the bar, snapped to chunk starts.
  function chunkIndexAtFraction(fraction) {
    const counts = chunkCounts();
    const starts = irttsChunkStarts(counts);
    return irttsChunkAtSamples(starts, counts, fraction * irttsChunkTotal(counts));
  }

  function chunkStartFraction(index) {
    const counts = chunkCounts();
    return irttsChunkStartFraction(irttsChunkStarts(counts), counts, index);
  }

  function playedSamples() {
    if (!state.speaking || state.chunkIndex < 0) return 0;
    return timeOfChunk(state.chunkIndex) * SAMPLE_RATE + audio.position() * SAMPLE_RATE;
  }

  function formatTime(seconds) {
    const total = Math.max(0, Math.round(seconds));
    return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
  }

  function updateBar() {
    if (!ui) return;
    const total = totalSamples();
    const percent = (value) => `${Math.min(100, total > 0 ? (value / total) * 100 : 0)}%`;
    ui.seek.style.setProperty("--played", percent(playedSamples()));
    ui.seek.style.setProperty("--buffered", percent(bufferedSamples()));
    ui.time.textContent = `${formatTime(playedSamples() / SAMPLE_RATE)} / ${formatTime(total / SAMPLE_RATE)}`;
    updateDownloadState();
  }

  function updateDownloadState() {
    if (!ui || !ui.download) return;
    const complete = state.chunks.length > 0 && state.segments.size === state.chunks.length;
    ui.download.disabled = !complete;
    ui.download.title = complete
      ? "Download the audio as MP4"
      : `Download the audio as MP4 (buffered ${bufferedPercent()} %)`;
  }

  function startBarTimer() {
    if (barTimer) return;
    // The progress text is refreshed here too: a chunk delivered while the page is
    // hidden leaves "Chunk N / M" stale, because the chunk counter is otherwise only
    // rewritten when a segment is buffered or the reading stops.
    barTimer = setInterval(() => {
      updateBar();
      updateProgress();
    }, 200);
  }

  function stopBarTimer() {
    clearInterval(barTimer);
    barTimer = null;
  }

  // A page coming back from the background or from the back/forward cache repaints
  // from state the frozen timers never showed: refresh the player now instead of
  // waiting for the next segment or the next stop.
  function refreshDisplay() {
    if (!state.playerOpen) return;
    updateBar();
    updateProgress();
  }

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") refreshDisplay();
  });
  window.addEventListener("pageshow", refreshDisplay);

  /** ---------- 5. Buffering (whole page, in the background) ---------- */

  async function startBuffering() {
    if (state.buffering) return;
    if (!state.chunks.length) buildChunks();
    if (!state.chunks.length) return;
    state.buffering = true;
    const generation = ++state.bufferGeneration;
    // Reopening the player on a page whose first chunk is already buffered.
    if (state.autoplayPending && state.segments.has(0)) {
      state.autoplayPending = false;
      requestPlayback(0);
    }
    try {
      let retries = 0;
      for (let i = 0; i < state.chunks.length;) {
        if (generation !== state.bufferGeneration || !state.playerOpen) return;
        if (state.segments.has(i)) {
          i++;
          continue;
        }
        let result;
        try {
          result = await browser.runtime.sendMessage({
            type: "TTS_SYNTHESIZE_OPUS",
            text: chunkText(i),
            lang: pageLang(),
            paragraphEnd: paragraphEnd(i),
            generation: state.session,
            pageId: state.pageId,
          });
        } catch (err) {
          // A stop or a skip bumps the session: retry the same chunk instead of giving up.
          if (err && err.message === "aborted") {
            if (retries++ < 3 && generation === state.bufferGeneration) continue;
            return;
          }
          if (generation === state.bufferGeneration) setStatus(`Error: ${err.message}`);
          return;
        }
        retries = 0;
        if (generation !== state.bufferGeneration) return;
        state.segments.set(i, {
          key: result.key,
          sampleCount: result.sampleCount,
          preSkip: result.preSkip,
          cached: result.cached,
        });
        updateBar();
        updateProgress();
        // Autoplay starts on the first chunk that becomes available.
        if (i === 0 && state.autoplayPending) {
          state.autoplayPending = false;
          requestPlayback(0);
        }
        i++;
      }
    } finally {
      if (generation === state.bufferGeneration) state.buffering = false;
    }
  }

  async function ensureSegment(index, session) {
    const existing = state.segments.get(index);
    if (existing) return existing;
    const result = await browser.runtime.sendMessage({
      type: "TTS_SYNTHESIZE_OPUS",
      text: chunkText(index),
      lang: pageLang(),
      paragraphEnd: paragraphEnd(index),
      generation: session,
      pageId: state.pageId,
    });
    const segment = {
      key: result.key,
      sampleCount: result.sampleCount,
      preSkip: result.preSkip,
      cached: result.cached,
    };
    if (session === state.session) {
      state.segments.set(index, segment);
      updateBar();
      updateProgress();
    }
    return segment;
  }

  async function decodedChunk(index, session) {
    const cached = decoded.get(index);
    if (cached) return cached;
    const segment = await ensureSegment(index, session);
    const result = await browser.runtime.sendMessage({ type: "TTS_DECODE_SEGMENT", key: segment.key });
    if (session !== state.session) throw new Error("aborted");
    const samples = new Float32Array(result.samples.length);
    for (let i = 0; i < result.samples.length; i++) samples[i] = result.samples[i] / 32768;
    decoded.set(index, samples);
    // Only the current and the next chunk stay decoded.
    for (const key of [...decoded.keys()]) {
      if (key !== index && key !== index + 1) decoded.delete(key);
    }
    return samples;
  }

  /** ---------- 6. Reading (chunks synthesized by background.js) ---------- */

  function pageLang() {
    return document.documentElement.lang || navigator.language || "en";
  }

  // Autoplay is blocked until the page itself has been interacted with: the first
  // click or key press then starts the playback that was waiting for it.
  let gestureStart = null;
  let gestureArmed = false;

  function armGestureStart(chunkIdx) {
    gestureStart = chunkIdx;
    if (gestureArmed) return;
    gestureArmed = true;
    document.addEventListener("click", onFirstGesture);
    document.addEventListener("keydown", onFirstGesture);
  }

  function disarmGestureStart() {
    gestureStart = null;
    if (!gestureArmed) return;
    gestureArmed = false;
    document.removeEventListener("click", onFirstGesture);
    document.removeEventListener("keydown", onFirstGesture);
  }

  function onFirstGesture() {
    const index = gestureStart;
    disarmGestureStart();
    if (index === null || !state.playerOpen || state.speaking) return;
    startReadingFrom(undefined, index);
  }

  // Starts playback now, or as soon as the page is allowed to produce sound.
  async function requestPlayback(chunkIdx) {
    audio.unlock();
    if (await audio.ready()) {
      if (!state.playerOpen || state.speaking) return;
      startReadingFrom(undefined, chunkIdx);
      return;
    }
    if (state.playerOpen) armGestureStart(chunkIdx);
  }

  // Called from a click the first time: the AudioContext must be born from a user gesture.
  function startReadingFrom(unitIdx, chunkIdx, offset = 0) {
    audio.unlock();
    state.autoplayPending = false;
    if (!state.chunks.length) buildChunks();
    // A click starts at the chunk whose start precedes the click point.
    const start = chunkIdx !== undefined
      ? chunkIdx
      : chunkContainingUnit(unitIdx);
    if (start < 0 || start >= state.chunks.length) {
      stopReading();
      return;
    }
    const session = ++state.session;
    audio.stop();
    state.speaking = true;
    state.paused = false;
    setPlayIcon(false);
    setStatus("");
    readFrom(session, start, offset);
  }

  async function readFrom(session, start, offset = 0) {
    for (let i = start; i < state.chunks.length; i++) {
      if (session !== state.session) return;
      state.chunkIndex = i;
      scrollToChunk(i);

      let samples;
      try {
        samples = await decodedChunk(i, session);
      } catch (err) {
        if (session === state.session) {
          stopReading();
          setStatus(`Error: ${err.message}`);
        }
        return;
      }
      if (session !== state.session) return;

      setStatus("");
      startBarTimer();
      const ended = await audio.play({
        samples,
        sampleRate: SAMPLE_RATE,
        offset: i === start ? offset : 0,
      });
      stopBarTimer();
      if (!ended || session !== state.session) return;
    }
    stopReading();
  }

  function togglePlayPause() {
    if (!state.speaking) {
      startReadingFrom(undefined, state.chunkIndex >= 0 ? state.chunkIndex : 0);
      return;
    }
    if (state.paused) {
      audio.resume();
      state.paused = false;
      setPlayIcon(false);
    } else {
      audio.pause();
      state.paused = true;
      setPlayIcon(true);
    }
  }

  function stopReading() {
    state.session++;
    disarmGestureStart();
    stopBarTimer();
    audio.stop();
    decoded.clear();
    state.speaking = false;
    state.paused = false;
    state.chunkIndex = -1;
    updateProgress();
    updateBar();
    setPlayIcon(true);
  }

  function jump(delta) {
    if (!state.chunks.length) return;
    if (state.chunkIndex < 0) {
      startReadingFrom(undefined, 0);
      return;
    }
    startReadingFrom(undefined, irttsJumpTarget(state.chunkIndex, delta, state.chunks.length));
  }

  function setPlayIcon(showPlay) {
    const btn = shadow && shadow.querySelector('[data-action="playpause"]');
    if (btn) btn.textContent = showPlay ? "▶" : "⏸";
  }

  /** ---------- 7. Seek bar ---------- */

  function fractionAt(event) {
    const rect = ui.seek.getBoundingClientRect();
    if (!rect.width) return 0;
    return Math.min(Math.max((event.clientX - rect.left) / rect.width, 0), 1);
  }

  function seekTo(fraction) {
    if (!state.chunks.length) return;
    const target = chunkIndexAtFraction(fraction);
    if (target < 0) return;
    lastSeekChunk = target;
    const wasPaused = state.speaking && state.paused;
    startReadingFrom(undefined, target);
    if (wasPaused) {
      audio.pause();
      state.paused = true;
      setPlayIcon(true);
    }
  }

  function onSeekDown(event) {
    if (!state.chunks.length) return;
    seeking = true;
    seekFraction = chunkStartFraction(chunkIndexAtFraction(fractionAt(event)));
    if (ui.seek.setPointerCapture) ui.seek.setPointerCapture(event.pointerId);
    seekTo(seekFraction);
  }

  function onSeekMove(event) {
    if (!seeking) return;
    seekFraction = chunkStartFraction(chunkIndexAtFraction(fractionAt(event)));
    const total = totalSamples();
    const played = seekFraction * total;
    ui.seek.style.setProperty("--played", `${total > 0 ? (played / total) * 100 : 0}%`);
    ui.time.textContent = `${formatTime(played / SAMPLE_RATE)} / ${formatTime(total / SAMPLE_RATE)}`;
  }

  function onSeekUp() {
    if (!seeking) return;
    seeking = false;
    if (chunkIndexAtFraction(seekFraction) !== lastSeekChunk) seekTo(seekFraction);
  }

  /** ---------- 8. MP4 download ---------- */

  async function downloadAudio() {
    const indices = [...state.segments.keys()].sort((a, b) => a - b);
    const keys = indices.map((index) => state.segments.get(index).key);
    // Chapter titles follow the same order as the keys.
    const chapters = indices.map((index) => chunkText(index).slice(0, 80));
    try {
      const result = await browser.runtime.sendMessage({ type: "TTS_EXPORT_MP4", keys, chapters });
      const blob = new Blob([result.bytes], { type: "video/mp4" });
      const url = URL.createObjectURL(blob);
      const name = (document.title || "audio").replace(/[\\/:*?"<>|]+/g, "_").trim().slice(0, 80);
      const link = document.createElement("a");
      link.href = url;
      link.download = `${name || "audio"}.mp4`;
      link.style.display = "none";
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      setStatus(`Error: ${err.message}`);
    }
  }

  /** ---------- 9. Global settings (options page) ---------- */

  function applySettings(settings) {
    const prev = state.settings;
    state.settings = settings;
    audio.setLevel(settings.volume, settings.gainDb);
    audio.setEq(settings.eq);
    // The first application is the stored state, not a change: nothing to invalidate.
    if (!settingsApplied) {
      settingsApplied = true;
      return;
    }
    if (!irttsCacheInvalidatingChange(prev, settings)) return;
    // The cache key changed: buffered segments and cached audio are stale.
    state.session++;
    state.segments.clear();
    decoded.clear();
    state.bufferGeneration++;
    state.buffering = false;
    browser.runtime.sendMessage({ type: "TTS_CACHE_CLEAR" }).catch(() => {});
    // Restarts the current chunk to apply engine / voice / options right away.
    if (state.speaking && !state.paused) startReadingFrom(undefined, state.chunkIndex);
    else if (state.speaking) stopReading();
    if (state.playerOpen) startBuffering();
    updateBar();
    updateProgress();
  }

  browser.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes[IRTTS_SETTINGS_KEY]) {
      applySettings(irttsNormalizeSettings(changes[IRTTS_SETTINGS_KEY].newValue));
    }
  });

  /** ---------- 10. Messages from background.js ---------- */

  browser.runtime.onMessage.addListener((msg) => {
    if (!msg) return;
    if (msg.type === "TTS_TOGGLE_PLAYER") {
      if (state.playerOpen) hidePlayer();
      else showPlayer();
    } else if (msg.type === "TTS_PROGRESS") {
      setStatus(msg.text);
    }
  });

  irttsLoadSettings().then(applySettings).catch(() => {});
})();
