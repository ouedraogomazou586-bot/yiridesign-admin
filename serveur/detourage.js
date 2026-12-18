// YiriDesign — serveur de détourage (BiRefNet lite, licence MIT), sur ton propre serveur.
// Écoute seulement en local (127.0.0.1) ; Caddy le publie en HTTPS sur /detourage.
// Reçoit une photo (JPEG/PNG/WebP, 8 Mo max) et renvoie un PNG détouré (fond transparent).
// Protégé par la même clé que le relais (en-tête x-relay-key). Une seule photo à la fois (mémoire 1 Go).
"use strict";
const http = require("http");
const fs = require("fs");
const crypto = require("crypto");
const sharp = require("sharp");
const ort = require(process.env.ORT_MODULE || "onnxruntime-node");

const PORT = +(process.env.DET_PORT || 8081);
const KEY = process.env.RELAY_KEY || "";
const MODEL = process.env.DET_MODEL || "/opt/yiri-detourage/model.onnx";
const CONF = process.env.DET_CONF || "/opt/yiri-detourage/preprocessor_config.json";
const MAXB = 8 * 1024 * 1024;
if (KEY.length < 32) { console.error("RELAY_KEY manquante ou trop courte"); process.exit(1); }

// réglages du modèle : lus dans preprocessor_config.json s'il existe (sinon valeurs de BiRefNet)
let SIZE = 1024, MEAN = [0.485, 0.456, 0.406], STD = [0.229, 0.224, 0.225];
try {
  const c = JSON.parse(fs.readFileSync(CONF, "utf8"));
  const s = c.size || {}; SIZE = +(s.height || s.shortest_edge || c.size || SIZE) || SIZE;
  if (Array.isArray(c.image_mean)) MEAN = c.image_mean; if (Array.isArray(c.image_std)) STD = c.image_std;
} catch (_) {}
if (process.env.DET_SIZE) SIZE = +process.env.DET_SIZE;
if (process.env.DET_MEAN) MEAN = JSON.parse(process.env.DET_MEAN);
if (process.env.DET_STD) STD = JSON.parse(process.env.DET_STD);
const SIGMOID = process.env.DET_SIGMOID !== "0"; // BiRefNet renvoie des logits

let SESS = null;
async function sess() {
  if (!SESS) SESS = await ort.InferenceSession.create(MODEL, { executionProviders: ["cpu"], graphOptimizationLevel: "all", intraOpNumThreads: Math.max(1, Math.min(2, +process.env.DET_THREADS || 1)), enableMemPattern: false });
  return SESS;
}

// MODNet (portrait, 512 px, ~7 Mo) : mode « portrait » pour les photos d'identité, environ 1 s au lieu de 60 s
const MODNET = process.env.DET_MODNET || "/opt/yiri-detourage/modnet.onnx";
let SESS2 = null;
function haveModnet() { try { return fs.statSync(MODNET).size > 1_000_000; } catch (_) { return false; } }
async function sess2() {
  if (!SESS2) SESS2 = await ort.InferenceSession.create(MODNET, { executionProviders: ["cpu"], graphOptimizationLevel: "all", intraOpNumThreads: 1 });
  return SESS2;
}

// U²-Net (objets et produits, 320 px, licence Apache 2.0) : mode « objet », quelques secondes au lieu d'une minute
const U2NET = process.env.DET_U2NET || "/opt/yiri-detourage/u2net.onnx";
let SESS3 = null;
function haveU2() { try { return fs.statSync(U2NET).size > 100_000_000; } catch (_) { return false; } }
async function sess3() {
  if (!SESS3) SESS3 = await ort.InferenceSession.create(U2NET, { executionProviders: ["cpu"], graphOptimizationLevel: "all", intraOpNumThreads: Math.max(1, Math.min(2, +process.env.DET_THREADS || 1)) });
  return SESS3;
}

// file d'attente : une photo à la fois
let chain = Promise.resolve(), waiting = 0;
function queue(fn) { waiting++; const p = chain.then(fn, fn); chain = p.catch(() => {}); return p.finally(() => { waiting--; }); }

