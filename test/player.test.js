// playback/player.js is a plain script sharing globals with settings.js and
// equalizer/eq.js: the three run in one context with a stubbed AudioContext.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

class FakeParam {
  constructor(value = 0) {
    this.value = value;
    this.target = value;
  }
  setTargetAtTime(v) {
    this.target = v;
    this.value = v;
  }
  setValueAtTime(v) {
    this.value = v;
  }
  cancelScheduledValues() {}
  linearRampToValueAtTime(v) {
    this.target = v;
  }
}

class FakeNode {
  constructor() {
    for (const key of ["gain", "frequency", "Q", "knee", "attack", "release", "threshold", "ratio"]) {
      this[key] = new FakeParam();
    }
    this.type = "";
    this.started = false;
  }
  connect(node) {
    return node;
  }
  disconnect() {}
  start() {
    this.started = true;
  }
  stop() {}
}

class FakeAudioContext {
  constructor() {
    this.sampleRate = 48000;
    this.currentTime = 100;
    this.state = "running";
    this.destination = new FakeNode();
  }
  createGain() {
    return new FakeNode();
  }
  createDynamicsCompressor() {
    return new FakeNode();
  }
  createBiquadFilter() {
    return new FakeNode();
  }
  createBuffer() {
    return { copyToChannel() {} };
  }
  createBufferSource() {
    return new FakeNode();
  }
  suspend() {
    this.state = "suspended";
    return Promise.resolve();
  }
  resume() {
    this.state = "running";
    return Promise.resolve();
  }
}

function load() {
  const context = vm.createContext({ AudioContext: FakeAudioContext, console });
  for (const file of ["settings.js", "equalizer/eq.js", "playback/player.js"]) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, "..", file), "utf8"), context, { filename: file });
  }
  return context;
}

test("a user pause survives the next chunk arriving", () => {
  const context = load();
  // play() is not awaited: the stub's onended never fires, and the pause logic
  // under test runs synchronously inside play().
  vm.runInContext(`
    const out = new IrttsAudioOutput();
    out.unlock();
    out.pause();
    globalThis.afterPause = out.ctx.state;
    out.play({ samples: new Float32Array(4800), sampleRate: 48000 });
    globalThis.afterChunk = out.ctx.state;
    globalThis.positionWhilePaused = out.position();
    out.resume();
    globalThis.afterResume = out.ctx.state;
  `, context);
  assert.equal(context.afterPause, "suspended");
  assert.equal(context.afterChunk, "suspended", "the arriving chunk must not resume the context");
  assert.equal(context.positionWhilePaused, 0, "the clock stays at the chunk start while paused");
  assert.equal(context.afterResume, "running");
});

test("an explicit stop clears the pause and unfreezes the context", () => {
  const context = load();
  vm.runInContext(`
    const out = new IrttsAudioOutput();
    out.unlock();
    out.pause();
    out.stop();
    globalThis.afterStop = [out.ctx.state, out.paused];
  `, context);
  assert.equal(context.afterStop[0], "running");
  assert.equal(context.afterStop[1], false);
});

test("playback graphic nodes follow the fitted bands, not seven bare peaks", () => {
  const context = load();
  vm.runInContext(`
    globalThis.out = new IrttsAudioOutput();
    out.unlock();
    out.setEq(IRTTS_DEFAULT_SETTINGS.eq);
  `, context);
  const out = context.out;
  // `const` globals of the vm live in its lexical scope, not on the context object.
  const eq = vm.runInContext("IRTTS_DEFAULT_SETTINGS.eq", context);
  const bands = context.irttsGraphicBands(eq, 48000);
  assert.equal(out.graphicNodes.length, bands.length);
  bands.forEach((band, i) => {
    const node = out.graphicNodes[i];
    assert.equal(node.type, band.type, `band ${i} type`);
    assert.equal(node.frequency.target, band.frequency, `band ${i} frequency`);
    assert.equal(node.Q.target, band.q, `band ${i} Q`);
    assert.equal(node.gain.target, band.gainDb, `band ${i} gain`);
  });
});

test("an equalizer off switch zeroes every band but keeps the shape", () => {
  const context = load();
  vm.runInContext(`
    globalThis.out = new IrttsAudioOutput();
    out.unlock();
    out.setEq({ ...IRTTS_DEFAULT_SETTINGS.eq, enabled: false });
  `, context);
  const out = context.out;
  const eq = vm.runInContext("IRTTS_DEFAULT_SETTINGS.eq", context);
  const bands = context.irttsGraphicBands(eq, 48000);
  bands.forEach((band, i) => {
    assert.equal(out.graphicNodes[i].gain.target, 0, `band ${i} gain`);
    assert.equal(out.graphicNodes[i].type, band.type, `band ${i} type`);
  });
});

test("the low-pass is bypassed when off and engaged when on", () => {
  const context = load();
  vm.runInContext(`
    globalThis.out = new IrttsAudioOutput();
    out.unlock();
    globalThis.offType = out.lowpass.type;
    out.setEq({ ...IRTTS_DEFAULT_SETTINGS.eq, lowpassHz: 0 });
    globalThis.offAgain = out.lowpass.type;
    out.setEq({ ...IRTTS_DEFAULT_SETTINGS.eq, lowpassHz: 12000 });
    globalThis.onType = out.lowpass.type;
    globalThis.onHz = out.lowpass.frequency.target;
  `, context);
  // A low-pass parked at Nyquist would still shave ~1 dB off 20 kHz while the drawn
  // curve and the export drop the band entirely; allpass is flat.
  assert.equal(context.offType, "allpass");
  assert.equal(context.offAgain, "allpass");
  assert.equal(context.onType, "lowpass");
  assert.equal(context.onHz, 12000);
});
