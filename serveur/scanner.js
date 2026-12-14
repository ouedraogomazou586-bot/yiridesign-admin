// YiriDesign — scanner HD sur TON serveur : bords de la page, page propre, lecture du texte (OCR).
// Chargé par detourage.js (route POST /detourage/scan). Aucune dépendance de plus que sharp ; la lecture du texte
// utilise le programme « tesseract » (apt install tesseract-ocr tesseract-ocr-fra tesseract-ocr-eng), s'il est installé.
"use strict";
const sharp = require("sharp");
const { execFile } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");

const WORK = +(process.env.SCAN_WORK || 2400);   // photo de travail (côté le plus long) : la page finale est redressée depuis cette photo
const OUT = +(process.env.SCAN_OUT || 2200);     // page finale (côté le plus long, jamais agrandie)
const OCRSIDE = +(process.env.SCAN_OCR || 2000); // la lecture du texte se fait sur une page d'au moins ce côté (agrandie si besoin)
const TESS = process.env.TESSERACT || "tesseract";
const TMP = fs.existsSync("/dev/shm") ? "/dev/shm" : os.tmpdir();

/* ---------------------------------------------------------------- bords de la page (à partir du masque) */
function largestBlob(bin, w, h) {
  const lab = new Int32Array(w * h), st = new Int32Array(w * h);
  let best = 0, bestId = 0, id = 0;
  for (let s = 0; s < w * h; s++) {
    if (!bin[s] || lab[s]) continue;
    id++; let sp = 0, cnt = 0; st[sp++] = s; lab[s] = id;
    while (sp) {
      const p = st[--sp]; cnt++; const x = p % w, y = (p - x) / w;
      if (x > 0 && bin[p - 1] && !lab[p - 1]) { lab[p - 1] = id; st[sp++] = p - 1; }
      if (x < w - 1 && bin[p + 1] && !lab[p + 1]) { lab[p + 1] = id; st[sp++] = p + 1; }
      if (y > 0 && bin[p - w] && !lab[p - w]) { lab[p - w] = id; st[sp++] = p - w; }
      if (y < h - 1 && bin[p + w] && !lab[p + w]) { lab[p + w] = id; st[sp++] = p + w; }
    }
    if (cnt > best) { best = cnt; bestId = id; }
  }
  return { lab, id: bestId, n: best };
}
function hull(pts) {
  const P = pts.slice().sort((a, b) => a.x - b.x || a.y - b.y);
  if (P.length < 3) return P;
  const cr = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lo = []; for (const p of P) { while (lo.length >= 2 && cr(lo[lo.length - 2], lo[lo.length - 1], p) <= 0) lo.pop(); lo.push(p); }
  const up = []; for (let i = P.length - 1; i >= 0; i--) { const p = P[i]; while (up.length >= 2 && cr(up[up.length - 2], up[up.length - 1], p) <= 0) up.pop(); up.push(p); }
  lo.pop(); up.pop(); return lo.concat(up);
}
function inter(p1, p2, p3, p4) {
  const d1x = p2.x - p1.x, d1y = p2.y - p1.y, d2x = p4.x - p3.x, d2y = p4.y - p3.y, den = d1x * d2y - d1y * d2x;
  if (Math.abs(den) < 1e-9) return null;
  const t = ((p3.x - p1.x) * d2y - (p3.y - p1.y) * d2x) / den;
  return { x: p1.x + t * d1x, y: p1.y + t * d1y };
}
// polygone convexe → quadrilatère qui l'enveloppe (on supprime le côté qui ajoute le moins de surface)
function reduceToQuad(h) {
  let P = h.slice();
  while (P.length > 4) {
    let best = -1, bp = null, ba = Infinity; const n = P.length;
    for (let i = 0; i < n; i++) {
      const a = P[(i - 1 + n) % n], b = P[i], c = P[(i + 1) % n], d = P[(i + 2) % n];
      const x = inter(a, b, c, d); if (!x) continue;
      const t1 = (x.x - a.x) * (b.x - a.x) + (x.y - a.y) * (b.y - a.y), l1 = (b.x - a.x) ** 2 + (b.y - a.y) ** 2;
      const t2 = (x.x - d.x) * (c.x - d.x) + (x.y - d.y) * (c.y - d.y), l2 = (c.x - d.x) ** 2 + (c.y - d.y) ** 2;
      if (t1 < l1 || t2 < l2) continue;
      const area = Math.abs((b.x - x.x) * (c.y - x.y) - (c.x - x.x) * (b.y - x.y)) / 2;
      if (area < ba) { ba = area; best = i; bp = x; }
    }
    if (best < 0) return null;
    const out = [], rm = (best + 1) % n;
    for (let k = 0; k < n; k++) { if (k === best) out.push(bp); else if (k === rm) continue; else out.push(P[k]); }
    P = out;
  }
  return P.length === 4 ? P : null;
}
function minRect(h) { // secours : rectangle de plus petite surface autour du polygone
  let best = null, ba = Infinity;
  for (let i = 0; i < h.length; i++) {
    const a = h[i], b = h[(i + 1) % h.length], L = Math.hypot(b.x - a.x, b.y - a.y) || 1, ux = (b.x - a.x) / L, uy = (b.y - a.y) / L;
    let mnx = Infinity, mxx = -Infinity, mny = Infinity, mxy = -Infinity;
    for (const p of h) { const s = (p.x - a.x) * ux + (p.y - a.y) * uy, t = -(p.x - a.x) * uy + (p.y - a.y) * ux; if (s < mnx) mnx = s; if (s > mxx) mxx = s; if (t < mny) mny = t; if (t > mxy) mxy = t; }
    const ar = (mxx - mnx) * (mxy - mny);
    if (ar < ba) { ba = ar; const f = (s, t) => ({ x: a.x + s * ux - t * uy, y: a.y + s * uy + t * ux }); best = [f(mnx, mny), f(mxx, mny), f(mxx, mxy), f(mnx, mxy)]; }
  }
  return best;
}
function orderQuad(P) {
  const cx = P.reduce((s, p) => s + p.x, 0) / 4, cy = P.reduce((s, p) => s + p.y, 0) / 4;
  const S = P.slice().sort((a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx)); // sens des aiguilles d'une montre (y vers le bas)
  let k = 0, m = Infinity; S.forEach((p, i) => { const v = p.x + p.y; if (v < m) { m = v; k = i; } });
  return [S[k], S[(k + 1) % 4], S[(k + 2) % 4], S[(k + 3) % 4]];
}
function qArea(q) { let a = 0; for (let i = 0; i < 4; i++) { const u = q[i], v = q[(i + 1) % 4]; a += u.x * v.y - v.x * u.y; } return Math.abs(a) / 2; }
function convexOk(q) {
  let sg = 0; for (let i = 0; i < 4; i++) { const a = q[i], b = q[(i + 1) % 4], c = q[(i + 2) % 4], z = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x); if (Math.abs(z) < 1e-6) return false; const s = z > 0 ? 1 : -1; if (!sg) sg = s; else if (s !== sg) return false; }
  return true;
}
// masque gris (0..255, w×h) → 4 coins dans les coordonnées du masque, ou null
function quadFromMask(m, w, h) {
  const k = Math.min(1, 480 / Math.max(w, h)), sw = Math.max(8, Math.round(w * k)), sh = Math.max(8, Math.round(h * k)), bin = new Uint8Array(sw * sh);
  for (let y = 0; y < sh; y++) { const yy = Math.min(h - 1, Math.floor(y / k)); for (let x = 0; x < sw; x++) bin[y * sw + x] = m[yy * w + Math.min(w - 1, Math.floor(x / k))] > 127 ? 1 : 0; }
  const { lab, id, n } = largestBlob(bin, sw, sh);
  if (!id || n < sw * sh * 0.08) return null;
  const pts = [];
  for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
    const p = y * sw + x; if (lab[p] !== id) continue;
    if (x === 0 || y === 0 || x === sw - 1 || y === sh - 1 || lab[p - 1] !== id || lab[p + 1] !== id || lab[p - sw] !== id || lab[p + sw] !== id) pts.push({ x: x + 0.5, y: y + 0.5 });
  }
  const H = hull(pts); if (H.length < 4) return null;
  let q = reduceToQuad(H) || minRect(H); if (!q) return null;
  q = orderQuad(q.map((p) => ({ x: p.x / k, y: p.y / k })));
  return { q, fill: n / (sw * sh) };
}

