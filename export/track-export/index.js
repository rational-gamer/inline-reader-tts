// export/track-export/index.js — assembles the Opus track of an export:
// the pre-skip every segment must share, and one chapter per chunk.

function irttsBuildTrack({ records, chapters }) {
  const preSkip = records.length ? records[0].preSkip : 0;
  if (records.some((record) => record.preSkip !== preSkip)) throw new Error("inconsistent preSkip");
  // One chapter per chunk, starting where that chunk starts in the exported audio.
  let start = 0;
  const marks = records.map((record, i) => {
    const title = chapters && chapters[i] ? String(chapters[i]) : `Chunk ${i + 1}`;
    const mark = { title, start: start / IRTTS_CODEC.sampleRate };
    start += record.sampleCount;
    return mark;
  });
  return { preSkip, chapters: marks };
}

if (typeof module !== "undefined") {
  module.exports = { irttsBuildTrack };
}
