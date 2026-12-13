// Pieces of the Riso Kitchen design: characters, the food-facts ticker, the analyzing
// animation, sample labels and the "decode" explainer.
import { useEffect, useState } from "react";

export function Tomo({ className = "tomo", width = 230, height = 270 }) {
  return (
    <svg className={className} width={width} height={height} viewBox="0 0 230 270" role="img" aria-label="Tomo the tomato, holding a magnifying glass">
      <ellipse cx="112" cy="258" rx="62" ry="8" fill="#141414" opacity=".18" />
      <path d="M92 176l-12 50M132 176l12 48" stroke="#141414" strokeWidth="6" strokeLinecap="round" />
      <path d="M80 214l-2 10M144 212l2 10" stroke="#FF48B0" strokeWidth="8" />
      <ellipse cx="72" cy="234" rx="24" ry="11" fill="#FFFFFF" stroke="#141414" strokeWidth="4" />
      <ellipse cx="154" cy="232" rx="24" ry="11" fill="#FFFFFF" stroke="#141414" strokeWidth="4" />
      <ellipse cx="118" cy="116" rx="80" ry="72" fill="none" stroke="#0078BF" strokeWidth="5" />
      <ellipse cx="112" cy="112" rx="80" ry="72" fill="#FF4F45" stroke="#141414" strokeWidth="4.5" />
      <path d="M112 48l-16-18 19 7 6-20 7 20 19-7-16 18z" fill="#00A95C" stroke="#141414" strokeWidth="4" strokeLinejoin="round" />
      <circle cx="88" cy="104" r="15" fill="#FFFFFF" stroke="#141414" strokeWidth="4" /><circle cx="92" cy="107" r="6.5" fill="#141414" />
      <circle cx="132" cy="104" r="15" fill="#FFFFFF" stroke="#141414" strokeWidth="4" /><circle cx="136" cy="107" r="6.5" fill="#141414" />
      <ellipse cx="70" cy="130" rx="10" ry="6" fill="#FF48B0" opacity=".85" /><ellipse cx="154" cy="130" rx="10" ry="6" fill="#FF48B0" opacity=".85" />
      <path d="M96 136q16 16 32 0" fill="none" stroke="#141414" strokeWidth="4.5" strokeLinecap="round" />
      <path d="M34 120q-22-8-18-38" fill="none" stroke="#141414" strokeWidth="6" strokeLinecap="round" />
      <path d="M188 116l14-22" stroke="#141414" strokeWidth="6" strokeLinecap="round" />
      <circle cx="210" cy="72" r="20" fill="#FFE800" fillOpacity=".55" stroke="#141414" strokeWidth="5" />
    </svg>
  );
}

export function Jarvis() {
  return (
    <svg className="tomo" width="250" height="300" viewBox="0 0 250 300" role="img" aria-label="Jarvis the masala jar, wearing an INS 330 label">
      <ellipse cx="125" cy="288" rx="70" ry="9" fill="#141414" opacity=".2" />
      <path d="M100 236v34M150 236v34" stroke="#141414" strokeWidth="7" strokeLinecap="round" />
      <path d="M76 276h34v-10H84zM140 276h34l-8-10h-26z" fill="#FF4F45" stroke="#141414" strokeWidth="4" strokeLinejoin="round" />
      <rect x="54" y="74" width="150" height="168" rx="26" fill="none" stroke="#0078BF" strokeWidth="5" />
      <rect x="48" y="70" width="150" height="168" rx="26" fill="#F3EFE6" stroke="#141414" strokeWidth="4.5" />
      <rect x="58" y="40" width="130" height="34" rx="8" fill="#FFE800" stroke="#141414" strokeWidth="4.5" />
      <path d="M74 40v34M94 40v34M114 40v34M134 40v34M154 40v34M174 40v34" stroke="#141414" strokeWidth="2.5" opacity=".5" />
      <circle cx="100" cy="112" r="16" fill="#FFFFFF" stroke="#141414" strokeWidth="4" /><circle cx="104" cy="115" r="7" fill="#141414" />
      <circle cx="146" cy="112" r="16" fill="#FFFFFF" stroke="#141414" strokeWidth="4" /><circle cx="150" cy="115" r="7" fill="#141414" />
      <path d="M110 144q13 12 26 0" fill="none" stroke="#141414" strokeWidth="4.5" strokeLinecap="round" />
      <rect x="68" y="164" width="110" height="56" rx="8" fill="#FF48B0" stroke="#141414" strokeWidth="4" transform="rotate(-4 123 192)" />
      <text x="123" y="200" textAnchor="middle" fontFamily="Dela Gothic One, sans-serif" fontSize="24" fill="#F3EFE6" transform="rotate(-4 123 192)">INS 330</text>
      <path d="M48 160q-30 0-34-30M198 160q30 6 36-24" fill="none" stroke="#141414" strokeWidth="6" strokeLinecap="round" />
    </svg>
  );
}

