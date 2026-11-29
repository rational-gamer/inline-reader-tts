const { test } = require("node:test");
const assert = require("node:assert/strict");
const { TtsEngine, splitSentences, IRTTS_PAUSE_END } = require("../synthesis/engines/base.js");

class FakeEngine extends TtsEngine {
  constructor() {
    super({ id: "fake", label: "Fake", nativeRate: true });
  }
  async synthesize(text) {
    // One non-zero sample per character, so silence runs are easy to count.
    return { samples: Float32Array.from(text, (c) => c.charCodeAt(0) / 1000), sampleRate: 24000 };
  }
}

test("sentences split on ASCII, ellipsis and CJK enders", () => {
  assert.deepEqual(splitSentences("Un. Deux ! Trois ? Fin"), ["Un.", "Deux !", "Trois ?", "Fin"]);
  assert.deepEqual(splitSentences("Attends… Vraiment ?"), ["Attends…", "Vraiment ?"]);
  // CJK enders are written without a space and still split.
  assert.deepEqual(splitSentences("静かな朝。昼。夜。"), ["静かな朝。", "昼。", "夜。"]);
  // A closer between the ender and the space does not block the split.
  assert.deepEqual(splitSentences('He said "Hi." Next'), ['He said "Hi."', "Next"]);
});

test("the chunk tail earns a sentence pause on every ender kind", () => {
  for (const ender of [".", "!", "?", "…", "。", "！", "؟", "؛", '!"', ".»"]) {
    assert.ok(IRTTS_PAUSE_END.test(`Fin${ender}`), `ender ${ender}`);
  }
  assert.ok(!IRTTS_PAUSE_END.test("Fin"), "a mid-sentence chunk earns no pause");
  assert.ok(!IRTTS_PAUSE_END.test("Fin, et ensuite"), "a comma is not an ender");
});

test("render() inserts a pause between sentences of every script", async () => {
  const engine = new FakeEngine();
  const rendered = await engine.render("Première. Deuxième… Troisième。Fin", {
    sentencePause: 0.5,
    paragraphPause: 1,
    paragraphEnd: false,
  });
  const pauseLength = Math.round(0.5 * 24000);
  let runs = 0;
  let run = 0;
  for (const value of rendered.samples) {
    if (value === 0) {
      run++;
    } else {
      if (run === pauseLength) runs++;
      run = 0;
    }
  }
  if (run === pauseLength) runs++;
  assert.equal(runs, 3, "three sentence pauses for four sentences");
});

test("render() tail: an ender gets the sentence pause, a mid-sentence cut none", async () => {
  const engine = new FakeEngine();
  const withEnder = await engine.render("Fin…", { sentencePause: 0.25, paragraphPause: 2, paragraphEnd: false });
  const midSentence = await engine.render("Fin", { sentencePause: 0.25, paragraphPause: 2, paragraphEnd: false });
  assert.equal(withEnder.samples.length, 4 + Math.round(0.25 * 24000));
  assert.equal(midSentence.samples.length, 3);
});

test("render() gives paragraphEnd the paragraph pause even without an ender", async () => {
  const engine = new FakeEngine();
  const out = await engine.render("Fin", { sentencePause: 0.25, paragraphPause: 1.5, paragraphEnd: true });
  assert.equal(out.samples.length, 3 + Math.round(1.5 * 24000));
});
