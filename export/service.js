// export/service.js — MP4 export of cached segments.
// Copies the cached Opus packets when the equalizer is off, otherwise decodes,
// filters and re-encodes every segment so the file matches what was heard.

async function irttsLoadExportRecords(keys) {
  const records = [];
  for (const key of keys || []) {
    const record = await irttsCacheGet(key);
    if (!record) throw new Error("segment not cached");
    records.push(record);
  }
  return records;
}

async function irttsReencodeWithEq(records, settings) {
  const encoded = [];
  for (const record of records) {
    const pcm = await irttsDecodeSegment(record);
    const floats = new Float32Array(pcm.length);
    for (let i = 0; i < pcm.length; i++) floats[i] = pcm[i] / 32768;
    const filtered = irttsApplyEq(floats, IRTTS_CODEC.sampleRate, settings.eq);
    encoded.push(await irttsEncodeOpus(filtered, { ...settings.encoding, codec: "opus" }));
  }
  return encoded;
}

async function exportMp4({ keys, chapters }) {
  const settings = await irttsLoadSettings();
  const records = await irttsLoadExportRecords(keys);
  // Records cached before the frame size was stored carry none: the encoding is
  // part of the cache key, so the current setting is the right fallback.
  for (const record of records) {
    if (!record.frameSize) {
      record.frameSize = record.codec === "pcm" ? IRTTS_CODEC.frameSize : irttsFrameSizeFor(settings.encoding.frameMs);
    }
  }
  const applyEq = settings.export.applyEq && settings.eq.enabled;
  const reencode = applyEq || records.some((record) => record.codec === "pcm");
  const segments = reencode ? await irttsReencodeWithEq(records, settings) : records;
  const track = irttsBuildTrack({ records: segments, chapters });
  const bytes = irttsBuildMp4({
    segments: segments.map(({ data, sizes, frameSize }) => ({ data, sizes, frameSize })),
    preSkip: track.preSkip,
    chapters: track.chapters,
  });
  return { bytes };
}