// ── Today's food facts ─────────────────────────────────────────────────────────
const FACTS_KEY = "ii.facts.v2"; // bumped: drop facts saved before the quote check
const STARTER_FACTS = [
  { text: "INS 330 is citric acid, the same acid found in lemons", source: "JECFA", url: null },
  { text: "Ingredients are listed heaviest first", source: "Label tip", url: null },
  { text: "Maltodextrin, dextrose and invert syrup are all sugars", source: "Label tip", url: null },
];
const istToday = () => new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);

export function FactsTicker() {
  const [live, setLive] = useState(false);
  const [facts, setFacts] = useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(FACTS_KEY) || "null");
      if (saved?.date === istToday() && saved.facts?.length) return saved.facts;
    } catch (_) { /* storage blocked */ }
    return STARTER_FACTS;
  });

  useEffect(() => {
    let alive = true;
    try {
      const saved = JSON.parse(localStorage.getItem(FACTS_KEY) || "null");
      if (saved?.date === istToday() && saved.live) return undefined; // today's live facts already here
    } catch (_) { /* ignore */ }
    fetch("/api/facts")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!alive || !d?.facts?.length) return;
        setFacts(d.facts);
        setLive(!!d.live);
        try { localStorage.setItem(FACTS_KEY, JSON.stringify({ date: istToday(), live: d.live, facts: d.facts })); } catch (_) { /* ignore */ }
      })
      .catch(() => {});
    return () => { alive = false; };
  }, []);

  const dateLabel = new Date().toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "Asia/Kolkata" });
  const row = (copy) => facts.map((f, i) => (
    <span className="mq-item" key={`${copy}-${i}`} aria-hidden={copy ? "true" : undefined}>
      <span className="mq-text">{f.text}</span>
      {f.url
        ? <a className="mq-src" href={f.url} target="_blank" rel="noopener noreferrer" tabIndex={copy ? -1 : undefined}>{f.source}</a>
        : <span className="mq-src">{f.source}</span>}
      <span className="mq-star" aria-hidden="true">✷</span>
    </span>
  ));

  return (
    <section className="mq" aria-label="Today's food facts">
      <div className="mq-tag">
        <span className="eyebrow">Today's food facts</span>
        <span className="hand" style={{ fontSize: 18, lineHeight: 1 }}>{dateLabel} · {live ? "fresh daily" : "checked facts"}</span>
      </div>
      <div className="mq-view">
        <div className="mq-track">{row(0)}{row(1)}</div>
      </div>
    </section>
  );
}

// ── Analyzing animation ────────────────────────────────────────────────────────
const STAGES = ["Spotting the product type…", "Checking FSSAI & EFSA records…", "Scoring every ingredient…"];

export function ScanLoader() {
  const [stage, setStage] = useState(0);
  useEffect(() => {
    const t1 = setTimeout(() => setStage(1), 1600);
    const t2 = setTimeout(() => setStage(2), 4200);
    return () => { clearTimeout(t1); clearTimeout(t2); };
  }, []);
  const bars = [["82%", "#FFE800", 0, 1], ["64%", "#FF48B0", .35, .6], ["90%", "#00A95C", .7, .55], ["58%", "#0078BF", 1.05, .5], ["74%", "#FFE800", 1.4, 1]];
  return (
    <div role="status" aria-live="polite" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div className="eyebrow">Reading your label…</div>
      <div style={{ position: "relative", display: "flex", flexDirection: "column", gap: 18, padding: "10px 0" }}>
        {bars.map(([w, c, d, o], i) => (
          <div className="bar" key={i} style={{ width: w }}>
            <i style={{ background: c, opacity: o, animationDelay: `${d}s` }} />
          </div>
        ))}
        <svg className="lens" width="64" height="64" viewBox="0 0 64 64" aria-hidden="true">
          <circle cx="26" cy="26" r="18" fill="#FFE800" fillOpacity=".45" stroke="#141414" strokeWidth="5" />
          <path d="M39 39l16 16" stroke="#141414" strokeWidth="7" strokeLinecap="round" />
        </svg>
      </div>
      <div className="display" style={{ fontSize: 26, lineHeight: 1.1 }}>{STAGES[stage]}</div>
      <div className="hand" style={{ fontSize: 22, color: "#4A4A4A" }}>hang tight, tomo is squinting at the small print.</div>
    </div>
  );
}

