// Cleans up a label photo before OCR: evens out shadows and glare from wrinkles,
// straightens tilted text, flips light-on-dark labels, and sizes the text for
// Tesseract. The pixel functions are plain JS (testable outside the browser);
// preprocessImageFile() is the browser wrapper that uses a canvas.

const clamp = (v) => (v < 0 ? 0 : v > 255 ? 255 : v);

export function toGray(rgba, w, h) {
  const g = new Uint8ClampedArray(w * h);
  for (let i = 0, j = 0; i < g.length; i++, j += 4) {
    g[i] = (rgba[j] * 299 + rgba[j + 1] * 587 + rgba[j + 2] * 114) / 1000;
  }
  return g;
}

function percentile(gray, p) {
  const hist = new Uint32Array(256);
  const step = Math.max(1, Math.floor(gray.length / 200000));
  let n = 0;
  for (let i = 0; i < gray.length; i += step) { hist[gray[i]]++; n++; }
  let acc = 0;
  for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= n * p) return v; }
  return 255;
}

// Downscale by an integer factor (box average).
function shrink(gray, w, h, f) {
  const sw = Math.max(1, Math.floor(w / f)), sh = Math.max(1, Math.floor(h / f));
  const out = new Float32Array(sw * sh);
  for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
    let s = 0;
    for (let dy = 0; dy < f; dy++) {
      const row = (y * f + dy) * w + x * f;
      for (let dx = 0; dx < f; dx++) s += gray[row + dx];
    }
    out[y * sw + x] = s / (f * f);
  }
  return { data: out, w: sw, h: sh };
}

// Sliding-window max along rows then columns (separable), window 2r+1.
function maxFilter(src, w, h, r) {
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
  const pass = (get, set, len, lines) => {
    const q = new Int32Array(len);
    for (let l = 0; l < lines; l++) {
      let head = 0, tail = 0;
      for (let i = 0; i < len + r; i++) {
        if (i < len) {
          const v = get(l, i);
          while (tail > head && get(l, q[tail - 1]) <= v) tail--;
          q[tail++] = i;
        }
        const c = i - r;
        if (c >= 0) {
          while (q[head] < c - r) head++;
          set(l, c, get(l, q[head]));
        }
      }
    }
  };
  pass((y, x) => src[y * w + x], (y, x, v) => { tmp[y * w + x] = v; }, w, h);
  pass((x, y) => tmp[y * w + x], (x, y, v) => { out[y * w + x] = v; }, h, w);
  return out;
}

function boxBlur(src, w, h, r) {
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    let s = 0, n = 0;
    for (let x = -r; x < w + r; x++) {
      if (x + r < w && x + r >= 0) { s += src[y * w + x + r]; n++; }
      if (x - r - 1 >= 0) { s -= src[y * w + x - r - 1]; n--; }
      if (x >= 0 && x < w) tmp[y * w + x] = s / n;
    }
  }
  for (let x = 0; x < w; x++) {
    let s = 0, n = 0;
    for (let y = -r; y < h + r; y++) {
      if (y + r < h && y + r >= 0) { s += tmp[(y + r) * w + x]; n++; }
      if (y - r - 1 >= 0) { s -= tmp[(y - r - 1) * w + x]; n--; }
      if (y >= 0 && y < h) out[y * w + x] = s / n;
    }
  }
  return out;
}

// Divide out the paper's own brightness (shadows, glare, wrinkles) so text sits on
// an even white background, then stretch contrast.
export function flattenLighting(gray, w, h) {
  const f = Math.max(1, Math.round(Math.max(w, h) / 600));
  const small = shrink(gray, w, h, f);
  const r = Math.max(4, Math.round(Math.max(small.w, small.h) / 40));
  const bg = boxBlur(maxFilter(small.data, small.w, small.h, r), small.w, small.h, r);
  const out = new Uint8ClampedArray(w * h);
  for (let y = 0; y < h; y++) {
    const sy = Math.min(small.h - 1, Math.max(0, (y + 0.5) / f - 0.5));
    const y0 = Math.floor(sy), y1 = Math.min(small.h - 1, y0 + 1), fy = sy - y0;
    for (let x = 0; x < w; x++) {
      const sx = Math.min(small.w - 1, Math.max(0, (x + 0.5) / f - 0.5));
      const x0 = Math.floor(sx), x1 = Math.min(small.w - 1, x0 + 1), fx = sx - x0;
      const b =
        (bg[y0 * small.w + x0] * (1 - fx) + bg[y0 * small.w + x1] * fx) * (1 - fy) +
        (bg[y1 * small.w + x0] * (1 - fx) + bg[y1 * small.w + x1] * fx) * fy;
      out[y * w + x] = clamp((gray[y * w + x] / Math.max(b, 1)) * 255);
    }
  }
  const lo = percentile(out, 0.01), hi = 245;
  const span = Math.max(1, hi - lo);
  for (let i = 0; i < out.length; i++) out[i] = clamp(((out[i] - lo) / span) * 255);
  return out;
}

