const { test } = require("node:test");
const assert = require("node:assert/strict");
const { IRTTS_CHUNK_MAX_WORDS, irttsTokenize, irttsBuildChunks, irttsSplitByChars } = require("../chunker/chunker.js");

function words(count, prefix = "word") {
  return Array.from({ length: count }, (_, i) => `${prefix}${i + 1}`);
}

function reconstruct(chunks, unitCount) {
  const parts = Array.from({ length: unitCount }, () => []);
  for (const chunk of chunks) for (const part of chunk.parts) parts[part.unit].push(part.text);
  return parts.map((list) =>
    list.reduce((acc, text) => {
      if (!acc) return text;
      return acc + (irttsTokenize(text)[0].glue ? "" : " ") + text;
    }, ""),
  );
}

function fixture(sentences, paragraphs, perParagraph) {
  const out = [];
  let index = 0;
  for (let p = 0; p < paragraphs; p++) {
    const list = [];
    for (let s = 0; s < perParagraph; s++) list.push(sentences[index++ % sentences.length]);
    out.push(`${list.join(". ")}.`);
  }
  return out;
}

const EN_SENTENCES = [
  "The morning light came through the shutters and settled on the wooden floor of the small kitchen",
  "She poured the coffee slowly and listened to the rain drumming on the tin roof",
  "Nobody in the village remembered exactly when the old stone bridge had been built",
  "A grey cat walked along the wall and stopped to watch the swallows over the field",
  "He folded the map carefully and put it back into the pocket of his worn coat",
  "The train was late again and the platform slowly filled with tired commuters",
];

const FR_SENTENCES = [
  "La lumière du matin traversait les volets et se posait sur le parquet de la petite cuisine",
  "Elle versa le café lentement en écoutant la pluie qui tambourinait sur le toit",
  "Personne dans le village ne se souvenait vraiment de la date de construction du vieux pont",
  "Un chat gris longea le mur et s'arrêta pour regarder les hirondelles au-dessus du champ",
  "Il replia la carte avec soin et la glissa dans la poche de son manteau usé",
  "Le train était encore en retard et le quai se remplissait peu à peu de voyageurs fatigués",
];

test("a single 30-word sentence becomes one chunk with one part", () => {
  const text = `${words(29).join(" ")} end.`;
  const chunks = irttsBuildChunks([text]);
  assert.equal(chunks.length, 1);
  assert.equal(chunks[0].parts.length, 1);
  assert.equal(chunks[0].parts[0].unit, 0);
  assert.equal(chunks[0].parts[0].text, text);
  assert.equal(chunks[0].words, 30);
});

test("three sentences of about 120 words cut only at sentence ends", () => {
  const text = [words(39, "Alpha"), words(39, "Beta"), words(39, "Gamma")].map((w) => `${w.join(" ")}.`).join(" ");
  const chunks = irttsBuildChunks([text]);
  assert.ok(chunks.length >= 2);
  for (const chunk of chunks) {
    assert.ok(chunk.words <= 60, `chunk of ${chunk.words} words`);
    assert.match(chunk.parts[chunk.parts.length - 1].text, /\.$/);
  }
});

test("a 54-word sentence without punctuation stays in one chunk", () => {
  const chunks = irttsBuildChunks([words(54).join(" ")]);
  assert.equal(chunks.length, 1);
  assert.equal(chunks[0].words, 54);
});

test("a 75-word sentence without punctuation splits into two balanced chunks", () => {
  const chunks = irttsBuildChunks([words(75).join(" ")]);
  assert.equal(chunks.length, 2);
  for (const chunk of chunks) {
    assert.ok(chunk.words >= 30 && chunk.words <= 45, `chunk of ${chunk.words} words`);
  }
});

test("a 70-word sentence with a comma near the middle cuts after the comma", () => {
  const text = `${words(34).join(" ")}, ${words(35, "tail").join(" ")}.`;
  const chunks = irttsBuildChunks([text]);
  assert.equal(chunks.length, 2);
  assert.match(chunks[0].parts[0].text, /,$/);
  assert.equal(chunks[0].words, 34);
});

test("a short heading joins the following paragraph in one chunk", () => {
  const chunks = irttsBuildChunks(["Chapter one", `${words(29).join(" ")} end.`]);
  assert.equal(chunks.length, 1);
  assert.deepEqual(chunks[0].parts.map((p) => p.unit), [0, 1]);
  assert.equal(chunks[0].parts[0].text, "Chapter one");
});

