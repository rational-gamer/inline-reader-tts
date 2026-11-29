// Chunk-level navigation for the in-page player: jumps and chunk-aligned seeking.
function irttsJumpTarget(current, delta, count) {
  if (!count) return -1;
  const base = current >= 0 ? current : 0;
  return Math.min(Math.max(base + delta, 0), count - 1);
}

/** Cumulative sample offset of every chunk. */
function irttsChunkStarts(counts) {
  const starts = new Array(counts.length);
  let total = 0;
  for (let i = 0; i < counts.length; i++) {
    starts[i] = total;
    total += counts[i];
  }
  return starts;
}

function irttsChunkTotal(counts) {
  let total = 0;
  for (const count of counts) total += count;
  return total;
}

/** Index of the chunk containing `target` samples; the last chunk past the end. */
function irttsChunkAtSamples(starts, counts, target) {
  if (!starts.length) return -1;
  for (let i = starts.length - 1; i >= 0; i--) {
    if (target >= starts[i]) return i;
  }
  return 0;
}

/** Position of a chunk start on the bar, in [0, 1]. */
function irttsChunkStartFraction(starts, counts, index) {
  const total = irttsChunkTotal(counts);
  if (!total || index < 0 || index >= starts.length) return 0;
  return starts[index] / total;
}

/** Chunk containing a reading unit: the last chunk that starts at or before it. */
function irttsChunkForUnit(chunks, unitIdx) {
  let found = -1;
  for (let i = 0; i < chunks.length; i++) {
    if (chunks[i].parts[0].unit <= unitIdx) found = i;
  }
  return found;
}

if (typeof module !== "undefined") {
  module.exports = {
    irttsJumpTarget,
    irttsChunkStarts,
    irttsChunkTotal,
    irttsChunkAtSamples,
    irttsChunkStartFraction,
    irttsChunkForUnit,
  };
}
