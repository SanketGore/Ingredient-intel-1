// api/lib/groundingLookup.js
//
// Matches ingredient text against the curated official-source datasets in api/data/.
// Purpose: stop the LLM from being the *only* source of truth for "is this ingredient
// safe" — anything we have an official regulatory record for should be backed by that
// record, not by model recall.
//
// This module is intentionally dependency-free (no npm installs needed) so it runs
// as-is in a Vercel serverless function.

const foodAdditives = require("../data/foodAdditives.json");
const cosmeticIngredients = require("../data/cosmeticIngredients.json");

// Built by scripts/build-official-data.mjs from open data (EFSA evaluations via the
// Open Food Facts additives taxonomy, plus optional IARC/FSSAI files). Optional: the
// app still works on the curated files alone if this hasn't been generated.
let generatedAdditives = { additives: [] };
try {
  generatedAdditives = require("../data/generated/additives.generated.json");
} catch (_) {
  /* not generated yet */
}

// ---- Normalization -----------------------------------------------------

function normalize(str) {
  if (!str) return "";
  return String(str)
    .toLowerCase()
    .replace(/\(.*?\)/g, " ") // drop parenthetical asides for the primary match
    .replace(/[^a-z0-9\s-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// Pull out E-number / INS-number style tokens, e.g. "E211", "E 211", "INS 211", "211(i)"
function extractCodeNumbers(str) {
  if (!str) return [];
  const text = String(str);
  const codes = [];
  const add = (c) => codes.push(c.toLowerCase());
  // "E211", "E 211", "E-150d", "INS 211", "INS211"
  for (const m of text.matchAll(/\b(?:e|ins)\s?-?\s?(\d{3,4}[a-z]?)\b/gi)) add(m[1]);
  // Bare INS numbers as printed on Indian labels: "Thickeners (508 & 412)",
  // "Colour (150d)", "Raising Agents [503(ii), 500(ii)]", "Flavour Enhancer (635)".
  // Only inside (...) or [...] groups, and only plausible additive codes (100-1599).
  for (const g of text.matchAll(/[\(\[]([^\(\)\[\]]*(?:\([ivx]+\)[^\(\)\[\]]*)*)[\)\]]/gi)) {
    for (const m of g[1].matchAll(/(?:^|[\s,&\/]|and\s)(\d{3,4})([a-z]?)(?:\s?\([ivx]+\))?(?!\s?(?:%|mg|mcg|kg|g|ml|l|kcal|kj|iu)\b)(?=$|[\s,&\/;.])/gi)) {
      const n = parseInt(m[1], 10);
      if (n >= 100 && n <= 1599) add(m[1] + m[2]);
    }
  }
  return [...new Set(codes)];
}

// ---- Build a flat, searchable index out of both datasets ----------------

function buildIndex() {
  const records = [];

  for (const item of foodAdditives.additives || []) {
    records.push({
      ...item,
      _datasetSource: "Food/Beverage additive database (JECFA / EFSA / FDA / FSSAI / IARC)",
      _aliasSet: new Set(
        [item.displayName, ...(item.aliases || [])].map(normalize).filter(Boolean)
      ),
      _codeSet: new Set(
        [item.eNumber]
          .filter(Boolean)
          .flatMap((e) => extractCodeNumbers(e))
      ),
    });
  }

  for (const item of cosmeticIngredients.ingredients || []) {
    records.push({
      ...item,
      _datasetSource: "Cosmetic ingredient database (EU CosIng/SCCS / FDA / India CDSCO-BIS)",
      _aliasSet: new Set(
        [item.displayName, ...(item.aliases || [])].map(normalize).filter(Boolean)
      ),
      _codeSet: new Set(),
    });
  }

  // Generated records come last so hand-curated entries always win. They are matched
  // only by exact name or code (never by substring) to avoid false positives across
  // 700+ entries, and are skipped where a curated record already covers the code.
  const curatedCodes = new Set(records.flatMap((r) => [...r._codeSet]));
  // Give curated records the open-data diet/class flags for the same code.
  const genByCode = new Map();
  for (const g of generatedAdditives.additives || []) {
    const c = g.isVariant ? null : extractCodeNumbers(g.eNumber)[0];
    if (c && !genByCode.has(c)) genByCode.set(c, g);
  }
  for (const r of records) {
    const g = [...r._codeSet].map((c) => genByCode.get(c)).find(Boolean);
    if (g) { r.diet = r.diet || g.diet; r.classes = r.classes || g.classes; }
  }
  for (const item of generatedAdditives.additives || []) {
    const code = item.isVariant ? null : (extractCodeNumbers(item.eNumber)[0] || null);
    if (code && curatedCodes.has(code)) continue;
    records.push({
      ...item,
      _datasetSource: "Open data: EFSA evaluations via Open Food Facts" + (item.regulatory && item.regulatory.IARC ? " + IARC" : "") + (item.regulatory && item.regulatory.FSSAI ? " + FSSAI" : ""),
      _exactOnly: true,
      _aliasSet: new Set([item.displayName, ...(item.aliases || [])].map(normalize).filter(Boolean)),
      _codeSet: new Set(code ? [code] : []),
    });
  }

  return records;
}

let _cachedIndex = null;
function getIndex() {
  if (!_cachedIndex) _cachedIndex = buildIndex();
  return _cachedIndex;
}

// ---- Matching -------------------------------------------------------------

// Returns the best-matching grounding record for a single ingredient string, or null.
function matchCore(ingredientText) {
  const norm = normalize(ingredientText);
  if (!norm) return null;

  const index = getIndex();
  const codes = extractCodeNumbers(ingredientText);

  // 1. Exact code match (e.g. "E211" in the text matches eNumber 211)
  if (codes.length) {
    for (const rec of index) {
      for (const code of codes) {
        if (rec._codeSet.has(code)) return rec;
      }
    }
  }

  // 2. Exact alias match (also tolerating a plural/singular "s")
  const variants = [norm, norm.endsWith("s") ? norm.slice(0, -1) : norm + "s"];
  for (const v of variants) {
    for (const rec of index) {
      if (rec._aliasSet.has(v)) return rec;
    }
  }

  // 3. Substring match in either direction (handles "Sodium Benzoate (Preservative)"
  //    or OCR text like "sodium benzoate e211 preservative")
  for (const rec of index) {
    if (rec._exactOnly) continue;
    for (const alias of rec._aliasSet) {
      if (alias.length < 4) continue; // avoid noisy short-alias false positives
      if (norm.includes(alias) || alias.includes(norm)) return rec;
    }
  }

  return null;
}

// Wraps matchCore. If the whole string doesn't match, try what's inside its brackets,
// e.g. "Colour (Paprika Extract)" or "Salt Substitute (Potassium Chloride)".
function matchOne(ingredientText) {
  const direct = matchCore(ingredientText);
  if (direct) return direct;
  const inner = [...String(ingredientText || "").matchAll(/[\(\[]([^\(\)\[\]]+)[\)\]]/g)]
    .flatMap((m) => m[1].split(/,|&|\band\b/i))
    .map((x) => x.trim())
    .filter((x) => x.length >= 4);
  for (const part of inner) {
    const rec = matchCore(part);
    if (rec) return rec;
  }
  return null;
}

// Given the raw ingredient text the user typed/OCR'd, split it into rough candidate
// tokens and match each one. Used to build the "verified data" block we feed the LLM
// *before* it reasons, so its narrative is grounded rather than invented.
function splitCandidates(rawText) {
  if (!rawText) return [];
  return rawText
    .split(/[,;](?![^\(\[]*[\)\]])|(?<=[\)\]])\s+(?=[A-Z])/) // split on commas/semicolons outside brackets, and after a closing bracket
    .map((s) => s.trim())
    .filter(Boolean);
}

function buildGroundingContext(rawText) {
  const candidates = splitCandidates(rawText);
  const matches = [];
  const seen = new Set();

  const index = getIndex();
  const push = (rec) => { if (rec && !seen.has(rec.id)) { seen.add(rec.id); matches.push(rec); } };
  for (const candidate of candidates) {
    // A single candidate can carry several codes, e.g. "Thickeners (508 & 412)".
    const codes = extractCodeNumbers(candidate);
    if (codes.length > 1) {
      for (const code of codes) push(index.find((r) => r._codeSet.has(code)));
    } else {
      push(matchOne(candidate));
    }
  }

  return { candidateCount: candidates.length, matches };
}

// Render the matched records into a compact block to inject into the LLM prompt.
function formatGroundingPromptBlock(allMatches) {
  // Records without an official evaluation only carry diet/class info, not regulatory facts.
  const matches = allMatches.filter((m) => m.verified !== false);
  if (!matches.length) {
    return "VERIFIED OFFICIAL DATA: none of the listed ingredients matched our curated regulatory database. Treat all ingredients as AI-assessed from general knowledge and say so.";
  }

  const lines = matches.map((m) => {
    const regBits = Object.entries(m.regulatory || {})
      .filter(([, v]) => v)
      .map(([k, v]) => `${k}: ${v}`)
      .join(" | ");
    return `- "${m.displayName}" (${m.eNumber || m.casNumber || "no code"}): ${regBits}. Known concern note: ${m.knownConcerns || "none on file"}.`;
  });

  return [
    "VERIFIED OFFICIAL DATA (ground truth — do not contradict this, and do not invent ADI/IARC/regulatory numbers for these specific ingredients beyond what's given here):",
    ...lines,
    "List each ingredient above as its OWN entry in the ingredients array (do not group them, e.g. not 'Acidity Regulators'), named exactly as given above followed by its code in brackets, e.g. \"Citric Acid (E330)\".",
    "For every ingredient listed above, set officialSource to true in your JSON output and base flag/healthImpact on the data given. For any OTHER ingredient not listed above, set officialSource to false and rely on general knowledge, clearly treating it as AI-assessed rather than regulator-verified.",
  ].join("\n");
}

// After the LLM returns its parsed ingredient list, deterministically re-attach the
// official record by matching on the LLM's own (cleaned-up) ingredient name. This is
// the safety net in case the LLM ignores the prompt instruction above — we don't trust
// the model to faithfully copy regulatory facts, we attach them ourselves.
function attachGroundingToIngredients(ingredients) {
  if (!Array.isArray(ingredients)) return ingredients;

  return ingredients.map((orig) => {
    const rec = matchOne(orig.name || "");
    if (!rec) {
      return { ...orig, officialSource: false, officialSourceDetails: null };
    }
    // If the model named the code wrongly (e.g. "Sodium Citrate (E334)" when INS 334 is
    // tartaric acid), show the substance the code actually stands for.
    let ing = orig;
    const code = rec.eNumber ? extractCodeNumbers(rec.eNumber)[0] : null;
    const nameCodes = extractCodeNumbers(orig.name || "");
    if (code && nameCodes.includes(code)) {
      const bare = normalize(orig.name);
      const named = [...rec._aliasSet].some((a) => a.length >= 4 && bare.includes(a));
      if (!named) ing = { ...orig, name: `${rec.displayName} (INS ${code.toUpperCase()})`, aiName: orig.name };
    }
    // Open-data facts that personal profiles use (vegan/vegetarian/palm oil, class).
    const dataFacts = rec.diet || rec.classes
      ? { code: rec.eNumber || null, diet: rec.diet || null, classes: rec.classes || [] }
      : null;
    if (rec.verified === false) {
      return { ...ing, officialSource: false, officialSourceDetails: null, dataFacts };
    }
    return {
      ...ing,
      dataFacts,
      officialSource: true,
      officialSourceDetails: {
        matchedName: rec.displayName,
        code: rec.eNumber || rec.casNumber || null,
        regulatory: rec.regulatory,
        knownConcerns: rec.knownConcerns,
        sourceLinks: rec.sourceLinks || [],
        dataset: rec._datasetSource,
      },
    };
  });
}

module.exports = {
  normalize,
  matchOne,
  buildGroundingContext,
  formatGroundingPromptBlock,
  attachGroundingToIngredients,
};
