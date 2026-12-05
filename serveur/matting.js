// ===== Contours plus fins pour les portraits (photos d'identité) : filtre guidé + retrait du liseré du fond =====
"use strict";

function boxMean(src, w, h, r, out) {            // moyenne sur une fenêtre (2r+1)², bords inclus, temps constant par pixel
  const t = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {                  // horizontal
    let s = 0, o = y * w; const cnt = (x) => Math.min(w - 1, x + r) - Math.max(0, x - r) + 1;
    for (let x = 0; x <= Math.min(w - 1, r); x++) s += src[o + x];
    for (let x = 0; x < w; x++) { t[o + x] = s / cnt(x); const a = x + r + 1, b = x - r; if (a < w) s += src[o + a]; if (b >= 0) s -= src[o + b]; }
  }
  for (let x = 0; x < w; x++) {                  // vertical
    let s = 0; const cnt = (y) => Math.min(h - 1, y + r) - Math.max(0, y - r) + 1;
    for (let y = 0; y <= Math.min(h - 1, r); y++) s += t[y * w + x];
    for (let y = 0; y < h; y++) { out[y * w + x] = s / cnt(y); const a = y + r + 1, b = y - r; if (a < h) s += t[a * w + x]; if (b >= 0) s -= t[b * w + x]; }
  }
  return out;
}

function guided(I, P, w, h, r, eps) {
  const N = w * h, mI = new Float32Array(N), mP = new Float32Array(N), tmp = new Float32Array(N), a = new Float32Array(N), b = new Float32Array(N);
  boxMean(I, w, h, r, mI); boxMean(P, w, h, r, mP);
  for (let i = 0; i < N; i++) tmp[i] = I[i] * I[i]; const cI = boxMean(tmp, w, h, r, new Float32Array(N));
  for (let i = 0; i < N; i++) tmp[i] = I[i] * P[i]; const cIP = boxMean(tmp, w, h, r, new Float32Array(N));
  for (let i = 0; i < N; i++) { const v = cI[i] - mI[i] * mI[i], c = cIP[i] - mI[i] * mP[i]; a[i] = c / (v + eps); b[i] = mP[i] - a[i] * mI[i]; }
  const ma = boxMean(a, w, h, r, new Float32Array(N)), mb = boxMean(b, w, h, r, new Float32Array(N)), q = new Float32Array(N);
  for (let i = 0; i < N; i++) q[i] = ma[i] * I[i] + mb[i];
  return q;
}

// rgb : w*h*3 (Buffer), mask : w*h (Buffer 0..255). Renvoie un nouveau masque (Buffer) ; le masque d'origine si le résultat paraît suspect.
function affinerMasque(rgb, w, h, mask, opt) {
  const N = w * h, r = Math.max(3, Math.round(Math.min(w, h) * ((opt && opt.rayon) || 0.012))), eps = (opt && opt.eps) || 4e-4;
  const I = new Float32Array(N), P = new Float32Array(N);
  for (let i = 0; i < N; i++) { I[i] = (0.299 * rgb[i * 3] + 0.587 * rgb[i * 3 + 1] + 0.114 * rgb[i * 3 + 2]) / 255; P[i] = mask[i] / 255; }
  const q = guided(I, P, w, h, r, eps), near = boxMean(P, w, h, r * 2, new Float32Array(N)), out = Buffer.alloc(N);
  let s0 = 0, s1 = 0;
  for (let i = 0; i < N; i++) {
    const edge = near[i] > 0.015 && near[i] < 0.985;                  // seulement près du contour : le reste ne bouge pas
    let v = edge ? Math.max(0, Math.min(1, (q[i] - 0.06) / 0.88)) : P[i]; // petit durcissement : moins de flou autour des cheveux
    out[i] = Math.round(v * 255); s0 += P[i]; s1 += v;
  }
  if (!(s0 > 0) || Math.abs(s1 - s0) / s0 > 0.06) return mask;       // le contour ne doit jamais changer de taille de plus de 6 %
  return out;
}

// retire le liseré du fond sur les pixels de bord : la couleur du bord est remplacée par celle du sujet tout près (moyenne pondérée par l'opacité)
function decontaminer(rgb, w, h, alpha) {
  const N = w * h, r = Math.max(4, Math.round(Math.min(w, h) * 0.012)), wt = new Float32Array(N), ch = [0, 1, 2].map(() => new Float32Array(N)), sm = [0, 1, 2].map(() => new Float32Array(N));
  for (let i = 0; i < N; i++) { const a = alpha[i] / 255, k = a * a * a * a; wt[i] = k; for (let c = 0; c < 3; c++) ch[c][i] = rgb[i * 3 + c] * k; }
  const sw = boxMean(wt, w, h, r, new Float32Array(N)); for (let c = 0; c < 3; c++) boxMean(ch[c], w, h, r, sm[c]);
  const out = Buffer.from(rgb);
  for (let i = 0; i < N; i++) {
    const a = alpha[i] / 255; if (a >= 0.97 || a <= 0.01 || sw[i] < 1e-4) continue;
    const m = Math.min(1, (1 - a) * 1.3 + 0.15);                      // plus le pixel est transparent, plus on prend la couleur du sujet
    for (let c = 0; c < 3; c++) out[i * 3 + c] = Math.round(rgb[i * 3 + c] * (1 - m) + (sm[c][i] / sw[i]) * m);
  }
  return out;
}

module.exports = { affinerMasque, decontaminer, guided, boxMean };
