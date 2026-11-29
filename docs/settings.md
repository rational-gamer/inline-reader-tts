# Settings reference

Every control of the extension options page, what it changes, and how to tune it. The
options page links each `?` bubble to the matching anchor below.

Settings are stored in `browser.storage.local` under `irttsSettings` and apply to every
site. Changes reach open pages immediately; a change to the engine, the voice, the voice
options or the encoding invalidates the buffered segments and the audio cache, because
they are part of the cache key.

## Engine and voice

### <a id="engine"></a>Engine

The synthesis engine.

| Engine | Runs | Network | Notes |
|---|---|---|---|
| Google Translate | Online | Yes, the text is sent to Google | Fast, no download, rate applied by time-stretching |
| Piper | Local ONNX + espeak-ng WASM | Model download once | 20 to 110 MB per voice |
| Supertonic 3 | Local ONNX | Model download once | About 400 MB, memory-hungry on mobile |

### <a id="voice"></a>Voice

The voice used by the selected engine. Each engine keeps its own choice
(`settings.voices[engine]`), so switching engines does not lose the previous voice.
Voices are listed by the engine and sorted with the browser language first.

## Playback

### <a id="volume"></a>Volume

Output level from 0 to 100 %, applied by a `GainNode` after the equalizer.

### <a id="gain"></a>Amplification

Digital gain in dB, from 0 to +24 dB, multiplied with the volume. Above 0 dB a
`DynamicsCompressorNode` is switched to a hard limiter (ratio 20:1, -6 dB threshold) so
the boost does not clip. +6 to +12 dB is the useful range; beyond that the limiter
starts to pump.

## Equalizer

The equalizer is a fixed chain of Web Audio `BiquadFilterNode`s, in this order:

```
source → low shelf (warmth) → peaking (presence) → high shelf (de-esser) → 10 peaking bands and a high shelf (graphic, fitted to the curve) → low-pass → gain → limiter → output
```

The MP4 export runs the same bands with the same RBJ coefficients on the decoded
samples, so what you hear is what you export.

### <a id="eq-enabled"></a>Enable the equalizer

