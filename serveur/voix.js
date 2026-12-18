// YiriDesign — voix off française GRATUITE sur ton propre serveur : Kokoro-82M (licence Apache 2.0, usage commercial permis).
// Chargé par detourage.js (route POST /detourage/voix). Fichiers installés par « bash modele.sh voix » dans /opt/yiri-detourage/kokoro/ :
//   model.onnx (modèle 8 bits, ≈ 90 Mo), tokenizer.json (alphabet des sons), ff_siwis.bin (voix française féminine).
// Lecture : texte → sons (programme eSpeak NG installé sur le serveur) → modèle → audio 24 kHz → WAV.
"use strict";
const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");
const ort = require(process.env.ORT_MODULE || "onnxruntime-node");

const DIR = process.env.KOKORO_DIR || path.join(__dirname, "kokoro");
const SR = 24000, STYLE = 256;
let SESS = null, VOCAB = null, VOIX = {};
// eSpeak NG (programme du serveur) : texte français → alphabet des sons (IPA)
function PHON(texte, langue) {
  const v = String(langue || "fr-fr").toLowerCase().startsWith("fr") ? "fr" : "en-us";
  return new Promise((ok, ko) => execFile("espeak-ng", ["-v", v, "-q", "--ipa", "--", texte], { timeout: 15000 }, (e, out) => e ? ko(e) : ok(String(out).replace(/[\r\n_]+/g, " ").replace(/\s+/g, " ").trim())));
}

function pret() { return fs.existsSync(path.join(DIR, "model.onnx")) && fs.existsSync(path.join(DIR, "tokenizer.json")) && fs.existsSync(path.join(DIR, "ff_siwis.bin")); }

async function charger() {
  if (SESS) return;
  const tk = JSON.parse(fs.readFileSync(path.join(DIR, "tokenizer.json"), "utf8"));
  VOCAB = (tk && tk.model && tk.model.vocab) || tk.vocab;
  if (!VOCAB || typeof VOCAB !== "object") throw new Error("alphabet_absent");
  SESS = await ort.InferenceSession.create(path.join(DIR, "model.onnx"), { intraOpNumThreads: +(process.env.VOIX_THREADS || 1), graphOptimizationLevel: "all" });
}
function voix(nom) {
  if (!VOIX[nom]) { const b = fs.readFileSync(path.join(DIR, nom + ".bin")); VOIX[nom] = new Float32Array(b.buffer, b.byteOffset, Math.floor(b.length / 4)); }
  return VOIX[nom];
}

// Texte → sons. La ponctuation est gardée telle quelle (le modèle s'en sert pour les pauses et l'intonation).
const PONCT = /([.,!?;:…—]+)/;
async function sons(texte, langue) {
  const t = String(texte).replace(/[«»"“”]/g, " ").replace(/[()\[\]{}<>*_#]/g, " ").replace(/\s+/g, " ").trim();
  const morceaux = t.split(PONCT);
  let out = "";
  for (const m of morceaux) {
    if (!m) continue;
    if (PONCT.test(m)) { out = out.replace(/\s+$/, "") + m[0] + " "; continue; }
    const w = m.trim(); if (!w) continue;
    const r = await PHON(w, langue);
    out += (Array.isArray(r) ? r.join(" ") : String(r)) + " ";
  }
  // petites corrections faites aussi par Kokoro (misaki) pour les langues autres que l'anglais
  out = out.replace(/\u0329|\u032f/g, "").replace(/\s+/g, " ").trim();
  return out;
}

function ids(ps) { const a = []; for (const ch of ps) { const v = VOCAB[ch]; if (v !== undefined) a.push(v); } return a; }

// Découpe en phrases de 400 sons au plus (le modèle accepte 510 au maximum)
function decouper(ps) {
  const phr = ps.split(/(?<=[.!?…])\s+/), L = []; let cur = "";
  for (const p of phr) {
    if ((cur + " " + p).length > 400 && cur) { L.push(cur); cur = p; } else cur = cur ? cur + " " + p : p;
    while (cur.length > 400) { const k = cur.lastIndexOf(" ", 400); const c = k > 100 ? k : 400; L.push(cur.slice(0, c)); cur = cur.slice(c).trim(); }
  }
  if (cur) L.push(cur);
  return L;
}

async function bloc(ps, nomVoix, vitesse) {
  const t = ids(ps); if (!t.length) return new Float32Array(0);
  const input = BigInt64Array.from([0, ...t, 0].map((x) => BigInt(x)));
  const v = voix(nomVoix), n = Math.min(t.length, 509), off = n * STYLE;
  if (off + STYLE > v.length) throw new Error("voix_invalide");
  const feeds = {
    input_ids: new ort.Tensor("int64", input, [1, input.length]),
    style: new ort.Tensor("float32", v.slice(off, off + STYLE), [1, STYLE]),
    speed: new ort.Tensor("float32", Float32Array.from([vitesse]), [1]),
  };
  const r = await SESS.run(feeds);
  const w = r.waveform || r[SESS.outputNames[0]];
  return w.data;
}

function wav(f32) {
  const n = f32.length, b = Buffer.alloc(44 + n * 2);
  b.write("RIFF", 0); b.writeUInt32LE(36 + n * 2, 4); b.write("WAVE", 8); b.write("fmt ", 12); b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(SR, 24); b.writeUInt32LE(SR * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write("data", 36); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) { const x = Math.max(-1, Math.min(1, f32[i])); b.writeInt16LE(Math.round(x < 0 ? x * 32768 : x * 32767), 44 + i * 2); }
  return b;
}

// texte (900 caractères max) → { wav (Buffer), secondes }
async function lire(texte, opt) {
  if (!pret()) throw new Error("voix_absente");
  await charger();
  const langue = "fr-fr", nomVoix = "ff_siwis";
  const vitesse = Math.max(0.7, Math.min(1.3, +(opt && opt.vitesse) || 1));
  const ps = await sons(String(texte).slice(0, 900), langue);
  if (ps.length < 2) throw new Error("texte_vide");
  const parts = [], pause = new Float32Array(Math.round(SR * 0.25));
  for (const p of decouper(ps)) { const a = await bloc(p, nomVoix, vitesse); if (a.length) { parts.push(a, pause); } }
  const tot = parts.reduce((s, a) => s + a.length, 0); if (!tot) throw new Error("audio_vide");
  const all = new Float32Array(tot); let o = 0; for (const a of parts) { all.set(a, o); o += a.length; }
  return { wav: wav(all), secondes: +(tot / SR).toFixed(2) };
}

async function sante() { return pret(); }
module.exports = { lire, sante, pret };
