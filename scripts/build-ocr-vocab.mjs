// Builds src/ocrVocab.json: the word list the OCR typo fixer (src/ocrCorrect.js) may
// correct misread words into. Sources: data-sources/ocr-food-words.txt plus every
// English word in the additive and cosmetic names in api/data.
//
//   node scripts/build-ocr-vocab.mjs

import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const words = new Set();
const addText = (text) => {
  for (const w of String(text || "").toLowerCase().match(/[a-z]+/g) || []) {
    if (w.length >= 3) words.add(w);
  }
};

const hand = readFileSync(join(root, "data-sources/ocr-food-words.txt"), "utf8");
for (const line of hand.split("\n")) if (!line.trim().startsWith("#")) addText(line);

const readJson = (p) => (existsSync(join(root, p)) ? JSON.parse(readFileSync(join(root, p), "utf8")) : {});
const records = [
  ...(readJson("api/data/foodAdditives.json").additives || []),
  ...(readJson("api/data/cosmeticIngredients.json").ingredients || []),
  ...(readJson("api/data/generated/additives.generated.json").additives || []),
];
for (const r of records) {
  addText(r.displayName);
  for (const a of r.aliases || []) addText(a);
}

const out = [...words].sort();
writeFileSync(join(root, "src/ocrVocab.json"), JSON.stringify(out) + "\n");
console.log(`src/ocrVocab.json: ${out.length} words`);
