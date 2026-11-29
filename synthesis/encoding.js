// Segment encode/decode of mono 48 kHz PCM.
// Opus goes through the vendored libopus WASM build; "pcm" stores uncompressed
// 16-bit little-endian samples so playback has no compression artifacts at all.
const IRTTS_CODEC = Object.freeze({ sampleRate: 48000, frameSize: 960, bitrate: 64000 });

const IRTTS_ENCODING_FALLBACK = Object.freeze({
  codec: "opus",
  bitrateKbps: 64,
  frameMs: 20,
  application: "audio",
  complexity: 10,
  vbr: true,
  bandwidth: "fullband",
});

const IRTTS_BANDWIDTH_NAMES = Object.freeze({
  narrowband: "Narrowband",
  mediumband: "Mediumband",
  wideband: "Wideband",
  superwideband: "Superwideband",
  fullband: "Fullband",
});

let irttsOpusLoader = () => import(browser.runtime.getURL("lib/opus/index.js"));
let irttsOpusModule = null;

function irttsSetOpusLoader(fn) {
  irttsOpusLoader = fn;
  irttsOpusModule = null;
}

function irttsLoadOpus() {
  if (!irttsOpusModule) irttsOpusModule = Promise.resolve(irttsOpusLoader());
  return irttsOpusModule;
}

function irttsFloatToInt16(float32) {
  const out = new Int16Array(float32.length);
  for (let i = 0; i < float32.length; i++) {
    const value = Math.max(-1, Math.min(1, float32[i]));
    out[i] = Math.round(value * 32767);
  }
  return out;
}

function irttsToBytes(value) {
  return value instanceof Uint8Array ? value : new Uint8Array(value);
}

function irttsToSizes(value) {
  if (value instanceof Uint16Array) return value;
  if (Array.isArray(value)) return Uint16Array.from(value);
  return new Uint16Array(value);
}

function irttsResolveEncoding(encoding) {
  return { ...IRTTS_ENCODING_FALLBACK, ...(encoding || {}) };
}

function irttsFrameSizeFor(frameMs) {
  return Math.round((IRTTS_CODEC.sampleRate * frameMs) / 1000);
}

async function irttsEncodeOpus(samples, encoding) {
  const { createEncoder, Application, Signal, Bandwidth } = await irttsLoadOpus();
  const options = irttsResolveEncoding(encoding);
  const frameSize = irttsFrameSizeFor(options.frameMs);
  const sampleCount = samples.length;
  const encoder = await createEncoder({
    sampleRate: IRTTS_CODEC.sampleRate,
    channels: 1,
    application: options.application === "voip" ? Application.Voip : Application.Audio,
    signal: Signal.Voice,
    bitrate: Math.round(options.bitrateKbps * 1000),
    vbr: options.vbr !== false,
    complexity: options.complexity,
    maxBandwidth: Bandwidth[IRTTS_BANDWIDTH_NAMES[options.bandwidth] || "Fullband"],
    frameSize,
  });
  try {
    const preSkip = encoder.getLookahead();
    const packetCount = Math.ceil((sampleCount + preSkip) / frameSize);
    const frame = new Float32Array(frameSize);
    const packets = [];
    for (let i = 0; i < packetCount; i++) {
      frame.fill(0);
      const start = i * frameSize;
      if (start < sampleCount) frame.set(samples.subarray(start, Math.min(start + frameSize, sampleCount)));
      packets.push(encoder.encodeFloat(frame).slice());
    }
    const data = new Uint8Array(packets.reduce((n, p) => n + p.length, 0));
    const sizes = new Uint16Array(packets.length);
    let offset = 0;
    packets.forEach((packet, i) => {
      data.set(packet, offset);
      sizes[i] = packet.length;
      offset += packet.length;
    });
    return { data, sizes, preSkip, sampleCount, codec: "opus", frameSize };
  } finally {
    encoder.free();
  }
}