async function cutout(buf, mode, masque, affiner) {
  const portrait = mode === "portrait", objet = mode === "objet";
  const img = sharp(buf, { failOn: "none" }).rotate(); // respecte l'orientation de la photo
  const meta = await img.metadata();
  let W = meta.width || 0, H = meta.height || 0;
  if (!W || !H) throw new Error("image_illisible");
  const k = Math.min(1, (portrait ? 1280 : 1600) / Math.max(W, H)); W = Math.round(W * k); H = Math.round(H * k);
  const rgb = await img.clone().resize(W, H).removeAlpha().raw().toBuffer();
  // portrait : méthode officielle MODNet, côté court à 512 en gardant les proportions (multiples de 32)
  const kk = 512 / Math.min(W, H);
  const PW = portrait ? Math.max(32, Math.floor(W * kk / 32) * 32) : objet ? 320 : SIZE, PH = portrait ? Math.max(32, Math.floor(H * kk / 32) * 32) : objet ? 320 : SIZE;
  const mean = portrait ? [0.5, 0.5, 0.5] : objet ? [0.485, 0.456, 0.406] : MEAN, std = portrait ? [0.5, 0.5, 0.5] : objet ? [0.229, 0.224, 0.225] : STD, sig = portrait || objet ? false : SIGMOID;
  const inp = await sharp(rgb, { raw: { width: W, height: H, channels: 3 } }).resize(PW, PH, { fit: "fill" }).raw().toBuffer();
  const N = PW * PH, f = new Float32Array(3 * N);
  // U²-Net (méthode rembg) : l'image est d'abord divisée par sa valeur maximale
  let mxp = 255; if (objet) { mxp = 1; for (let i = 0; i < inp.length; i++) if (inp[i] > mxp) mxp = inp[i]; }
  for (let i = 0; i < N; i++) for (let c = 0; c < 3; c++) f[c * N + i] = (inp[i * 3 + c] / mxp - mean[c]) / std[c];
  const s = portrait ? await sess2() : objet ? await sess3() : await sess();
  const out = await s.run({ [s.inputNames[0]]: new ort.Tensor("float32", f, [1, 3, PH, PW]) });
  // U²-Net : la 1re sortie est le masque final ; BiRefNet et MODNet : la dernière
  const o = (objet ? out[s.outputNames[0]] : out[s.outputNames[s.outputNames.length - 1]]) || Object.values(out)[0];
  const v = o.data, m = Buffer.alloc(N);
  if (objet) { let mn = Infinity, mx = -Infinity; for (let i = 0; i < N; i++) { const t = v[i]; if (t < mn) mn = t; if (t > mx) mx = t; } const d = mx - mn || 1; for (let i = 0; i < N; i++) v[i] = (v[i] - mn) / d; }
  if (portrait) { let mn = Infinity, mx = -Infinity, nan = 0; for (let i = 0; i < N; i++) { const t = v[i]; if (t !== t) nan++; else { if (t < mn) mn = t; if (t > mx) mx = t; } } console.log("sortie portrait type=" + (o.type || "?") + " min=" + mn + " max=" + mx + " nan=" + nan + " taille=" + N + "/" + v.length); }
  for (let i = 0; i < N; i++) { let t = v[i]; if (sig) t = 1 / (1 + Math.exp(-t)); m[i] = Math.max(0, Math.min(255, Math.round(t * 255))); }
  // contrôle : un masque vide ou illisible (NaN) ne doit jamais partir chez le client
  let somme = 0; for (let i = 0; i < N; i++) somme += m[i];
  const couv = somme / (255 * N);
  console.log("masque " + (portrait ? "portrait" : objet ? "objet" : "précis") + " couverture=" + couv.toFixed(3));
  if (!(couv > 0.03)) throw new Error("masque_vide");
  const mask = await sharp(m, { raw: { width: PW, height: PH, channels: 1 } }).resize(W, H, { fit: "fill", kernel: "lanczos3" }).extractChannel(0).raw().toBuffer();
  // contrôle final : le masque agrandi doit ressembler au masque du modèle (sinon le client paierait pour un résultat faux)
  if (mask.length !== W * H) throw new Error("masque_taille");
  let s2 = 0; for (let i = 0; i < W * H; i++) s2 += mask[i];
  const couv2 = s2 / (255 * W * H);
  if (!(couv2 > 0.03 && couv2 < 0.97) || Math.abs(couv2 - couv) > 0.08) { console.error("masque final incohérent", couv.toFixed(3), couv2.toFixed(3)); throw new Error("masque_incoherent"); }
  // contours plus fins pour tous les modes (filtre guidé sur la vraie photo) : le masque du modèle est petit (320 à 1024 px), les bords sortent sinon flous ou en escalier
  let mask2 = mask;
  if (MATTING && process.env.DET_AFFINER !== "0") { try { mask2 = MATTING.affinerMasque(rgb, W, H, mask); } catch (e) { console.error("contours fins ignorés :", e && e.message); mask2 = mask; } }
  // « masque seul » : on renvoie juste le masque gris (≈ 30 à 80 Ko au lieu de 2 à 3 Mo) ; le téléphone a déjà la photo
  if (masque) return sharp(mask2, { raw: { width: W, height: H, channels: 1 } }).png({ compressionLevel: 9 }).toBuffer();
  let rgb2 = rgb;
  if (MATTING && mask2 !== mask) { try { rgb2 = MATTING.decontaminer(rgb, W, H, mask2); } catch (e) { rgb2 = rgb; } }
  const rgba = Buffer.alloc(W * H * 4);
  for (let i = 0; i < W * H; i++) { rgba[i * 4] = rgb2[i * 3]; rgba[i * 4 + 1] = rgb2[i * 3 + 1]; rgba[i * 4 + 2] = rgb2[i * 3 + 2]; rgba[i * 4 + 3] = mask2[i]; }
  return sharp(rgba, { raw: { width: W, height: H, channels: 4 } }).png({ compressionLevel: 6 }).toBuffer();
}