/* ---------------------------------------------------------------- affinage des bords sur la vraie photo */
function sample(g, w, h, x, y) {
  if (x < 0) x = 0; else if (x > w - 1.001) x = w - 1.001; if (y < 0) y = 0; else if (y > h - 1.001) y = h - 1.001;
  const x0 = x | 0, y0 = y | 0, fx = x - x0, fy = y - y0, i = y0 * w + x0;
  return (g[i] * (1 - fx) + g[i + 1] * fx) * (1 - fy) + (g[i + w] * (1 - fx) + g[i + w + 1] * fx) * fy;
}
function fitLine(P) { // moindres carrés orthogonaux : point + direction
  let mx = 0, my = 0; for (const p of P) { mx += p.x; my += p.y; } mx /= P.length; my /= P.length;
  let sxx = 0, syy = 0, sxy = 0; for (const p of P) { const dx = p.x - mx, dy = p.y - my; sxx += dx * dx; syy += dy * dy; sxy += dx * dy; }
  const th = 0.5 * Math.atan2(2 * sxy, sxx - syy); return { x: mx, y: my, dx: Math.cos(th), dy: Math.sin(th) };
}
function refineQuad(g, w, h, q) {
  const R = Math.max(4, Math.round(0.025 * Math.min(w, h))), cx = (q[0].x + q[1].x + q[2].x + q[3].x) / 4, cy = (q[0].y + q[1].y + q[2].y + q[3].y) / 4, lines = [];
  for (let i = 0; i < 4; i++) {
    const A = q[i], B = q[(i + 1) % 4], L = Math.hypot(B.x - A.x, B.y - A.y); if (L < 20) { lines.push(null); continue; }
    const ux = (B.x - A.x) / L, uy = (B.y - A.y) / L; let nx = -uy, ny = ux;
    if ((cx - A.x) * nx + (cy - A.y) * ny < 0) { nx = -nx; ny = -ny; }       // normale vers l'intérieur
    const N = 48, cand = [];
    for (let s = 0; s < N; s++) {
      const t = 0.08 + 0.84 * s / (N - 1), px = A.x + t * (B.x - A.x), py = A.y + t * (B.y - A.y);
      let bg = 0, bo = 0;
      for (let o = -R; o <= R; o++) {
        let a1 = 0, a2 = 0;
        for (let j = -1; j <= 1; j++) { const jx = px + ux * j * 2, jy = py + uy * j * 2; a1 += sample(g, w, h, jx + nx * (o + 2), jy + ny * (o + 2)); a2 += sample(g, w, h, jx + nx * (o - 2), jy + ny * (o - 2)); }
        const d = (a1 - a2) / 3; if (Math.abs(d) > Math.abs(bg)) { bg = d; bo = o; }
      }
      cand.push({ x: px + nx * bo, y: py + ny * bo, g: bg });
    }
    // un seul sens de contraste (papier plus clair ou plus foncé que le fond), assez net
    const pos = cand.filter((c) => c.g > 0).length, sg = pos >= cand.length / 2 ? 1 : -1;
    let P = cand.filter((c) => c.g * sg >= 8);
    if (P.length < N * 0.4) { lines.push(null); continue; }
    let ln = fitLine(P);
    for (let it = 0; it < 3 && P.length > 12; it++) {
      const res = P.map((p) => Math.abs((p.x - ln.x) * -ln.dy + (p.y - ln.y) * ln.dx)), srt = res.slice().sort((a, b) => a - b), med = srt[srt.length >> 1], lim = Math.max(1.2, 2.5 * med);
      const P2 = P.filter((p, k) => res[k] <= lim); if (P2.length < N * 0.35) break; P = P2; ln = fitLine(P);
    }
    // la droite doit rester presque parallèle au côté de départ
    if (Math.abs(ln.dx * uy - ln.dy * ux) > 0.09) { lines.push(null); continue; }
    lines.push(ln);
  }
  const out = q.map((p) => ({ x: p.x, y: p.y })), lim = 0.04 * Math.max(w, h);
  for (let i = 0; i < 4; i++) {
    const a = lines[(i + 3) % 4], b = lines[i]; if (!a || !b) continue;
    const x = inter({ x: a.x, y: a.y }, { x: a.x + a.dx, y: a.y + a.dy }, { x: b.x, y: b.y }, { x: b.x + b.dx, y: b.y + b.dy });
    if (x && Math.hypot(x.x - q[i].x, x.y - q[i].y) <= lim) out[i] = x;
  }
  return convexOk(out) && qArea(out) > qArea(q) * 0.8 && qArea(out) < qArea(q) * 1.25 ? out : q;
}

/* ---------------------------------------------------------------- redressement (perspective) */
function solve8(A, b) {
  const n = 8, M = A.map((r, i) => r.concat([b[i]]));
  for (let c = 0; c < n; c++) {
    let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-12) return null; [M[c], M[p]] = [M[p], M[c]];
    for (let r = c + 1; r < n; r++) { const f = M[r][c] / M[c][c]; for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k]; }
  }
  const x = new Array(n); for (let r = n - 1; r >= 0; r--) { let s = M[r][n]; for (let k = r + 1; k < n; k++) s -= M[r][k] * x[k]; x[r] = s / M[r][r]; }
  return x;
}
// vrai rapport largeur/hauteur de la page malgré la perspective (méthode de Zhang et He : la caméra est supposée au centre de la photo)
const FORMATS = [1.4142, 1.2941, 1.6471, 1.5858, 1.0]; // A4/A5, Lettre, Légal, carte (85,6×54), carré (hauteur / largeur)
function aspectPage(q, w, h) {
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const ew = Math.max(dist(q[0], q[1]), dist(q[3], q[2])), eh = Math.max(dist(q[0], q[3]), dist(q[1], q[2])), plat = ew / Math.max(1, eh);
  let est = plat;
  try {
    const u0 = w / 2, v0 = h / 2, m1 = [q[0].x - u0, q[0].y - v0, 1], m2 = [q[1].x - u0, q[1].y - v0, 1], m3 = [q[3].x - u0, q[3].y - v0, 1], m4 = [q[2].x - u0, q[2].y - v0, 1];
    const cr = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], dt = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const k2 = dt(cr(m1, m4), m3) / dt(cr(m2, m4), m3), k3 = dt(cr(m1, m4), m2) / dt(cr(m3, m4), m2);
    const n2 = [k2 * m2[0] - m1[0], k2 * m2[1] - m1[1], k2 * m2[2] - m1[2]], n3 = [k3 * m3[0] - m1[0], k3 * m3[1] - m1[1], k3 * m3[2] - m1[2]];
    const f2 = -(n2[0] * n3[0] + n2[1] * n3[1]) / (n2[2] * n3[2]);
    if (f2 > 100 && isFinite(f2)) {
      const nn = (n) => (n[0] * n[0] + n[1] * n[1]) / f2 + n[2] * n[2], r = Math.sqrt(nn(n2) / nn(n3));
      if (isFinite(r) && r > 0.2 && r < 5 && r / plat > 0.6 && r / plat < 1.7) est = r;
    }
  } catch (_) {}
  // si c'est un format connu (à 4 % près, en portrait ou en paysage), on le prend exactement
  for (const f of FORMATS) for (const r of [1 / f, f]) if (Math.abs(est / r - 1) < 0.04) return r;
  return est;
}
function warp(rgb, sw, sh, q, side, asp) {
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  let W = Math.max(dist(q[0], q[1]), dist(q[3], q[2])), H = Math.max(dist(q[0], q[3]), dist(q[1], q[2]));
  if (asp > 0) { // la plus grande dimension est conservée, l'autre suit le vrai format
    if (W / H > asp) H = W / asp; else W = H * asp;
  }
  const k = Math.min(1, side / Math.max(W, H, 1)); W = Math.max(8, Math.round(W * k)); H = Math.max(8, Math.round(H * k));
  const dst = [[0, 0], [W, 0], [W, H], [0, H]], A = [], b = [];
  for (let i = 0; i < 4; i++) { const X = dst[i][0], Y = dst[i][1], u = q[i].x, v = q[i].y; A.push([X, Y, 1, 0, 0, 0, -u * X, -u * Y]); b.push(u); A.push([0, 0, 0, X, Y, 1, -v * X, -v * Y]); b.push(v); }
  const m = solve8(A, b); if (!m) throw new Error("coins_invalides");
  const out = Buffer.alloc(W * H * 3);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const den = m[6] * x + m[7] * y + 1; let u = (m[0] * x + m[1] * y + m[2]) / den, v = (m[3] * x + m[4] * y + m[5]) / den;
    if (u < 0) u = 0; else if (u > sw - 1.001) u = sw - 1.001; if (v < 0) v = 0; else if (v > sh - 1.001) v = sh - 1.001;
    const x0 = u | 0, y0 = v | 0, fx = u - x0, fy = v - y0, p0 = (y0 * sw + x0) * 3, p1 = p0 + 3, p2 = p0 + sw * 3, p3 = p2 + 3, o = (y * W + x) * 3, w0 = (1 - fx) * (1 - fy), w1 = fx * (1 - fy), w2 = (1 - fx) * fy, w3 = fx * fy;
    out[o] = rgb[p0] * w0 + rgb[p1] * w1 + rgb[p2] * w2 + rgb[p3] * w3 + 0.5;
    out[o + 1] = rgb[p0 + 1] * w0 + rgb[p1 + 1] * w1 + rgb[p2 + 1] * w2 + rgb[p3 + 1] * w3 + 0.5;
    out[o + 2] = rgb[p0 + 2] * w0 + rgb[p1 + 2] * w1 + rgb[p2 + 2] * w2 + rgb[p3 + 2] * w3 + 0.5;
  }
  return { rgb: out, w: W, h: H };
}

