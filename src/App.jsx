import { useState, useRef, useCallback, useMemo, useEffect } from "react";
import { loadProfile, saveProfile, evaluateProfile } from "./profile.js";
import { ProfileEditor, ProfileMatch } from "./ProfileUI.jsx";
import { loadCompare, saveCompare, MAX_COMPARE } from "./compare.js";
import { AddToCompare, CompareTray, CompareView } from "./CompareUI.jsx";
import { createWorker } from "tesseract.js";
import "./riso.css";
import { Tomo, FactsTicker, ScanLoader, SampleTiles, DecodeSection } from "./RisoParts.jsx";
import { preprocessImageFile } from "./ocrPreprocess.js";
import { correctOcrText } from "./ocrCorrect.js";
import ocrVocab from "./ocrVocab.json";

// Below this Tesseract confidence (0-100) the photo is cleaned up and read again.
const OCR_RETRY_CONFIDENCE = 85;

const SUPPORTED_LANGUAGES = [
  { code: "eng",     label: "English",    flag: "🇬🇧" },
  { code: "hin",     label: "Hindi",      flag: "🇮🇳" },
  { code: "fra",     label: "French",     flag: "🇫🇷" },
  { code: "deu",     label: "German",     flag: "🇩🇪" },
  { code: "spa",     label: "Spanish",    flag: "🇪🇸" },
  { code: "por",     label: "Portuguese", flag: "🇵🇹" },
  { code: "ita",     label: "Italian",    flag: "🇮🇹" },
  { code: "rus",     label: "Russian",    flag: "🇷🇺" },
  { code: "ara",     label: "Arabic",     flag: "🇸🇦" },
  { code: "chi_sim", label: "Chinese",    flag: "🇨🇳" },
  { code: "jpn",     label: "Japanese",   flag: "🇯🇵" },
  { code: "kor",     label: "Korean",     flag: "🇰🇷" },
];

const amazonSearchUrl = (productName, region = "in") =>
  `https://www.amazon.${region}/s?k=${encodeURIComponent(productName)}&tag=ingredientintel`;

// ── Local analysis cache: the same label analysed again on this device is free ──
// Bump the version whenever the analysis logic or data changes, so old saved results are ignored.
const CACHE_KEY = "ii.cache.v2";
const CACHE_MAX = 15;
const cacheKey = (text) => {
  const t = String(text || "").toLowerCase().replace(/\s+/g, " ").trim();
  let h = 5381;
  for (let i = 0; i < t.length; i++) h = ((h << 5) + h + t.charCodeAt(i)) | 0;
  return `a${(h >>> 0).toString(36)}${t.length}`;
};
const readCache = (key) => {
  try { const all = JSON.parse(localStorage.getItem(CACHE_KEY) || "{}"); return all[key]?.result || null; } catch (_) { return null; }
};
const writeCache = (key, result) => {
  try {
    const all = JSON.parse(localStorage.getItem(CACHE_KEY) || "{}");
    all[key] = { result, at: Date.now() };
    const keep = Object.entries(all).sort((a, b) => b[1].at - a[1].at).slice(0, CACHE_MAX);
    localStorage.setItem(CACHE_KEY, JSON.stringify(Object.fromEntries(keep)));
  } catch (_) { /* storage full or blocked: skip caching */ }
};