function same(a, b) { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); }
function send(res, st, body, type) { res.writeHead(st, { "Content-Type": type || "application/json", "Cache-Control": "no-store" }); res.end(typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body)); }

// scanner HD (bords, page propre, lecture du texte) : fichier à côté de celui-ci, facultatif
let MATTING = null; try { MATTING = require("./matting.js"); } catch (e) { console.log("contours fins absents :", e.message); }
let GRAM = null; try { GRAM = require("./grammaire.js"); } catch (e) { console.log("correcteur absent :", e.message); }
let CONV = null; try { CONV = require("./convertir.js"); } catch (e) { console.log("conversion PDF absente :", e.message); }
let VOIX = null; try { VOIX = require("./voix.js"); } catch (e) { console.log("voix off absente :", e.code === "MODULE_NOT_FOUND" ? "voix.js non installé" : e.message); }
let SCANNER = null; try { SCANNER = require("./scanner.js"); } catch (e) { console.log("scanner HD absent :", e.code === "MODULE_NOT_FOUND" ? "scanner.js non installé" : e.message); }
// masque du papier pour le scanner : le modèle « objet » (U²-Net) ; sans lui, les coins sont ceux de l'application
async function maskPapier(jpeg) {
  let png = null;
  // option « scanner précis » : le grand modèle (BiRefNet) trouve les bords ; s'il est trop lent, le modèle objets prend le relais
  if (process.env.SCAN_MASK === "precis") {
    try { png = await Promise.race([cutout(jpeg, "precis", true), new Promise((_, r) => setTimeout(() => r(new Error("delai_precis")), +process.env.SCAN_MASK_MS || 45000))]); }
    catch (e) { console.error("scanner précis indisponible, modèle objets :", e && e.message); png = null; }
  }
  if (!png) png = await cutout(jpeg, "objet", true);
  const r = await sharp(png).extractChannel(0).raw().toBuffer({ resolveWithObject: true });
  return { data: r.data, w: r.info.width, h: r.info.height };
}