/* ---------------------------------------------------------------- page propre : ombres effacées, fond blanc, texte net */
// fond du papier : grande valeur de chaque case (le texte sombre est ignoré). ch = 0,1,2 (couleur) ou -1 (luminosité)
function grille(rgb, w, h, ch, qq) {
  const cs = Math.max(8, Math.round(Math.max(w, h) / 150)), gw = Math.ceil(w / cs), gh = Math.ceil(h / cs), g = new Float32Array(gw * gh), buf = [];
  for (let gy = 0; gy < gh; gy++) for (let gx = 0; gx < gw; gx++) {
    buf.length = 0; const x1 = Math.min(w, (gx + 1) * cs), y1 = Math.min(h, (gy + 1) * cs);
    for (let y = gy * cs; y < y1; y += 2) for (let x = gx * cs; x < x1; x += 2) { const o = (y * w + x) * 3; buf.push(ch < 0 ? 0.299 * rgb[o] + 0.587 * rgb[o + 1] + 0.114 * rgb[o + 2] : rgb[o + ch]); }
    buf.sort((a, b) => a - b); g[gy * gw + gx] = buf[Math.min(buf.length - 1, Math.floor(buf.length * (qq || 0.9)))];
  }
  return { g, gw, gh, cs };
}
function lisser(F, rMax, rMoy, passMoy) { // dilatation (le texte disparaît du fond) puis moyenne (fond lisse)
  const { gw, gh } = F;
  const filt = (src, r, mode) => { const o = new Float32Array(gw * gh);
    for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) { let a = mode === "max" ? -1 : 0, c = 0;
      for (let j = -r; j <= r; j++) for (let i = -r; i <= r; i++) { const xx = Math.min(gw - 1, Math.max(0, x + i)), yy = Math.min(gh - 1, Math.max(0, y + j)), v = src[yy * gw + xx]; if (mode === "max") { if (v > a) a = v; } else { a += v; c++; } }
      o[y * gw + x] = mode === "max" ? a : a / c; }
    return o; };
  let g = F.g; g = filt(g, rMax, "max"); g = filt(g, rMax, "max"); for (let i = 0; i < (passMoy || 2); i++) g = filt(g, rMoy, "mean");
  return { g, gw, gh, cs: F.cs };
}
function bgAt(F, x, y) { // interpolation bilinéaire de la grille du fond
  const fx = Math.min(F.gw - 1, Math.max(0, (x + 0.5) / F.cs - 0.5)), fy = Math.min(F.gh - 1, Math.max(0, (y + 0.5) / F.cs - 0.5));
  const x0 = Math.min(F.gw - 2, fx | 0), y0 = Math.min(F.gh - 2, fy | 0), tx = fx - x0, ty = fy - y0, i = y0 * F.gw + x0, g = F.g;
  if (F.gw < 2 || F.gh < 2) return g[0];
  return (g[i] * (1 - tx) + g[i + 1] * tx) * (1 - ty) + (g[i + F.gw] * (1 - tx) + g[i + F.gw + 1] * tx) * ty;
}
// cases « étrangères » reliées au bord de la page : tissu, table, doigts, main (couleur très différente du papier ou beaucoup plus sombre)
function etranger(R, ref, ink) {
  const { gw, gh } = R[0], n = gw * gh, bad = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const r = [R[0].g[i] / ref[0], R[1].g[i] / ref[1], R[2].g[i] / ref[2]], mx = Math.max(r[0], r[1], r[2]), mn = Math.min(r[0], r[1], r[2]);
    if ((mx - mn > 0.2 || (r[0] + r[1] + r[2]) / 3 < 0.55) && !(ink && ink[i])) bad[i] = 1; // une case avec de l'écriture (page dans l'ombre) n'est pas de la table
  }
  const seen = new Uint8Array(n), st = [];
  const push = (x, y) => { const i = y * gw + x; if (bad[i] && !seen[i]) { seen[i] = 1; st.push(i); } };
  for (let x = 0; x < gw; x++) { push(x, 0); push(x, gh - 1); } for (let y = 0; y < gh; y++) { push(0, y); push(gw - 1, y); }
  while (st.length) { const i = st.pop(), x = i % gw, y = (i - x) / gw; if (x > 0) push(x - 1, y); if (x < gw - 1) push(x + 1, y); if (y > 0) push(x, y - 1); if (y < gh - 1) push(x, y + 1); }
  let cnt = 0; for (let i = 0; i < n; i++) cnt += seen[i];
  if (cnt > n * 0.45) return null; // trop grand : probablement une page très colorée, on ne touche à rien
  { // une zone « étrangère » qui contient de l'écriture (au moins 6 cases d'écriture à son contact) est du contenu de la page (bandeau de couleur, en-tête, tampon) et non de la table ou du tissu
    const lab = new Int32Array(n).fill(-1), prot = new Uint8Array(n); let nc = 0;
    for (let s0 = 0; s0 < n; s0++) {
      if (!seen[s0] || lab[s0] >= 0) continue;
      const comp = [s0]; lab[s0] = nc; const vu = new Set();
      for (let k = 0; k < comp.length; k++) { const i = comp[k], x = i % gw, y = (i - x) / gw;
        const nb = []; if (x > 0) nb.push(i - 1); if (x < gw - 1) nb.push(i + 1); if (y > 0) nb.push(i - gw); if (y < gh - 1) nb.push(i + gw);
        for (const j of nb) { if (seen[j] && lab[j] < 0) { lab[j] = nc; comp.push(j); } else if (!seen[j] && ink && ink[j]) vu.add(j); } }
      if (vu.size >= 6) for (const i of comp) { seen[i] = 0; prot[i] = 1; } // contient / touche de l'écriture : c'est la page
      nc++;
    }
    seen.prot = prot;
  }
  return seen;
}
// taches claires sur le papier (gras, rousseur, jaunissement) : zones larges, chaudes, claires ; les traits d'écriture (fins) disparaissent à l'ouverture
function masqueTaches(rgb, w, h, ref) {
  const f = 4, P = petit(rgb, w, h, f, ref), { sw, sh } = P, n = sw * sh; let b = new Uint8Array(n);
  for (let i = 0; i < n; i++) b[i] = P.lum[i] > 0.55 && P.sat[i] > 0.08 && P.warm[i] > 0.05 ? 1 : 0;
  b = boxMax(boxMin(b, sw, sh, 2), sw, sh, 2); let a = new Float32Array(n), any = 0; for (let i = 0; i < n; i++) { a[i] = b[i]; any += b[i]; }
  if (!any) return null;
  for (let it = 0; it < 3; it++) { const o = new Float32Array(n); for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) { let s = 0, c = 0; for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) { s += a[Math.min(sh - 1, Math.max(0, y + j)) * sw + Math.min(sw - 1, Math.max(0, x + i))]; c++; } o[y * sw + x] = s / c; } a = o; }
  return { a, a2: a, sw, sh, f };
}

