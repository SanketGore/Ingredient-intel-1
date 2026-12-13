// api/facts.js
//
// "Today's food facts" for the ticker. Once a day, asks a Groq model with its built-in
// browser_search tool for short, sourced food-label / food-safety facts. A fact is only
// kept if its link is a page the search actually returned AND sits on a trusted site
// (regulators or established news outlets). If anything goes wrong, or too few facts
// pass, the six hand-checked facts below are served instead, so the ticker is never empty.
//
// Vercel's CDN caches the answer until midnight India time, so this runs about once a
// day per region, not once per visitor.

const FALLBACK = [
  { text: "INS 330 is citric acid, the same acid found in lemons", source: "JECFA", url: "https://apps.who.int/food-additives-contaminants-jecfa-database/" },
  { text: "India caps industrial trans fat at 2% of oils and fats", source: "FSSAI", url: "https://www.fssai.gov.in/upload/press_release/2021/09/6149d70fca843Press_Release_Survey_TransFat_21_09_2021.pdf" },
  { text: "Ingredients are listed heaviest first", source: "Label tip", url: null },
  { text: "The US is phasing Red No. 3 out of food by 2027", source: "US FDA", url: "https://www.fda.gov/industry/color-additives/fdc-red-no-3" },
  { text: "Maltodextrin, dextrose and invert syrup are all sugars", source: "Label tip", url: null },
  { text: "E171 titanium dioxide is banned in EU food", source: "European Commission", url: "https://ec.europa.eu/newsroom/sante/items/732079/en" },
];

// Sites a fact's link may point to.
const TRUSTED = [
  "fssai.gov.in", "mohfw.gov.in", "pib.gov.in", "icmr.gov.in", "nin.res.in", "icmr.nic.in",
  "fda.gov", "efsa.europa.eu", "ec.europa.eu", "food.ec.europa.eu", "who.int", "fao.org",
  "food.gov.uk", "foodstandards.gov.au", "canada.ca", "cdc.gov", "nih.gov", "usda.gov",
  "thehindu.com", "indianexpress.com", "hindustantimes.com", "livemint.com", "business-standard.com",
  "economictimes.indiatimes.com", "timesofindia.indiatimes.com", "ndtv.com", "downtoearth.org.in",
  "reuters.com", "apnews.com", "bbc.com", "bbc.co.uk", "theguardian.com", "nytimes.com",
  "foodnavigator.com", "foodnavigator-asia.com", "fooddive.com", "food-safety.com", "cspinet.org",
];

// Models with Groq's built-in browser_search tool, tried in order; one this key can't use
// is skipped. (Groq retired its "compound" web-search systems on 21 Sep 2026.)
const MODELS = [process.env.GROQ_FACTS_MODEL, "openai/gpt-oss-120b", "openai/gpt-oss-20b"].filter(Boolean);

