// Shared equalizer definition and biquad DSP.
// Playback builds the same bands with Web Audio BiquadFilterNodes; the MP4 export
// runs irttsApplyEq() on the decoded samples before re-encoding them.
const IRTTS_EQ_BANDS = Object.freeze([
  { key: "warmthDb", frequencyKey: "warmthHz", type: "lowshelf", frequency: 200, q: 0.707 },
  { key: "presenceDb", frequencyKey: "presenceHz", type: "peaking", frequency: 3000, q: 1 },
  { key: "deEssDb", frequencyKey: "deEssHz", type: "highshelf", frequency: 5500, q: 0.707 },
]);

function irttsEqBands(eq) {
  return IRTTS_EQ_BANDS.map((band) => ({
    ...band,
    frequency: Number(eq[band.frequencyKey]) || band.frequency,
    gainDb: Number(eq[band.key]) || 0,
  }));
}

/** One peaking band per graphic frequency, in ascending order. */
function irttsGraphicFrequencies() {
  return typeof IRTTS_GRAPHIC_FREQUENCIES !== "undefined"
    ? IRTTS_GRAPHIC_FREQUENCIES
    : [125, 250, 500, 1000, 2000, 4000, 8000];
}

function irttsGraphicQ() {
  return typeof IRTTS_GRAPHIC_Q !== "undefined" ? IRTTS_GRAPHIC_Q : 0.5;
}

function irttsGraphicTargets(eq) {
  const gains = Array.isArray(eq && eq.graphic) ? eq.graphic : [];
  return irttsGraphicFrequencies().map((_, i) => Number(gains[i]) || 0);
}

/**
 * Monotone cubic (Fritsch-Carlson) envelope through the control points, in log2
 * frequency. Monotone so the curve never overshoots between two handles, and
 * linear beyond the outer points with the slope of the adjacent segment, so the
 * envelope is not clamped at its edges.
 */
function irttsGraphicEnvelope(eq) {
  const frequencies = irttsGraphicFrequencies();
  const y = irttsGraphicTargets(eq);
  const x = frequencies.map((frequency) => Math.log2(frequency));
  const n = frequencies.length - 1;
  const d = [];
  for (let i = 0; i < n; i++) d.push((y[i + 1] - y[i]) / (x[i + 1] - x[i]));
  const m = [d[0]];
  for (let i = 1; i < n; i++) {
    if (d[i - 1] * d[i] <= 0) {
      m.push(0);
    } else {
      const w1 = 2 * (x[i + 1] - x[i]) + (x[i] - x[i - 1]);
      const w2 = (x[i + 1] - x[i]) + 2 * (x[i] - x[i - 1]);
      m.push((w1 + w2) / (w1 / d[i - 1] + w2 / d[i]));
    }
  }
  m.push(d[n - 1]);
  return (frequency) => {
    const t = Math.log2(frequency);
    if (t <= x[0]) return y[0] + m[0] * (t - x[0]);
    if (t >= x[n]) return y[n] + m[n] * (t - x[n]);
    let i = 0;
    while (i < n - 1 && t > x[i + 1]) i++;
    const h = x[i + 1] - x[i];
    const s = (t - x[i]) / h;
    const s2 = s * s;
    const s3 = s2 * s;
    return (2 * s3 - 3 * s2 + 1) * y[i]
      + (s3 - 2 * s2 + s) * h * m[i]
      + (-2 * s3 + 3 * s2) * y[i + 1]
      + (s3 - s2) * h * m[i + 1];
  };
}

const IRTTS_GRAPHIC_FIT_RATE = 48000;

/** Solves a small dense system by Gauss-Jordan elimination with partial pivoting. */
function irttsSolve(matrix, vector) {
  const n = vector.length;
  const rows = matrix.map((row, i) => [...row, vector[i]]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let row = col + 1; row < n; row++) {
      if (Math.abs(rows[row][col]) > Math.abs(rows[pivot][col])) pivot = row;
    }
    [rows[col], rows[pivot]] = [rows[pivot], rows[col]];
    const divisor = rows[col][col] || 1e-9;
    for (let j = col; j <= n; j++) rows[col][j] /= divisor;
    for (let row = 0; row < n; row++) {
      if (row === col) continue;
      const factor = rows[row][col];
      if (!factor) continue;
      for (let j = col; j <= n; j++) rows[row][j] -= factor * rows[col][j];
    }
  }
  return rows.map((row) => row[n]);
}