// Bandes sombres le long du bord de la page (table, tissu, ombre de la tranche) : une rangée presque entièrement sombre au bord, puis les rangées voisines tant qu'elles le restent, sont effacées.
// Le texte, lui, ne forme jamais une bande continue sur le bord.
function bandesBord(NY, C, w, h) { // C : couleurs (3 canaux). Seules les bandes grises/noires sont du fond ; un bandeau de couleur (titre rouge, logo) est un élément du document.
  const M = new Uint8Array(w * h), lim = 125, neutre = (i) => { const r = C[i * 3], g = C[i * 3 + 1], b = C[i * 3 + 2], mx = Math.max(r, g, b); return mx <= 0 || (mx - Math.min(r, g, b)) / mx < 0.65; };
  const sides = [[true, 0], [true, 1], [false, 0], [false, 1]]; // [horizontal ?, opposé ?]
  for (const [hor, opp] of sides) {
    const len = hor ? w : h, depth = hor ? h : w, maxd = Math.floor(depth * 0.12);
    const frac = (d) => { let c = 0; for (let p = 0; p < len; p++) { const x = hor ? p : (opp ? w - 1 - d : d), y = hor ? (opp ? h - 1 - d : d) : p; if (NY[y * w + x] < lim && neutre(y * w + x)) c++; } return c / len; };
    if (frac(0) < 0.3 && frac(1) < 0.3 && frac(2) < 0.3) continue;
    let end = -1, gap = 0;
    for (let d = 0; d < maxd; d++) { if (frac(d) >= 0.12) { end = d; gap = 0; } else if (++gap > 3) break; }
    if (end < 0) continue; end = Math.min(maxd, end + 4);
    { let cl = 0, ct = 0, core = 0; for (let d = 0; d <= end; d++) if (frac(d) >= 0.5) core = d; const at = (p, d) => { const x = hor ? p : (opp ? w - 1 - d : d), y = hor ? (opp ? h - 1 - d : d) : p; return y * w + x; };
      for (let p = 0; p < len; p++) { let dk = 0; for (let d = 0; d <= core; d++) if (NY[at(p, d)] < lim) dk++; if (dk < (core + 1) * 0.5) continue; for (let d = 0; d <= core; d++) { ct++; if (NY[at(p, d)] > 200) cl++; } } // seulement sous l'emprise de la bande (le papier blanc à côté ne compte pas)
      if (ct && cl / ct > 0.08) continue; } // du texte clair dans la bande : c'est un bandeau du document
    for (let d = 0; d <= end; d++) for (let p = 0; p < len; p++) { const x = hor ? p : (opp ? w - 1 - d : d), y = hor ? (opp ? h - 1 - d : d) : p; M[y * w + x] = 1; }
  }
  { // ce qui est sombre et collé à une bande effacée (pointe, tache de la table) l'est aussi, sans aller plus loin que 15 % de la page
    const st = []; for (let i = 0; i < w * h; i++) if (M[i]) st.push(i);
    if (st.length) { const dm = Math.min(w, h) * 0.15;
      while (st.length) { const i = st.pop(), x = i % w, y = (i - x) / w;
        for (let k = 0; k < 4; k++) { const xx = x + (k === 0 ? 1 : k === 1 ? -1 : 0), yy = y + (k === 2 ? 1 : k === 3 ? -1 : 0); if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue; const j = yy * w + xx;
          if (M[j] || NY[j] >= 160 || !neutre(j) || Math.min(xx, w - 1 - xx, yy, h - 1 - yy) > dm) continue; M[j] = 1; st.push(j); } } }
  }
  return M;
}
const AGR = 0.45;
function nettoyer(rgb, w, h, rendu) {
  const nat = rendu === "couleur", SHn = nat ? 0.3 : 1; // rendu couleur « naturel » : couleurs d'origine, papier légèrement gris, la moitié des ombres seulement est effacée
  const N = w * h, R = [0, 1, 2].map((c) => grille(rgb, w, h, c)), gw = R[0].gw, gh = R[0].gh, n = gw * gh;
  // couleur du papier : moyenne des 35 % de cases les plus claires
  const Y0 = grille(rgb, w, h, -1), ord = Array.from(Y0.g.keys()).sort((a, b) => Y0.g[b] - Y0.g[a]).slice(0, Math.max(4, Math.round(n * 0.35)));
  const ref = [0, 1, 2].map((c) => Math.max(90, ord.reduce((s, i) => s + R[c].g[i], 0) / ord.length));
  const refY = 0.299 * ref[0] + 0.587 * ref[1] + 0.114 * ref[2];
  { // PAGE-IMAGE : une page presque entièrement faite d'une image en couleurs variées (affiche, photo, dégradé) n'a pas de « papier » à blanchir : on ne touche qu'à la lumière globale
    let nc = 0, sx = 0, sy = 0; for (let i = 0; i < n; i++) { const r = R[0].g[i], g = R[1].g[i], b = R[2].g[i], mx = Math.max(r, g, b), mn = Math.min(r, g, b); if (mx > 40 && (mx - mn) / mx > 0.25) { nc++; const hu = Math.atan2(Math.sqrt(3) * (g - b), 2 * r - g - b); sx += Math.cos(hu); sy += Math.sin(hu); } }
    const rbar = nc ? Math.hypot(sx, sy) / nc : 1;
    if (nc > n * 0.5 && rbar < 0.75) {
      const hh = new Uint32Array(256); for (let i = 0; i < N; i++) hh[Math.min(255, (0.299 * rgb[i * 3] + 0.587 * rgb[i * 3 + 1] + 0.114 * rgb[i * 3 + 2]) | 0)]++;
      let a = 0, p99 = 255; for (let v = 255; v >= 0; v--) { a += hh[v]; if (a >= N * 0.01) { p99 = v; break; } }
      const gain = Math.max(1, Math.min(1.35, 245 / Math.max(120, p99)));
      if (rendu === "couleur") { const out = Buffer.alloc(N * 3); for (let i = 0; i < N * 3; i++) out[i] = Math.min(255, rgb[i] * gain + 0.5); return { data: out, channels: 3 }; }
      const out = Buffer.alloc(N); for (let i = 0; i < N; i++) out[i] = Math.min(255, (0.299 * rgb[i * 3] + 0.587 * rgb[i * 3 + 1] + 0.114 * rgb[i * 3 + 2]) * gain + 0.5); return { data: out, channels: 1 };
    }
  }
  const Y10 = grille(rgb, w, h, -1, 0.1), ink = new Uint8Array(n); // case avec de l'encre : le plus sombre (10 %) est très en dessous du clair (90 %)
  for (let i = 0; i < n; i++) ink[i] = Y0.g[i] > 25 && Y10.g[i] < 0.5 * Y0.g[i] ? 1 : 0;
  { const i0 = Uint8Array.from(ink), gw1 = Y0.gw, gh1 = Y0.gh; for (let y = 0; y < gh1; y++) for (let x = 0; x < gw1; x++) { if (!i0[y * gw1 + x]) continue; for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) { const xx = x + i, yy = y + j; if (xx >= 0 && yy >= 0 && xx < gw1 && yy < gh1) ink[yy * gw1 + xx] = 1; } } } // les cases voisines de l'écriture comptent aussi (lettres coupées en bordure)
  { const gw1 = Y0.gw, gh1 = Y0.gh; for (let y = 0; y < gh1; y++) for (let x = 0; x < gw1; x++) if (x < 3 || y < 3 || x >= gw1 - 3 || y >= gh1 - 3) ink[y * gw1 + x] = 0; } // sur le pourtour (3 cases) un fort contraste est le bord de la page contre la table, pas de l'écriture
  const bad = etranger(R, ref, ink), gh0n = Y0.gh;
  // le fond (luminosité) ignore les cases étrangères ; la balance des blancs est la même partout (plus de taches de couleur)
  if (bad) { // cases étrangères : le fond y est reconstruit à partir des cases de page voisines (et non plus d'un blanc fixe)
    const fil = new Uint8Array(n); let nf = 0; for (let i = 0; i < n; i++) { fil[i] = bad[i] ? 0 : 1; nf += fil[i]; }
    if (!nf) { for (let i = 0; i < n; i++) if (bad[i]) Y0.g[i] = refY; }
    else for (let it = 0; it < Y0.gw + Y0.gh; it++) {
      const add = [];
      for (let i = 0; i < n; i++) { if (fil[i]) continue; const x = i % Y0.gw, y = (i - x) / Y0.gw; let s2 = 0, c2 = 0;
        if (x > 0 && fil[i - 1]) { s2 += Y0.g[i - 1]; c2++; } if (x < Y0.gw - 1 && fil[i + 1]) { s2 += Y0.g[i + 1]; c2++; }
        if (y > 0 && fil[i - Y0.gw]) { s2 += Y0.g[i - Y0.gw]; c2++; } if (y < Y0.gh - 1 && fil[i + Y0.gw]) { s2 += Y0.g[i + Y0.gw]; c2++; }
        if (c2) add.push([i, s2 / c2]); }
      if (!add.length) break;
      for (const [i, v] of add) { Y0.g[i] = v; fil[i] = 1; }
    }
  }
  let aplMask = null;
  { // objets (photo, logo, aplat de couleur) : des cases séparées du papier par un saut net de luminosité ne sont PAS du fond.
    // On reconstruit le fond autour d'elles (au lieu de les ramener au blanc) : elles gardent leur vraie tonalité ; les ombres douces (progressives) restent corrigées.
    const gw0 = Y0.gw, gh0 = Y0.gh, g0 = Y0.g, ok = new Uint8Array(n), stk = [];
    // APLATS : zone plate (cases de même valeur à 2,5 % près) dont le contour est net (saut d'au moins 5 % sur plus de 60 % du pourtour) = cadre gris, pavé de couleur, bandeau clair. Ce n'est pas du papier ni une ombre : on ne la ramène pas au blanc.
    const apl = new Uint8Array(n), isSeed = new Uint8Array(n); aplMask = apl; for (const i of ord) isSeed[i] = 1;
    { const lab = new Uint8Array(n);
      for (let s0 = 0; s0 < n; s0++) {
        if (lab[s0] || g0[s0] <= 1) continue; const v0 = g0[s0], cells = [s0], q = [s0]; lab[s0] = 1; let seeds = 0, strong = 0, tot = 0, bord = 0;
        while (q.length) { const i = q.pop(), x = i % gw0, y = (i - x) / gw0; if (isSeed[i]) seeds++; if (x === 0 || y === 0 || x === gw0 - 1 || y === gh0 - 1) bord = 1;
          for (let k = 0; k < 4; k++) { const xx = x + (k === 0 ? 1 : k === 1 ? -1 : 0), yy = y + (k === 2 ? 1 : k === 3 ? -1 : 0); if (xx < 0 || yy < 0 || xx >= gw0 || yy >= gh0) continue; const j = yy * gw0 + xx;
            if (g0[j] > 1 && Math.abs(Math.log(g0[j] / v0)) <= 0.025) { if (!lab[j]) { lab[j] = 1; cells.push(j); q.push(j); } } else if (!(lab[j] && g0[j] > 1 && Math.abs(Math.log(g0[j] / v0)) <= 0.025)) { tot++; if (g0[j] <= 1 || Math.abs(Math.log(g0[j] / v0)) >= 0.05) strong++; } } }
        if (cells.length >= 10 && seeds < cells.length * 0.3 && !(bord && v0 < 0.55 * refY) && tot > 0 && strong / tot > 0.6) for (const i of cells) apl[i] = 1;
      } }
    for (const i of ord) { ok[i] = 1; stk.push(i); }
    while (stk.length) {
      const i = stk.pop(), x = i % gw0, y = (i - x) / gw0, nb = [];
      if (x > 0) nb.push(i - 1); if (x < gw0 - 1) nb.push(i + 1); if (y > 0) nb.push(i - gw0); if (y < gh0 - 1) nb.push(i + gw0);
      for (const j of nb) if (!ok[j] && !apl[j] && g0[j] > 1 && g0[i] > 1 && Math.abs(Math.log(g0[j] / g0[i])) <= 0.18) { ok[j] = 1; stk.push(j); }
    }
    let nok = 0; for (let i = 0; i < n; i++) nok += ok[i];
    if (nok >= n * 0.5 && nok < n) { // sinon (page presque entièrement image) on ne touche à rien
      const fill = Uint8Array.from(ok);
      for (let it = 0; it < gw0 + gh0; it++) {
        const add = [];
        for (let i = 0; i < n; i++) { if (fill[i]) continue; const x = i % gw0, y = (i - x) / gw0; let s2 = 0, c2 = 0;
          if (x > 0 && fill[i - 1]) { s2 += g0[i - 1]; c2++; } if (x < gw0 - 1 && fill[i + 1]) { s2 += g0[i + 1]; c2++; }
          if (y > 0 && fill[i - gw0]) { s2 += g0[i - gw0]; c2++; } if (y < gh0 - 1 && fill[i + gw0]) { s2 += g0[i + gw0]; c2++; }
          if (c2) add.push([i, s2 / c2]); }
        if (!add.length) break;
        for (const [i, v] of add) { g0[i] = v; fill[i] = 1; }
      }
    }
  }
  // Fond « précis » : loin de toute écriture, le fond suit les plis et ombres du papier (case par case) ; près de l'écriture, on garde le fond lissé (sinon l'encre pâlirait)
  const FD = lisser(Y0, 1, 2, 2), FR = lisser({ g: Float32Array.from(Y0.g), gw: Y0.gw, gh: Y0.gh, cs: Y0.cs }, 0, 1, 1);
  const wnear = new Float32Array(n); { // « près de l'écriture » : cases contenant de vrais traits fins sombres (stylo, crayon). Un pli ou une ombre large n'en contient pas.
    const gw1 = Y0.gw, gh1 = Y0.gh, cs1 = Y0.cs, L = new Float32Array(N); for (let i = 0; i < N; i++) L[i] = 0.299 * rgb[i * 3] + 0.587 * rgb[i * 3 + 1] + 0.114 * rgb[i * 3 + 2];
    const rr = 5, pas = (src, dst, horiz, mx) => { const len = horiz ? w : h, cnt = horiz ? h : w, st2 = horiz ? w : 1, st1 = horiz ? 1 : w;
      for (let q = 0; q < cnt; q++) { const base = q * st2; for (let p = 0; p < len; p++) { let v = mx ? -1 : 999; const a0 = Math.max(0, p - rr), a1 = Math.min(len - 1, p + rr); for (let k = a0; k <= a1; k++) { const t = src[base + k * st1]; if (mx ? t > v : t < v) v = t; } dst[base + p * st1] = v; } } };
    const t1 = new Float32Array(N), t2 = new Float32Array(N), mb = new Float32Array(N);
    pas(L, t1, true, true); pas(t1, t2, false, true); pas(t2, t1, true, false); pas(t1, mb, false, false); // fermeture : retire les traits plus fins que 11 px
    const fine = new Float32Array(n), tot = new Float32Array(n);
    for (let y = 0; y < h; y += 2) for (let x = 0; x < w; x += 2) { const i = y * w + x, ci = Math.min(gh1 - 1, (y / cs1) | 0) * gw1 + Math.min(gw1 - 1, (x / cs1) | 0); tot[ci]++; if (mb[i] - L[i] > 35 && L[i] < 150) fine[ci]++; }
    let cur = new Float32Array(n); for (let i = 0; i < n; i++) cur[i] = tot[i] && fine[i] / tot[i] > 0.035 ? 1 : 0;
    for (let it = 0; it < 3; it++) { const nx = Float32Array.from(cur); for (let y = 0; y < gh1; y++) for (let x = 0; x < gw1; x++) { if (cur[y * gw1 + x] < 1) continue; for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) { const xx = x + i, yy = y + j; if (xx >= 0 && yy >= 0 && xx < gw1 && yy < gh1) nx[yy * gw1 + xx] = 1; } } cur = nx; }
    // adoucir (moyenne 3x3) pour une transition sans marche
    for (let y = 0; y < gh1; y++) for (let x = 0; x < gw1; x++) { let a = 0, c = 0; for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) { const xx = x + i, yy = y + j; if (xx >= 0 && yy >= 0 && xx < gw1 && yy < gh1) { a += cur[yy * gw1 + xx]; c++; } } wnear[y * gw1 + x] = a / c; } }
  const FY = { g: new Float32Array(n), gw: Y0.gw, gh: Y0.gh, cs: Y0.cs };
  for (let i = 0; i < n; i++) { const t = Math.min(1, wnear[i] * 1.5); FY.g[i] = FR.g[i] * (1 - t) + FD.g[i] * t; if (FY.g[i] > FD.g[i]) FY.g[i] = FD.g[i]; }
  const M = masqueEtranger(rgb, w, h, ref), ST = masqueTaches(rgb, w, h, ref);
  const Y = new Float32Array(N), C = Buffer.alloc(N * 3), hist = new Uint32Array(256);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const o = (y * w + x) * 3, i = y * w + x, bl = Math.max(70, bgAt(FY, x, y)), k = 255 / bl * 1.02;
    let r = rgb[o] * k * refY / ref[0], g = rgb[o + 1] * k * refY / ref[1], b = rgb[o + 2] * k * refY / ref[2];
    if (M) { // doigts, tissu près des bords → blanc (bord adouci)
      const ci = Math.min(gh0n - 1, (y / Y0.cs) | 0) * Y0.gw + Math.min(Y0.gw - 1, (x / Y0.cs) | 0), al = (ink[ci] || (bad && bad.prot && bad.prot[ci])) ? 0 : alphaAt(M, x, y); // une case avec de l'écriture (page dans l'ombre) n'est pas blanchie
      if (al > 0.02) { const t = Math.min(1, al * 3); r += (255 - r) * t; g += (255 - g) * t; b += (255 - b) * t; }
      const a2 = alphaAt(M, x, y, 2); // halo autour de la main : ombre portée et tons clairs ramenés au blanc (l'encre sombre n'est pas touchée)
      if (a2 > 0.02) { const l = 0.299 * r + 0.587 * g + 0.114 * b, k = a2 * Math.min(1, Math.max(0, (l - 150) / 60)); r += (255 - r) * k; g += (255 - g) * k; b += (255 - b) * k; }
    }
    { // taches claires : la couleur est retirée partout (l'écriture garde sa forme) ; le papier est ramené au blanc seulement dans les vraies taches (zones larges, pas les traits fins)
      const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = 0.299 * r + 0.587 * g + 0.114 * b;
      if (l > 100 && mx > 0 && r >= b) {
        const ds = Math.min(1, Math.max(0, ((mx - mn) / mx - 0.06) / 0.12)) * (nat ? 0.25 : 1); if (ds > 0) { r += (l - r) * ds; g += (l - g) * ds; b += (l - b) * ds; }
        if (ST && l > 190) { const al = alphaAt(ST, x, y); if (al > 0.02) { const t = Math.min(1, al * 1.5) * Math.min(1, (l - 190) / 30) * 0.9; r += (255 - r) * t; g += (255 - g) * t; b += (255 - b) * t; } }
      }
    }
    r = r > 255 ? 255 : r; g = g > 255 ? 255 : g; b = b > 255 ? 255 : b;
    C[o] = r; C[o + 1] = g; C[o + 2] = b;
    const yy = 0.299 * r + 0.587 * g + 0.114 * b; Y[i] = yy; hist[yy | 0]++;
  }
  // point noir (0,3 % des pixels les plus sombres, max 90) et point blanc : les ombres légères (plis) deviennent blanches
  let a = 0, lo = 0; for (; lo < 255; lo++) { a += hist[lo]; if (a >= N * 0.003) break; } lo = Math.min(90, lo);
  const wp = 252;
  const lut = new Float32Array(256); for (let v = 0; v < 256; v++) {
    let s = (v - lo) / Math.max(60, wp - lo); s = s < 0 ? 0 : s > 1 ? 1 : s;
    const sm = s * s * (3 - 2 * s); lut[v] = 249 * (s * 0.7 + sm * 0.3); // courbe en S douce : texte plus noir, papier blanc
  }
  // luminosité finale de chaque pixel (courbe), puis nettoyage des plis, des bords sombres et des petites taches isolées
  const NY = new Float32Array(N), K = new Float32Array(N); // K : force du blanchiment (0 à 1), sert aussi à retirer la couleur
  // encre de couleur (stylo bleu, rouge, tampon) : le point noir ne doit pas la noircir quand le document n'a pas d'encre noire (cahier au stylo bleu)
  const lut2 = new Float32Array(256), lo2 = Math.min(lo, 10); for (let v = 0; v < 256; v++) {
    let s2 = (v - lo2) / Math.max(60, wp - lo2); s2 = s2 < 0 ? 0 : s2 > 1 ? 1 : s2;
    const sm2 = s2 * s2 * (3 - 2 * s2); lut2[v] = 249 * (s2 * 0.7 + sm2 * 0.3);
  }
  for (let i = 0; i < N; i++) {
    const yy = Y[i], v0 = yy | 0, o3 = i * 3, mx = Math.max(C[o3], C[o3 + 1], C[o3 + 2]), mn = Math.min(C[o3], C[o3 + 1], C[o3 + 2]), sat = mx > 0 ? (mx - mn) / mx : 0;
    const w = sat <= 0.2 ? 0 : sat >= 0.4 ? 1 : (sat - 0.2) / 0.2;
    const a1 = lut[v0] + (lut[Math.min(255, v0 + 1)] - lut[v0]) * (yy - v0);
    NY[i] = w ? a1 + (lut2[v0] + (lut2[Math.min(255, v0 + 1)] - lut2[v0]) * (yy - v0) - a1) * w : a1;
  }
  { // plis et ombres légères : les gris clairs, neutres et DOUX (larges, sans bord net) deviennent blancs ; les traits fins (stylo, crayon) et l'encre ne bougent pas
    const eW = Math.max(6, 0.03 * Math.min(w, h)), r = 5;
    const sm = (t) => { t = t < 0 ? 0 : t > 1 ? 1 : t; return t * t * (3 - 2 * t); };
    const pass = (src, dst, horiz, mx) => { // maximum ou minimum glissant sur 11 px (carré séparable)
      const len = horiz ? w : h, cnt = horiz ? h : w, st1 = horiz ? 1 : w, st2 = horiz ? w : 1;
      for (let q = 0; q < cnt; q++) { const base = q * st2; for (let p = 0; p < len; p++) { let v = mx ? -1 : 999; const a0 = Math.max(0, p - r), a1 = Math.min(len - 1, p + r); for (let k = a0; k <= a1; k++) { const t = src[base + k * st1]; if (mx ? t > v : t < v) v = t; } dst[base + p * st1] = v; } }
    };
    const t1 = new Float32Array(N), t2 = new Float32Array(N), mb = new Float32Array(N), S = new Float32Array(N), SD = new Float32Array(N);
    pass(NY, t1, true, true); pass(t1, t2, false, true); pass(t2, t1, true, false); pass(t1, mb, false, false); // fermeture : retire les traits sombres plus fins que 11 px, garde les plis larges
    // luminance adoucie (moyenne 5x5) : le grain du papier ne ressemble plus à un trait d'écriture
    const LB = new Float32Array(N); { const tmp = new Float32Array(N), R2 = 2;
      for (let y = 0; y < h; y++) { let acc = 0; const row = y * w; for (let x = -R2; x <= R2; x++) acc += NY[row + Math.min(w - 1, Math.max(0, x))]; for (let x = 0; x < w; x++) { tmp[row + x] = acc / 5; acc += NY[row + Math.min(w - 1, x + R2 + 1)] - NY[row + Math.max(0, x - R2)]; } }
      for (let x = 0; x < w; x++) { let acc = 0; for (let y = -R2; y <= R2; y++) acc += tmp[Math.min(h - 1, Math.max(0, y)) * w + x]; for (let y = 0; y < h; y++) { LB[y * w + x] = acc / 5; acc += tmp[Math.min(h - 1, y + R2 + 1) * w + x] - tmp[Math.max(0, y - R2) * w + x]; } } }
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x, l = NY[i], o = i * 3, c = mb[i] - (nat ? LB[i] : l); // c grand = trait fin sombre (stylo, crayon) ; c petit = pli ou ombre large
      const mx = Math.max(C[o], C[o + 1], C[o + 2]), mn = Math.min(C[o], C[o + 1], C[o + 2]), sat = mx > 0 ? (mx - mn) / mx : 0;
      const col = Math.max(0.15, 1 - Math.max(0, sat - 0.18) / 0.25); // un stylo bleu, un tampon : on n'y touche presque pas
      const doux = 1 - sm((c - 10) / 25);
      const inApl = aplMask && aplMask[Math.min(gh0n - 1, (y / Y0.cs) | 0) * Y0.gw + Math.min(Y0.gw - 1, (x / Y0.cs) | 0)];
      const sdk = inApl ? 0 : Math.max(AGR * sm((l - 90) / 60), 0.8 * sm((l - 45) / 45) * sm((doux - 0.6) / 0.3)) * doux; SD[i] = sdk;
      let st = inApl ? 0 : sm((l - 150) / 80) * SHn * doux; // AGR : force de l'effacement des ombres larges foncées
      const ed = Math.min(x, w - 1 - x, y, h - 1 - y) / eW;
      if (ed < 1) st = Math.max(st, (1 - ed) * sm((l - 160) / 60) * (1 - sm((c - 12) / 22))); // bords : bandes d'ombre au bord de la page
      st *= col; S[i] = st; SD[i] *= col;
    }
    { // APLATS FONCÉS : une zone sombre à bord net (pavé gris, photo, cadre) reste telle quelle ; une ombre ou une tache a un bord progressif et part.
      const f = 4, sw = Math.ceil(w / f), sh = Math.ceil(h / f), nb = sw * sh, bs = new Float32Array(nb), bl = new Float32Array(nb), bc = new Float32Array(nb);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const j = ((y / f) | 0) * sw + ((x / f) | 0), i = y * w + x; bs[j] += SD[i]; bl[j] += NY[i]; bc[j]++; }
      const cand = new Uint8Array(nb); for (let j = 0; j < nb; j++) { bs[j] /= bc[j]; bl[j] /= bc[j]; cand[j] = bl[j] < 170 ? 1 : 0; }
      const lab = new Uint8Array(nb), keep = new Uint8Array(nb);
      for (let s0 = 0; s0 < nb; s0++) {
        if (!cand[s0] || lab[s0]) continue; const cells = [s0], q = [s0]; lab[s0] = 1; let strong = 0, tot = 0;
        while (q.length) { const j = q.pop(), x = j % sw, y = (j - x) / sw;
          for (let k = 0; k < 4; k++) { const xx = x + (k === 0 ? 1 : k === 1 ? -1 : 0), yy = y + (k === 2 ? 1 : k === 3 ? -1 : 0); if (xx < 0 || yy < 0 || xx >= sw || yy >= sh) continue; const z = yy * sw + xx;
            if (cand[z]) { if (!lab[z]) { lab[z] = 1; cells.push(z); q.push(z); } } else { tot++; if (bl[z] - bl[j] >= 45) strong++; } } }
        if (cells.length >= 40 && tot > 0 && strong / tot > 0.4) for (const j of cells) keep[j] = 1;
      }
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = y * w + x; if (keep[((y / f) | 0) * sw + ((x / f) | 0)]) SD[i] = 0; }
    }
    for (let i = 0; i < N; i++) { const st3 = Math.max(S[i], SD[i]); S[i] = st3; K[i] = st3; NY[i] = NY[i] + (249 - NY[i]) * st3; }
  }
  { // petites taches isolées (points, éclaboussures) loin de tout texte : effacées. Un point près d'une lettre reste.
    const f = 3, sw = Math.ceil(w / f), sh = Math.ceil(h / f), sb = new Uint8Array(sw * sh);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (NY[y * w + x] < 135) sb[((y / f) | 0) * sw + ((x / f) | 0)] = 1;
    const lab = new Int32Array(sw * sh).fill(-1), comps = [], st = [];
    for (let s0 = 0; s0 < sw * sh && comps.length <= 4000; s0++) {
      if (!sb[s0] || lab[s0] >= 0) continue;
      const id = comps.length, c = { x0: sw, y0: sh, x1: 0, y1: 0, a: 0 }; st.length = 0; st.push(s0); lab[s0] = id;
      while (st.length) { const p = st.pop(), px = p % sw, py = (p / sw) | 0; c.a++; if (px < c.x0) c.x0 = px; if (px > c.x1) c.x1 = px; if (py < c.y0) c.y0 = py; if (py > c.y1) c.y1 = py;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const qx = px + dx, qy = py + dy; if (qx < 0 || qy < 0 || qx >= sw || qy >= sh) continue; const q = qy * sw + qx; if (sb[q] && lab[q] < 0) { lab[q] = id; st.push(q); } } }
      comps.push(c);
    }
    if (comps.length && comps.length <= 4000) {
      const mxd = Math.ceil(0.02 * w / f), R = Math.ceil(0.06 * w / f), gros = Math.ceil(0.012 * w / f);
      const big = (d) => d.x1 - d.x0 + 1 > gros || d.y1 - d.y0 + 1 > gros; // traits de lettre ou de dessin
      for (let a1 = 0; a1 < comps.length; a1++) {
        const c = comps[a1]; if (big(c) && (c.x1 - c.x0 + 1 > mxd || c.y1 - c.y0 + 1 > mxd)) continue;
        let seul = true, voisins = 0;
        for (let b1 = 0; b1 < comps.length && seul; b1++) { if (b1 === a1) continue; const d = comps[b1]; if (d.x1 >= c.x0 - R && d.x0 <= c.x1 + R && d.y1 >= c.y0 - R && d.y0 <= c.y1 + R) { if (big(d)) seul = false; else if (++voisins >= 4) seul = false; } }
        if (!seul) continue;
        const X0 = Math.max(0, (c.x0 - 1) * f), X1 = Math.min(w - 1, (c.x1 + 2) * f), Y1 = Math.min(h - 1, (c.y1 + 2) * f);
        for (let y = Math.max(0, (c.y0 - 1) * f); y <= Y1; y++) for (let x = X0; x <= X1; x++) { const i = y * w + x; if (NY[i] < 249) { NY[i] = 249; K[i] = 1; } }
      }
    }
  }
  const out = Buffer.alloc(N * (rendu === "couleur" ? 3 : 1));
  if (rendu === "nb") {
    const hh = new Uint32Array(256); for (let i = 0; i < N; i++) hh[Math.round(NY[i])]++;
    let sum = 0; for (let t = 0; t < 256; t++) sum += t * hh[t]; let sB = 0, wB = 0, mx = -1, th = 128;
    for (let t = 0; t < 256; t++) { wB += hh[t]; if (!wB) continue; const wF = N - wB; if (!wF) break; sB += t * hh[t]; const mB = sB / wB, mF = (sum - sB) / wF, bv = wB * wF * (mB - mF) * (mB - mF); if (bv > mx) { mx = bv; th = t; } }
    th = Math.min(200, Math.round(th * 1.08));
    for (let i = 0; i < N; i++) out[i] = NY[i] > th ? 255 : 0;
    { const bb = bandesBord(NY, C, w, h); for (let i = 0; i < N; i++) if (bb[i]) out[i] = 255; }
    return { data: out, channels: 1 };
  }
  if (rendu === "gris") { const bb = bandesBord(NY, C, w, h); for (let i = 0; i < N; i++) out[i] = bb[i] ? 255 : NY[i] + 0.5; return { data: out, channels: 1 }; }
  for (let i = 0; i < N; i++) { // courbe sur la luminosité ; les couleurs (stylo bleu, tampons) gardent leur teinte, le papier devient neutre
    const o = i * 3, yy = Y[i], ny = NY[i], f = yy > 1 ? Math.min(4, ny / yy) : 1;
    const sat = (yy > 190 ? Math.max(nat ? 0.65 : 0.5, 1 - (yy - 190) / 65 * (nat ? 0.35 : 0.5)) : 1) * (1 - K[i] * (nat ? 0.4 : 0.85)); // le papier clair et les zones blanchies perdent leurs reflets de couleur
    for (let c = 0; c < 3; c++) { const v = yy + (C[o + c] - yy) * sat; out[o + c] = Math.max(0, Math.min(255, v * f * (nat ? 0.9 : 1) + 0.5)); }
  }
  { const bb = bandesBord(NY, C, w, h), wv = nat ? 247 : 255; for (let i = 0; i < N; i++) if (bb[i]) { out[i * 3] = wv; out[i * 3 + 1] = wv; out[i * 3 + 2] = wv; } }
  return { data: out, channels: 3 };
}

