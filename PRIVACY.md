# Privacy policy — Inline Reader TTS

Last updated: 28 November 2026

Inline Reader TTS reads the page you are on aloud. This policy says exactly what
leaves your device and what stays on it.

## What stays on your device

- **The text of the page you read.** It is extracted in the page and split into
  chunks. With the local engines (Piper, Supertonic) the synthesis happens on
  your device; with the Google Translate engine the text is sent out (see below).
- **The audio produced.** Chunks are stored as Opus in the extension's own
  IndexedDB store, keyed by a hash of the engine, voice, options, language and
  text. Entries left by another page are deleted once they have been unused for
  15 minutes, and changing engine, voice or voice options empties the store. You
  can empty it at any time from the options page (**Delete cached audio**).
- **Your settings** (engine, voice, rate, volume, amplification), in
  `browser.storage.local`.
- **Downloaded voice models** (Piper, Supertonic), in the browser's cache.

None of this is sent anywhere, and nothing is kept after you uninstall the
extension.

## What leaves your device

### Google Translate engine (online, on by default)

The **Google Translate (online)** engine is the default engine: out of the box,
the text of each chunk is sent to `https://translate.google.com/translate_tts` to
obtain the audio, because that engine has no local model and needs no download.
The request carries the text, the target language and the speed, and is made
without credentials or cookies (`credentials: "omit"`). No identifier, no page
URL, no browsing history and no analytics are attached. Google's own privacy
policy applies to that request.

If you do not want any page text to leave your device, select **Piper (local,
offline)** or **Supertonic (local)** on the options page. From then on the
synthesis runs entirely in the browser and no text is transmitted.

### Voice model downloads (Piper, Supertonic)

These engines download their models once from `https://huggingface.co`. The
requests fetch model files and voice lists only; no page text, no URL and no
identifier is sent. The synthesis itself runs locally in WebAssembly.

### Nothing else

The extension has no analytics, no telemetry, no crash reporting, no advertising
and no account. It does not transmit your browsing activity, and it does not
contact any server other than the two above.

## Permissions and why they are needed

- **Access your data for all websites** (`<all_urls>`): the extension must read
  the text of whichever page you ask it to read, and insert its player there.
  Nothing is read until you open the player on that page.
- **Storage** and **unlimited storage**: settings and the local audio cache.
- **No other permission is requested.**

## Data collection declaration

The extension declares `websiteContent` as required data in its manifest, because
the Google Translate engine transmits the text of the page you asked it to read.
It declares no optional data and collects no technical or interaction data.

## Contact

Questions about this policy, bug reports and feature requests:
https://github.com/rational-gamer/inline-reader-tts/issues
