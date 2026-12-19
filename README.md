# Inline Reader TTS — Firefox extension

link to the released add-on on Mozilla add-on store [Inline Reader TTS](https://addons.mozilla.org/en-US/firefox/addon/270ffd1198eb46f5a985/)

Reads the page aloud directly in the page (no new tab), based on reader-mode style main content detection, with a fixed player at the bottom of the screen, automatic scrolling to the current chunk and real volume amplification (Web Audio `GainNode` + limiter).

Synthesis starts as soon as the player opens: the whole page is buffered in the background, every chunk is stored compressed (Opus) in a persistent cache, and a two-colour bar shows what is buffered versus what has been played.

## How it works

![Pipeline: page to chunks, engine and cache, playback with the equalizer, and export](docs/how-it-works.svg)

The player opens on the page, the detected main content is cut into chunks of about 50 words, and every chunk is synthesized in the background, encoded to Opus and stored in a persistent cache. Playback follows one chunk behind that queue: it decodes the current and next chunk, filters it through the playback equalizer, plays it through Web Audio so the volume can be amplified, scrolls to the chunk being read and fills a two-colour bar with what has been played and what is already buffered. Once the whole page is buffered, the same cached chunks are re-encoded with the same equalizer and muxed into an audio-only MP4 with one chapter per chunk.

## Usage

1. Open a page (article, blog...).
2. Tap the extension icon: the player appears at the bottom and buffering starts immediately.
3. Playback starts by itself as soon as the first chunk is buffered. If the browser keeps sound blocked until the page is interacted with, the first click or key press starts it.
4. Tap **▶** to read from the start of the detected content, or tap a paragraph to start at the chunk whose start precedes the tap.
5. Controls: previous / play-pause / stop / next, **⬇** to download the whole audio as an MP4 file, and ⚙ to open the settings.
6. The bar under the status line shows the played part (blue) and the buffered part (grey); click or drag it to jump to a chunk start.


## Settings (global, all sites)

Extension options page: engine, voice, rate (0.5× to 2.5×), volume and amplification (0 to +24 dB), a playback equalizer (de-esser, presence, warmth, low-pass and a 7-band graphic equalizer with a draggable response curve that keeps its slope past the outer points) and the segment encoding (Opus bitrate, frame size, complexity, VBR, bandwidth, or uncompressed PCM). Changes apply immediately to open pages. Every parameter has a `?` bubble with a short explanation and a link to [docs/settings.md](docs/settings.md), the full reference.

| Engine | How it works | Notes |
|---|---|---|
| Google Translate | Online (`translate_tts`) | The text is sent to Google; rate applied by time-stretching (pitch preserved) |
| Piper | Local (ONNX + espeak-ng WASM) | One voice ≈ 20 to 110 MB, downloaded once from Hugging Face |
| Supertonic 3 | Local (ONNX) | ≈ 400 MB downloaded once, memory-hungry on mobile |

## Layout

```
manifest.json, background.js, content.js, content.css, options.html, options.css,
settings.js, LICENSE        the add-on entry points
chunker/                    text → chunks (chunker.js)
synthesis/                  engines/ (base, google, piper, supertonic), encoding.js,
                            cache.js, service.js
playback/                   player.js (Web Audio output), nav.js (chunk navigation)
equalizer/                  eq.js (bands, biquads, response curve)
export/                     service.js, track-export/ (index.js, mp4-muxer.js)
options/                    dom.js, help.js, graph.js and one file per option group
icons/, lib/                assets and vendored WASM runtimes
test/                       node --test suite, never packaged
scripts/                    vendor.mjs and rename-signed.mjs, never packaged
docs/                       settings reference and diagram, never packaged
web-ext-artifacts/          build output (gitignored): the zip, the signed xpi, source.zip
```

The repository root is the add-on: `web-ext` runs there, so the source tree is complete and self-sufficient, and `web-ext-config.mjs` lists what is excluded from the package (`test/`, `scripts/`, `docs/`, `node_modules/`, the Markdown files, the npm manifests and the build output). `LICENSE` ships because MPL-2.0 asks for the licence to travel with the distributed build.

## Setup (WASM libraries)

The WASM runtimes must be bundled in the extension (no remote code). They are already committed in `lib/ort/`, `lib/piper/` and `lib/opus/`, so a fresh clone loads without any install step. Only refresh them after bumping `onnxruntime-web`, `@diffusionstudio/piper-wasm` or `libopus-wasm` in `package.json`:

```sh
npm install
npm run vendor   # copies onnxruntime-web, piper-phonemize and libopus-wasm into lib/
```

`node_modules/` is development-only and excluded from the package by `web-ext-config.mjs`.


## Build

[`web-ext`](https://extensionworkshop.com/documentation/develop/getting-started-with-web-ext/) is the official Mozilla tool. It is a dev dependency of this project, so `npm install` puts it in `node_modules/` once and the npm scripts below reuse it:

```sh
npm install                              # once, also installs web-ext locally
npm run lint                             # manifest and API validation, warnings only
npm run build                            # writes web-ext-artifacts/inline_reader_tts-<version>.zip
```

Do not call `npx web-ext` directly: with no local install, `npx` resolves the bare name against the registry on every run and reinstalls the whole tree into its cache (about a minute per call on this machine). `npm run` always uses the pinned local copy. If you prefer `npx`, use `npx --no-install web-ext ...`.

`npm run build` packages the repository root minus the `web-ext-config.mjs` ignore list: `manifest.json`, the entry-point JS/CSS/HTML files, `chunker/`, `synthesis/`, `playback/`, `equalizer/`, `export/`, `options/`, `icons/`, `lib/` and `LICENSE`. `test/`, `scripts/`, `docs/`, `node_modules/`, the Markdown files, the npm manifests and `web-ext-artifacts/` are excluded. Bump `version` in `manifest.json` before building a release; the file name follows it.

`web-ext lint` currently reports 0 errors and 1 warning, `UNSAFE_VAR_ASSIGNMENT` in `lib/ort/ort.wasm.min.js`: it comes from the vendored onnxruntime-web bundle, not from this project's code, and does not block signing.

## Release

Two signing targets, both driven by npm scripts:

```sh
npm run sign:rc       # unlisted: signed, not published, no human review
npm run sign:listed   # listed: published on addons.mozilla.org, reviewed
```

`npm run sign` is an alias for `npm run sign:rc`. Both end by renaming the downloaded file to `web-ext-artifacts/inline_reader_tts-<version>.xpi` (`scripts/rename-signed.mjs`), because AMO names it after its internal add-on id.

`sign:listed` first runs `npm run source`, which writes `web-ext-artifacts/source.zip` from the committed tree (`git archive HEAD`, excluding `lib/`), then passes it with `--upload-source-code` and `amo-metadata.json` with `--amo-metadata`. The source archive is mandatory here: the package contains two minified third-party files, so AMO reviewers need the sources and a reproducible build (`BUILD.md`). `lib/` is left out because `npm run vendor` regenerates it byte for byte from the npm packages pinned in `package-lock.json`; including it would add 33 MB of third-party binaries for no review value. Because `git archive` reads `HEAD`, commit before signing a listed version, otherwise the archive will not match the package.

`amo-metadata.json` carries only the version-level fields (release notes, reviewer notes). The listing itself — name, summary, description, categories, licence, privacy policy, support address, icon and screenshots — is filled in the **Describe Add-on** step of the AMO form; the text to paste is in `amo-listing.md`.

Release checklist:

1. Bump `version` in `manifest.json`. AMO no longer accepts letters in a version, and a version number cannot be uploaded twice to the same add-on, so a release candidate takes a number of its own and the listed release the next unused one (the RC is the current manifest version, e.g. `2.4.4`, the listed release then `2.4.5`).
2. `npm test && npm run lint`.
3. `npm run sign:rc`, install the `.xpi`, test on desktop and on Firefox for Android.
4. Commit, then `npm run sign:listed`.
5. In the AMO form, paste the listing from `amo-listing.md`, upload `icons/icon-32.png`, `icons/icon-64.png` and the screenshots.

## Chunking, cache and buffering

- **Chunking** (`chunker.js`): the page text is cut into chunks of about 50 words. A chunk may be an incomplete sentence or span several paragraphs, but a cut always falls at the best available place, in this order: end of paragraph, end of sentence, mid-sentence punctuation (comma, semicolon, colon, dash, closing bracket), and only as a last resort between two words — and then the two halves are balanced so that a sentence never ends on an orphan word or two. Abbreviations (`M.`, `e.g.`) and French spaced punctuation (`Vient-il ? Oui !`) are handled. A paragraph shorter than 3 words never forms a chunk boundary: it is absorbed into the neighbouring chunk, so a chunk neither starts nor ends on a one- or two-word fragment (a `Oui.` reply stays with the answer that follows it). Engines with a request-size limit (Google: 200 characters) split each chunk further with the same policy (`irttsSplitByChars`).
- **Cache** (`synthesis/cache.js`): every synthesized chunk is stored as Opus (128 kbit/s, mono, 48 kHz, ≈ 16 kB/s) in IndexedDB, keyed by a SHA-256 of engine, voice, resolved options, language, paragraph-end flag and text. Each entry records the page that produced it (`pageId`, one per document). When the player opens, the entries of other pages are dropped once they have been unused for 15 minutes, so a wrong navigation can still be undone but nothing accumulates across pages; the current page's entries are always kept. The store is also evicted least recently used first above 200 MB, and changing engine, voice or voice options empties it. It can be emptied by hand from the options page (**Delete cached audio**).
- **Buffering** (`content.js`): as soon as the player opens, chunks are requested one after another in the background; a cache hit returns instantly, so reopening a page only decodes. Requests are serialized in `background.js` and tagged with a generation counter scoped to the document, so a skip aborts the queued work without a navigation being mistaken for a stale request. The player keeps the current and next chunk decoded and requests the rest on demand, so seeking re-decodes instead of growing memory. Navigation is chunk-based (`playback/nav.js`): **⏮**/**⏭** move one whole chunk, the counter shows `Chunk n / total`, and the bar only reaches chunk starts, never a position inside a chunk.
- **Export** (`export/track-export/mp4-muxer.js`): the buffered chunks are muxed into a single audio-only MP4 (Opus in ISO BMFF, `moov` before `mdat`, one MP4 chunk per segment) and offered through the **⬇** button once the whole page is buffered. Every chunk also becomes a chapter, written both as a QuickTime chapter track (`tref`/`chap` + `tx3g`) and as a Nero `chpl` box, so VLC and other players list the chunks as chapters.

## Test

```sh
npm test    # node --test test/ — chunking, navigation, codec, cache, MP4 muxing, background pipeline
```

The suite covers the chunking policy, the Opus round trip through the vendored WASM build, the IndexedDB cache and its LRU eviction, the MP4 muxer (checked with `ffprobe`/`ffmpeg` when they are installed) and the real `background.js` message handlers driven with stubbed browser APIs.

## Manual test

```sh
npm run debug                                                       # desktop Firefox, temporary install
npm run debug -- --firefox=nightly                                  # a specific build
npm run debug -- --target=firefox-android --android-device=<serial>  # a phone over adb
```

`npm run debug` runs `web-ext run`: it opens a Firefox profile with the extension loaded, reloads it on every file change and streams the extension console to the terminal. Everything after `--` is passed straight to `web-ext run`, so any of its options works without calling `npx` again (`--devtools` opens the add-on DevTools, `--browser-console` the Browser Console, `--start-url=<url>` the first page, `--verbose` the full log). `--target=firefox-android` needs Firefox Nightly on the phone, USB (or wireless) debugging enabled and `adb devices` listing the device; `--android-device` takes the serial shown there.

Manual check without `web-ext`: `about:debugging#/runtime/this-firefox` → **Load Temporary Add-on** → pick `manifest.json`. Temporary installs disappear when Firefox closes.

## Debugging

**From the terminal.** `npm run debug -- --devtools` opens the DevTools of the add-on itself (background page, console, storage); `npm run debug -- --browser-console` opens the Browser Console, where content-script errors and `console.log` from `content.js` also appear. Both keep the reload-on-change behaviour.

**From VS Code.** Install the [Debugger for Firefox](https://marketplace.visualstudio.com/items?itemName=firefox-debugger.firefox-debugger) extension (`firefox-debugger.firefox-debugger`), then add this to `.vscode/launch.json`:

```json
{
  "version": "0.2.0",
  "configurations": [
    {
      "type": "firefox",
      "request": "launch",
      "name": "Extension (temporary install)",
      "addonPath": "${workspaceFolder}",
      "firefoxExecutable": "C:/Program Files/Mozilla Firefox/firefox.exe",
      "profileDir": "${workspaceFolder}/.firefox-debug",
      "keepProfileChanges": true,
      "reloadOnChange": { "patterns": ["${workspaceFolder}/**"] }
    }
  ]
}
```

The `launch` configuration starts Firefox with a dedicated profile, installs the extension as a temporary add-on and attaches the debugger, so breakpoints work in `content.js`, `background.js` and the engines without `web-ext`. `.firefox-debug/` is already in `.gitignore`.

`web-ext` refuses to set the `devtools.debugger.*` preferences through `--pref` ("preference cannot be customized"), so a remote-debugger attach configuration has to rely on a profile prepared by hand rather than on `npm run debug`; the `launch` configuration above avoids that entirely.

## Distribute

Signing is mandatory for anything installed permanently outside `about:debugging`: Firefox refuses unsigned `.xpi` files. Signing happens on addons.mozilla.org (AMO) and needs API credentials from https://addons.mozilla.org/developers/addon/api/key/.

```sh
export WEB_EXT_API_KEY="<key>"      # PowerShell: $env:WEB_EXT_API_KEY = "<key>"
export WEB_EXT_API_SECRET="<secret>"
npm run sign
```

`web-ext` reads any of its options from a `WEB_EXT_<OPTION>` environment variable, so `npm run sign` picks up `WEB_EXT_API_KEY` and `WEB_EXT_API_SECRET` on its own and no credential ever appears on a command line. Passing `--api-key=... --api-secret=...` after `--` still works if you prefer it.

- **Unlisted** (`--channel=unlisted`): signed but not published on AMO, so it is not reviewed by a human and not listed in the store. This is the right channel for a private or self-distributed extension; the resulting `.xpi` in `web-ext-artifacts/` installs permanently on desktop Firefox and on Firefox for Android (Nightly, Beta or release, depending on the current signing policy). Keep the credentials out of the repository and pass them through environment variables, as above.
- **Listed** (`--channel=listed`): publishes the extension on addons.mozilla.org, which requires a full AMO review and a complete store listing (description, screenshots, privacy policy). Use it only when the extension is meant to be public. See **Release** above for the source archive and metadata it needs.

The signed file can also be produced from the AMO developer hub by uploading the zip from `web-ext build`; `web-ext sign` only automates that upload. After signing, distribute the `.xpi` file directly (open it in Firefox to install) or link to its AMO page for a listed add-on.

An add-on that is already signed as unlisted can be moved to the listed channel without changing its ID: in *My Add-ons → Manage Status & Versions*, upload a new version and click **Change** at the top of the window. The listing then goes through a content review on top of the code review.

## Installing on Firefox for Android (unsigned extension)

Firefox for Android only allows loading unpacked/unsigned extensions **through Firefox Nightly**, by connecting it to a desktop Firefox over remote debugging:

1. On the phone: install **Firefox Nightly**, enable Android USB debugging (developer options) and plug the phone into the computer, OR use wireless debugging if available.
2. On the computer, in Firefox (desktop), go to `about:debugging#/setup`, enable USB debugging, find your device and click **Connect**.
3. Once connected, in the Android device panel, click **Load Temporary Add-on**, then select the `manifest.json` file from this folder.
4. The extension is installed temporarily on the phone's Firefox Nightly (it disappears if you fully close the browser — you will have to load it again).

For a permanent install, the `.xpi` file must be signed by Mozilla — see [Distribute](#distribute) — then opened from the phone.

## Known limitations

- **System synthesis**: `speechSynthesis` is no longer used, because its audio output does not go through Web Audio and therefore cannot be amplified.
- **Background page**: the engines run in the background page (event page). The player pings it every 20 s while it is open to keep it from being suspended and the models from being reloaded.
- **Licenses**: the extension itself is under MPL-2.0 (`LICENSE`); the bundled espeak-ng data (`lib/piper/`) is under GPL-3.0; the Supertonic weights are under OpenRAIL-M; the bundled libopus build (`lib/opus/`) is BSD-3-Clause (the Opus codec) with an MIT wrapper (see `lib/opus/LICENSE` and `lib/opus/THIRD_PARTY_NOTICES.md`).
- **Cache size**: the audio cache is capped at 200 MB per profile and evicted least recently used first; emptying it from the options page forces every page to be synthesized again.
- **Main content detection**: the heuristic (the element with the most direct `<p>` children, ignoring hidden and empty ones) works well on classic article pages, but can get it wrong on very unusual layouts (complex SPAs, content loaded later — relaunch via the icon if needed).
- The click to "start reading from here" is only active while the player is open (paragraphs then show a pointer cursor). Nothing is highlighted in the page: an empty marker is inserted at every chunk start and the player scrolls to it.

## Support

Bug reports and feature requests go to the issue tracker:
https://github.com/rational-gamer/inline-reader-tts/issues

There is no support email: the tracker is the only channel, so reports stay on
the repository where they can be triaged and closed.

## AI-assisted development and disclaimer

This project is developed with heavy use of AI code generation: most of the code,
the tests and the documentation were produced with an AI assistant and reviewed
by the maintainer. Treat it accordingly — read the code before relying on it for
anything critical.

The software is provided "as is", without warranty of any kind, as stated in
`LICENSE` (MPL-2.0, sections 6 and 7). To the maximum extent permitted by law,
the maintainer accepts no responsibility or liability for:

- any issue, malfunction, data loss or damage caused by this extension, on any
  page, browser or device;
- the behaviour, licensing, security or availability of the third-party
  components it bundles or downloads — `onnxruntime-web`, `@diffusionstudio/piper-wasm`,
  `libopus-wasm`, the Piper and Supertonic voice models, and the Google Translate
  endpoint used by the online engine;
- any consequence of the text sent to a third-party service when the online
  engine is selected.

Use it at your own risk.

## References

Mozilla extension development guidelines:

- [Your first WebExtension](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/Your_first_WebExtension) — MDN tutorial: a minimal extension from `manifest.json` to a content script.
- [Extension Workshop — Develop](https://extensionworkshop.com/documentation/develop/) — development workflow, tooling and best practices.
- [Extension Workshop — Debugging](https://extensionworkshop.com/documentation/develop/debugging/) — `about:debugging`, the Browser Toolbox and the console of each extension context.
- [Temporary installation in Firefox](https://extensionworkshop.com/documentation/develop/temporary-installation-in-firefox/) — loading an unpacked extension for testing.