/* ---------------------------------------------------------------- détection par la couleur : papier / doigts / tissu */
function boxMax(b, w, h, r) { // dilatation carrée séparable
  const t = new Uint8Array(w * h), o = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let v = 0; for (let i = Math.max(0, x - r); i <= Math.min(w - 1, x + r) && !v; i++) v = b[y * w + i]; t[y * w + x] = v; }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let v = 0; for (let j = Math.max(0, y - r); j <= Math.min(h - 1, y + r) && !v; j++) v = t[j * w + x]; o[y * w + x] = v; }
  return o;
}
const boxMin = (b, w, h, r) => { const n = new Uint8Array(w * h); for (let i = 0; i < n.length; i++) n[i] = 1 - b[i]; const d = boxMax(n, w, h, r); for (let i = 0; i < n.length; i++) d[i] = 1 - d[i]; return d; };
// petite image (côté ≤ side) en couleurs normalisées par la couleur du papier (1 = papier)
function petit(rgb, w, h, f, ref) {
  const sw = Math.ceil(w / f), sh = Math.ceil(h / f), sat = new Float32Array(sw * sh), lum = new Float32Array(sw * sh), warm = new Float32Array(sw * sh);
  for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
    let r = 0, g = 0, b = 0, c = 0;
    for (let j = 0; j < f; j += 2) for (let i = 0; i < f; i += 2) { const xx = Math.min(w - 1, x * f + i), yy = Math.min(h - 1, y * f + j), o = (yy * w + xx) * 3; r += rgb[o]; g += rgb[o + 1]; b += rgb[o + 2]; c++; }
    r = r / c / ref[0]; g = g / c / ref[1]; b = b / c / ref[2];
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b); sat[y * sw + x] = mx > 0.04 ? (mx - mn) / mx : 0; lum[y * sw + x] = 0.299 * r + 0.587 * g + 0.114 * b; warm[y * sw + x] = mx > 0.04 ? (r - b) / mx : 0;
  }
  return { sw, sh, sat, lum, warm };
}
function refPapier(rgb, w, h) { // couleur du papier : les pixels les plus clairs et peu colorés de la partie centrale
  const lst = [];
  for (let y = Math.floor(h * 0.15); y < h * 0.85; y += 7) for (let x = Math.floor(w * 0.15); x < w * 0.85; x += 7) { const o = (y * w + x) * 3, r = rgb[o], g = rgb[o + 1], b = rgb[o + 2], mx = Math.max(r, g, b), mn = Math.min(r, g, b); if (mx > 90 && (mx - mn) / mx < 0.3) lst.push([0.299 * r + 0.587 * g + 0.114 * b, r, g, b]); }
  if (lst.length < 50) return [200, 200, 200];
  lst.sort((a, b) => b[0] - a[0]); const t = lst.slice(0, Math.max(30, Math.round(lst.length * 0.3)));
  return [1, 2, 3].map((c) => Math.max(90, t.reduce((s, p) => s + p[c], 0) / t.length));
}
// masque binaire du papier (petite image) : clair, peu coloré ; les traits d'encre sont rebouchés
function masquePapier(rgb, w, h) {
  const ref = refPapier(rgb, w, h), f = Math.max(2, Math.round(Math.max(w, h) / 480)), P = petit(rgb, w, h, f, ref), n = P.sw * P.sh, b = new Uint8Array(n);
  for (let i = 0; i < n; i++) b[i] = P.lum[i] > 0.5 && P.sat[i] < 0.24 ? 1 : 0;
  const c = boxMin(boxMax(b, P.sw, P.sh, 2), P.sw, P.sh, 2), o = boxMax(boxMin(c, P.sw, P.sh, 1), P.sw, P.sh, 1);
  const d = new Uint8Array(n); for (let i = 0; i < n; i++) d[i] = o[i] ? 255 : 0;
  return { data: d, w: P.sw, h: P.sh };
}
// zones étrangères (doigts, tissu) reliées au bord de la page redressée → alpha adouci (petite image)
function masqueEtranger(rgb, w, h, ref) {
  const f = 4, P = petit(rgb, w, h, f, ref), { sw, sh } = P, n = sw * sh; let b = new Uint8Array(n);
  for (let i = 0; i < n; i++) b[i] = (P.sat[i] > 0.27 && P.lum[i] < 0.95) || (P.lum[i] < 0.22 && P.sat[i] > 0.15) ? 1 : 0;
  // ombres de la main : grandes zones sombres (les traits d'écriture, trop fins, disparaissent à l'ouverture et ne sont pas touchés)
  const dk = new Uint8Array(n); for (let i = 0; i < n; i++) dk[i] = P.lum[i] < 0.62 ? 1 : 0;
  const dko = boxMax(boxMin(dk, sw, sh, 3), sw, sh, 3); for (let i = 0; i < n; i++) if (dko[i]) b[i] = 1;
  { // la main est suivie jusqu'au bout : à partir des zones sûres, on gagne de proche en proche les pixels de teinte chaude (ongles, reflets, bords de doigts)
    const weak = new Uint8Array(n); for (let i = 0; i < n; i++) weak[i] = P.warm[i] > 0.1 && P.sat[i] > 0.15 && P.lum[i] < 0.93 ? 1 : 0;
    const q = []; for (let i = 0; i < n; i++) if (b[i]) q.push(i);
    while (q.length) { const i = q.pop(), x = i % sw, y = (i - x) / sw; for (const j of [x > 0 ? i - 1 : -1, x < sw - 1 ? i + 1 : -1, y > 0 ? i - sw : -1, y < sh - 1 ? i + sw : -1]) if (j >= 0 && !b[j] && weak[j]) { b[j] = 1; q.push(j); } }
  }
  b = boxMin(boxMax(b, sw, sh, 4), sw, sh, 4); // ferme les ongles clairs et les reflets sur les doigts
  const seen = new Uint8Array(n), st = [], push = (x, y) => { const i = y * sw + x; if (b[i] && !seen[i]) { seen[i] = 1; st.push(i); } };
  for (let x = 0; x < sw; x++) { push(x, 0); push(x, sh - 1); } for (let y = 0; y < sh; y++) { push(0, y); push(sw - 1, y); }
  while (st.length) { const i = st.pop(), x = i % sw, y = (i - x) / sw; if (x > 0) push(x - 1, y); if (x < sw - 1) push(x + 1, y); if (y > 0) push(x, y - 1); if (y < sh - 1) push(x, y + 1); }
  let cnt = 0; for (let i = 0; i < n; i++) cnt += seen[i]; if (!cnt || cnt > n * 0.5) return null;
  const d = boxMax(seen, sw, sh, 4); let a = new Float32Array(n); for (let i = 0; i < n; i++) a[i] = d[i];
  for (let it = 0; it < 3; it++) { const o = new Float32Array(n); for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) { let s = 0, c = 0; for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) { s += a[Math.min(sh - 1, Math.max(0, y + j)) * sw + Math.min(sw - 1, Math.max(0, x + i))]; c++; } o[y * sw + x] = s / c; } a = o; }
  const d2 = boxMax(seen, sw, sh, 10); let a2 = new Float32Array(n); for (let i = 0; i < n; i++) a2[i] = d2[i];
  for (let it = 0; it < 4; it++) { const o = new Float32Array(n); for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) { let s = 0, c = 0; for (let j = -2; j <= 2; j++) for (let i = -2; i <= 2; i++) { s += a2[Math.min(sh - 1, Math.max(0, y + j)) * sw + Math.min(sw - 1, Math.max(0, x + i))]; c++; } o[y * sw + x] = s / c; } a2 = o; }
  return { a, a2, sw, sh, f };
}
function alphaAt(M, x, y, key) {
  const fx = Math.min(M.sw - 1.001, Math.max(0, x / M.f - 0.5)), fy = Math.min(M.sh - 1.001, Math.max(0, y / M.f - 0.5)), x0 = fx | 0, y0 = fy | 0, tx = fx - x0, ty = fy - y0, i = y0 * M.sw + x0, g = key === 2 ? M.a2 : M.a;
  return (g[i] * (1 - tx) + g[i + 1] * tx) * (1 - ty) + (g[i + M.sw] * (1 - tx) + g[i + M.sw + 1] * tx) * ty;
}

