// Fixes common OCR misreads in ingredient text, conservatively.
//
// A word is only changed when it is NOT a known word and swapping characters that
// OCR typically confuses (l/i/t, c/e/o, rn/m, 0/o ...) turns it into exactly ONE
// known ingredient word (src/ocrVocab.json). Real words that are merely unusual are
// left alone. Every change is returned so the app can show it and offer an undo.

// Characters OCR mixes up with each other (lower-case).
const GROUPS = ["lit1j", "ceo", "nuh", "hb", "uv", "ft", "ao", "gq", "yv"];
const SWAP = new Map();
for (const g of GROUPS) for (const ch of g) SWAP.set(ch, (SWAP.get(ch) || "") + g.replace(ch, ""));
// Multi-character confusions, both directions.
const MULTI = [["rn", "m"], ["cl", "d"], ["vv", "w"], ["ri", "n"], ["li", "h"]];

function singleEdits(w) {
  const out = new Set();
  for (let i = 0; i < w.length; i++) {
    for (const r of SWAP.get(w[i]) || "") out.add(w.slice(0, i) + r + w.slice(i + 1));
  }
  for (const [a, b] of MULTI) {
    for (const [from, to] of [[a, b], [b, a]]) {
      let i = w.indexOf(from);
      while (i !== -1) {
        out.add(w.slice(0, i) + to + w.slice(i + from.length));
        i = w.indexOf(from, i + 1);
      }
    }
  }
  out.delete(w);
  return out;
}

const isKnown = (w, vocab) =>
  vocab.has(w) || (w.endsWith("s") && vocab.has(w.slice(0, -1))) || vocab.has(w + "s");

function suggest(lower, vocab) {
  const hits = new Set();
  const first = singleEdits(lower);
  for (const c of first) if (vocab.has(c)) hits.add(c);
  // Long words may carry two misread characters.
  if (!hits.size && lower.length >= 8) {
    for (const c of first) for (const c2 of singleEdits(c)) if (vocab.has(c2)) hits.add(c2);
  }
  return hits.size === 1 ? [...hits][0] : null; // ambiguous: leave it alone
}

// Copy the capitalisation pattern of the original word onto the corrected one.
function matchCase(original, fixed) {
  const letters = original.replace(/[^A-Za-z]/g, "");
  if (letters.length > 1 && letters === letters.toUpperCase()) return fixed.toUpperCase();
  if (/^[A-Z0-9]/.test(original) && /[a-z]/.test(letters.slice(1) || "a")) {
    return fixed[0].toUpperCase() + fixed.slice(1);
  }
  return fixed;
}

// "33O" -> "330", "l60c" -> "160c": digits misread as letters inside additive codes.
function fixCode(token) {
  if (!/\d/.test(token) || !/[OoIl|]/.test(token)) return null;
  if ((token.match(/\d/g) || []).length < 2) return null;
  const m = token.replace(/[Oo]/g, "0").replace(/[Il|]/g, "1");
  if (!/^\d{3,4}[a-f]?$/i.test(m)) return null;
  const n = parseInt(m, 10);
  return n >= 100 && n <= 1599 ? m : null;
}

// "0il" -> "Oil", "Sa1t" -> "Salt": letters misread as digits inside words.
function fixDigitsInWord(token, vocab) {
  const digits = (token.match(/\d/g) || []).length;
  const letters = (token.match(/[A-Za-z]/g) || []).length;
  if (!digits || digits > 2 || letters < 2) return null;
  const m = token.replace(/0/g, "o").replace(/1/g, "l").replace(/5/g, "s");
  return /^[A-Za-z]+$/.test(m) && isKnown(m.toLowerCase(), vocab) ? matchCase(token, m.toLowerCase()) : null;
}

export function correctOcrText(text, vocabList) {
  const vocab = vocabList instanceof Set ? vocabList : new Set(vocabList);
  const fixes = [];
  const out = String(text || "").replace(/[A-Za-z0-9|]+/g, (token) => {
    let fixed = fixCode(token) || fixDigitsInWord(token, vocab);
    if (!fixed && /^[A-Za-z]{5,}$/.test(token)) {
      const lower = token.toLowerCase();
      if (!isKnown(lower, vocab)) {
        const s = suggest(lower, vocab);
        if (s) {
          fixed = matchCase(token, s);
          // A capital I or T at the start of a word is often read as "l".
          if (/^[l1|]/.test(token) && s[0] !== "l") fixed = fixed[0].toUpperCase() + fixed.slice(1);
        }
      }
    }
    if (fixed && fixed !== token) {
      fixes.push({ from: token, to: fixed });
      return fixed;
    }
    return token;
  });
  return { text: out, fixes };
}