// ── Sample labels ──────────────────────────────────────────────────────────────
export const SAMPLES = [
  { id: "chips", name: "Masala chips", bg: "#FFE800", ghost: "#FF48B0",
    text: "Potato, Edible Vegetable Oil (Palmolein), Seasoning (Salt, Sugar, Spices & Condiments, Onion Powder, Garlic Powder, Flavour Enhancers (627, 631), Acidity Regulator (330), Anticaking Agent (551))",
    art: <svg style={{ inset: "14% 14% 26%" }} viewBox="0 0 100 100" fill="none" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M44 10c10 0 14 8 14 20 0 30-10 54-30 64" stroke="#FF48B0" transform="translate(5 4)" /><path d="M44 10c10 0 14 8 14 20 0 30-10 54-30 64" stroke="#141414" /><path d="M44 10c0-6 4-9 9-9" stroke="#00A95C" /></svg> },
  { id: "cola", name: "Fizzy cola", bg: "#0078BF",
    text: "Carbonated Water, Sugar, Acidity Regulator (338), Caffeine, Colour (150d), Natural Flavours",
    art: <svg style={{ inset: "12% 22% 26%" }} viewBox="0 0 60 100" fill="none" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M22 4h16v16c10 6 14 14 14 24v46a6 6 0 0 1-6 6H14a6 6 0 0 1-6-6V44c0-10 4-18 14-24z" stroke="#FFE800" transform="translate(4 3)" /><path d="M22 4h16v16c10 6 14 14 14 24v46a6 6 0 0 1-6 6H14a6 6 0 0 1-6-6V44c0-10 4-18 14-24z" stroke="#141414" /><path d="M8 58h44" stroke="#141414" /></svg> },
  { id: "biscuits", name: "Biscuits", bg: "#FF48B0",
    text: "Refined Wheat Flour (Maida), Sugar, Edible Vegetable Oil (Palm), Invert Sugar Syrup, Raising Agents (503(ii), 500(ii)), Milk Solids, Iodised Salt, Emulsifiers (322, 471), Dough Conditioner (223)",
    art: <svg style={{ inset: "16% 14% 28%" }} viewBox="0 0 100 80" fill="none" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="8" y="8" width="84" height="62" rx="8" stroke="#FFE800" transform="translate(5 4)" /><rect x="8" y="8" width="84" height="62" rx="8" stroke="#141414" /><path d="M28 28h.1M50 28h.1M72 28h.1M28 50h.1M50 50h.1M72 50h.1" stroke="#141414" strokeWidth="8" /></svg> },
  { id: "mango", name: "Mango drink", bg: "#00A95C",
    text: "Water, Sugar, Mango Pulp (19.5%), Acidity Regulator (330), Stabiliser (440), Antioxidant (300), Preservative (211), Colour (110)",
    art: <svg style={{ inset: "14% 18% 26%" }} viewBox="0 0 90 100" fill="none" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M46 18c24 0 36 22 30 46-6 24-30 34-50 24C8 78 6 50 18 34c7-10 16-16 28-16z" stroke="#FFE800" transform="translate(5 4)" /><path d="M46 18c24 0 36 22 30 46-6 24-30 34-50 24C8 78 6 50 18 34c7-10 16-16 28-16z" stroke="#141414" /><path d="M46 18c0-8 6-14 16-14-2 8-8 12-16 14z" stroke="#141414" /></svg> },
  { id: "cream", name: "Face cream", bg: "#F3EFE6",
    text: "Aqua, Glycerin, Cetearyl Alcohol, Niacinamide, Dimethicone, Glyceryl Stearate, Parfum, Phenoxyethanol, Methylparaben, Titanium Dioxide",
    art: <svg style={{ inset: "18% 14% 28%" }} viewBox="0 0 100 80" fill="none" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 30h76v38a6 6 0 0 1-6 6H18a6 6 0 0 1-6-6zM8 16h84v14H8z" stroke="#FF48B0" transform="translate(5 4)" /><path d="M12 30h76v38a6 6 0 0 1-6 6H18a6 6 0 0 1-6-6zM8 16h84v14H8z" stroke="#141414" /><path d="M30 50h40" stroke="#141414" /></svg> },
];

export function SampleTiles({ onPick }) {
  return (
    <section className="samples pad" aria-labelledby="samples-h">
      <div className="wrap">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", flexWrap: "wrap", gap: 8, marginBottom: 22 }}>
          <h2 id="samples-h" className="display" style={{ margin: 0, fontSize: "clamp(26px,3vw,38px)" }}>TRY A SAMPLE LABEL</h2>
          <span className="hand" style={{ fontSize: 22, color: "#3A3A3A" }}>no packet handy? pick one.</span>
        </div>
        <div className="tiles">
          {SAMPLES.map((s) => (
            <button key={s.id} className="tile" style={{ background: s.bg }} onClick={() => onPick(s)} aria-label={`Use the sample ${s.name} label`}>
              <div className="dots" style={{ position: "absolute", inset: 0, opacity: .45 }} aria-hidden="true" />
              {s.art}
              <span className="tile-label">{s.name.toUpperCase()}</span>
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}

// ── How / What / Where explainer ───────────────────────────────────────────────
const DECODE = {
  how: { title: "SNAP. FIX. READ.", aside: "crumpled packets welcome.", body: "Photograph the back of the pack. We straighten tilted photos, wash out creases and glare, and fix misreads like “lodised” before anything is analysed." },
  what: { title: "WHAT'S IN 330?", aside: "lemons, minus the lemon.", body: "INS 330 is citric acid, an acidity regulator found naturally in citrus fruit. JECFA sets no limit for it at normal use. Every code on your label is matched to records like this before the AI writes a word." },
  where: { title: "ON YOUR PHONE.", aside: "your photo stays with you.", body: "The label photo is read right in your browser. Only the ingredient text is sent for analysis, and the same label again loads instantly." },
};
const TILT = { how: -7, what: 0, where: 7 };

export function DecodeSection() {
  const [tab, setTab] = useState("what");
  const c = DECODE[tab];
  return (
    <section id="decode" className="decode pad" aria-labelledby="decode-h">
      <svg className="blob" viewBox="0 0 600 600" aria-hidden="true"><path d="M310 20c60 0 70 60 120 80s110 10 130 70-40 90-30 150 60 100 20 150-110 20-160 50-70 80-140 70-80-70-130-100S20 440 30 380s60-80 50-140S30 120 80 70s110 10 160-20 40-30 70-30z" fill="#FFE800" /></svg>
      <div className="wrap" style={{ position: "relative", display: "flex", flexWrap: "wrap", gap: 40, alignItems: "center" }}>
        <div style={{ flex: "1 1 420px", minWidth: 0, display: "flex", flexDirection: "column", alignItems: "flex-start", gap: 18 }}>
          <div role="tablist" aria-label="About Ingredient Intel" style={{ display: "flex", gap: 4, alignItems: "flex-end" }}>
            {Object.keys(DECODE).map((id) => (
              <button key={id} role="tab" aria-selected={tab === id} className={`dec-tab${tab === id ? " on" : ""}`}
                style={{ transform: `rotate(${TILT[id]}deg) translateY(${tab === id ? -6 : 0}px)` }} onClick={() => setTab(id)}>
                {id.toUpperCase()}
              </button>
            ))}
          </div>
          <h2 id="decode-h" className="display" style={{ margin: 0, fontSize: "clamp(38px,5vw,66px)", lineHeight: .95 }}>{c.title}</h2>
          <p className="hand" style={{ margin: 0, fontSize: 28, lineHeight: 1.1 }}>{c.aside}</p>
          <p style={{ margin: 0, maxWidth: 480, fontSize: 18, lineHeight: 1.6 }}>{c.body}</p>
        </div>
        <Jarvis />
      </div>
    </section>
  );
}