http.createServer((req, res) => {
  const u = (req.url || "").split("?")[0];
  if (req.method === "GET" && u === "/detourage/sante") {
    const base = { ok: true, attente: waiting, taille: SIZE, portrait: haveModnet(), objet: haveU2(), contours: !!MATTING };
    const non = Promise.resolve(false);
    return Promise.all([GRAM ? GRAM.sante() : non, CONV ? CONV.sante() : non, SCANNER ? SCANNER.sante().catch(() => ({ ocr: false })) : non, VOIX ? VOIX.sante().catch(() => false) : non])
      .then(([g, c, s, v]) => send(res, 200, { ...base, scanner: !!SCANNER, ...(s ? { ocr: s.ocr, langues: s.langues } : {}), grammaire: g, pdf: c, voix: v }))
      .catch(() => send(res, 200, base));
  }
  if (req.method === "POST" && u === "/detourage/voix") {   // voix off française gratuite (Kokoro)
    if (!same(req.headers["x-relay-key"] || "", KEY)) return send(res, 401, { erreur: "cle" });
    if (!VOIX || !VOIX.pret()) return send(res, 501, { erreur: "absent" });
    if (waiting >= 3) return send(res, 503, { erreur: "occupe" });
    const ps = []; let nn = 0, tooBig = false;
    req.on("data", (d) => { nn += d.length; if (nn > 64 * 1024) { tooBig = true; req.destroy(); } else ps.push(d); });
    req.on("end", () => {
      if (tooBig) return;
      let b; try { b = JSON.parse(Buffer.concat(ps).toString("utf8")); } catch (_) { return send(res, 400, { erreur: "json" }); }
      const t0 = Date.now();
      queue(() => Promise.race([VOIX.lire(b && b.texte, { vitesse: b && b.vitesse }), new Promise((_, r) => setTimeout(() => r(new Error("delai")), +process.env.VOIX_TIMEOUT || 100000))]))
        .then((r) => { console.log("voix ok (" + r.secondes + " s d'audio)", Date.now() - t0, "ms"); send(res, 200, { ok: true, audio: r.wav.toString("base64"), mime: "audio/wav", secondes: r.secondes }); })
        .catch((e) => { console.error("voix erreur", e && e.message); send(res, /texte_vide/.test(e && e.message) ? 422 : 500, { erreur: String(e && e.message || "echec").slice(0, 30) }); });
    });
    return;
  }
  if (req.method === "POST" && u === "/detourage/pdf") {
    if (!same(req.headers["x-relay-key"] || "", KEY)) return send(res, 401, { erreur: "cle" });
    if (!CONV) return send(res, 501, { erreur: "absent" });
    if (waiting >= 3) return send(res, 503, { erreur: "occupe" });
    const ps = []; let nn = 0, tooBig = false;
    req.on("data", (d) => { nn += d.length; if (nn > MAXB) { tooBig = true; req.destroy(); } else ps.push(d); });
    req.on("end", () => {
      if (tooBig) return;
      let b; try { b = JSON.parse(Buffer.concat(ps).toString("utf8")); } catch (_) { return send(res, 400, { erreur: "json" }); }
      const f = Buffer.from(String(b && b.fichier || ""), "base64"), t0 = Date.now();
      queue(() => CONV.enPdf(f, b && b.ext, +process.env.PDF_TIMEOUT || 90000))
        .then((pdf) => { console.log("pdf ok (" + (f.length >> 10) + " Ko → " + (pdf.length >> 10) + " Ko)", Date.now() - t0, "ms"); send(res, 200, { ok: true, pdf: pdf.toString("base64") }); })
        .catch((e) => { console.error("pdf erreur", e && e.message); send(res, /fichier_invalide|format_non_gere/.test(e && e.message) ? 422 : 500, { erreur: String(e && e.message || "echec").slice(0, 30) }); });
    });
    return;
  }
  if (req.method === "POST" && (u === "/detourage/ocr" || u === "/detourage/corriger")) {
    if (!same(req.headers["x-relay-key"] || "", KEY)) return send(res, 401, { erreur: "cle" });
    const ocr = u === "/detourage/ocr";
    if (ocr ? !SCANNER : !GRAM) return send(res, 501, { erreur: "absent" });
    if (waiting >= 4) return send(res, 503, { erreur: "occupe" });
    const ps = []; let nn = 0, tooBig = false;
    req.on("data", (d) => { nn += d.length; if (nn > MAXB) { tooBig = true; req.destroy(); } else ps.push(d); });
    req.on("end", () => {
      if (tooBig) return;
      let b; try { b = JSON.parse(Buffer.concat(ps).toString("utf8")); } catch (_) { return send(res, 400, { erreur: "json" }); }
      const lang = /^[a-z]{2}$/.test(String(b && b.lang || "")) ? String(b.lang) : "fr", t0 = Date.now();
      if (!ocr) return GRAM.corriger(b && b.texte, lang).then((c) => { console.log("correction ok (" + c.length + ")", Date.now() - t0, "ms"); send(res, 200, { ok: true, c }); }).catch((e) => send(res, e && /langue_non_geree|texte_vide/.test(e.message) ? 422 : 502, { erreur: String(e && e.message || "echec").slice(0, 40) }));
      const img = Buffer.from(String(b && b.image || ""), "base64"); if (img.length < 500) return send(res, 400, { erreur: "image_invalide" });
      queue(() => Promise.race([SCANNER.lireTexte(img, lang, undefined, haveU2() ? maskPapier : null), new Promise((_, r) => setTimeout(() => r(new Error("delai")), 60000))]))
        .then((r) => { console.log("lecture ok (" + r.mots + " mots, confiance " + r.conf + ")", Date.now() - t0, "ms"); send(res, 200, { ok: true, texte: r.texte, mots: r.mots, conf: r.conf, mode: r.mode }); })
        .catch((e) => { console.error("lecture erreur", e && e.message); send(res, 500, { erreur: "echec" }); });
    });
    return;
  }
  if (req.method === "POST" && u === "/detourage/scan") {
    if (!same(req.headers["x-relay-key"] || "", KEY)) return send(res, 401, { erreur: "cle" });
    if (!SCANNER) return send(res, 501, { erreur: "scanner_absent" });
    if (waiting >= 4) return send(res, 503, { erreur: "occupe" });
    const ps = []; let nn = 0, tooBig = false;
    req.on("data", (d) => { nn += d.length; if (nn > MAXB) { tooBig = true; req.destroy(); } else ps.push(d); });
    req.on("end", () => {
      if (tooBig) return;
      let b; try { b = JSON.parse(Buffer.concat(ps).toString("utf8")); } catch (_) { return send(res, 400, { erreur: "json" }); }
      const img = Buffer.from(String(b && b.image || ""), "base64"); if (img.length < 500) return send(res, 400, { erreur: "image_invalide" });
      const q = Array.isArray(b.q) && b.q.length === 4 && b.q.every((p) => p && isFinite(p.x) && isFinite(p.y)) ? b.q.map((p) => ({ x: +p.x, y: +p.y })) : null;
      const opt = { q, redetect: b.redetect === true, rendu: ["couleur", "gris", "nb"].includes(b.rendu) ? b.rendu : "couleur", lang: /^[a-z]{2}$/.test(String(b.lang || "")) ? String(b.lang) : "fr", ocr: b.ocr !== false };
      const t0 = Date.now();
      queue(() => Promise.race([SCANNER.scanPage(img, opt, haveU2() ? maskPapier : null), new Promise((_, r) => setTimeout(() => r(new Error("delai")), +process.env.SCAN_TIMEOUT || 90000))]))
        .then((r) => {
          console.log("scanner ok (bords " + r.bords + ", texte " + r.ocr + ", " + r.mots.length + " mots)", Date.now() - t0, "ms", JSON.stringify(r.ms));
          const mots = r.mots.map((m) => ({ t: m.t, x: +m.x.toFixed(4), y: +m.y.toFixed(4), w: +m.w.toFixed(4), h: +m.h.toFixed(4), l: m.l }));
          send(res, 200, { ok: true, q: r.q, bords: r.bords, w: r.w, h: r.h, image: r.jpeg.toString("base64"), mime: "image/jpeg", mots, texte: r.texte, ocr: r.ocr, rendu: r.rendu });
        })
        .catch((e) => { console.error("scanner erreur", e && e.message); send(res, 500, { erreur: "echec" }); });
    });
    return;
  }
  if (req.method !== "POST" || u !== "/detourage") return send(res, 404, { erreur: "introuvable" });
  if (!same(req.headers["x-relay-key"] || "", KEY)) return send(res, 401, { erreur: "cle" });
  if (waiting >= 4) return send(res, 503, { erreur: "occupe" });
  const parts = []; let n = 0, big = false;
  req.on("data", (d) => { n += d.length; if (n > MAXB) { big = true; req.destroy(); } else parts.push(d); });
  req.on("end", () => {
    if (big) return;
    const buf = Buffer.concat(parts); if (buf.length < 500) return send(res, 400, { erreur: "image_invalide" });
    const t0 = Date.now();
    const xm = String(req.headers["x-mode"] || "");
    const mode = xm === "portrait" && haveModnet() ? "portrait" : xm === "objet" && haveU2() ? "objet" : "precis";
    const masque = String(req.headers["x-sortie"] || "") === "masque";
    queue(() => Promise.race([cutout(buf, mode, masque, String(req.headers["x-affiner"] || "") === "1"), new Promise((_, r) => setTimeout(() => r(new Error("delai")), mode === "portrait" ? 20000 : mode === "objet" ? 30000 : +process.env.DET_TIMEOUT || 110000))]))
      .then((png) => { console.log("détourage ok (" + mode + ")", Date.now() - t0, "ms"); if (masque) res.setHeader("x-sortie", "masque"); send(res, 200, png, "image/png"); })
      .catch((e) => { console.error("détourage erreur", e && e.message); send(res, 500, { erreur: "echec" }); });
  });
}).listen(PORT, "127.0.0.1", () => console.log("détourage prêt sur 127.0.0.1:" + PORT + " (taille " + SIZE + ")"));
// le modèle est chargé dès le démarrage, pour que la 1re photo ne soit pas plus lente
if (haveModnet()) sess2().then(() => console.log("modèle portrait chargé")).catch((e) => console.error("modèle portrait non chargé :", e.message));
// modèle objet : chargé à la première photo de produit seulement (économise la mémoire du serveur)
sess().then(() => console.log("modèle chargé")).catch((e) => console.error("modèle non chargé :", e.message));
