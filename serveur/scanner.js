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
// fond du papier, canal par canal : grande valeur de chaque case (le texte sombre est ignoré), dilatée puis lissée, puis agrandie
function fond(rgb, w, h, ch) {
  const cs = Math.max(8, Math.round(Math.max(w, h) / 150)), gw = Math.ceil(w / cs), gh = Math.ceil(h / cs);
  let g = new Float32Array(gw * gh);
  const buf = [];
  for (let gy = 0; gy < gh; gy++) for (let gx = 0; gx < gw; gx++) {
    buf.length = 0; const x1 = Math.min(w, (gx + 1) * cs), y1 = Math.min(h, (gy + 1) * cs);
    for (let y = gy * cs; y < y1; y += 2) for (let x = gx * cs; x < x1; x += 2) buf.push(rgb[(y * w + x) * 3 + ch]);
    buf.sort((a, b) => a - b); g[gy * gw + gx] = buf[Math.min(buf.length - 1, Math.floor(buf.length * 0.9))];
  }
  const filt = (src, r, mode) => { const o = new Float32Array(gw * gh);
    for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) { let a = mode === "max" ? -1 : 0, c = 0;
      for (let j = -r; j <= r; j++) for (let i = -r; i <= r; i++) { const xx = Math.min(gw - 1, Math.max(0, x + i)), yy = Math.min(gh - 1, Math.max(0, y + j)), v = src[yy * gw + xx]; if (mode === "max") { if (v > a) a = v; } else { a += v; c++; } }
      o[y * gw + x] = mode === "max" ? a : a / c; }
    return o; };
  g = filt(g, 1, "max"); g = filt(g, 1, "max"); g = filt(g, 2, "mean"); g = filt(g, 2, "mean");
  return { g, gw, gh, cs };
}
function bgAt(F, x, y) { // interpolation bilinéaire de la grille du fond
  const fx = Math.min(F.gw - 1, Math.max(0, (x + 0.5) / F.cs - 0.5)), fy = Math.min(F.gh - 1, Math.max(0, (y + 0.5) / F.cs - 0.5));
  const x0 = Math.min(F.gw - 2, fx | 0), y0 = Math.min(F.gh - 2, fy | 0), tx = fx - x0, ty = fy - y0, i = y0 * F.gw + x0, g = F.g;
  if (F.gw < 2 || F.gh < 2) return g[0];
  return (g[i] * (1 - tx) + g[i + 1] * tx) * (1 - ty) + (g[i + F.gw] * (1 - tx) + g[i + F.gw + 1] * tx) * ty;
}
function nettoyer(rgb, w, h, rendu) {
  const F = [fond(rgb, w, h, 0), fond(rgb, w, h, 1), fond(rgb, w, h, 2)], out = Buffer.alloc(w * h * 3), hist = new Uint32Array(256);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const o = (y * w + x) * 3;
    for (let c = 0; c < 3; c++) { const b = Math.max(70, bgAt(F[c], x, y)), v = Math.min(255, rgb[o + c] * 255 / b * 1.02); out[o + c] = v; }
    hist[(0.299 * out[o] + 0.587 * out[o + 1] + 0.114 * out[o + 2]) | 0]++;
  }
  // point noir : 0,5 % des pixels les plus sombres (jamais plus de 90, pour ne pas écraser un scan pâle)
  const N = w * h; let a = 0, lo = 0; for (; lo < 255; lo++) { a += hist[lo]; if (a >= N * 0.005) break; } lo = Math.min(90, lo);
  const lut = new Uint8Array(256); for (let v = 0; v < 256; v++) lut[v] = Math.max(0, Math.min(255, Math.round((v - lo) * 255 / Math.max(60, 255 - lo))));
  if (rendu === "nb") {
    const hh = new Uint32Array(256); for (let i = 0; i < N; i++) { const o = i * 3; hh[lut[(0.299 * out[o] + 0.587 * out[o + 1] + 0.114 * out[o + 2]) | 0]]++; }
    let sum = 0; for (let t = 0; t < 256; t++) sum += t * hh[t]; let sB = 0, wB = 0, mx = -1, th = 128;
    for (let t = 0; t < 256; t++) { wB += hh[t]; if (!wB) continue; const wF = N - wB; if (!wF) break; sB += t * hh[t]; const mB = sB / wB, mF = (sum - sB) / wF, bv = wB * wF * (mB - mF) * (mB - mF); if (bv > mx) { mx = bv; th = t; } }
    th = Math.min(200, Math.round(th * 1.08));
    const g1 = Buffer.alloc(N); for (let i = 0; i < N; i++) { const o = i * 3; g1[i] = lut[(0.299 * out[o] + 0.587 * out[o + 1] + 0.114 * out[o + 2]) | 0] > th ? 255 : 0; }
    return { data: g1, channels: 1 };
  }
  if (rendu === "gris") { const g1 = Buffer.alloc(N); for (let i = 0; i < N; i++) { const o = i * 3; g1[i] = lut[(0.299 * out[o] + 0.587 * out[o + 1] + 0.114 * out[o + 2]) | 0]; } return { data: g1, channels: 1 }; }
  for (let i = 0; i < N * 3; i++) out[i] = lut[out[i]];
  return { data: out, channels: 3 };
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
async function lireTexte(buf, lang, ms) {
  const langue = await choixLangue(lang); if (!langue) throw new Error("ocr_absent");
  const m = await sharp(buf, { failOn: "none" }).rotate().metadata(); let W = m.width || 0, H = m.height || 0; if (!W || !H) throw new Error("image_illisible");
  const k = Math.max(OCRSIDE, 1) / Math.max(W, H), s = Math.min(Math.max(k, 0.5), 2.5); // vise ~2000 px sur le grand côté (jamais plus de x2,5)
  const ow = Math.round(W * s), oh = Math.round(H * s), f = path.join(TMP, "yiri-ocr-" + crypto.randomBytes(8).toString("hex") + ".png");
  try {
    await sharp(buf, { failOn: "none" }).rotate().resize(ow, oh, { kernel: "lanczos3" }).greyscale().normalise().sharpen({ sigma: 0.8 }).png({ compressionLevel: 1 }).toFile(f);
    // deux lectures : « page » (bon ordre des lignes) et « texte épars » (photo penchée, affiche, étiquette) ; on garde la plus fournie
    const poids = (m) => m.reduce((a, x) => a + x.t.length, 0), cf = (m) => m.length ? m.reduce((a, x) => a + x.c * Math.max(1, x.t.length), 0) / m.reduce((a, x) => a + Math.max(1, x.t.length), 0) : 0;
    const A = parseTsv(await lire(f, langue, ms || 45000, 3), ow, oh);
    const B = parseTsv(await lire(f, langue, ms || 45000, 11), ow, oh);
    const mots = poids(B) > poids(A) * 1.25 ? B : A, conf = cf(mots);
    return { texte: texteDe(mots), mots: mots.length, conf: Math.round(conf), mode: mots === B ? "epars" : "page" };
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
      const m = await maskFn(jpeg); const r = quadFromMask(m.data, m.w, m.h);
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
  const qq = q || full, asp = q ? aspectPage(qq, W, H) : 0;
  const w1 = warp(rgb, W, H, qq, OUT, asp); mark("redressement");
  const rendu = opt.rendu === "gris" || opt.rendu === "nb" ? opt.rendu : "couleur";
  const net = nettoyer(w1.rgb, w1.w, w1.h, rendu); mark("nettoyage");
  const fin = sharp(net.data, { raw: { width: w1.w, height: w1.h, channels: net.channels } });
  const jpg = await fin.clone().sharpen({ sigma: 1.0, m1: 0.5, m2: 1.2 }).jpeg({ quality: 86, mozjpeg: true }).toBuffer();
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
