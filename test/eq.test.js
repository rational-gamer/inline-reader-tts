const { test } = require("node:test");
const assert = require("node:assert/strict");
const { irttsApplyEq, irttsEqBands, irttsEqChain, irttsEqResponse, irttsGraphicEnvelope, irttsGraphicFrequencies } = require("../equalizer/eq.js");

const RATE = 48000;

function tone(frequency, seconds = 1) {
  const samples = new Float32Array(Math.round(seconds * RATE));
  for (let i = 0; i < samples.length; i++) {
    samples[i] = 0.5 * Math.sin((2 * Math.PI * frequency * i) / RATE);
  }
  return samples;
}

// Skip the filter transient so the measurement is the steady-state response.
function rms(samples) {
  const from = Math.floor(samples.length / 2);
  let sum = 0;
  for (let i = from; i < samples.length; i++) sum += samples[i] * samples[i];
  return Math.sqrt(sum / (samples.length - from));
}

const db = (value, reference) => 20 * Math.log10(value / reference);

function eq(overrides = {}) {
  return {
    enabled: true,
    deEssDb: 0,
    deEssHz: 5500,
    presenceDb: 0,
    presenceHz: 3000,
    warmthDb: 0,
    warmthHz: 200,
    lowpassHz: 0,
    graphic: [0, 0, 0, 0, 0, 0, 0],
    ...overrides,
  };
}

test("the de-esser cuts the sibilant band and leaves the voice band alone", () => {
  const settings = eq({ deEssDb: -12 });
  const low = irttsApplyEq(tone(1000), RATE, settings);
  const high = irttsApplyEq(tone(8000), RATE, settings);

  assert.ok(Math.abs(db(rms(low), rms(tone(1000)))) < 1, `1 kHz ${db(rms(low), rms(tone(1000)))} dB`);
  assert.ok(db(rms(high), rms(tone(8000))) < -9, `8 kHz ${db(rms(high), rms(tone(8000)))} dB`);
});

test("the presence bell boosts its center frequency", () => {
  const settings = eq({ presenceDb: 6, presenceHz: 3000 });
  const center = irttsApplyEq(tone(3000), RATE, settings);
  const low = irttsApplyEq(tone(1000), RATE, settings);

  assert.ok(db(rms(center), rms(tone(3000))) > 4.5, `3 kHz ${db(rms(center), rms(tone(3000)))} dB`);
  assert.ok(Math.abs(db(rms(low), rms(tone(1000)))) < 1, `1 kHz ${db(rms(low), rms(tone(1000)))} dB`);
});

test("the low-pass removes the top octave", () => {
  const settings = eq({ lowpassHz: 10000 });
  const cut = irttsApplyEq(tone(18000), RATE, settings);
  const kept = irttsApplyEq(tone(5000), RATE, settings);

  assert.ok(db(rms(cut), rms(tone(18000))) < -8, `18 kHz ${db(rms(cut), rms(tone(18000)))} dB`);
  assert.ok(Math.abs(db(rms(kept), rms(tone(5000)))) < 1, `5 kHz ${db(rms(kept), rms(tone(5000)))} dB`);
});

test("the low-pass reads its Q in dB, as BiquadFilterNode does", () => {
  // Measured in Chromium on the real playback chain, with every other band flat so
  // this isolates the low-pass: a 12 kHz low-pass at Q 0.707 gives these gains. A
  // linear Q would give -0.46/-3.01/-10.00/-22.90 instead, up to 3.7 dB darker than
  // what the browser plays — which is what the drawn curve and the export showed.
  const settings = eq({
    lowpassHz: 12000,
    deEssDb: 0,
    presenceDb: 0,
    warmthDb: 0,
    graphic: irttsGraphicFrequencies().map(() => 0),
  });
  const expected = { 8000: 1.38, 12000: 0.71, 16000: -8.16, 20000: -22.53 };
  for (const [hz, want] of Object.entries(expected)) {
    const out = irttsApplyEq(tone(Number(hz)), RATE, settings);
    const got = db(rms(out), rms(tone(Number(hz))));
    assert.ok(Math.abs(got - want) < 0.35, `${hz} Hz: ${got.toFixed(2)} dB, expected ${want} dB`);
  }
});

test("a disabled equalizer returns the input untouched", () => {
  const samples = tone(1000);
  assert.equal(irttsApplyEq(samples, RATE, eq({ enabled: false, deEssDb: -12 })), samples);
});

test("the bands follow the configured frequencies", () => {
  const bands = irttsEqBands(eq({ deEssHz: 7000, presenceHz: 2500, warmthHz: 150 }));
  assert.deepEqual(bands.map((band) => band.frequency), [150, 2500, 7000]);
});

