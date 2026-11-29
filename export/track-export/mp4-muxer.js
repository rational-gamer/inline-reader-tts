// Audio-only MP4 (Opus in ISO BMFF) writer: one sample per packet, one chunk per segment.
function irttsBytes(value) {
  return value instanceof Uint8Array ? value : new Uint8Array(value);
}

function irttsSizes(value) {
  if (value instanceof Uint16Array) return value;
  if (Array.isArray(value)) return Uint16Array.from(value);
  return new Uint16Array(value);
}

function irttsConcat(parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function irttsBox(type, ...payloads) {
  const body = irttsConcat(payloads);
  const out = new Uint8Array(8 + body.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, out.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(body, 8);
  return out;
}

function irttsFullBox(type, version, flags, ...payloads) {
  const head = new Uint8Array([version, (flags >> 16) & 0xff, (flags >> 8) & 0xff, flags & 0xff]);
  return irttsBox(type, head, ...payloads);
}

function irttsNumbers(size, values, write) {
  const out = new Uint8Array(size * values.length);
  const view = new DataView(out.buffer);
  values.forEach((value, i) => write(view, i * size, value));
  return out;
}

const irttsU16 = (...values) => irttsNumbers(2, values, (view, at, v) => view.setUint16(at, v));
const irttsI16 = (...values) => irttsNumbers(2, values, (view, at, v) => view.setInt16(at, v));
const irttsU32 = (...values) => irttsNumbers(4, values, (view, at, v) => view.setUint32(at, v >>> 0));
const irttsI32 = (...values) => irttsNumbers(4, values, (view, at, v) => view.setInt32(at, v));
const irttsU64 = (...values) => irttsNumbers(8, values, (view, at, v) => view.setBigUint64(at, BigInt(v)));

// Same layout as irttsU32, without spreading one argument per value: a long page
// has one packet per 20 ms, which overflows the call stack around 125k packets.
function irttsU32Array(values) {
  const out = new Uint8Array(4 * values.length);
  const view = new DataView(out.buffer);
  for (let i = 0; i < values.length; i++) view.setUint32(i * 4, values[i] >>> 0);
  return out;
}

const IRTTS_MATRIX = irttsI32(0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000);

function irttsMvhd(timescale, duration, nextTrackId = 2) {
  return irttsFullBox(
    "mvhd", 0, 0,
    irttsU32(0, 0, timescale, duration),
    irttsI32(0x10000),
    irttsI16(0x0100),
    irttsU16(0),
    irttsU32(0, 0),
    IRTTS_MATRIX,
    irttsU32(0, 0, 0, 0, 0, 0),
    irttsU32(nextTrackId),
  );
}

function irttsTkhd(duration, trackId = 1, volume = 0x0100) {
  return irttsFullBox(
    "tkhd", 0, 0x7,
    irttsU32(0, 0, trackId, 0, duration),
    irttsU32(0, 0),
    irttsI16(0, 0, volume),
    irttsU16(0),
    IRTTS_MATRIX,
    irttsU32(0, 0),
  );
}

function irttsElst(duration, mediaTime) {
  return irttsFullBox("elst", 0, 0, irttsU32(1), irttsU32(duration), irttsI32(mediaTime), irttsI16(1, 0));
}

function irttsMdhd(timescale, duration) {
  return irttsFullBox("mdhd", 0, 0, irttsU32(0, 0, timescale, duration), irttsU16(0x55c4, 0));
}

function irttsHdlr() {
  const name = new Uint8Array([...("SoundHandler".split("").map((c) => c.charCodeAt(0))), 0]);
  return irttsFullBox("hdlr", 0, 0, irttsU32(0), new Uint8Array([0x73, 0x6f, 0x75, 0x6e]), irttsU32(0, 0, 0), name);
}

function irttsDinf() {
  const url = irttsFullBox("url ", 0, 1);
  return irttsBox("dinf", irttsFullBox("dref", 0, 0, irttsU32(1), url));
}

function irttsDops(preSkip, sampleRate) {
  return irttsBox("dOps", new Uint8Array([0, 1]), irttsU16(preSkip), irttsU32(sampleRate), irttsI16(0), new Uint8Array([0]));
}

function irttsStsd(preSkip, sampleRate) {
  const entry = irttsBox(
    "Opus",
    new Uint8Array(6),
    irttsU16(1),
    irttsU16(0, 0),
    irttsU32(0),
    irttsU16(1, 16, 0, 0),
    irttsU32(sampleRate << 16),
    irttsDops(preSkip, sampleRate),
  );
  return irttsFullBox("stsd", 0, 0, irttsU32(1), entry);
}

function irttsStsc(segmentSizes) {
  const entries = [];
  segmentSizes.forEach((count, i) => {
    if (i > 0 && segmentSizes[i - 1] === count) return;
    entries.push(irttsU32(i + 1, count, 1));
  });
  return irttsFullBox("stsc", 0, 0, irttsU32(entries.length), ...entries);
}

function irttsStco(offsets, co64) {
  const body = co64 ? irttsU64(...offsets) : irttsU32(...offsets);
  return irttsFullBox(co64 ? "co64" : "stco", 0, 0, irttsU32(offsets.length), body);
}

// Chapter track: a text track referenced by the audio track through tref/chap.
function irttsTref(chapterTrackId) {
  return irttsBox("tref", irttsBox("chap", irttsU32(chapterTrackId)));
}

function irttsTx3g() {
  return irttsBox(
    "tx3g",
    new Uint8Array(6),
    irttsU16(1),
    irttsU32(0),
    new Uint8Array([1, 0]),
    irttsU32(0),
    irttsU16(0, 0, 0, 0),
    irttsU16(0, 0, 1),
    new Uint8Array([0, 12]),
    irttsU32(0xffffffff),
  );
}

function irttsGmhd() {
  return irttsBox("gmhd", irttsFullBox("gmin", 0, 0, irttsU16(0x40, 0x8000, 0x8000, 0x8000, 0, 0)));
}

function irttsTextHdlr() {
  const name = new Uint8Array([...("ChapterHandler".split("").map((c) => c.charCodeAt(0))), 0]);
  return irttsFullBox("hdlr", 0, 0, irttsU32(0), new Uint8Array([0x74, 0x65, 0x78, 0x74]), irttsU32(0, 0, 0), name);
}

// UTF-8 bytes of a title, cut at maxBytes without splitting a code point.
function irttsUtf8(text, maxBytes) {
  const bytes = new TextEncoder().encode(String(text || ""));
  if (bytes.length <= maxBytes) return bytes;
  let end = maxBytes;
  while (end > 0 && (bytes[end] & 0xc0) === 0x80) end--;
  return bytes.subarray(0, end);
}

// One tx3g sample: a 16-bit length followed by the UTF-8 title.
function irttsChapterSample(title) {
  const text = irttsUtf8(title, 255);
  const out = new Uint8Array(2 + text.length);
  new DataView(out.buffer).setUint16(0, text.length);
  out.set(text, 2);
  return out;
}

// Nero chapters (moov/udta/chpl), read by players that ignore the chapter track.
function irttsChpl(chapters) {
  const entries = chapters.slice(0, 255).map((chapter) => {
    const title = irttsUtf8(chapter.title, 255);
    return irttsConcat([irttsU64(Math.round(chapter.start * 1e7)), new Uint8Array([title.length]), title]);
  });
  return irttsFullBox("chpl", 1, 0, irttsU32(0), new Uint8Array([Math.min(chapters.length, 255)]), ...entries);
}

function irttsChapterTrak({ sampleRate, duration, chapterOffsets, chapterDurations, chapterSamples, co64 }) {
  const stts = chapterDurations.map((delta) => irttsU32(1, delta));
  const stbl = irttsBox(
    "stbl",
    irttsFullBox("stsd", 0, 0, irttsU32(1), irttsTx3g()),
    irttsFullBox("stts", 0, 0, irttsU32(stts.length), ...stts),
    irttsStsc(chapterSamples.map(() => 1)),
    irttsFullBox("stsz", 0, 0, irttsU32(0, chapterSamples.length), irttsU32Array(chapterSamples.map((s) => s.length))),
    irttsStco(chapterOffsets, co64),
  );
  const minf = irttsBox("minf", irttsGmhd(), irttsDinf(), stbl);
  const mdia = irttsBox("mdia", irttsMdhd(sampleRate, duration), irttsTextHdlr(), minf);
  return irttsBox("trak", irttsTkhd(duration, 2, 0), mdia);
}

function irttsMoov({ preSkip, sampleRate, frameSize, packetCount, totalSamples, segmentSizes, sampleSizes, offsets, co64, chapters, chapterOffsets, chapterDurations, chapterSamples }) {
  const duration = totalSamples - preSkip;
  const stbl = irttsBox(
    "stbl",
    irttsStsd(preSkip, sampleRate),
    irttsFullBox("stts", 0, 0, irttsU32(1), irttsU32(packetCount, frameSize)),
    irttsStsc(segmentSizes),
    irttsFullBox("stsz", 0, 0, irttsU32(0, sampleSizes.length), irttsU32Array(sampleSizes)),
    irttsStco(offsets, co64),
  );
  const minf = irttsBox("minf", irttsFullBox("smhd", 0, 0, irttsI16(0), irttsU16(0)), irttsDinf(), stbl);
  const mdia = irttsBox("mdia", irttsMdhd(sampleRate, totalSamples), irttsHdlr(), minf);
  const trak = irttsBox(
    "trak",
    irttsTkhd(duration, 1),
    chapters.length ? irttsTref(2) : new Uint8Array(0),
    irttsBox("edts", irttsElst(duration, preSkip)),
    mdia,
  );
  const boxes = [irttsMvhd(sampleRate, duration, chapters.length ? 3 : 2), trak];
  if (chapters.length) {
    boxes.push(irttsChapterTrak({ sampleRate, duration, chapterOffsets, chapterDurations, chapterSamples, co64 }));
    boxes.push(irttsBox("udta", irttsChpl(chapters)));
  }
  return irttsBox("moov", ...boxes);
}

function irttsBuildMp4({ segments, preSkip, sampleRate = 48000, frameSize, chapters = [] }) {
  const segs = (segments || []).map((segment) => ({ data: irttsBytes(segment.data), sizes: irttsSizes(segment.sizes), frameSize: segment.frameSize }));
  // The stts deltas must use the frame size the encoder actually used: the one
  // carried by the segments, then the explicit option, then the 20 ms default.
  const frames = frameSize || (segs.length && segs[0].frameSize) || 960;
  const sampleSizes = segs.flatMap((segment) => Array.from(segment.sizes));
  const packetCount = sampleSizes.length;
  const totalSamples = packetCount * frames;
  const segmentSizes = segs.map((segment) => segment.sizes.length);
  const duration = totalSamples - preSkip;
  const ftyp = irttsBox("ftyp", new Uint8Array([...("isom").split("").map((c) => c.charCodeAt(0))]), irttsU32(0x200), new Uint8Array([...("isomiso2mp41").split("").map((c) => c.charCodeAt(0))]));

  const marks = (chapters || []).map((chapter) => ({
    title: String(chapter.title || ""),
    start: Math.max(0, Math.round((Number(chapter.start) || 0) * sampleRate)),
  }));
  const chapterSamples = marks.map((chapter) => irttsChapterSample(chapter.title));
  const chapterDurations = marks.map((chapter, i) => {
    const end = i + 1 < marks.length ? marks[i + 1].start : duration;
    return Math.max(1, end - chapter.start);
  });

  const layout = {
    preSkip, sampleRate, frameSize: frames, packetCount, totalSamples, segmentSizes, sampleSizes,
    chapters: marks, chapterSamples, chapterDurations,
  };
  let co64 = false;
  let moov = irttsMoov({ ...layout, offsets: segs.map(() => 0), chapterOffsets: marks.map(() => 0), co64 });
  let offsets = [];
  let chapterOffsets = [];
  for (let pass = 0; pass < 2; pass++) {
    const base = ftyp.length + moov.length + 8;
    let position = 0;
    offsets = segs.map((segment) => {
      const offset = base + position;
      position += segment.data.length;
      return offset;
    });
    chapterOffsets = chapterSamples.map((sample) => {
      const offset = base + position;
      position += sample.length;
      return offset;
    });
    if (co64 || offsets.concat(chapterOffsets).every((offset) => offset <= 0xffffffff)) break;
    co64 = true;
    moov = irttsMoov({ ...layout, offsets: segs.map(() => 0), chapterOffsets: marks.map(() => 0), co64 });
  }
  moov = irttsMoov({ ...layout, offsets, chapterOffsets, co64 });
  return irttsConcat([ftyp, moov, irttsBox("mdat", ...segs.map((segment) => segment.data), ...chapterSamples)]);
}

if (typeof module !== "undefined") {
  module.exports = { irttsBuildMp4 };
}