function irttsEncodePcm(samples) {
  const pcm = irttsFloatToInt16(samples);
  const data = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  const frameSize = IRTTS_CODEC.frameSize;
  const packetCount = Math.ceil(samples.length / frameSize);
  const sizes = new Uint16Array(packetCount);
  for (let i = 0; i < packetCount; i++) {
    sizes[i] = Math.min(frameSize, samples.length - i * frameSize) * 2;
  }
  return { data, sizes, preSkip: 0, sampleCount: samples.length, codec: "pcm", frameSize };
}

function irttsEncodeSegment(samples, encoding) {
  const options = irttsResolveEncoding(encoding);
  return options.codec === "pcm" ? irttsEncodePcm(samples) : irttsEncodeOpus(samples, options);
}

async function irttsDecodeOpus({ data, sizes, preSkip, sampleCount }) {
  const { createDecoder } = await irttsLoadOpus();
  const bytes = irttsToBytes(data);
  const lengths = irttsToSizes(sizes);
  const decoder = await createDecoder({ sampleRate: IRTTS_CODEC.sampleRate, channels: 1 });
  try {
    const out = new Int16Array(sampleCount);
    let position = 0;
    let produced = 0;
    for (let i = 0; i < lengths.length; i++) {
      const pcm = decoder.decode(bytes.subarray(position, position + lengths[i]));
      position += lengths[i];
      for (let j = 0; j < pcm.length; j++) {
        const index = produced + j - preSkip;
        if (index >= 0 && index < sampleCount) out[index] = pcm[j];
      }
      produced += pcm.length;
    }
    return out;
  } finally {
    decoder.free();
  }
}

function irttsDecodePcm({ data, sampleCount }) {
  const bytes = irttsToBytes(data);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = new Int16Array(sampleCount);
  for (let i = 0; i < sampleCount; i++) out[i] = view.getInt16(i * 2, true);
  return out;
}

function irttsDecodeSegment(record) {
  return record.codec === "pcm" ? irttsDecodePcm(record) : irttsDecodeOpus(record);
}

// Windowed-sinc resampling. Engines render at 24000 or 44100 Hz and Opus wants
// 48000: linear interpolation leaves images of the source band almost unattenuated
// (a 10 kHz tone comes back at 14 kHz only ~2.5 dB down), which is heard as harsh
// sibilance. A 32-tap Hann-windowed sinc low-passes before it decimates/interpolates.
const IRTTS_RESAMPLE_TAPS = 16;

function irttsResampleTo(samples, fromRate, toRate) {
  if (fromRate === toRate) return new Float32Array(samples);
  const ratio = toRate / fromRate;
  const outLength = Math.round(samples.length * ratio);
  const out = new Float32Array(outLength);
  // Keep 6 % below the lower Nyquist frequency so the transition band fits in the kernel.
  const cutoff = 0.5 * Math.min(1, ratio) * 0.94;
  const half = IRTTS_RESAMPLE_TAPS;
  for (let i = 0; i < outLength; i++) {
    const center = i / ratio;
    const base = Math.floor(center);
    let sum = 0;
    let weight = 0;
    for (let k = base - half + 1; k <= base + half; k++) {
      if (k < 0 || k >= samples.length) continue;
      const x = center - k;
      const angle = 2 * Math.PI * cutoff * x;
      const sinc = x === 0 ? 1 : Math.sin(angle) / angle;
      const window = 0.5 + 0.5 * Math.cos((Math.PI * x) / half);
      const w = sinc * window;
      sum += samples[k] * w;
      weight += w;
    }
    out[i] = weight ? sum / weight : 0;
  }
  return out;
}

if (typeof module !== "undefined") {
  module.exports = {
    IRTTS_CODEC,
    IRTTS_ENCODING_FALLBACK,
    irttsSetOpusLoader,
    irttsEncodeOpus,
    irttsEncodePcm,
    irttsEncodeSegment,
    irttsDecodeOpus,
    irttsDecodePcm,
    irttsDecodeSegment,
    irttsFloatToInt16,
    irttsFrameSizeFor,
    irttsResampleTo,
  };
}
