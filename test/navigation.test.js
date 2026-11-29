// Player navigation: previous/next move by chunk, and the bar only reaches chunk starts.
const { test } = require("node:test");
const assert = require("node:assert/strict");

const { irttsBuildChunks } = require("../chunker/chunker.js");
const {
  irttsJumpTarget,
  irttsChunkStarts,
  irttsChunkTotal,
  irttsChunkAtSamples,
  irttsChunkStartFraction,
  irttsChunkForUnit,
} = require("../playback/nav.js");

const UNITS = [
  "Short intro paragraph.",
  "A second paragraph that is still fairly short and ends here.",
  "This third paragraph is long enough that the fifty word chunk policy has to cut it in the middle, "
    + "which is exactly the case where the previous button used to misbehave, because the chunk that "
    + "starts here does not start one unit after the chunk before it.",
  "Fourth paragraph, brief.",
  "Fifth paragraph, brief too.",
  "Sixth paragraph with a little more text so that the chunker has something to group together with "
    + "the following unit and produce a chunk that spans two reading units at once.",
  "Seventh paragraph.",
];

test("previous and next move one chunk, never back to the current one", () => {
  const chunks = irttsBuildChunks(UNITS);
  assert.ok(chunks.length >= 3, `chunks ${chunks.length}`);

  for (let i = 1; i < chunks.length; i++) {
    assert.equal(irttsJumpTarget(i, -1, chunks.length), i - 1, `prev from ${i}`);
  }
  for (let i = 0; i < chunks.length - 1; i++) {
    assert.equal(irttsJumpTarget(i, 1, chunks.length), i + 1, `next from ${i}`);
  }
  assert.equal(irttsJumpTarget(0, -1, chunks.length), 0);
  assert.equal(irttsJumpTarget(chunks.length - 1, 1, chunks.length), chunks.length - 1);
  assert.equal(irttsJumpTarget(-1, 1, chunks.length), 1);
  assert.equal(irttsJumpTarget(0, 1, 0), -1);
});

test("chunk starts are cumulative sample offsets", () => {  assert.deepEqual(irttsChunkStarts([10, 20, 5]), [0, 10, 30]);
  assert.equal(irttsChunkTotal([10, 20, 5]), 35);
  assert.deepEqual(irttsChunkStarts([]), []);
});

test("a position on the bar resolves to the chunk that contains it", () => {
  const counts = [100, 200, 300];
  const starts = irttsChunkStarts(counts);

  assert.equal(irttsChunkAtSamples(starts, counts, 0), 0);
  assert.equal(irttsChunkAtSamples(starts, counts, 99), 0);
  assert.equal(irttsChunkAtSamples(starts, counts, 100), 1);
  assert.equal(irttsChunkAtSamples(starts, counts, 299), 1);
  assert.equal(irttsChunkAtSamples(starts, counts, 300), 2);
  assert.equal(irttsChunkAtSamples(starts, counts, 600), 2);
  assert.equal(irttsChunkAtSamples([], [], 10), -1);
});

test("seeking snaps to a chunk start, never inside a chunk", () => {
  const counts = [100, 200, 300];
  const starts = irttsChunkStarts(counts);
  const total = irttsChunkTotal(counts);

  for (const fraction of [0, 0.05, 0.2, 0.33, 0.5, 0.66, 0.99, 1]) {
    const index = irttsChunkAtSamples(starts, counts, fraction * total);
    const snapped = irttsChunkStartFraction(starts, counts, index);
    assert.equal(snapped, starts[index] / total, `fraction ${fraction}`);
    assert.equal(irttsChunkAtSamples(starts, counts, snapped * total), index, `round trip ${fraction}`);
  }
  assert.equal(irttsChunkStartFraction(starts, counts, -1), 0);
  assert.equal(irttsChunkStartFraction(starts, counts, 3), 0);
  assert.equal(irttsChunkStartFraction([], [], 0), 0);
});

test("a click on a paragraph starts at the chunk that contains it", () => {
  const chunks = irttsBuildChunks(UNITS);

  for (let unit = 0; unit < UNITS.length; unit++) {
    const index = irttsChunkForUnit(chunks, unit);
    assert.ok(index >= 0, `unit ${unit} has no chunk`);
    const chunk = chunks[index];
    const first = chunk.parts[0].unit;
    const next = chunks[index + 1];
    assert.ok(first <= unit, `chunk ${index} starts at ${first}, after unit ${unit}`);
    assert.ok(!next || next.parts[0].unit > unit, `chunk ${index} ends before unit ${unit}`);
  }

  assert.equal(irttsChunkForUnit([], 0), -1);
});
