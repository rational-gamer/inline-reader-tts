// Audio output used by the in-page player and the options page:
// AudioBufferSourceNode → EQ bands → low-pass → GainNode (volume × boost) → limiter → destination.
class IrttsAudioOutput {
  constructor() {
    this.ctx = null;
    this.gain = null;
    this.limiter = null;
    this.eqNodes = [];
    this.graphicNodes = [];
    this.lowpass = null;
    this.input = null;
    this.eq = null;
    this.source = null;
    this.finish = null;
    this.level = 1;
    this.boosting = false;
    this.offset = 0;
    this.startedAt = 0;
    this.paused = false;
  }

  // The first call must happen inside a user gesture (autoplay policy).
  unlock() {
    if (!this.ctx) {
      this.ctx = new AudioContext();
      this.gain = this.ctx.createGain();
      this.limiter = this.ctx.createDynamicsCompressor();
      this.limiter.knee.value = 0;
      this.limiter.attack.value = 0.003;
      this.limiter.release.value = 0.15;
      this.eqNodes = IRTTS_EQ_BANDS.map((band) => {
        const node = this.ctx.createBiquadFilter();
        node.type = band.type;
        node.frequency.value = band.frequency;
        node.Q.value = band.q;
        node.gain.value = 0;
        return node;
      });
      // The graphic equalizer plays the fitted bands of irttsGraphicBands() — one
      // peaking band below the control points, two above and a high shelf — so
      // playback matches the curve drawn on the options page and the MP4 export.
      this.graphicNodes = irttsGraphicBands({}).map((band) => {
        const node = this.ctx.createBiquadFilter();
        node.type = band.type;
        node.frequency.value = band.frequency;
        node.Q.value = band.q;
        node.gain.value = 0;
        return node;
      });
      this.lowpass = this.ctx.createBiquadFilter();
      this.lowpass.type = "lowpass";
      this.lowpass.frequency.value = this.nyquist();
      this.lowpass.Q.value = 0.707;
      this.input = this.eqNodes[0];
      let tail = this.input;
      for (const node of [...this.eqNodes.slice(1), ...this.graphicNodes]) tail = tail.connect(node);
      tail.connect(this.lowpass).connect(this.gain).connect(this.limiter).connect(this.ctx.destination);
      // Firefox for Android suspends the context when the screen locks: re-apply on resume.
      this.ctx.onstatechange = () => this.applyEq();
      this.applyLevel();
      this.applyEq();
    }
    if (this.ctx.state === "suspended") this.ctx.resume();
  }

  /** Highest frequency the context can carry; a low-rate Android output would clamp 22050 Hz. */
  nyquist() {
    return Math.min(22050, this.ctx.sampleRate / 2);
  }

  /** Resolves true once the context is allowed to produce sound (autoplay policy). */
  async ready(timeoutMs = 300) {
    if (!this.ctx) return false;
    if (this.ctx.state === "running") return true;
    await Promise.race([
      this.ctx.resume().catch(() => {}),
      new Promise((resolve) => setTimeout(resolve, timeoutMs)),
    ]);
    return this.ctx.state === "running";
  }

  setLevel(volume, gainDb) {
    this.level = volume * Math.pow(10, gainDb / 20);
    this.boosting = gainDb > 0;
    this.applyLevel();
  }

  applyLevel() {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    this.gain.gain.setTargetAtTime(this.level, now, 0.02);
    // Ratio 1 = transparent; the limiter only engages when boosting above 0 dB.
    this.limiter.threshold.setValueAtTime(this.boosting ? -6 : 0, now);
    this.limiter.ratio.setValueAtTime(this.boosting ? 20 : 1, now);
  }

  setEq(eq) {
    this.eq = eq || null;
    this.applyEq();
  }

  applyEq() {
    if (!this.ctx || !this.eqNodes.length) return;
    const now = this.ctx.currentTime;
    const eq = this.eq || { enabled: false };
    const ramp = (param, value) => {
      param.cancelScheduledValues(now);
      param.setValueAtTime(param.value, now);
      param.linearRampToValueAtTime(value, now + 0.03);
    };
    const off = eq.enabled === false;
    IRTTS_EQ_BANDS.forEach((band, i) => {
      const node = this.eqNodes[i];
      ramp(node.frequency, Number(eq[band.frequencyKey]) || band.frequency);
      ramp(node.gain, off ? 0 : Number(eq[band.key]) || 0);
    });
    // The fitted bands are recomputed for this context's rate, so a 44.1 kHz
    // Android output still follows the curve drawn at the 48 kHz fit rate.
    const graphicBands = irttsGraphicBands(eq, this.ctx.sampleRate);
    this.graphicNodes.forEach((node, i) => {
      const band = graphicBands[i];
      if (!band) return;
      if (node.type !== band.type) node.type = band.type;
      ramp(node.frequency, band.frequency);
      ramp(node.Q, band.q);
      ramp(node.gain, off ? 0 : band.gainDb);
    });
    // A disabled low-pass is bypassed by the drawn curve and the export, which drop
    // the band entirely. A low-pass parked at Nyquist would still shave ~1 dB off
    // 20 kHz, so switch the node to allpass (flat magnitude) instead.
    const cutoff = !off && eq.lowpassHz > 0 ? Math.min(eq.lowpassHz, this.nyquist()) : this.nyquist();
    const type = !off && eq.lowpassHz > 0 ? "lowpass" : "allpass";
    if (this.lowpass.type !== type) this.lowpass.type = type;
    ramp(this.lowpass.frequency, cutoff);
  }

  /** Plays mono PCM from `offset` seconds. Resolves true when it ends naturally, false when stopped. */
  play({ samples, sampleRate, offset = 0 }) {
    const paused = this.paused; // a user pause survives a new chunk arriving
    this.stopInternal();
    this.paused = paused;
    if (!samples || !samples.length) return Promise.resolve(true);

    const buffer = this.ctx.createBuffer(1, samples.length, sampleRate);
    buffer.copyToChannel(samples, 0);
    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(this.input || this.gain);

    return new Promise((resolve) => {
      this.source = src;
      this.finish = resolve;
      src.onended = () => {
        if (this.source !== src) return;
        this.source = null;
        this.finish = null;
        this.offset = 0;
        this.startedAt = 0;
        resolve(true);
      };
      this.offset = offset;
      this.startedAt = this.ctx.currentTime;
      src.start(0, offset);
    });
  }

  /** Seconds played inside the current buffer. */
  position() {
    if (!this.source || !this.ctx) return this.offset || 0;
    return this.offset + (this.ctx.currentTime - this.startedAt);
  }

  pause() {
    this.paused = true;
    if (this.ctx) this.ctx.suspend();
  }

  resume() {
    this.paused = false;
    if (this.ctx) this.ctx.resume();
  }

  /** User-facing stop: drops the pause and lets the context produce sound again. */
  stop() {
    this.paused = false;
    this.stopInternal();
    if (this.ctx && this.ctx.state === "suspended") this.ctx.resume();
  }

  /** Tears the current source down and resolves its play() promise; never touches the context. */
  stopInternal() {
    const src = this.source;
    const finish = this.finish;
    this.source = null;
    this.finish = null;
    this.offset = 0;
    this.startedAt = 0;
    if (src) {
      src.onended = null;
      try { src.stop(); } catch (e) { /* not started */ }
      src.disconnect();
    }
    if (finish) finish(false);
  }
}