// Find the text angle (degrees) by testing which rotation makes the rows of dark
// pixels line up most sharply.
export function estimateSkew(gray, w, h, maxDeg = 20) {
  const f = Math.max(1, Math.round(Math.max(w, h) / 800));
  const small = shrink(gray, w, h, f);
  const thr = Math.min(140, percentile(Uint8ClampedArray.from(small.data), 0.5) - 40);
  const xs = [], ys = [];
  for (let y = 0; y < small.h; y++) for (let x = 0; x < small.w; x++) {
    if (small.data[y * small.w + x] < thr) { xs.push(x); ys.push(y); }
  }
  if (xs.length < 200) return 0;
  const stride = Math.max(1, Math.floor(xs.length / 30000));
  const diag = Math.ceil(Math.hypot(small.w, small.h));
  const score = (deg) => {
    const a = (deg * Math.PI) / 180, s = Math.sin(a), c = Math.cos(a);
    const bins = new Float32Array(2 * diag + 2);
    for (let i = 0; i < xs.length; i += stride) bins[Math.round(-xs[i] * s + ys[i] * c) + diag]++;
    let sq = 0;
    for (const b of bins) sq += b * b;
    return sq;
  };
  let best = 0, bestScore = -1;
  for (let d = -maxDeg; d <= maxDeg; d += 0.5) { const sc = score(d); if (sc > bestScore) { bestScore = sc; best = d; } }
  for (let d = best - 0.5; d <= best + 0.5; d += 0.1) { const sc = score(d); if (sc > bestScore) { bestScore = sc; best = d; } }
  return Math.round(best * 10) / 10;
}

// Rotate by -deg (to undo a measured tilt), growing the image to fit; new corners are white.
export function rotateGray(gray, w, h, deg) {
  const a = (-deg * Math.PI) / 180, s = Math.sin(a), c = Math.cos(a);
  const nw = Math.ceil(Math.abs(w * c) + Math.abs(h * s)), nh = Math.ceil(Math.abs(w * s) + Math.abs(h * c));
  const out = new Uint8ClampedArray(nw * nh).fill(255);
  const cx = w / 2, cy = h / 2, ncx = nw / 2, ncy = nh / 2;
  for (let y = 0; y < nh; y++) for (let x = 0; x < nw; x++) {
    const dx = x - ncx, dy = y - ncy;
    const sx = dx * c + dy * s + cx, sy = -dx * s + dy * c + cy;
    const x0 = Math.floor(sx), y0 = Math.floor(sy);
    if (x0 < 0 || y0 < 0 || x0 >= w - 1 || y0 >= h - 1) continue;
    const fx = sx - x0, fy = sy - y0, i = y0 * w + x0;
    out[y * nw + x] =
      (gray[i] * (1 - fx) + gray[i + 1] * fx) * (1 - fy) + (gray[i + w] * (1 - fx) + gray[i + w + 1] * fx) * fy;
  }
  return { data: out, w: nw, h: nh };
}

// Light text on a dark label? Even out the lighting on a small copy both ways and
// see which leaves more clean background: with the right polarity the background
// becomes white; with the wrong one the text strokes are taken for background.
export function isLightOnDark(gray, w, h) {
  const f = Math.max(1, Math.round(Math.max(w, h) / 500));
  const small = shrink(gray, w, h, f);
  const asIs = Uint8ClampedArray.from(small.data);
  const flipped = asIs.map((v) => 255 - v);
  const whiteShare = (g) => {
    const flat = flattenLighting(g, small.w, small.h);
    let n = 0;
    for (const v of flat) if (v > 200) n++;
    return n / flat.length;
  };
  return whiteShare(flipped) > whiteShare(asIs) + 0.05;
}

export function preprocessGray(gray, w, h) {
  let g = gray;
  // Light text on a dark label: flip so text is dark on light, as Tesseract expects.
  const inverted = isLightOnDark(g, w, h);
  if (inverted) { g = new Uint8ClampedArray(g.length); for (let i = 0; i < g.length; i++) g[i] = 255 - gray[i]; }
  g = flattenLighting(g, w, h);
  const angle = estimateSkew(g, w, h);
  let out = { data: g, w, h };
  if (Math.abs(angle) >= 0.5) out = rotateGray(g, w, h, angle);
  return { ...out, angle, inverted };
}

// Browser: File/Blob in, cleaned-up PNG Blob out (or the original file if anything fails).
export async function preprocessImageFile(file) {
  try {
    const bmp = await createImageBitmap(file);
    // Aim for text big enough for Tesseract without making huge photos slow.
    const longSide = Math.max(bmp.width, bmp.height);
    const scale = longSide > 2600 ? 2600 / longSide : longSide < 1400 ? Math.min(2, 1400 / longSide) : 1;
    const w = Math.round(bmp.width * scale), h = Math.round(bmp.height * scale);
    const canvas = document.createElement("canvas");
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(bmp, 0, 0, w, h);
    const res = preprocessGray(toGray(ctx.getImageData(0, 0, w, h).data, w, h), w, h);
    canvas.width = res.w; canvas.height = res.h;
    const img = ctx.createImageData(res.w, res.h);
    for (let i = 0, j = 0; i < res.data.length; i++, j += 4) {
      img.data[j] = img.data[j + 1] = img.data[j + 2] = res.data[i];
      img.data[j + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    return await new Promise((resolve) => canvas.toBlob((b) => resolve(b || file), "image/png"));
  } catch (_) {
    return file;
  }
}