/* ---------------------------------------------------------------- lecture du texte (tesseract) */
let LANGS = null;
function langsDispo() {
  return new Promise((res) => {
    if (LANGS) return res(LANGS);
    execFile(TESS, ["--list-langs"], { timeout: 8000 }, (e, so, se) => {
      if (e) { LANGS = []; return res(LANGS); }
      LANGS = String(so || se).split(/\r?\n/).map((s) => s.trim()).filter((s) => /^[a-z_]{3,10}$/.test(s) && s !== "osd"); res(LANGS);
    });
  });
}
const LG = { fr: "fra", en: "eng", ar: "ara", es: "spa", pt: "por", de: "deu", zh: "chi_sim" };
async function choixLangue(lang) {
  const d = await langsDispo(); if (!d.length) return "";
  const l = LG[String(lang || "fr")] || "fra", L = [];
  if (d.includes(l)) L.push(l); if (l !== "eng" && d.includes("eng")) L.push("eng"); if (!L.length && d.length) L.push(d[0]);
  return L.join("+");
}
function lire(pngPath, langue, ms, psm) {
  return new Promise((res, rej) => {
    execFile(TESS, [pngPath, "stdout", "-l", langue, "--oem", "1", "--psm", String(psm || 3), "--dpi", "250", "tsv"], { timeout: ms || 50000, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, OMP_THREAD_LIMIT: "1" } }, (e, so) => e ? rej(e) : res(String(so)));
  });
}
function parseTsv(t, w, h) {
  const mots = [], L = t.split(/\r?\n/);
  for (let i = 1; i < L.length; i++) {
    const c = L[i].split("\t"); if (c.length < 12 || c[0] !== "5") continue;
    const conf = +c[10], txt = c.slice(11).join("\t").trim(); if (!txt || !(conf >= 30)) continue;
    const x = +c[6], y = +c[7], ww = +c[8], hh = +c[9]; if (!(ww > 0 && hh > 0)) continue;
    mots.push({ t: txt, x: x / w, y: y / h, w: ww / w, h: hh / h, c: Math.round(conf), l: +c[2] * 10000 + +c[3] * 100 + +c[4] });
  }
  return mots;
}
function texteDe(mots) { // mots → texte, une ligne par ligne du document
  let cur = null, out = []; for (const m of mots) { if (m.l !== cur) { out.push([]); cur = m.l; } out[out.length - 1].push(m.t); }
  return out.map((a) => a.join(" ")).join("\n");
}


