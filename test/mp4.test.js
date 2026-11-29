const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { pathToFileURL } = require("node:url");
const { IRTTS_CODEC, irttsSetOpusLoader, irttsEncodeOpus } = require("../synthesis/encoding.js");
const { irttsBuildMp4 } = require("../export/track-export/mp4-muxer.js");

irttsSetOpusLoader(() => import(pathToFileURL(path.join(__dirname, "../lib/opus/index.js")).href));

function signal(seconds) {
  const count = Math.round(seconds * IRTTS_CODEC.sampleRate);
  const samples = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const t = i / IRTTS_CODEC.sampleRate;
    samples[i] = 0.5 * Math.sin(2 * Math.PI * 220 * t) * (0.6 + 0.4 * Math.sin(2 * Math.PI * 3 * t));
  }
  return samples;
}

function find(bytes, type) {
  const needle = Buffer.from(type, "latin1");
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length).indexOf(needle);
}

function run(command, args) {
  return spawnSync(command, args, { encoding: "utf8" });
}

test("muxed MP4 is fast start and decodable", async (t) => {
  const first = await irttsEncodeOpus(signal(3));
  const second = await irttsEncodeOpus(signal(2));
  const mp4 = irttsBuildMp4({
    segments: [
      { data: first.data, sizes: first.sizes },
      { data: second.data, sizes: second.sizes },
    ],
    preSkip: first.preSkip,
  });

  assert.equal(Buffer.from(mp4.subarray(4, 8)).toString("latin1"), "ftyp");
  const moov = find(mp4, "moov");
  const mdat = find(mp4, "mdat");
  assert.ok(moov > 0 && mdat > moov, `moov ${moov} mdat ${mdat}`);

  const file = path.join(os.tmpdir(), `irtts-mp4-${process.pid}.mp4`);
  fs.writeFileSync(file, mp4);
  t.after(() => fs.rmSync(file, { force: true }));

  const probe = run("ffprobe", ["-v", "error", "-show_streams", "-show_format", "-of", "json", file]);
  if (probe.error && probe.error.code === "ENOENT") {
    t.skip("ffprobe not on PATH");
    return;
  }
  assert.equal(probe.status, 0, probe.stderr);
  const info = JSON.parse(probe.stdout);
  assert.equal(info.streams.length, 1);
  assert.equal(info.streams[0].codec_name, "opus");
  assert.equal(Number(info.streams[0].sample_rate), 48000);
  assert.equal(info.streams[0].channels, 1);
  const duration = Number(info.format.duration);
  assert.ok(Math.abs(duration - 5) <= 0.1 + 0.06, `duration ${duration}`);

  const decode = run("ffmpeg", ["-v", "error", "-i", file, "-f", "null", "-"]);
  assert.equal(decode.status, 0, decode.stderr);
  assert.equal(decode.stderr, "");

  const seek = run("ffmpeg", ["-v", "error", "-ss", "3.5", "-i", file, "-f", "null", "-"]);
  assert.equal(seek.status, 0, seek.stderr);
  assert.equal(seek.stderr, "");
});

test("chapters are written as a chapter track and as Nero chpl", async (t) => {
  const first = await irttsEncodeOpus(signal(3));
  const second = await irttsEncodeOpus(signal(2));
  const mp4 = irttsBuildMp4({
    segments: [
      { data: first.data, sizes: first.sizes },
      { data: second.data, sizes: second.sizes },
    ],
    preSkip: first.preSkip,
    chapters: [
      { title: "First chunk", start: 0 },
      { title: "Second chunk", start: 3 },
    ],
  });

  assert.ok(find(mp4, "tref") > 0, "tref box");
  assert.ok(find(mp4, "chap") > 0, "chap reference");
  assert.ok(find(mp4, "tx3g") > 0, "tx3g sample entry");
  assert.ok(find(mp4, "chpl") > 0, "chpl box");

  const file = path.join(os.tmpdir(), `irtts-chapters-${process.pid}.mp4`);
  fs.writeFileSync(file, mp4);
  t.after(() => fs.rmSync(file, { force: true }));

  const probe = run("ffprobe", ["-v", "error", "-show_chapters", "-show_streams", "-of", "json", file]);
  if (probe.error && probe.error.code === "ENOENT") {
    t.skip("ffprobe not on PATH");
    return;
  }
  assert.equal(probe.status, 0, probe.stderr);
  const info = JSON.parse(probe.stdout);
  assert.equal(info.chapters.length, 2);
  assert.equal(info.chapters[0].tags.title, "First chunk");
  assert.equal(info.chapters[1].tags.title, "Second chunk");
  assert.equal(Number(info.chapters[0].start_time), 0);
  assert.ok(Math.abs(Number(info.chapters[1].start_time) - 3) <= 0.05, `start ${info.chapters[1].start_time}`);

  const audio = info.streams.filter((stream) => stream.codec_name === "opus");
  assert.equal(audio.length, 1, "the audio stream is still the only audio stream");

  const decode = run("ffmpeg", ["-v", "error", "-i", file, "-f", "null", "-"]);
  assert.equal(decode.status, 0, decode.stderr);
});

test("container duration follows the encoder frame size", async (t) => {
  const audio = signal(6);
  for (const frameMs of [10, 60]) {
    const encoded = await irttsEncodeOpus(audio, { frameMs });
    assert.equal(encoded.frameSize, Math.round((IRTTS_CODEC.sampleRate * frameMs) / 1000), "the record carries its frame size");
    const mp4 = irttsBuildMp4({
      segments: [{ data: encoded.data, sizes: encoded.sizes, frameSize: encoded.frameSize }],
      preSkip: encoded.preSkip,
      frameSize: encoded.frameSize,
    });

    const file = path.join(os.tmpdir(), `irtts-frame-${frameMs}-${process.pid}.mp4`);
    fs.writeFileSync(file, mp4);
    t.after(() => fs.rmSync(file, { force: true }));

    const probe = run("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file]);
    if (probe.error && probe.error.code === "ENOENT") {
      t.skip("ffprobe not on PATH");
      return;
    }
    assert.equal(probe.status, 0, probe.stderr);
    const duration = Number(probe.stdout.trim());
    assert.ok(Math.abs(duration - 6) <= 0.1 + frameMs / 1000, `frameMs ${frameMs}: duration ${duration}`);
  }
});