/**
 * Graphic bands fitted to the envelope above. The seven control points, one band
 * below the first and two above the last that continue the slope of the adjacent
 * segment, and a high shelf that holds the extrapolated gain to Nyquist: without
 * them a peaking band falls back to 0 dB past its center, so the treble rose
 * again above the last control point instead of staying cut. The gains are then
 * fitted to the envelope by damped least squares, so the summed response is the
 * smooth curve that is drawn rather than the sum of seven separate bells.
 */
function irttsGraphicBands(eq, sampleRate = IRTTS_GRAPHIC_FIT_RATE) {
  const frequencies = irttsGraphicFrequencies();
  const targets = irttsGraphicTargets(eq);
  const q = irttsGraphicQ();
  const last = frequencies.length - 1;
  const lowSlope = targets[1] - targets[0];
  const highSlope = targets[last] - targets[last - 1];
  const bands = frequencies.map((frequency, i) => ({
    type: "peaking", frequency, q, gainDb: targets[i],
  }));
  bands.unshift({
    type: "peaking", frequency: frequencies[0] / 2, q, gainDb: targets[0] - lowSlope,
  });
  bands.push({
    type: "peaking", frequency: frequencies[last] * 1.5, q, gainDb: targets[last] + highSlope,
  });
  bands.push({
    type: "highshelf", frequency: frequencies[last] * 2, q: 0.707, gainDb: targets[last] + 2 * highSlope,
  });

  const envelope = irttsGraphicEnvelope(eq);
  const grid = [];
  for (let i = 0; i <= 96; i++) grid.push(63 * Math.pow(320, i / 96));
  const target = grid.map(envelope);
  const magnitude = (band, frequency) => irttsBiquadMagnitudeDb(
    irttsBiquadCoefficients(band.type, sampleRate, band.frequency, band.q, band.gainDb),
    sampleRate,
    frequency,
  );
  const response = (frequency) => bands.reduce((total, band) => total + magnitude(band, frequency), 0);
  for (let pass = 0; pass < 4; pass++) {
    const jacobian = grid.map((frequency) => bands.map((band) => {
      const gain = band.gainDb;
      band.gainDb = gain + 1;
      const up = magnitude(band, frequency);
      band.gainDb = gain - 1;
      const down = magnitude(band, frequency);
      band.gainDb = gain;
      return (up - down) / 2;
    }));
    const residual = grid.map((frequency, i) => target[i] - response(frequency));
    const normal = bands.map((_, i) => bands.map((__, j) => {
      let sum = 0;
      for (let k = 0; k < grid.length; k++) sum += jacobian[k][i] * jacobian[k][j];
      return sum + (i === j ? 0.05 : 0);
    }));
    const projected = bands.map((_, i) => {
      let sum = 0;
      for (let k = 0; k < grid.length; k++) sum += jacobian[k][i] * residual[k];
      return sum;
    });
    const delta = irttsSolve(normal, projected);
    bands.forEach((band, i) => {
      band.gainDb = Math.max(-24, Math.min(24, band.gainDb + delta[i]));
    });
  }
  return bands;
}

/** Every band of the chain, in processing order, including the low-pass. */
function irttsEqChain(eq) {
  const chain = [...irttsEqBands(eq), ...irttsGraphicBands(eq)];
  if (eq.lowpassHz > 0) {
    chain.push({ type: "lowpass", frequency: eq.lowpassHz, q: 0.707, gainDb: 0 });
  }
  return chain;
}

/** Magnitude of one biquad at `frequency`, in dB. */
function irttsBiquadMagnitudeDb({ b0, b1, b2, a1, a2 }, sampleRate, frequency) {
  const w = (2 * Math.PI * frequency) / sampleRate;
  const cos1 = Math.cos(w);
  const sin1 = Math.sin(w);
  const cos2 = Math.cos(2 * w);
  const sin2 = Math.sin(2 * w);
  const numRe = b0 + b1 * cos1 + b2 * cos2;
  const numIm = -(b1 * sin1 + b2 * sin2);
  const denRe = 1 + a1 * cos1 + a2 * cos2;
  const denIm = -(a1 * sin1 + a2 * sin2);
  const num = Math.hypot(numRe, numIm);
  const den = Math.hypot(denRe, denIm);
  return 20 * Math.log10(Math.max(num, 1e-9) / Math.max(den, 1e-9));
}