/* ---------------------------------------------------------------- lecture du texte d'une photo (service « ocr ») */
async function lireTexte(buf, lang, ms, maskFn) {
  const L1 = await lireTexte1(buf, lang, ms);
  if (!maskFn) return L1;
  // photo penchée : on retrouve la page, on la redresse et on la lit aussi ; on garde la meilleure lecture
  try {
    const r = await scanPage(buf, { rendu: "gris", lang, ocr: true, ocrMs: ms }, maskFn);
    if (r.bords === "serveur" && r.mots.length) {
      const sc = (m) => m.reduce((a, x) => a + x.t.length * Math.max(1, x.c), 0), s1 = L1.score || 0, s2 = sc(r.mots);
      if (s2 > s1 * 0.85) return { texte: r.texte, mots: r.mots.length, conf: Math.round(r.mots.reduce((a, x) => a + x.c, 0) / r.mots.length), mode: "page_redressee", score: s2 };
    }
  } catch (e) { console.error("lecture : page redressée impossible", e && e.message); }
  return L1;
}
async function lireTexte1(buf, lang, ms) {
  const langue = await choixLangue(lang); if (!langue) throw new Error("ocr_absent");
  const m = await sharp(buf, { failOn: "none" }).rotate().metadata(); let W = m.width || 0, H = m.height || 0; if (!W || !H) throw new Error("image_illisible");
  const k = Math.max(OCRSIDE, 1) / Math.max(W, H), s = Math.min(Math.max(k, 0.5), 2.5); // vise ~2000 px sur le grand côté (jamais plus de x2,5)
  const ow = Math.round(W * s), oh = Math.round(H * s), f = path.join(TMP, "yiri-ocr-" + crypto.randomBytes(8).toString("hex") + ".png");
  try {
    // la photo est d'abord aplatie (ombres, éclairage inégal, fond) comme dans le Scanner HD : le texte devient bien plus lisible
    let prete = null;
    try {
      const rgb0 = await sharp(buf, { failOn: "none" }).rotate().resize(ow, oh, { kernel: "lanczos3" }).removeAlpha().raw().toBuffer(), net = nettoyer(rgb0, ow, oh, "gris");
      prete = sharp(net.data, { raw: { width: ow, height: oh, channels: 1 } });
    } catch (e) { console.error("lecture : aplatissement ignoré", e && e.message); }
    await (prete || sharp(buf, { failOn: "none" }).rotate().resize(ow, oh, { kernel: "lanczos3" }).greyscale().normalise()).sharpen({ sigma: 0.8 }).png({ compressionLevel: 1 }).toFile(f);
    // deux lectures : « page » (bon ordre des lignes) et « texte épars » (photo penchée, affiche, étiquette) ; on garde la plus fournie
    const poids = (m) => m.reduce((a, x) => a + x.t.length, 0), cf = (m) => m.length ? m.reduce((a, x) => a + x.c * Math.max(1, x.t.length), 0) / m.reduce((a, x) => a + Math.max(1, x.t.length), 0) : 0;
    const A = parseTsv(await lire(f, langue, ms || 45000, 3), ow, oh);
    const B = parseTsv(await lire(f, langue, ms || 45000, 11), ow, oh);
    const mots = poids(B) > poids(A) * 1.25 ? B : A, conf = cf(mots);
    return { texte: texteDe(mots), mots: mots.length, conf: Math.round(conf), mode: mots === B ? "epars" : "page", score: mots.reduce((a, x) => a + x.t.length * Math.max(1, x.c), 0) };
  } finally { fs.unlink(f, () => {}); }
}