test("two 48-word paragraphs cut at the first paragraph end", () => {
  const chunks = irttsBuildChunks([`${words(47, "one").join(" ")} end.`, `${words(47, "two").join(" ")} end.`]);
  assert.equal(chunks[0].parts.length, 1);
  assert.equal(chunks[0].parts[0].unit, 0);
  assert.equal(chunks[0].words, 48);
});

test("abbreviations are not sentence ends", () => {
  const initial = irttsTokenize("M. Dupont est arrivé hier soir.");
  assert.equal(initial[0].text, "M.");
  assert.equal(initial[0].rank, 0);
  assert.equal(irttsBuildChunks(["M. Dupont est arrivé hier soir."]).length, 1);

  const latin = irttsTokenize("Use e.g. this one.");
  assert.equal(latin[1].text, "e.g.");
  assert.equal(latin[1].rank, 0);
});

test("French spaced punctuation stays attached to the previous word", () => {
  const tokens = irttsTokenize("Vraiment ? Oui !");
  assert.deepEqual(tokens.map((t) => t.text), ["Vraiment ?", "Oui !"]);
  assert.deepEqual(tokens.map((t) => t.rank), [2, 2]);
});

test("long fixtures reconstruct exactly and respect the overflow budget", () => {
  const maxWords = IRTTS_CHUNK_MAX_WORDS;
  const overflowWords = Math.ceil(maxWords * 0.2);
  const fixtures = [
    fixture(EN_SENTENCES, 5, 6),
    fixture(FR_SENTENCES, 5, 6),
  ];
  for (const units of fixtures) {
    const total = units.join(" ").split(/\s+/).length;
    assert.ok(total >= 400, `fixture of ${total} words`);
    const chunks = irttsBuildChunks(units);
    assert.deepEqual(reconstruct(chunks, units.length), units);
    for (const chunk of chunks) assert.ok(chunk.words <= maxWords + overflowWords, `chunk of ${chunk.words} words`);
  }
});

test("splitByChars keeps every piece under the limit", () => {
  const text = "alpha bravo charlie delta echo foxtrot golf hotel ".repeat(20).trim();
  assert.ok(text.length >= 900);
  const pieces = irttsSplitByChars(text, 200);
  assert.ok(pieces.length >= 5);
  for (const piece of pieces) assert.ok(piece.length <= 200, `piece of ${piece.length} chars`);
  assert.equal(pieces.join(" "), text);
});

test("splitByChars balances a 205-char sentence without punctuation", () => {
  const list = Array.from({ length: 41 }, () => "abcd");
  list[40] = "abcde";
  const text = list.join(" ");
  assert.equal(text.length, 205);
  const pieces = irttsSplitByChars(text, 200);
  assert.equal(pieces.length, 2);
  assert.ok(pieces[0].length <= 200 && pieces[1].length <= 200);
  assert.ok(pieces[1].length > 60, `second piece of ${pieces[1].length} chars`);
  assert.equal(pieces.join(" "), text);
});

test("splitByChars cuts at a comma inside the window", () => {
  const list = Array.from({ length: 41 }, () => "abcd");
  list[19] = "abcd,";
  list[40] = "abcde";
  const text = list.join(" ");
  assert.equal(text.length, 206);
  const pieces = irttsSplitByChars(text, 200);
  assert.equal(pieces.length, 2);
  assert.match(pieces[0], /,$/);
});

test("splitByChars hard-splits a token longer than the limit", () => {
  const text = "x".repeat(500);
  const pieces = irttsSplitByChars(text, 200);
  assert.deepEqual(pieces.map((p) => p.length), [200, 200, 100]);
});

test("splitByChars returns the text untouched when it fits", () => {
  assert.deepEqual(irttsSplitByChars("  short text  ", 200), ["short text"]);
  assert.deepEqual(irttsSplitByChars("   ", 200), []);
});

test("a one-word dialogue paragraph never sits alone at a chunk boundary", () => {
  const units = [
    "Le lendemain, il revint sur les lieux du crime pour interroger les temoins qui avaient vu la scene se derouler depuis la fenetre du premier etage.",
    "Oui.",
    "Il continua sa reponse pendant un long moment encore, expliquant quil navait pas vu grand chose mais quil avait entendu du bruit vers minuit.",
    "Non.",
    "Puis il ajouta quelques details supplementaires sur la voiture qui avait demarre en trombe devant la maison du vieux monsieur.",
  ];
  const chunks = irttsBuildChunks(units);

  for (const chunk of chunks) {
    const first = chunk.parts[0];
    const last = chunk.parts[chunk.parts.length - 1];
    assert.ok(first.text.split(/\s+/).length >= 3, `chunk starts with "${first.text}"`);
    assert.ok(last.text.split(/\s+/).length >= 3, `chunk ends with "${last.text}"`);
  }
});
