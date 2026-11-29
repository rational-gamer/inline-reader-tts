// Text chunking policy: cuts reading units into TTS chunks at paragraph, sentence, clause or word boundaries.
const IRTTS_CHUNK_MAX_WORDS = 50;

const IRTTS_CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const IRTTS_CJK_ALL = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu;
const IRTTS_PUNCT_ONLY = /^[\p{P}\p{S}]+$/u;
const IRTTS_SENTENCE_END = /[.!?…。！？]["'»”’)\]]*$/u;
const IRTTS_CLAUSE_END = /[,;:)\]»”—–，、；：]$/u;
const IRTTS_INITIAL = /^\p{L}\.$/u;
const IRTTS_INNER_PERIOD = /\p{L}\.\p{L}\./u;
const IRTTS_LOWER = /^\p{Ll}/u;

function irttsWeight(text) {
  const cjk = text.match(IRTTS_CJK_ALL);
  return cjk ? Math.max(1, Math.ceil(cjk.length / 2)) : 1;
}

/** Quality of a cut placed after `text`: 2 sentence end, 1 clause break, 0 word boundary. */
function irttsRank(text, next) {
  if (IRTTS_SENTENCE_END.test(text) && !IRTTS_INITIAL.test(text) && !IRTTS_INNER_PERIOD.test(text)) {
    if (!next || !IRTTS_LOWER.test(next)) return 2;
  }
  return IRTTS_CLAUSE_END.test(text) ? 1 : 0;
}

/** Splits a CJK token after each full-width stop, then into 40-character pieces. */
function irttsSplitCjk(text) {
  const pieces = [];
  let current = "";
  for (const char of text) {
    current += char;
    if (!/^[。！？、，；：]$/u.test(char)) continue;
    pieces.push({ text: current, rank: /^[。！？]$/u.test(char) ? 2 : 1, glue: pieces.length > 0 });
    current = "";
  }
  if (current) pieces.push({ text: current, rank: undefined, glue: pieces.length > 0 });

  const out = [];
  for (const piece of pieces) {
    if (piece.text.length <= 40) {
      out.push(piece);
      continue;
    }
    for (let i = 0; i < piece.text.length; i += 40) {
      out.push({ text: piece.text.slice(i, i + 40), rank: 0, glue: i > 0 || piece.glue });
    }
  }
  return out;
}

function irttsTokenize(text) {
  const merged = [];
  for (const raw of String(text || "").split(/\s+/).filter(Boolean)) {
    const prev = merged[merged.length - 1];
    if (prev && IRTTS_PUNCT_ONLY.test(raw)) {
      prev.text = `${prev.text} ${raw}`;
      prev.weight = irttsWeight(prev.text);
      prev.rank = undefined;
    } else {
      merged.push({ text: raw, weight: irttsWeight(raw), rank: undefined, glue: false });
    }
  }

  const tokens = [];
  for (const token of merged) {
    if (!IRTTS_CJK.test(token.text)) {
      tokens.push(token);
      continue;
    }
    for (const piece of irttsSplitCjk(token.text)) {
      tokens.push({ text: piece.text, weight: irttsWeight(piece.text), rank: piece.rank, glue: piece.glue || token.glue });
    }
  }

  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i].rank === undefined) tokens[i].rank = irttsRank(tokens[i].text, tokens[i + 1] ? tokens[i + 1].text : "");
  }
  return tokens;
}

function irttsJoin(tokens, from, to) {
  let out = "";
  for (let i = from; i <= to; i++) out += (i === from || tokens[i].glue ? "" : " ") + tokens[i].text;
  return out;
}

function irttsRangeCost(tokens, from, to, cost) {
  let total = 0;
  for (let i = from; i <= to; i++) total += cost(tokens[i], i === from);
  return total;
}

/** Words between `from` and the next paragraph end, inclusive. */
function irttsParagraphTail(tokens, from, cost) {
  let words = 0;
  for (let i = from; i < tokens.length; i++) {
    words += cost(tokens[i], false);
    if (tokens[i].rank === 3) break;
  }
  return words;
}

/** Words of the paragraph ending at `e`. */
function irttsParagraphHead(tokens, e, cost) {
  let words = cost(tokens[e], false);
  for (let i = e - 1; i >= 0; i--) {
    words += cost(tokens[i], false);
    if (tokens[i].rank === 3) break;
  }
  return words;
}

/** A chunk must not start or end with a paragraph fragment shorter than `minWords`. */
function irttsExtendShortParagraph(tokens, pick, cost, minWords) {
  let index = pick;
  while (tokens[index].rank === 3) {
    const short = irttsParagraphHead(tokens, index, cost) < minWords
      || irttsParagraphTail(tokens, index + 1, cost) < minWords;
    if (!short) break;
    let next = -1;
    for (let i = index + 1; i < tokens.length; i++) {
      if (tokens[i].rank === 3) {
        next = i;
        break;
      }
    }
    if (next < 0) return tokens.length - 1;
    index = next;
  }
  return index;
}