/* ---------------------------------------------------------------- tout ensemble */
const okQ = (q) => Array.isArray(q) && q.length === 4 && q.every((p) => p && isFinite(p.x) && isFinite(p.y));
// buf : photo (JPEG/PNG/WebP). opt : { q (4 coins en 0..1 de la photo), redetect, rendu ("couleur"|"gris"|"nb"), lang, ocr }. maskFn(buf) → { data, w, h } masque gris du papier
async function scanPage(buf, opt, maskFn) {
  opt = opt || {}; const T = { t0: Date.now() }, mark = (k) => { T[k] = Date.now() - T.t0; };
  const base = sharp(buf, { failOn: "none" }).rotate(), meta = await base.metadata();
  if (!meta.width || !meta.height) throw new Error("image_illisible");
  const k0 = Math.min(1, WORK / Math.max(meta.width, meta.height)), W = Math.max(8, Math.round(meta.width * k0)), H = Math.max(8, Math.round(meta.height * k0));
  const jpeg = await base.clone().resize(W, H).jpeg({ quality: 90 }).toBuffer();
  const rgb = await sharp(jpeg).removeAlpha().raw().toBuffer(); mark("lecture");
  let q = null, bords = "aucun";
  const given = okQ(opt.q) ? opt.q.map((p) => ({ x: Math.max(0, Math.min(1, +p.x)) * W, y: Math.max(0, Math.min(1, +p.y)) * H })) : null;
  if (given && !opt.redetect) { q = given; bords = "app"; }
  else if (maskFn) {
    try {
      const m = await maskFn(jpeg); let r = quadFromMask(m.data, m.w, m.h), src = "ia";
      // le papier se reconnaît aussi à sa couleur : on garde ce qui est papier ET reconnu par l'IA (écarte tissu, doigts, table)
      try {
        const pm = masquePapier(rgb, W, H), comb = new Uint8Array(pm.w * pm.h);
        for (let y = 0; y < pm.h; y++) for (let x = 0; x < pm.w; x++) { const mx = Math.min(m.w - 1, Math.floor((x + 0.5) * m.w / pm.w)), my = Math.min(m.h - 1, Math.floor((y + 0.5) * m.h / pm.h)); comb[y * pm.w + x] = pm.data[y * pm.w + x] && m.data[my * m.w + mx] > 127 ? 255 : 0; }
        const rc = quadFromMask(comb, pm.w, pm.h);
        if (rc && rc.fill > 0.1 && rc.fill < 0.985 && (!r || qArea(rc.q) > qArea(r.q.map((p) => ({ x: p.x * pm.w / m.w, y: p.y * pm.h / m.h }))) * 0.55)) r = { q: rc.q.map((p) => ({ x: p.x * m.w / pm.w, y: p.y * m.h / pm.h })), fill: rc.fill }, src = "couleur";
      } catch (e) { console.error("scanner : masque couleur", e && e.message); }
      if (r && r.fill > 0.1 && r.fill < 0.985) {
        let c = r.q.map((p) => ({ x: p.x * W / m.w, y: p.y * H / m.h })); mark("masque");
        const gray = await sharp(jpeg).greyscale().blur(1.2).raw().toBuffer();
        c = refineQuad(Float32Array.from(gray), W, H, c);
        if (convexOk(c) && qArea(c) > W * H * 0.08) { q = c; bords = "serveur"; }
      }
    } catch (e) { console.error("scanner : bords par masque impossibles", e && e.message); }
    if (!q && given) { q = given; bords = "app"; }
  }
  mark("bords");
  const full = [{ x: 0, y: 0 }, { x: W - 1, y: 0 }, { x: W - 1, y: H - 1 }, { x: 0, y: H - 1 }];
  let qq = q || full; const asp = q ? aspectPage(qq, W, H) : 0;
  if (q) { const ins = bords === "serveur" ? 0.012 : 0.004, cx = (qq[0].x + qq[1].x + qq[2].x + qq[3].x) / 4, cy = (qq[0].y + qq[1].y + qq[2].y + qq[3].y) / 4; qq = qq.map((p) => ({ x: p.x + (cx - p.x) * ins * 2, y: p.y + (cy - p.y) * ins * 2 })); } // on rogne un filet : plus de tissu sur les bords
  const w1 = warp(rgb, W, H, qq, OUT, asp); mark("redressement");
  const rendu = opt.rendu === "gris" || opt.rendu === "nb" ? opt.rendu : "couleur";
  const net = nettoyer(w1.rgb, w1.w, w1.h, rendu); mark("nettoyage");
  if (rendu !== "nb") { // papier lisse : les tons clairs sans détail (taches de compression, marbrures) sont aplanis ; l'encre et les plis francs restent intacts
    try {
      const ch = net.channels, bl = await sharp(net.data, { raw: { width: w1.w, height: w1.h, channels: ch } }).blur(7).raw().toBuffer(), D = net.data, nPx = w1.w * w1.h;
      for (let i = 0; i < nPx; i++) {
        const o = i * ch, yb = ch === 3 ? 0.299 * bl[o] + 0.587 * bl[o + 1] + 0.114 * bl[o + 2] : bl[o], yo = ch === 3 ? 0.299 * D[o] + 0.587 * D[o + 1] + 0.114 * D[o + 2] : D[o];
        if (yb < 205) continue; const d = Math.abs(yo - yb); if (d > 16) continue;
        const k = 0.55 * (d < 6 ? 1 : (16 - d) / 10) * Math.min(1, (yb - 205) / 25);
        for (let c = 0; c < ch; c++) D[o + c] = D[o + c] + (bl[o + c] - D[o + c]) * k;
      }
    } catch (e) { console.error("scanner : lissage du papier", e && e.message); }
  }
  const fin = sharp(net.data, { raw: { width: w1.w, height: w1.h, channels: net.channels } });
  // finition : léger lissage du bruit de la photo, agrandissement doux si la page est petite, netteté sur la luminosité seulement
  let fin2 = fin.clone(); const grand = Math.max(w1.w, w1.h), up = grand < 1800 ? Math.min(1.8, 1800 / grand) : 1;
  if (up > 1.05) fin2 = fin2.resize(Math.round(w1.w * up), Math.round(w1.h * up), { kernel: "lanczos3" });
  fin2 = fin2.blur(0.55).sharpen({ sigma: 1.1 * Math.max(1, up * 0.8), m1: 0.2, m2: 2.2, x1: 2, y2: 12, y3: 22 });
  const jpg = await fin2.jpeg({ quality: 90, mozjpeg: true, chromaSubsampling: "4:4:4" }).toBuffer();
  let mots = [], texte = "", ocr = "non";
  if (opt.ocr !== false) {
    const langue = await choixLangue(opt.lang);
    if (langue) {
      const f = path.join(TMP, "yiri-scan-" + crypto.randomBytes(8).toString("hex") + ".png");
      try {
        const big = Math.max(w1.w, w1.h) < OCRSIDE ? OCRSIDE / Math.max(w1.w, w1.h) : 1; // le texte doit être assez grand pour être lu
        const ow = big > 1 ? Math.round(w1.w * big) : w1.w, oh = big > 1 ? Math.round(w1.h * big) : w1.h; // les cadres des mots sont dans l'image lue
        await (big > 1 ? fin.clone().resize(ow, oh, { kernel: "lanczos3" }) : fin.clone()).greyscale().png({ compressionLevel: 1 }).toFile(f);
        mots = parseTsv(await lire(f, langue, opt.ocrMs), ow, oh); texte = texteDe(mots); ocr = mots.length ? "ok" : "vide";
      } catch (e) { console.error("scanner : lecture du texte impossible", e && e.message); ocr = "erreur"; }
      finally { fs.unlink(f, () => {}); }
    } else ocr = "absent";
  }
  mark("texte");
  return { q: q ? q.map((p) => ({ x: +(p.x / W).toFixed(5), y: +(p.y / H).toFixed(5) })) : null, bords, w: w1.w, h: w1.h, jpeg: jpg, mots, texte, ocr, rendu, ms: T };
}
function sante() { return langsDispo().then((l) => ({ ocr: l.length > 0, langues: l })); }

module.exports = { lireTexte, scanPage, sante, quadFromMask, refineQuad, warp, nettoyer, orderQuad, parseTsv, aspectPage };