test("the graphic bands cut their own frequency", () => {
  const settings = eq({ graphic: [0, 0, 0, 0, 0, 0, -9] });
  const cut = irttsApplyEq(tone(8000), RATE, settings);
  const kept = irttsApplyEq(tone(1000), RATE, settings);

  assert.ok(db(rms(cut), rms(tone(8000))) < -7, `8 kHz ${db(rms(cut), rms(tone(8000)))} dB`);
  assert.ok(Math.abs(db(rms(kept), rms(tone(1000)))) < 1, `1 kHz ${db(rms(kept), rms(tone(1000)))} dB`);
});

test("the response passes through the control points", () => {
  const settings = eq({ graphic: [2, 1, 0, -1, -3, -6, -9] });
  const response = irttsEqResponse(settings, RATE, [125, 250, 500, 1000, 2000, 4000, 8000]);
  response.forEach((value, i) => {
    assert.ok(Math.abs(value - settings.graphic[i]) < 0.6, `band ${i}: ${value}`);
  });
});

test("the envelope keeps falling past the last control point", () => {
  const settings = eq({ graphic: [0, 0, 0, 0, 0, -2, -5] });
  const [at8k, at12k, at16k] = irttsEqResponse(settings, RATE, [8000, 12000, 16000]);

  assert.ok(at8k < -4.5, `8 kHz ${at8k}`);
  assert.ok(at12k < at8k - 1, `12 kHz ${at12k} vs 8 kHz ${at8k}`);
  assert.ok(at16k < at12k - 1, `16 kHz ${at16k} vs 12 kHz ${at12k}`);
});

test("the envelope keeps rising past the last control point when boosted", () => {
  const settings = eq({ graphic: [0, 0, 0, 0, 0, 2, 5] });
  const [at8k, at16k] = irttsEqResponse(settings, RATE, [8000, 16000]);

  assert.ok(at8k > 4.5, `8 kHz ${at8k}`);
  assert.ok(at16k > at8k + 1, `16 kHz ${at16k} vs 8 kHz ${at8k}`);
});

test("the response curve matches the measured gain", () => {
  const settings = eq({ graphic: [0, 0, 0, 0, 0, 0, -9] });
  const [predicted] = irttsEqResponse(settings, RATE, [8000]);
  const measured = db(rms(irttsApplyEq(tone(8000), RATE, settings)), rms(tone(8000)));

  assert.ok(Math.abs(predicted - measured) < 1, `predicted ${predicted} measured ${measured}`);
});

test("the chain adds the low-pass only when it is on", () => {
  const withoutLowpass = irttsEqChain(eq());
  const withLowpass = irttsEqChain(eq({ lowpassHz: 12000 }));
  assert.equal(withLowpass.length, withoutLowpass.length + 1);
  assert.equal(withLowpass.at(-1).type, "lowpass");
  assert.ok(withoutLowpass.every((band) => band.type !== "lowpass"));
});

test("the envelope is monotone between handles and keeps the last slope", () => {
  const settings = eq({ graphic: [0, 0, 0, 0, 0, -2, -5] });
  const envelope = irttsGraphicEnvelope(settings);
  const probe = [125, 250, 500, 1000, 2000, 4000, 8000];
  probe.forEach((frequency, i) => {
    assert.ok(Math.abs(envelope(frequency) - settings.graphic[i]) < 0.01, `${frequency} Hz: ${envelope(frequency)}`);
  });
  assert.ok(Math.abs(envelope(16000) - -8) < 0.1, `16 kHz ${envelope(16000)}`);
});

test("the fitted response is monotone above 4 kHz", () => {
  const settings = eq({ graphic: [0, 0, 0, 0, 0, -2, -5] });
  let previous = Infinity;
  let worst = 0;
  for (let i = 0; i <= 120; i++) {
    const frequency = 4000 * Math.pow(5, i / 120);
    const [value] = irttsEqResponse(settings, RATE, [frequency]);
    worst = Math.max(worst, value - previous);
    previous = value;
  }
  assert.ok(worst < 0.2, `largest rise above 4 kHz: ${worst}`);
});

test("the fitted response tracks the envelope", () => {
  const settings = eq({ graphic: [0, 0, 0, 0, -1, -4, -9] });
  const envelope = irttsGraphicEnvelope(settings);
  let worst = 0;
  for (let i = 0; i <= 120; i++) {
    const frequency = 63 * Math.pow(320, i / 120);
    const [value] = irttsEqResponse(settings, RATE, [frequency]);
    worst = Math.max(worst, Math.abs(value - envelope(frequency)));
  }
  assert.ok(worst < 0.6, `largest deviation: ${worst}`);
});

test("a disabled equalizer has a flat response", () => {
  const response = irttsEqResponse(eq({ enabled: false, deEssDb: -12 }), RATE, [100, 1000, 8000]);
  assert.deepEqual(response, [0, 0, 0]);
});