function istDate(d = new Date()) {
  return new Date(d.getTime() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
}

// Seconds until the next midnight in India, so the CDN refreshes facts once a day.
function secondsToIstMidnight(now = Date.now()) {
  const ist = now + 5.5 * 3600 * 1000;
  const next = Math.ceil((ist + 1) / 86400000) * 86400000;
  return Math.max(300, Math.round((next - ist) / 1000));
}

function hostOk(url) {
  try {
    const u = new URL(url);
    if (u.protocol !== "https:") return false;
    const h = u.hostname.toLowerCase().replace(/^www\./, "");
    return TRUSTED.some((d) => h === d || h.endsWith("." + d));
  } catch (_) {
    return false;
  }
}

const normUrl = (u) => String(u || "").trim().replace(/[#?].*$/, "").replace(/\/+$/, "").toLowerCase();

// Every URL the search tool actually returned, wherever it sits in the response.
function collectSearchUrls(node, out = new Set()) {
  if (!node || typeof node !== "object") return out;
  if (Array.isArray(node)) { node.forEach((n) => collectSearchUrls(n, out)); return out; }
  for (const [k, v] of Object.entries(node)) {
    if (k === "url" && typeof v === "string") out.add(normUrl(v));
    else if (typeof v === "object") collectSearchUrls(v, out);
  }
  return out;
}

// The reply can start with search snippets; take the last JSON object that has "facts".
function parseJson(raw) {
  const clean = String(raw || "").replace(/```json|```/g, "").trim();
  try { return JSON.parse(clean); } catch (_) {}
  const end = clean.lastIndexOf("}");
  let start = clean.lastIndexOf('{"facts"');
  if (start === -1) start = clean.search(/\{\s*"facts"/);
  if (start !== -1 && end > start) { try { return JSON.parse(clean.slice(start, end + 1)); } catch (_) {} }
  const s = clean.indexOf("{");
  if (s !== -1 && end > s) { try { return JSON.parse(clean.slice(s, end + 1)); } catch (_) {} }
  return null;
}

// URLs written out in the model's text (search snippets, reasoning).
function urlsInText(...texts) {
  const out = new Set();
  for (const t of texts) for (const m of String(t || "").matchAll(/https:\/\/[^\s"'<>)\]】]+/g)) out.add(normUrl(m[0].replace(/[.,;]+$/, "")));
  return out;
}

const squash = (t) => String(t || "").toLowerCase().replace(/【[^】]*】/g, " ").replace(/[^a-z0-9%.]+/g, " ").replace(/\s+/g, " ").trim();

// A fact counts only if its "quote" really appears in what the search returned, and every
// number in the fact (2%, 2027, 621…) also appears in that quote.
function evidenceOk(fact, quote, searchText) {
  const q = squash(quote);
  if (q.length < 25 || !searchText.includes(q)) return false;
  const nums = String(fact).match(/\d+(?:\.\d+)?/g) || [];
  return nums.every((n) => q.includes(n));
}

function validate(facts, searchUrls, searchText = null) {
  const seen = new Set();
  const out = [];
  for (const f of Array.isArray(facts) ? facts : []) {
    const text = String(f?.text || "").replace(/【[^】]*】/g, "").replace(/\s+/g, " ").trim();
    const url = String(f?.url || "").trim();
    const source = String(f?.source || "").replace(/\s+/g, " ").trim().slice(0, 24);
    if (text.length < 15 || text.length > 90) continue;
    if (!hostOk(url)) continue;
    // Only links the search really returned, so the model can't invent one.
    if (searchUrls.size && !searchUrls.has(normUrl(url))) continue;
    if (searchText !== null && !evidenceOk(text, f?.quote, searchText)) continue;
    const key = text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ text, source: source || new URL(url).hostname.replace(/^www\./, ""), url });
  }
  return out;
}

async function fetchFreshFacts(apiKey, date) {
  let lastError;
  for (const model of MODELS) {
    try {
      return await askModel(apiKey, date, model);
    } catch (err) {
      lastError = err;
      // Move on when this model is unavailable or out of its daily allowance (each model has its own).
      if (!/does not exist|do not have access|not found|decommission|model_not_found|not available|rate limit|tokens per|requests per|over capacity|429/i.test(err.message)) throw err;
    }
  }
  throw lastError;
}

async function askModel(apiKey, date, model) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25000);
  try {
    const response = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      signal: controller.signal,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model,
        temperature: 0.3,
        tools: [{ type: "browser_search" }],
        tool_choice: "required",
        reasoning_effort: "low",
        max_completion_tokens: 4000,
        messages: [
          {
            role: "system",
            content:
              "You write a daily ticker of short, accurate food-awareness facts for shoppers in India. " +
              "Search the web first. Use only facts stated on the pages you found, from food regulators " +
              "(FSSAI, FDA, EFSA, WHO, European Commission) or established news outlets. Never guess. " +
              "Return ONLY a JSON object, no other text.",
          },
          {
            role: "user",
            content:
              `Today is ${date}. Find 6 food-awareness facts about food labels, additives (E/INS numbers), ` +
              "food-safety rules, or nutrition news from the past 12 months, preferring India. Each fact must be " +
              "one catchy line of at most 70 characters, plain English, no hype. " +
              "Only state what a page literally says; do not add numbers, dates or claims that are not in the quote. " +
              'Return: {"facts":[{"text":"...","source":"short publisher name, e.g. FSSAI","url":"exact URL of the page that states it","quote":"the exact sentence from that page, copied word for word"}]}',
          },
        ],
      }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.error) throw new Error(`${data.error?.message || ""} (status ${response.status})`.trim());
    const message = data.choices?.[0]?.message || {};
    const parsed = parseJson(message.content);
    // Links the search really visited: from the tool record, else written in the reply.
    // Never count the answer itself: only text before its "facts" JSON.
    const beforeAnswer = (t) => { t = String(t || ""); const i = t.search(/\{\s*"facts"/); return i === -1 ? t : t.slice(0, i); };
    let seen = collectSearchUrls(message.executed_tools);
    if (!seen.size) seen = urlsInText(beforeAnswer(message.content), beforeAnswer(message.reasoning));
    // Text the search actually returned, to check each fact's quote against.
    const searchText = squash([beforeAnswer(message.content), beforeAnswer(message.reasoning), JSON.stringify(message.executed_tools || "")].join(" "));
    return validate(parsed?.facts, seen, searchText);
  } finally {
    clearTimeout(timer);
  }
}

module.exports = async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  if (req.method === "OPTIONS") return res.status(200).end();
  if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed" });

  const date = istDate();
  const ttl = secondsToIstMidnight();
  let facts = [];
  let live = false;
  let reason = "";
  const apiKey = process.env.GROQ_API_KEY;
  // Live AI facts are OFF unless FACTS_LIVE=on is set in Vercel: in testing, the model
  // paraphrased regulations wrongly even with real sources, so the checked list is the default.
  const liveOn = process.env.FACTS_LIVE === "on";
  if (!liveOn) reason = "live facts are switched off (set FACTS_LIVE=on to enable)";
  if (apiKey && liveOn) {
    try {
      facts = await fetchFreshFacts(apiKey, date);
      live = facts.length >= 3;
      if (!live) reason = `only ${facts.length} fact(s) passed the source checks`;
    } catch (err) {
      // Keep the reason useful but free of account details.
      reason = String(err.message || err).replace(/organization `[^`]*`/gi, "organization").replace(/org_[A-Za-z0-9]+/g, "org").slice(0, 200);
      console.warn("Facts fetch failed, using checked list:", reason);
    }
  }
  if (!apiKey && liveOn) reason = "GROQ_API_KEY is not set";
  if (!live) facts = FALLBACK;
  else if (facts.length < 6) {
    // Top up with checked facts so the ticker always has six.
    facts = facts.concat(FALLBACK.filter((f) => !facts.some((x) => x.text === f.text))).slice(0, 6);
  }

  // A good answer is cached until midnight IST; a fallback only briefly, so it retries soon.
  res.setHeader("Cache-Control", `public, s-maxage=${live ? ttl : 900}, stale-while-revalidate=600`);
  // reason: why the checked list was served instead of fresh facts (no secrets in it).
  return res.status(200).json({ date, live, ...(live ? {} : { reason }), facts: facts.slice(0, 6).map(({ text, source, url }) => ({ text, source, url })) });
};

module.exports._test = { evidenceOk, squash, validate, collectSearchUrls, hostOk, secondsToIstMidnight, parseJson, FALLBACK };
