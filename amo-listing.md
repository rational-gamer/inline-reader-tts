# AMO listing copy

Text to paste into the **Describe Add-on** step of the submission form. The
fields are not sent by `npm run sign:listed`: `amo-metadata.json` only carries
the version-level fields (license, release notes and reviewer notes), so the
listing is filled in the web UI, where the screenshots and the icon are uploaded
too.

## Name

Inline Reader TTS

## Add-on URL (slug)

`inline-reader-tts` — change it in the form if AMO proposes something else; it
must be unique.

## Summary (≤ 250 characters)

Reads the page aloud in place, with a fixed player, automatic scrolling and offline voices. Buffers the whole page in the background and can export the audio as MP4.

## Description

**Listen to any page without leaving it.** Inline Reader TTS finds the main
content of the page — the same way Reader Mode does — and reads it aloud from a
player fixed at the bottom of the screen. No new tab, no copy-paste, no separate
reader view.

- **Reads in place.** The player sits at the bottom of the page and the current
  chunk is scrolled to the top of the screen as it is read.
- **Buffers the whole page first.** Synthesis starts as soon as the player opens,
  so playback does not stutter and the bar shows what is buffered versus what has
  been played. Click or drag the bar to jump to any chunk.
- **Start anywhere.** Click a paragraph to start reading from the chunk that
  begins before your click.
- **Offline voices.** Piper and Supertonic run entirely in the browser through
  WebAssembly. A Piper voice model is downloaded once, then works offline.
- **Real volume.** Volume and up to +24 dB of amplification, applied through Web
  Audio with a limiter, so quiet recordings stay intelligible.
- **Export the audio.** One click downloads the whole page as an MP4 file with one
  chapter per chunk.
- **Chunk navigation.** Previous / next move a whole chunk, and the counter shows
  where you are in the page.
- **Settings that apply immediately.** Engine, voice, rate (0.5× to 2.5×), volume
  and amplification, on the options page; a change is heard right away and
  invalidates the cached audio.

**Privacy.** Nothing is collected: no analytics, no telemetry, no account. The
default engine is Google Translate, which sends the text of the chunk being read
  to translate.google.com to obtain the audio; selecting Piper or Supertonic keeps
  the text on your device, since those engines run locally. The audio cache is
  local, expires on its own, and can be emptied from the options page.

## Categories

- Firefox: **Language Support**, **Feeds, News & Blogging**
- Firefox for Android: **Language Support**, **Feeds, News & Blogging**

## Tags

`text-to-speech`, `tts`, `read aloud`, `reader mode`, `accessibility`,
`offline`, `audio`, `mp4`

## Support

- Support email: leave empty
- Support website: `https://github.com/rational-gamer/inline-reader-tts/issues`
- Homepage: leave empty unless a page is published

Both fields are optional in the AMO developer form, so the issue tracker is the
only support channel: no personal address is published, and reports stay on the
repository where they can be triaged and closed.

## License

**Mozilla Public License 2.0** (`MPL-2.0`). The full text is in `LICENSE` in the
repository. The identifier is also declared in `amo-metadata.json` as
`version.license`, which the listed channel requires: without it the upload is
rejected with `400 {"version": {"license": ["This field, or custom_license, is
required for listed versions."]}}`. `MPL-2.0` is a standard SPDX identifier on
AMO's list, so no `custom_license` text is needed.

## Privacy policy

Check **This add-on has a privacy policy** and paste the text of `PRIVACY.md`.

## Experimental

Leave unchecked: the add-on is feature complete for this release.

## Requires payment, non-free services or additional hardware

Leave unchecked: every engine is free, and the local engines (Piper,
Supertonic) work offline. The default engine, Google Translate, is online but
free and needs no account.

## Notes for reviewers

Same text as `version.approval_notes` in `amo-metadata.json`, sent automatically
by `npm run sign:listed`. It is repeated here in case the version is uploaded
through the web UI instead.

## Screenshots

Uploaded in the **Screenshots** step of the submission form, one image per key
feature. AMO recommends 1280×800 and accepts any image it can display.

| File | What it shows | Status |
|---|---|---|
| `docs/screenshots/options-page.png` | The options page: engine and voice, volume and amplification, the equalizer with its de-esser, and the (?) bubbles. 754×923. | ready |
| `docs/screenshots/player-on-article.png` | The player fixed at the bottom of an article, with its counter and controls. 745×883. | ready |

Still to capture, at 1280×800 where possible:

- the buffered/played bar mid-page (the same shot works if the bar is visible);
- the player on Firefox for Android.