Master switch. When off, every band gain is set to 0 dB and the low-pass is moved to
the Nyquist frequency of the audio context (22.05 kHz at 44.1 kHz, 24 kHz at 48 kHz),
which makes the chain transparent. The cutoff is clamped to the context rate on purpose:
Firefox for Android can open a context at the device rate, where a fixed 22.05 kHz would
clamp to a much lower frequency and dull the voice. The export follows this switch when
[Apply the equalizer when exporting](#export-eq) is on.

### <a id="eq-deess"></a>De-esser

High-shelf gain above the de-esser frequency, from -18 to 0 dB. This is the main control
against harsh `s`, `sh`, `f` and `z`. The default is -6 dB; -10 dB or more removes
the whistle but also dulls the voice, which is why the presence band exists.

### <a id="eq-deess-frequency"></a>De-esser frequency

Corner of the high shelf, 3 to 10 kHz. Lower it (4 to 5 kHz) to catch the whole sibilant
range; raise it (7 to 8 kHz) to keep more air and only tame the sharpest part.

### <a id="eq-presence"></a>Presence

Peaking gain around the presence frequency, -9 to +9 dB. A small boost (+1 to +3 dB)
restores the intelligibility that the de-esser takes away; a cut softens an aggressive
voice.

### <a id="eq-presence-frequency"></a>Presence frequency

Center of the presence bell, 1 to 6 kHz. 2 to 3 kHz adds clarity, 4 to 6 kHz adds bite.

### <a id="eq-warmth"></a>Warmth

Low-shelf gain around the warmth frequency, -9 to +9 dB. A small boost (+1 to +3 dB)
compensates for a thin or harsh voice.

### <a id="eq-warmth-frequency"></a>Warmth frequency

Corner of the low shelf, 80 to 500 Hz. 150 to 250 Hz adds body; above 300 Hz it muddies
the voice.

### <a id="eq-lowpass"></a>Low-pass filter

Low-pass cutoff, off or 6 to 18 kHz. Off keeps the full band. 10 to 12 kHz removes the
top octave where most sibilance energy lives, at the cost of some air. This is the
bluntest tool: prefer the de-esser first.

### <a id="eq-graphic"></a>Graphic equalizer

Seven peaking bands at 125, 250, 500, 1000, 2000, 4000 and 8000 Hz, Q 0.5 (about two
octaves each), from -12 to +12 dB. Drag a point on the curve to set the gain of its band;
the arrow keys move the focused point by 1 dB. A point can be grabbed anywhere within
28 px of its handle, and a press on the background never moves a band.

The curve is the combined response of the whole chain, de-esser, presence, warmth,
graphic bands and low-pass included, computed from the same biquad coefficients that
process the audio, so it matches what is heard and what the export writes.

The seven handles define a monotone cubic envelope (Fritsch-Carlson) in log frequency, so
the curve never overshoots between two handles. Beyond the outer points the envelope is
not clamped: it continues with the slope of the adjacent segment, so a cut at 8 kHz keeps
falling above 8 kHz instead of rising back to 0 dB. One extra band sits at 62.5 Hz, two at
12 and 16 kHz and a high shelf at 16 kHz hold that extrapolation to Nyquist, and the band
gains are fitted to the envelope by damped least squares, which is why the drawn curve is
smooth instead of the sum of seven separate bells.

The default curve dips -2 dB at 4 kHz and -5 dB at 8 kHz, which extrapolates to about
-8 dB at 16 kHz, on top of the -6 dB de-esser: about -10 dB around 8 kHz and -14 dB at
16 kHz, where the `ssss` sits. Reset the graphic equalizer with the button under the
curve.

## Audio encoding

The encoding settings are used for the cached segments and for the MP4 export. They are
part of the cache key, so changing one clears the buffered audio of open pages.

### <a id="encoding-codec"></a>Codec

- **Opus** (default): compressed, about 8 kB/s at 64 kbit/s mono. This is what the
  extension has always used, now at a higher default bitrate.
- **PCM 16-bit**: uncompressed little-endian samples, about 96 kB/s at 48 kHz mono. No
  compression artifacts at all, at the cost of a much larger cache and a slower first
  fill. The 200 MB cache holds roughly 35 minutes of PCM against several hours of Opus.

The MP4 export is always Opus, even when the cache is PCM: PCM segments are decoded and
re-encoded on export.

### <a id="encoding-bitrate"></a>Bitrate

Opus target bitrate for mono 48 kHz: 24, 32, 40, 48, 64, 96 or 128 kbit/s. The previous
default was 40 kbit/s, then 64; the current default is 128 kbit/s. Sibilance artifacts
usually disappear between 64 and 96 kbit/s, so 128 is headroom rather than a fix: the
de-esser and the graphic equalizer are what remove the remaining whistle. Ignored by PCM.

### <a id="encoding-frame-size"></a>Frame size

Opus frame duration: 10, 20, 40 or 60 ms. 20 ms is the standard compromise. 40 to 60 ms
saves a little space, 10 ms reduces latency. Ignored by PCM.

### <a id="encoding-application"></a>Encoder mode

- **Audio** (default): full-band tuning for speech and music.
- **VoIP**: low-delay speech tuning with a narrower band. It can sound duller and is not
  recommended for playback.

Ignored by PCM.

### <a id="encoding-complexity"></a>Encoder complexity

Encoder search effort from 0 to 10. Higher values encode better at the same bitrate but
use more CPU. The default is 10; lower it on a slow device. Ignored by PCM.

### <a id="encoding-vbr"></a>Variable bitrate

When on (default), complex passages get more bits and silence gets fewer. When off, the
bitrate is constant and the size is predictable. Ignored by PCM.

### <a id="encoding-bandwidth"></a>Maximum bandwidth

Highest Opus band: narrowband (8 kHz), mediumband (12 kHz), wideband (16 kHz),
superwideband (24 kHz) or fullband (48 kHz). Fullband is the default. Wideband already
removes most sibilance energy, but it also removes air; prefer the de-esser. Ignored by
PCM.

### <a id="export-eq"></a>Apply the equalizer when exporting MP4

When on (default), the export decodes every cached segment, runs the equalizer and
re-encodes it to Opus before muxing. When off, Opus segments are copied packet for
packet (fast, no quality loss) and PCM segments are encoded without EQ. The export always
uses the bitrate and frame size above.

## Engine-specific options

These options are stored per `engine:voice` pair and are saved with the presets.

### <a id="option-rate"></a>Rate

Reading speed from 0.5× to 2.5×. Engines with a native rate apply it during synthesis;
the others use a pitch-preserving WSOLA time stretch.

### <a id="option-sentencePause"></a>Pause between sentences

Silence inserted between sentences inside a chunk, 0 to 2 s. 0 keeps the engine's own
punctuation timing.

### <a id="option-paragraphPause"></a>Pause between paragraphs

Silence appended when a chunk ends a paragraph, 0 to 3 s. 0 leaves the pause to the
author's punctuation.

### <a id="option-pitch"></a>Voice pitch

Shifts the voice in semitones, -12 to +12, without changing its speed. Small values
(±1 to ±3) sound natural; beyond ±4 the voice becomes artificial.

### <a id="option-noise_w"></a>Rhythm variability (Piper, `noise_w`)

Variation in phoneme duration. Low values give a steady rhythm, high values sound more
natural but less stable.

### <a id="option-noise_scale"></a>Expressiveness (Piper, `noise_scale`)

Variation in intonation. Low values are monotone, high values are livelier but risk
artifacts.

### <a id="option-speaker"></a>Speaker (Piper)

Speaker index for multi-speaker Piper voices. Single-speaker voices ignore it.

### <a id="option-steps"></a>Denoising steps (Supertonic)

Diffusion steps. More steps give better quality but slower synthesis.

### <a id="option-language"></a>Language (Supertonic)

Language hint for the tokenizer, or automatic detection.

### <a id="option-blendVoice"></a>Blend with voice (Supertonic)

Experimental second voice whose style is interpolated with the selected voice.

### <a id="option-blendAmount"></a>Blended voice share (Supertonic)

Share of the blended voice, from 0 to 100 %.

### <a id="option-ttsspeed"></a>Server-side speed (Google, `ttsspeed`)

Undocumented Google parameter, 1 = normal. Prefer the reading rate above; this one
changes the server rendering and can sound worse.

## Presets

A preset stores the engine, the voice and the engine-specific option values under a
name. Restoring a preset keeps only the options that are valid for the current voice, so
a preset saved on another voice of the same engine still applies. Presets are stored
under `irttsPresets`.

## Storage

- **Downloaded models**: Piper and Supertonic weights, kept in the Cache API under
  `irtts-models-v1`. Deleting them forces a new download.
- **Cached audio**: compressed or PCM segments in IndexedDB (`irtts-audio-v1`), evicted
  least recently used first above 200 MB. Deleting it only costs a new synthesis.

## Reducing sibilance

Sibilance (`s`, `sh`, `f`, `z`) is a narrow band of energy around 5 to 9 kHz. Lossy
compression at a low bitrate smears it into a whistle, and a poor resampler can fold
images of that band back into the audible range. The methods below are ordered from the
cheapest to the most invasive; the first four are already applied by the defaults.

1. **Raise the Opus bitrate.** 40 kbit/s mono is where the artifacts start; the default is
   now 128 kbit/s, and 96 to 128 kbit/s removes most of them.
2. **Keep the full band and maximum complexity.** Fullband + complexity 10 gives the
   encoder the most room to place the sibilant energy correctly.
3. **Use a proper anti-imaging resampler.** Engines render at 24 or 44.1 kHz; the
   extension now low-passes with a 32-tap windowed sinc before resampling to 48 kHz.
   Linear interpolation used to leave a 10 kHz tone's image at 14 kHz only ~2.5 dB down.
4. **Cut the high shelf (de-esser).** -6 dB above 5 kHz is the default; -10 dB is a
   strong effect.
5. **Dip the graphic bands.** -5 dB at 8 kHz is the default and extrapolates to about
   -8 dB at 16 kHz; drag the 4 and 8 kHz points further down if the whistle survives.
6. **Add a low-pass at 12 to 14 kHz.** Removes the top octave entirely; use it when the
   de-esser is not enough.
6. **Restore presence.** +1 to +3 dB around 3 kHz compensates for the dullness the
   de-esser and the low-pass introduce.
7. **Store PCM.** No compression at all, so no compression artifacts; the cache grows to
   about 96 kB/s.
8. **Avoid clipping.** Keep the amplification at or below +12 dB so the limiter does not
   add intermodulation of its own.
9. **Change the source.** Google Translate returns a low-bitrate MP3; a local Piper or
   Supertonic voice can be cleaner before the extension even encodes it.