/** Combined response of the whole chain, in dB, at each requested frequency. */
function irttsEqResponse(eq, sampleRate, frequencies) {
  if (!eq || eq.enabled === false) return frequencies.map(() => 0);
  const coefficients = irttsEqChain(eq).map((band) => (
    irttsBiquadCoefficients(band.type, sampleRate, band.frequency, band.q, band.gainDb)
  ));
  return frequencies.map((frequency) => coefficients.reduce(
    (total, coeffs) => total + irttsBiquadMagnitudeDb(coeffs, sampleRate, frequency),
    0,
  ));
}

// RBJ audio EQ cookbook coefficients, normalized by a0.
function irttsBiquadCoefficients(type, sampleRate, frequency, q, gainDb) {
  const w0 = (2 * Math.PI * Math.min(frequency, sampleRate * 0.49)) / sampleRate;
  const cos = Math.cos(w0);
  const sin = Math.sin(w0);
  const A = Math.pow(10, gainDb / 40);
  const sqrtA = Math.sqrt(A);
  let b0;
  let b1;
  let b2;
  let a0;
  let a1;
  let a2;
  switch (type) {
    case "lowshelf": {
      const alpha = (sin / 2) * Math.SQRT2;
      b0 = A * ((A + 1) - (A - 1) * cos + 2 * sqrtA * alpha);
      b1 = 2 * A * ((A - 1) - (A + 1) * cos);
      b2 = A * ((A + 1) - (A - 1) * cos - 2 * sqrtA * alpha);
      a0 = (A + 1) + (A - 1) * cos + 2 * sqrtA * alpha;
      a1 = -2 * ((A - 1) + (A + 1) * cos);
      a2 = (A + 1) + (A - 1) * cos - 2 * sqrtA * alpha;
      break;
    }
    case "highshelf": {
      const alpha = (sin / 2) * Math.SQRT2;
      b0 = A * ((A + 1) + (A - 1) * cos + 2 * sqrtA * alpha);
      b1 = -2 * A * ((A - 1) + (A + 1) * cos);
      b2 = A * ((A + 1) + (A - 1) * cos - 2 * sqrtA * alpha);
      a0 = (A + 1) - (A - 1) * cos + 2 * sqrtA * alpha;
      a1 = 2 * ((A - 1) - (A + 1) * cos);
      a2 = (A + 1) - (A - 1) * cos - 2 * sqrtA * alpha;
      break;
    }
    case "peaking": {
      const alpha = sin / (2 * q);
      b0 = 1 + alpha * A;
      b1 = -2 * cos;
      b2 = 1 - alpha * A;
      a0 = 1 + alpha / A;
      a1 = -2 * cos;
      a2 = 1 - alpha / A;
      break;
    }
    case "lowpass": {
      // Web Audio reads the Q of a low-pass in dB, not as a linear factor
      // (BiquadFilterNode: "Q ... is in dB" for lowpass/highpass). Using the
      // linear value here made the drawn curve and the export up to 3.7 dB
      // darker than what the browser actually plays.
      const alpha = sin / (2 * Math.pow(10, q / 20));
      b0 = (1 - cos) / 2;
      b1 = 1 - cos;
      b2 = (1 - cos) / 2;
      a0 = 1 + alpha;
      a1 = -2 * cos;
      a2 = 1 - alpha;
      break;
    }
    default:
      throw new Error(`unknown biquad type: ${type}`);
  }
  return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
}

function irttsApplyBiquad(samples, { b0, b1, b2, a1, a2 }) {
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  for (let i = 0; i < samples.length; i++) {
    const x = samples[i];
    const y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1;
    x1 = x;
    y2 = y1;
    y1 = y;
    samples[i] = y;
  }
}

/** Applies the configured bands to a copy of the samples. Returns the input when disabled. */
function irttsApplyEq(samples, sampleRate, eq) {
  if (!eq || eq.enabled === false) return samples;
  const out = new Float32Array(samples);
  for (const band of irttsEqChain(eq)) {
    if (!band.gainDb && band.type !== "lowpass") continue;
    irttsApplyBiquad(out, irttsBiquadCoefficients(band.type, sampleRate, band.frequency, band.q, band.gainDb));
  }
  return out;
}

if (typeof module !== "undefined") {
  module.exports = {
    IRTTS_EQ_BANDS,
    irttsEqBands,
    irttsGraphicFrequencies,
    irttsGraphicQ,
    irttsGraphicBands,
    irttsGraphicEnvelope,
    irttsEqChain,
    irttsBiquadCoefficients,
    irttsBiquadMagnitudeDb,
    irttsEqResponse,
    irttsApplyBiquad,
    irttsApplyEq,
  };
}
