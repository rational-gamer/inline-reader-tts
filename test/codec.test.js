const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { IRTTS_CODEC, irttsSetOpusLoader, irttsEncodeOpus, irttsDecodeOpus, irttsEncodePcm, irttsDecodePcm, irttsEncodeSegment, irttsDecodeSegment, irttsFloatToInt16, irttsResampleTo } = require("../synthesis/encoding.js");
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

function correlation(a, b) {
  let ab = 0;
  let aa = 0;
  let bb = 0;
  for (let i = 0; i < a.length; i++) {
    ab += a[i] * b[i];
    aa += a[i] * a[i];
    bb += b[i] * b[i];
  }
  return ab / Math.sqrt(aa * bb);
}

test("Opus round trip keeps the preSkip alignment", async () => {
  const samples = signal(5.37);
  const encoded = await irttsEncodeOpus(samples);
  const { data, sizes, preSkip, sampleCount } = encoded;

  assert.equal(sampleCount, samples.length);
  assert.equal(sizes.length, Math.ceil((sampleCount + preSkip) / IRTTS_CODEC.frameSize));
  assert.equal(sizes.reduce((n, size) => n + size, 0), data.length);
  assert.ok(data.length < sampleCount * 2 * 0.1, `compressed ${data.length} bytes`);

  const decoded = await irttsDecodeOpus(encoded);
  assert.ok(decoded instanceof Int16Array);
  assert.equal(decoded.length, sampleCount);

  const reference = irttsFloatToInt16(samples);
  const score = correlation(Float32Array.from(decoded), Float32Array.from(reference));
  assert.ok(score > 0.9, `correlation ${score}`);

  const fromBuffers = await irttsDecodeOpus({
    data: data.slice().buffer,
    sizes: sizes.slice().buffer,
    preSkip,
    sampleCount,
  });
  assert.deepEqual(Array.from(fromBuffers), Array.from(decoded));
});

test("float to int16 clamps and scales", () => {
  const out = irttsFloatToInt16(Float32Array.from([0, 1, -1, 2, -2, 0.5]));
  assert.deepEqual(Array.from(out), [0, 32767, -32767, 32767, -32767, 16384]);
});

test("resampling to 48 kHz doubles the length and keeps the pitch", () => {
  const fromRate = 24000;
  const toRate = 48000;
  const sine = new Float32Array(fromRate);
  for (let i = 0; i < sine.length; i++) sine[i] = Math.sin((2 * Math.PI * 240 * i) / fromRate);

  const up = irttsResampleTo(sine, fromRate, toRate);
  assert.equal(up.length, sine.length * 2);

  const same = irttsResampleTo(sine, fromRate, fromRate);
  assert.equal(same.length, sine.length);
  assert.deepEqual(Array.from(same), Array.from(sine));

  const crossings = (samples) => {
    let count = 0;
    for (let i = 1; i < samples.length; i++) {
      if ((samples[i - 1] < 0) !== (samples[i] < 0)) count++;
    }
    return count;
  };
  const expected = 2 * 240;
  assert.ok(Math.abs(crossings(up) - expected) <= 2, `crossings ${crossings(up)}`);
});

test("the resampler suppresses the images of the source band", () => {
  const fromRate = 24000;
  const toRate = 48000;
  const tone = new Float32Array(2400);
  for (let i = 0; i < tone.length; i++) tone[i] = 0.5 * Math.sin((2 * Math.PI * 10000 * i) / fromRate);

  const up = irttsResampleTo(tone, fromRate, toRate);
  const magnitude = (samples, frequency) => {
    let re = 0;
    let im = 0;
    for (let i = 0; i < samples.length; i++) {
      const phase = (2 * Math.PI * frequency * i) / toRate;
      re += samples[i] * Math.cos(phase);
      im -= samples[i] * Math.sin(phase);
    }
    return Math.hypot(re, im) / samples.length;
  };
  const fundamental = magnitude(up, 10000);
  const image = magnitude(up, 14000);
  assert.ok(fundamental > 0.2, `fundamental ${fundamental}`);
  assert.ok(image / fundamental < 0.02, `image ratio ${image / fundamental}`);
});

test("encoding options change the bitrate and the frame size", async () => {
  const samples = signal(2);
  const low = await irttsEncodeOpus(samples, { bitrateKbps: 24, frameMs: 20 });
  const high = await irttsEncodeOpus(samples, { bitrateKbps: 128, frameMs: 20 });
  assert.equal(low.codec, "opus");
  assert.ok(high.data.length > low.data.length * 1.5, `${low.data.length} vs ${high.data.length}`);

  const long = await irttsEncodeOpus(samples, { frameMs: 40 });
  assert.equal(long.sizes.length, Math.ceil((samples.length + long.preSkip) / 1920));
});

test("PCM segments round trip without loss", () => {
  const samples = signal(0.5);
  const encoded = irttsEncodePcm(samples);
  assert.equal(encoded.codec, "pcm");
  assert.equal(encoded.preSkip, 0);
  assert.equal(encoded.data.length, samples.length * 2);
  assert.equal(encoded.sizes.reduce((n, size) => n + size, 0), encoded.data.length);

  const decoded = irttsDecodePcm(encoded);
  assert.deepEqual(Array.from(decoded), Array.from(irttsFloatToInt16(samples)));
  assert.deepEqual(Array.from(irttsDecodeSegment(encoded)), Array.from(decoded));
});

test("the segment codec follows the encoding setting", async () => {
  const samples = signal(0.2);
  const pcm = await irttsEncodeSegment(samples, { codec: "pcm" });
  assert.equal(pcm.codec, "pcm");
  const opus = await irttsEncodeSegment(samples, { codec: "opus", bitrateKbps: 64 });
  assert.equal(opus.codec, "opus");
});