export default function IngredientAnalyzer() {
  const [input, setInput]               = useState("");
  const [imagePreview, setImagePreview] = useState(null);
  const [result, setResult]             = useState(null);
  const [loading, setLoading]           = useState(false);
  const [ocring, setOcring]             = useState(false);
  const [ocrProgress, setOcrProgress]   = useState(0);
  const [ocrStage, setOcrStage]         = useState("");
  const [ocrFixes, setOcrFixes]         = useState([]);   // automatic typo fixes, shown to the user
  const [ocrUncorrected, setOcrUncorrected] = useState(""); // text before those fixes, for Undo
  const [ocrLang, setOcrLang]           = useState("eng");
  const [showLangPicker, setShowLangPicker] = useState(false);
  const [error, setError]               = useState("");
  const [activeTab, setActiveTab]       = useState("overview");
  const [dragOver, setDragOver]         = useState(false);
  const fileRef = useRef();
  const [exporting, setExporting]       = useState(false);
  const [profile, setProfile]           = useState(loadProfile);
  const [showProfile, setShowProfile]   = useState(false);
  const [compareItems, setCompareItems] = useState(loadCompare);
  const [showCompare, setShowCompare]   = useState(false);
  const [resultKey, setResultKey]       = useState("");

  const profileEval = useMemo(() => evaluateProfile(result, profile), [result, profile]);
  const inCompare = compareItems.some((c) => c.id === resultKey);

  const updateProfile = (p) => { setProfile(p); saveProfile(p); setShowProfile(false); };
  const updateCompare = (list) => { setCompareItems(list); saveCompare(list); };
  const addToCompare = (name) => {
    if (!result || inCompare || compareItems.length >= MAX_COMPARE) return;
    const label = name || `Product ${compareItems.length + 1}`;
    updateCompare([...compareItems, { id: resultKey, name: label, addedAt: Date.now(), result }]);
  };
  const downloadComparison = async (rows, winner) => {
    try {
      const { exportComparisonPdf } = await import("./exportPdf.js");
      exportComparisonPdf(rows, winner);
    } catch (err) {
      setError("Couldn't create the PDF. Please try again.");
    }
  };
  const openCompare = () => { setShowCompare(true); setShowProfile(false); window.scrollTo({ top: 0, behavior: "smooth" }); };
  const openProfile = () => { setShowProfile(true); setShowCompare(false); window.scrollTo({ top: 0, behavior: "smooth" }); };

  // Loaded only when needed so the PDF library doesn't slow the first page load.
  const downloadPdf = async () => {
    if (!result) return;
    setExporting(true);
    try {
      const { exportReportPdf } = await import("./exportPdf.js");
      exportReportPdf(result, input, profileEval);
    } catch (err) {
      setError("Couldn't create the PDF. Please try again.");
    } finally {
      setExporting(false);
    }
  };

  // ── OCR ────────────────────────────────────────────────────────────────────
  const extractTextFromImage = async (file, lang = ocrLang) => {
    setOcring(true);
    setOcrProgress(0);
    setOcrStage("");
    setOcrFixes([]);
    setError("");
    try {
      const worker = await createWorker(lang, 1, {
        logger: (m) => {
          if (m.status === "recognizing text") setOcrProgress(Math.round(m.progress * 100));
        }
      });
      // 1. Read the photo as it is. Clear photos stop here.
      let { data } = await worker.recognize(file);
      // 2. Unsure? Even out shadows/glare, straighten it, and read again.
      if ((data.confidence ?? 0) < OCR_RETRY_CONFIDENCE) {
        setOcrStage("Photo looks creased or tilted, straightening it");
        setOcrProgress(0);
        const cleaned = await preprocessImageFile(file);
        if (cleaned !== file) {
          const { data: second } = await worker.recognize(cleaned);
          // Prefer the cleaned-up reading unless it is clearly less confident.
          if ((second.confidence ?? 0) >= (data.confidence ?? 0) - 3) data = second;
        }
      }
      await worker.terminate();
      const raw = data.text.replace(/\n+/g, " ").replace(/\s+/g, " ").trim();
      // 3. Fix typical misreads ("lodised" -> "Iodised", "33O" -> "330"). English only.
      const { text, fixes } = lang === "eng" ? correctOcrText(raw, ocrVocab) : { text: raw, fixes: [] };
      setInput(text);
      setOcrUncorrected(raw);
      setOcrFixes(fixes);
      setOcrProgress(100);
    } catch (err) {
      setError("OCR failed. Please type the ingredients manually.");
    } finally {
      setOcring(false);
      setOcrStage("");
    }
  };

  const handleImageUpload = useCallback((file) => {
    if (!file || !file.type.startsWith("image/")) return;
    const reader = new FileReader();
    reader.onload = () => setImagePreview(reader.result);
    reader.readAsDataURL(file);
    extractTextFromImage(file, ocrLang);
  }, [ocrLang]);

  const handleDrop = useCallback((e) => {
    e.preventDefault();
    setDragOver(false);
    handleImageUpload(e.dataTransfer.files[0]);
  }, [handleImageUpload]);

  const clearImage = (e) => {
    e.stopPropagation();
    setImagePreview(null);
    setInput("");
    setOcrProgress(0);
    setOcrFixes([]);
    if (fileRef.current) fileRef.current.value = "";
  };

  const handleLangChange = (code) => {
    setOcrLang(code);
    setShowLangPicker(false);
  };

  // ── Analyze ────────────────────────────────────────────────────────────────
  const analyze = async () => {
    if (!input.trim()) { setError("Please enter or extract an ingredient list first."); return; }
    setLoading(true); setError(""); setResult(null);
    const key = cacheKey(input);
    const cached = readCache(key);
    if (cached) {
      // Same label analysed before on this device: reuse it instead of another API call.
      setResult(cached); setResultKey(key); setActiveTab("overview"); setLoading(false);
      return;
    }
    try {
      const response = await fetch("/api/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: input.trim() })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Analysis failed");
      setResult(data);
      setResultKey(key);
      writeCache(key, data);
      setActiveTab("overview");
    } catch (err) {
      setError(err.message || "Something went wrong. Please try again.");
    } finally {
      setLoading(false);
    }
  };

  // ── Page helpers ───────────────────────────────────────────────────────────
  const panelRef = useRef(null);
  const textRef = useRef(null);
  useEffect(() => {
    // On phones the result panel sits below the button: bring it into view.
    if (loading && panelRef.current && window.innerWidth < 900) {
      panelRef.current.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, [loading]);
  const pickSample = (s) => {
    setInput(s.text); setImagePreview(null); setOcrFixes([]); setError("");
    if (fileRef.current) fileRef.current.value = "";
    document.getElementById("scan")?.scrollIntoView({ behavior: "smooth" });
    setTimeout(() => textRef.current?.focus({ preventScroll: true }), 400);
  };
  const seeReport = () => document.getElementById("report")?.scrollIntoView({ behavior: "smooth" });

  // ── Style helpers (riso inks) ──────────────────────────────────────────────
  const scoreColor   = (s) => s >= 70 ? "#00864A" : s >= 40 ? "#A86B00" : "#C2185B";
  const stampColor   = (s) => s >= 70 ? "#00A95C" : s >= 40 ? "#0078BF" : "#C2185B";
  const flagDot      = (f) => f === "green" ? "#00A95C" : f === "yellow" ? "#E0A800" : "#E0115F";
  const flagBg       = (f) => f === "green" ? "#E3F4EA" : f === "yellow" ? "#FFF6C2" : "#FDE3EE";
  const kpiColor     = (l) => l === "good" ? "#00864A" : l === "warning" ? "#A86B00" : "#C2185B";
  const kpiBg        = (l) => l === "good" ? "#E3F4EA" : l === "warning" ? "#FFF6C2" : "#FDE3EE";
  const suitIcon     = (v) => v === true ? "✓" : v === false ? "✗" : "—";
  const suitColor    = (v) => v === true ? "#00864A" : v === false ? "#C2185B" : "#6B6B6B";
  const processColor = (level) => {
    if (level?.includes("Ultra"))    return { background: "#FDE3EE", color: "#9B1048" };
    if (level?.includes("Highly"))   return { background: "#FFE9D6", color: "#8A4500" };
    if (level?.includes("Moderate")) return { background: "#FFF6C2", color: "#6B5200" };
    return { background: "#E3F4EA", color: "#00653A" };
  };
  const productIcon  = (t) => ({ food:"🍽️", beverage:"🥤", cosmetic:"💄", supplement:"💊", medicine:"🏥", other:"📦" }[t] || "📦");

  const selectedLang = SUPPORTED_LANGUAGES.find(l => l.code === ocrLang);

  const ScoreRing = ({ score, label }) => {
    const r = 32, size = 80, circ = 2 * Math.PI * r;
    const color = scoreColor(score);
    return (
      <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 6 }}>
        <svg width={size} height={size} style={{ transform: "rotate(-90deg)" }} role="img" aria-label={`${label} score ${score} out of 100`}>
          <circle cx={40} cy={40} r={r} fill="none" stroke="#E2DCCD" strokeWidth="8" />
          <circle cx={40} cy={40} r={r} fill="none" stroke={color} strokeWidth="8"
            strokeDasharray={`${(score/100)*circ} ${circ}`} strokeLinecap="round"
            style={{ transition: "stroke-dasharray 1s cubic-bezier(.4,0,.2,1)" }} />
          <text x={40} y={40} fill="#141414" fontSize="20"
            textAnchor="middle" dominantBaseline="middle"
            style={{ transform:"rotate(90deg)", transformOrigin:"40px 40px", fontFamily:"var(--display)" }}>
            {score}
          </text>
        </svg>
        <span className="eyebrow" style={{ fontSize: 11 }}>{label}</span>
      </div>
    );
  };

  const tabs = [
    { id:"overview",     label:"Overview"   },
    { id:"kpis",         label:"KPIs"        },
    { id:"ingredients",  label:"Ingredients" },
    { id:"advice",       label:"Advice"      },
    ...(result?.alternatives?.length > 0 ? [{ id:"alternatives", label:"Alternatives" }] : [])
  ];

  const verified = (result?.ingredients || []).filter((i) => i.officialSource);
  const unverifiedCount = (result?.ingredients || []).length - verified.length;
  const sub = { fontSize: 13, color: "#4A4A4A", lineHeight: 1.5 };
  const noteBox = (bg) => ({ fontSize: 13, lineHeight: 1.55, background: bg, border: "1.5px solid #141414", borderRadius: 10, padding: "7px 11px" });

  return (
    <div className="ii" style={{ minHeight: "100vh", background: "var(--paper)", color: "var(--ink)", overflowX: "hidden" }}>

      {/* ── Hero ─────────────────────────────────────────────────────────── */}
      <header className="hero pad">
        <div className="dots" style={{ position: "absolute", inset: 0, opacity: .35 }} aria-hidden="true" />
        <div className="wrap hero-row">
          <nav className="hero-nav" aria-label="Main">
            <a className="pill" href="#scan" style={{ transform: "rotate(-8deg)" }}>SCAN</a>
            <a className="pill" href="#decode" style={{ transform: "rotate(5deg)", marginLeft: 18 }}>DECODE</a>
            <button className="pill" onClick={openCompare} disabled={compareItems.length === 0}
              style={{ transform: "rotate(-4deg)", marginLeft: 6 }}>
              COMPARE{compareItems.length ? ` (${compareItems.length})` : ""}
            </button>
            <button className="pill on" onClick={openProfile} style={{ transform: "rotate(7deg)", marginLeft: 22 }}>
              {profile.selected.length ? `MY PROFILE · ${profile.selected.length}` : "MY PROFILE"}
            </button>
          </nav>
          <div className="hero-title">
            <h1 className="display">INGREDIENT<br />INTEL</h1>
            <p style={{ margin: "20px 0 0", font: "800 clamp(13px,1.6vw,19px) var(--body)", letterSpacing: ".22em" }}>• THE LABEL-DECODING KITCHEN •</p>
            <p className="hand" style={{ margin: "12px auto 0", maxWidth: 480, fontSize: 24, lineHeight: 1.25, color: "#3A3A3A" }}>
              snap the back of the pack. we'll tell you what's actually in there.
            </p>
          </div>
          <Tomo />
        </div>
      </header>

      <FactsTicker />

      {(showProfile || showCompare) && (
        <div className="pad" style={{ paddingTop: 28, paddingBottom: 8 }}>
          <div className="wrap" style={{ maxWidth: 760 }}>
            {showProfile && <ProfileEditor profile={profile} onSave={updateProfile} onClose={() => setShowProfile(false)} />}
            {showCompare && (
              <CompareView items={compareItems} profile={profile}
                onRemove={(id) => updateCompare(compareItems.filter((c) => c.id !== id))}
                onClear={() => { updateCompare([]); setShowCompare(false); }}
                onClose={() => setShowCompare(false)}
                onDownload={downloadComparison} />
            )}
          </div>
        </div>
      )}

      {/* ── Analyzer ─────────────────────────────────────────────────────── */}
      <section id="scan" className="analyzer pad" aria-labelledby="scan-h">
        <div className="wrap an-row">
          <div className="an-col">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
              <h2 id="scan-h" className="display" style={{ margin: 0, fontSize: "clamp(32px,4vw,52px)", lineHeight: 1, color: "var(--yellow)" }}>SCAN A LABEL</h2>
              <div style={{ position: "relative" }}>
                <button onClick={() => setShowLangPicker(v => !v)} aria-haspopup="menu" aria-expanded={showLangPicker}
                  style={{ display: "flex", alignItems: "center", gap: 6, minHeight: 40, padding: "0 12px", borderRadius: 999, border: "2px solid #5B6B62", background: "transparent", color: "var(--paper)", fontSize: 13, fontWeight: 600, cursor: "pointer" }}>
                  <span aria-hidden="true">{selectedLang?.flag}</span> Label language: {selectedLang?.label} <span aria-hidden="true" style={{ fontSize: 9 }}>▼</span>
                </button>
                {showLangPicker && (
                  <div className="lang-menu" role="menu">
                    {SUPPORTED_LANGUAGES.map(lang => (
                      <button key={lang.code} role="menuitemradio" aria-checked={lang.code === ocrLang} onClick={() => handleLangChange(lang.code)}>
                        <span aria-hidden="true">{lang.flag}</span>{lang.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {imagePreview ? (
              <div style={{ position: "relative", borderRadius: 18, overflow: "hidden", border: "2px solid #34423A", background: "var(--night-2)" }}>
                <img src={imagePreview} alt="Your label photo" style={{ width: "100%", maxHeight: 220, objectFit: "contain", display: "block" }} />
                {ocring && (
                  <div style={{ position: "absolute", inset: 0, background: "rgba(22,32,27,0.82)", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 10, padding: 16, textAlign: "center" }}>
                    <div style={{ fontSize: 14, fontWeight: 600 }}>{ocrStage ? `${ocrStage}…` : `Reading ${selectedLang?.label} text…`} {ocrProgress}%</div>
                    <div style={{ width: "70%", height: 8, background: "rgba(255,255,255,0.15)", borderRadius: 10, overflow: "hidden" }}>
                      <div style={{ width: `${ocrProgress}%`, height: "100%", background: "var(--yellow)", transition: "width 0.3s" }} />
                    </div>
                  </div>
                )}
                {!ocring && <button onClick={clearImage} aria-label="Remove photo" style={{ position: "absolute", top: 8, right: 8, background: "var(--paper)", color: "var(--ink)", border: "2px solid var(--ink)", borderRadius: "50%", width: 40, height: 40, cursor: "pointer", fontSize: 16, fontWeight: 800 }}>✕</button>}
              </div>
            ) : (
              <button type="button" className={`drop${dragOver ? " over" : ""}`}
                onDrop={handleDrop}
                onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
                onDragLeave={() => setDragOver(false)}
                onClick={() => !ocring && fileRef.current.click()}>
                <svg width="44" height="44" viewBox="0 0 40 40" fill="none" stroke="#FFE800" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="4" y="10" width="32" height="24" rx="5"/><circle cx="20" cy="22" r="7"/><path d="M14 10l3-5h6l3 5"/></svg>
                <span>
                  <span style={{ display: "block", fontWeight: 800, fontSize: 16 }}>Drop a photo or tap to scan</span>
                  <span style={{ display: "block", fontSize: 14, color: "#B7C2BB", marginTop: 3 }}>Creased packet? We'll straighten it.</span>
                </span>
              </button>
            )}
            <input ref={fileRef} type="file" accept="image/*" style={{ display: "none" }} onChange={(e) => handleImageUpload(e.target.files[0])} />

            <label htmlFor="ingredients" className="eyebrow" style={{ color: "#B7C2BB" }}>
              {imagePreview ? "Text we read — check and edit" : "Or paste the ingredients"}
            </label>
            <textarea id="ingredients" ref={textRef} className="field"
              value={input} onChange={(e) => { setInput(e.target.value); if (ocrFixes.length) setOcrFixes([]); }}
              placeholder="e.g. Water, Sugar, Acidity Regulator (330), Preservative (211)… or Aqua, Glycerin, Niacinamide…"
              rows={5} readOnly={ocring} />
            {ocring && !imagePreview && <div style={{ fontSize: 13, color: "var(--yellow)", fontWeight: 600 }}>{ocrStage || `Reading ${selectedLang?.label} text…`} {ocrProgress}%</div>}
            {!ocring && ocrFixes.length > 0 && (
              <div style={{ fontSize: 13, color: "#D6DED9", lineHeight: 1.5 }}>
                Fixed {ocrFixes.length} likely misread{ocrFixes.length > 1 ? "s" : ""}: {ocrFixes.map(f => `${f.from} → ${f.to}`).join(", ")}{" "}
                <button onClick={() => { setInput(ocrUncorrected); setOcrFixes([]); }}
                  style={{ border: "none", background: "none", color: "var(--yellow)", fontWeight: 800, cursor: "pointer", padding: 0, fontSize: 13, textDecoration: "underline" }}>
                  Undo
                </button>
              </div>
            )}
            <div>
              <button className="push" onClick={analyze} disabled={loading || ocring}>
                {loading ? "ANALYZING…" : ocring ? `READING… ${ocrProgress}%` : "ANALYZE IT"}
              </button>
            </div>
            {error && <div role="alert" style={{ color: "#FFB3C7", fontSize: 14, fontWeight: 600 }}>{error}</div>}
          </div>

          <div className="panel" ref={panelRef} aria-live="polite">
            {loading && <ScanLoader />}
            {!loading && result && (
              <div className="fade-up" style={{ display: "flex", flexDirection: "column", gap: 18 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 20, flexWrap: "wrap" }}>
                  <div className="stamp" style={{ background: stampColor(result.overallScore) }}>
                    <span className="display" style={{ fontSize: 44, lineHeight: 1 }}>{result.overallScore}</span>
                    <span className="eyebrow" style={{ fontSize: 10 }}>out of 100</span>
                  </div>
                  <div style={{ flex: "1 1 200px", minWidth: 0 }}>
                    <div className="eyebrow" style={{ color: "#4A4A4A" }}>{result.productType} · {result.processingLevel}</div>
                    <div style={{ fontSize: 19, fontWeight: 800, lineHeight: 1.3, marginTop: 6 }}>{result.verdict}</div>
                  </div>
                </div>
                {result.groundingSummary && (
                  <div style={{ fontWeight: 600, fontSize: 15, background: "var(--yellow)", border: "2px solid var(--ink)", borderRadius: 12, padding: "10px 14px" }}>
                    {result.groundingSummary.verifiedCount} of {result.groundingSummary.totalCount} ingredients checked against official records
                  </div>
                )}
                <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
                  {verified.slice(0, 4).map((ing, i) => (
                    <span key={i} className="sticker" style={{ background: "#9EE0B9", transform: `rotate(${[-3, 2, -1, 3][i]}deg)` }}>
                      {ing.name} <b style={{ fontWeight: 800 }}>VERIFIED</b>
                    </span>
                  ))}
                  {unverifiedCount > 0 && (
                    <span className="sticker" style={{ background: "var(--paper)", borderStyle: "dashed", transform: "rotate(2deg)" }}>
                      {verified.length ? `+${unverifiedCount} more` : `${unverifiedCount} ingredients`} · AI-assessed
                    </span>
                  )}
                </div>
                <div><button className="pill" onClick={seeReport}>SEE FULL REPORT ↓</button></div>
              </div>
            )}
            {!loading && !result && (
              <div style={{ display: "flex", flexDirection: "column", alignItems: "center", textAlign: "center", gap: 12, paddingTop: 10 }}>
                <Tomo className="" width={150} height={176} />
                <div className="display" style={{ fontSize: 26, lineHeight: 1.1 }}>YOUR RESULTS LAND HERE</div>
                <p style={{ ...sub, margin: 0, maxWidth: 360 }}>Scan or paste a list, then hit Analyze. Every additive code is matched to official records first.</p>
              </div>
            )}
          </div>
        </div>
      </section>

      {/* ── Full report ──────────────────────────────────────────────────── */}
      {result && !loading && (
        <section id="report" className="report pad fade-up" aria-labelledby="report-h">
          <div className="wrap" style={{ maxWidth: 900 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10, marginBottom: 16 }}>
              <h2 id="report-h" className="display" style={{ margin: 0, fontSize: "clamp(28px,3.4vw,42px)" }}>THE FULL REPORT</h2>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                <AddToCompare inList={inCompare} full={compareItems.length >= MAX_COMPARE} count={compareItems.length} onAdd={addToCompare} onOpen={openCompare} />
                <button className="pill" onClick={downloadPdf} disabled={exporting}>
                  {exporting ? "PREPARING PDF…" : "DOWNLOAD PDF"}
                </button>
              </div>
            </div>

            <div className="card" style={{ display: "flex", alignItems: "center", gap: 12, background: "var(--paper)" }}>
              <span style={{ fontSize: 24 }} aria-hidden="true">{productIcon(result.productType)}</span>
              <div>
                <div className="eyebrow">{result.productType} detected</div>
                <div style={{ ...sub, marginTop: 2 }}>{result.analysisContext}</div>
              </div>
            </div>

            <ProfileMatch evaluation={profileEval} onEdit={openProfile} />

            <div className="card">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, flexWrap: "wrap", marginBottom: 16 }}>
                <div style={{ flex: "1 1 260px", fontSize: 16, lineHeight: 1.5, fontWeight: 600 }}>{result.verdict}</div>
                <span style={{ ...processColor(result.processingLevel), fontSize: 11, fontWeight: 800, padding: "6px 12px", borderRadius: 999, border: "1.5px solid var(--ink)", letterSpacing: ".08em", textTransform: "uppercase", whiteSpace: "nowrap" }}>
                  {result.processingLevel}
                </span>
              </div>
              <div style={{ display: "flex", justifyContent: "space-around", flexWrap: "wrap", gap: 12, paddingTop: 16, borderTop: "2px dashed #D6CFBF" }}>
                <ScoreRing score={result.overallScore}    label="Overall" />
                <ScoreRing score={result.safetyScore}     label="Safety"  />
                <ScoreRing score={result.processingScore} label="Natural" />
              </div>
            </div>

            <div className="card">
              <div className="eyebrow" style={{ marginBottom: 12 }}>Suitability</div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(150px,1fr))", gap: 8 }}>
                {Object.entries(result.suitableFor || {}).map(([key, val]) => (
                  <div key={key} style={{ display: "flex", alignItems: "center", gap: 10, padding: "10px 12px", borderRadius: 12, background: "var(--paper)", border: "1.5px solid var(--ink)" }}>
                    <span style={{ fontSize: 17, fontWeight: 800, color: suitColor(val) }}>{suitIcon(val)}</span>
                    <span style={{ fontSize: 14, fontWeight: 600, textTransform: "capitalize" }}>{key.replace(/([A-Z])/g, " $1").trim()}</span>
                  </div>
                ))}
              </div>
            </div>

            <div className="card" style={{ padding: 0 }}>
              <div className="tabbar" role="tablist" aria-label="Report sections">
                {tabs.map(tab => (
                  <button key={tab.id} role="tab" aria-selected={activeTab === tab.id} className={`tab-btn${activeTab === tab.id ? " on" : ""}`} onClick={() => setActiveTab(tab.id)}>
                    {tab.label}
                  </button>
                ))}
              </div>

              <div style={{ padding: 16 }}>
                {activeTab === "overview" && (
                  <div className="fade-up" key="overview">
                    {result.positives?.length > 0 && (
                      <div style={{ marginBottom: 16 }}>
                        <div className="eyebrow" style={{ color: "#00653A", marginBottom: 8 }}>Positives</div>
                        {result.positives.map((p, i) => (
                          <div key={i} style={{ ...noteBox("#E3F4EA"), marginBottom: 6, fontSize: 14 }}>{p}</div>
                        ))}
                      </div>
                    )}
                    {result.concerns?.length > 0 && (
                      <div>
                        <div className="eyebrow" style={{ color: "#9B1048", marginBottom: 8 }}>Concerns</div>
                        {result.concerns.map((c, i) => (
                          <div key={i} style={{ ...noteBox("#FDE3EE"), marginBottom: 6, fontSize: 14 }}>{c}</div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {activeTab === "kpis" && (
                  <div className="fade-up" key="kpis">
                    <div className="eyebrow" style={{ marginBottom: 12 }}>Key indicators · {result.productType}</div>
                    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(160px,1fr))", gap: 8 }}>
                      {result.kpis?.map((kpi, i) => (
                        <div key={i} className="lift" style={{ padding: 12, borderRadius: 14, background: kpiBg(kpi.level), border: "1.5px solid var(--ink)" }}>
                          <div className="eyebrow" style={{ fontSize: 10, marginBottom: 4, color: "#4A4A4A" }}>{kpi.label}</div>
                          <div style={{ fontSize: 19, fontWeight: 800, color: kpiColor(kpi.level), marginBottom: 4 }}>{kpi.value}</div>
                          <div style={{ fontSize: 12, color: "#4A4A4A", lineHeight: 1.45 }}>{kpi.note}</div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {activeTab === "ingredients" && (
                  <div className="fade-up" key="ingredients">
                    <div style={{ display: "flex", gap: 14, marginBottom: 14, flexWrap: "wrap" }}>
                      {["green", "yellow", "red"].map(f => (
                        <div key={f} style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13, fontWeight: 600 }}>
                          <span style={{ width: 11, height: 11, borderRadius: "50%", background: flagDot(f), border: "1.5px solid var(--ink)" }} />
                          {f === "green" ? "Safe" : f === "yellow" ? "Moderate" : "Concern"} ({result.ingredients?.filter(i => i.flag === f).length})
                        </div>
                      ))}
                    </div>
                    {result.ingredients?.map((ing, i) => (
                      <div key={i} className="ing-card" style={{ padding: "12px 14px", borderRadius: 14, marginBottom: 10, background: flagBg(ing.flag), border: "1.5px solid var(--ink)" }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6, flexWrap: "wrap" }}>
                          <span style={{ width: 10, height: 10, borderRadius: "50%", background: flagDot(ing.flag), border: "1.5px solid var(--ink)", flexShrink: 0 }} />
                          <span style={{ fontSize: 15, fontWeight: 800 }}>{ing.name}</span>
                          <span style={{ fontSize: 11, fontWeight: 600, color: "#4A4A4A", marginLeft: "auto" }}>{ing.category}</span>
                        </div>
                        <div style={{ marginBottom: 6 }}>
                          {ing.officialSource ? (
                            <span title={ing.officialSourceDetails?.sourceLinks?.map(s => s.body).join(", ")}
                              style={{ display: "inline-flex", fontSize: 11, fontWeight: 800, background: "#9EE0B9", border: "1.5px solid var(--ink)", borderRadius: 999, padding: "2px 9px" }}>
                              ✓ VERIFIED · {Object.keys(ing.officialSourceDetails?.regulatory || {}).filter(k => ing.officialSourceDetails.regulatory[k]).join(" / ")}
                            </span>
                          ) : (
                            <span style={{ display: "inline-flex", fontSize: 11, fontWeight: 800, background: "var(--paper)", border: "1.5px dashed var(--ink)", borderRadius: 999, padding: "2px 9px" }}>
                              AI-ASSESSED · no official record matched
                            </span>
                          )}
                        </div>
                        <div style={{ ...sub, fontSize: 12, marginBottom: 4 }}>{ing.flagReason}</div>
                        <div style={{ fontSize: 14, lineHeight: 1.55 }}>{ing.healthImpact}</div>
                        {ing.officialSource && ing.officialSourceDetails?.knownConcerns && (
                          <div style={{ marginTop: 8 }}>
                            <div className="eyebrow" style={{ fontSize: 10, marginBottom: 4 }}>Regulatory note</div>
                            <div style={noteBox("#FBF8F1")}>{ing.officialSourceDetails.knownConcerns}</div>
                          </div>
                        )}
                        {ing.composition && (
                          <div style={{ marginTop: 8 }}>
                            <div className="eyebrow" style={{ fontSize: 10, marginBottom: 4 }}>What it's made of</div>
                            <div style={noteBox("#FBF8F1")}>{ing.composition}</div>
                          </div>
                        )}
                        {ing.sideEffects && (
                          <div style={{ marginTop: 8 }}>
                            <div className="eyebrow" style={{ fontSize: 10, marginBottom: 4 }}>Known side effects</div>
                            <div style={noteBox("#FBF8F1")}>{ing.sideEffects}</div>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {activeTab === "advice" && (
                  <div className="fade-up" key="advice">
                    <div className="eyebrow" style={{ marginBottom: 12 }}>Recommendations</div>
                    {result.recommendations?.map((r, i) => (
                      <div key={i} style={{ display: "flex", gap: 12, marginBottom: 10, ...noteBox("#E6F1FA"), fontSize: 14 }}>
                        <span className="display" style={{ color: "var(--blue)", minWidth: 22 }}>{i + 1}</span>
                        <span>{r}</span>
                      </div>
                    ))}
                  </div>
                )}

                {activeTab === "alternatives" && (
                  <div className="fade-up" key="alternatives">
                    <div className="eyebrow" style={{ marginBottom: 4 }}>Cleaner alternatives</div>
                    <div style={{ ...sub, marginBottom: 14 }}>Suggested because the overall score is below 70</div>
                    {result.alternatives?.map((alt, i) => (
                      <div key={i} className="lift" style={{ padding: 14, borderRadius: 14, marginBottom: 10, background: "#FFF6FB", border: "1.5px solid var(--ink)" }}>
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 8, marginBottom: 6 }}>
                          <span style={{ fontSize: 15, fontWeight: 800 }}>{alt.name}</span>
                          <span style={{ fontSize: 10, fontWeight: 800, background: alt.type === "brand" ? "var(--pink)" : "var(--blue)", color: "#fff", padding: "3px 9px", borderRadius: 999, textTransform: "uppercase", letterSpacing: ".08em", flexShrink: 0 }}>{alt.type}</span>
                        </div>
                        <div style={{ fontSize: 14, lineHeight: 1.55, marginBottom: 10 }}>{alt.reason}</div>
                        {alt.avoids?.length > 0 && (
                          <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 12 }}>
                            {alt.avoids.map((a, j) => (
                              <span key={j} style={{ fontSize: 11, fontWeight: 700, background: "#9EE0B9", border: "1.5px solid var(--ink)", borderRadius: 999, padding: "2px 9px" }}>avoids {a}</span>
                            ))}
                          </div>
                        )}
                        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                          <a href={amazonSearchUrl(alt.name, "in")} target="_blank" rel="noopener noreferrer" className="pill" style={{ minHeight: 38, fontSize: 11 }}>AMAZON INDIA</a>
                          <a href={amazonSearchUrl(alt.name, "com")} target="_blank" rel="noopener noreferrer" className="pill" style={{ minHeight: 38, fontSize: 11 }}>AMAZON GLOBAL</a>
                          <a href={`https://www.flipkart.com/search?q=${encodeURIComponent(alt.name)}`} target="_blank" rel="noopener noreferrer" className="pill" style={{ minHeight: 38, fontSize: 11 }}>FLIPKART</a>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        </section>
      )}

      <SampleTiles onPick={pickSample} />
      <DecodeSection />

      <footer className="footer pad">
        <span>Analysis by open models via Groq · Additive data: EFSA via <a href="https://world.openfoodfacts.org" target="_blank" rel="noopener noreferrer">Open Food Facts</a> (ODbL) · JECFA · FDA · FSSAI</span>
        <span>Shopping links open search results. Not medical advice: for clinical decisions, ask a qualified professional.</span>
      </footer>

      {!showCompare && <CompareTray count={compareItems.length} onOpen={openCompare} />}
    </div>
  );
}