/** Picks the last token index of the piece starting at `from`. */
function irttsSelectCut(tokens, from, { max, min, overflow, paragraphMin, paragraphMinWords = 3, cost }) {
  const n = tokens.length;
  const costs = [];
  let total = 0;
  for (let e = from; e < n; e++) {
    total += cost(tokens[e], e === from);
    costs.push(total);
    if (total > max + overflow) break;
  }
  const last = from + costs.length - 1;
  if (last === n - 1 && costs[costs.length - 1] <= max + overflow) return n - 1;

  const at = (e) => costs[e - from];
  const inWindow = (e) => at(e) >= min && at(e) <= max;
  // A paragraph end is only usable when both sides of the cut keep enough words.
  const usable = (e) => tokens[e].rank !== 3
    || (irttsParagraphHead(tokens, e, cost) >= paragraphMinWords
      && irttsParagraphTail(tokens, e + 1, cost) >= paragraphMinWords);
  const cut = (e) => irttsExtendShortParagraph(tokens, e, cost, paragraphMinWords);
  let pick = -1;

  for (let e = from; e <= last; e++) {
    if (tokens[e].rank === 3 && inWindow(e) && at(e) >= paragraphMin && usable(e)) pick = e;
  }
  if (pick >= 0) return cut(pick);

  for (let e = from; e <= last; e++) {
    if (tokens[e].rank >= 2 && inWindow(e) && usable(e)) pick = e;
  }
  if (pick >= 0) return cut(pick);

  for (let e = from; e <= last && pick < 0; e++) {
    if (tokens[e].rank >= 2 && at(e) > max && at(e) <= max + overflow && usable(e)) pick = e;
  }
  if (pick >= 0) return cut(pick);

  let end = n - 1;
  for (let e = from; e < n; e++) {
    if (tokens[e].rank >= 2) {
      end = e;
      break;
    }
  }
  const span = irttsRangeCost(tokens, from, end, cost);
  if (span <= 2 * max) {
    const target = span / 2;
    let clause = -1;
    let clauseDistance = Infinity;
    let any = -1;
    let anyDistance = Infinity;
    for (let e = from; e <= last; e++) {
      const c = at(e);
      if (c > max) continue;
      const distance = Math.abs(c - target);
      if (tokens[e].rank === 1 && inWindow(e) && distance < clauseDistance) {
        clause = e;
        clauseDistance = distance;
      }
      if (distance < anyDistance && usable(e)) {
        any = e;
        anyDistance = distance;
      }
    }
    const weak = clause >= 0 ? clause : any;
    return weak >= 0 ? cut(weak) : from;
  }

  let clause = -1;
  for (let e = from; e <= last; e++) {
    if (tokens[e].rank === 1 && inWindow(e)) clause = e;
  }
  if (clause >= 0) return cut(clause);

  let fit = -1;
  for (let e = from; e <= last; e++) {
    if (at(e) <= max && usable(e)) fit = e;
  }
  return fit >= 0 ? cut(fit) : from;
}

function irttsBuildChunks(unitTexts, options = {}) {
  const maxWords = options.maxWords ?? IRTTS_CHUNK_MAX_WORDS;
  const minWords = options.minWords ?? Math.ceil(maxWords * 0.4);
  const overflowWords = options.overflowWords ?? Math.ceil(maxWords * 0.2);
  const tokens = [];
  const owners = [];

  (unitTexts || []).forEach((text, unit) => {
    const list = irttsTokenize(text);
    if (!list.length) return;
    list[list.length - 1].rank = 3;
    for (const token of list) {
      tokens.push(token);
      owners.push(unit);
    }
  });

  const chunks = [];
  const wordCost = (token) => token.weight;
  let from = 0;
  while (from < tokens.length) {
    const to = irttsSelectCut(tokens, from, {
      max: maxWords,
      min: minWords,
      overflow: overflowWords,
      paragraphMin: Math.ceil(maxWords * 0.7),
      cost: wordCost,
    });
    const parts = [];
    let words = 0;
    let part = null;
    for (let i = from; i <= to; i++) {
      const token = tokens[i];
      words += token.weight;
      if (!part || part.unit !== owners[i]) {
        part = { unit: owners[i], text: token.text };
        parts.push(part);
      } else {
        part.text += (token.glue ? "" : " ") + token.text;
      }
    }
    chunks.push({ parts, words });
    from = to + 1;
  }
  return chunks;
}

function irttsSplitByChars(text, maxChars) {
  const trimmed = String(text || "").trim();
  if (!trimmed) return [];
  if (trimmed.length <= maxChars) return [trimmed];

  const tokens = irttsTokenize(trimmed);
  const charCost = (token, first) => (first || token.glue ? 0 : 1) + token.text.length;
  const pieces = [];
  let from = 0;
  while (from < tokens.length) {
    const to = irttsSelectCut(tokens, from, {
      max: maxChars,
      min: Math.floor(maxChars * 0.4),
      overflow: 0,
      paragraphMin: Infinity,
      cost: charCost,
    });
    if (to === from && tokens[from].text.length > maxChars) {
      const long = tokens[from].text;
      for (let i = 0; i < long.length; i += maxChars) pieces.push(long.slice(i, i + maxChars));
    } else {
      pieces.push(irttsJoin(tokens, from, to));
    }
    from = to + 1;
  }
  return pieces;
}

if (typeof module !== "undefined") {
  module.exports = { IRTTS_CHUNK_MAX_WORDS, irttsTokenize, irttsBuildChunks, irttsSplitByChars };
}
