// ===== Correction du texte par LanguageTool (gratuit, sur ton serveur) =====
// LanguageTool tourne en service local (127.0.0.1:8010). Ici : appel + transformation de la réponse
// en liste de corrections {de, a, t, why}, au même format que le service Gemini.
"use strict";
const http = require("http");

const PORT = +process.env.LT_PORT || 8010;
const LANGS = { fr: "fr", en: "en-US", es: "es", pt: "pt-PT", de: "de-DE", ar: "ar" }; // zh : non pris en charge → l'appelant bascule sur Gemini
const STYLE = new Set(["STYLE", "REDUNDANCY", "PLAIN_ENGLISH", "WIKIPEDIA", "COLLOQUIALISMS", "REPETITIONS_STYLE", "CREATIVE_WRITING", "GENDER_NEUTRALITY"]);

function appel(texte, langue, ms) {
  return new Promise((res, rej) => {
    const body = "language=" + encodeURIComponent(langue) + "&level=default&text=" + encodeURIComponent(texte);
    const rq = http.request({ host: "127.0.0.1", port: PORT, path: "/v2/check", method: "POST", timeout: ms || 20000,
      headers: { "Content-Type": "application/x-www-form-urlencoded", "Content-Length": Buffer.byteLength(body) } }, (r) => {
      const ps = []; r.on("data", (d) => ps.push(d));
      r.on("end", () => { if (r.statusCode !== 200) return rej(new Error("lt_" + r.statusCode)); try { res(JSON.parse(Buffer.concat(ps).toString("utf8"))); } catch (e) { rej(new Error("lt_json")); } });
    });
    rq.on("timeout", () => rq.destroy(new Error("lt_delai"))); rq.on("error", rej); rq.end(body);
  });
}

// élargit le passage aux mots voisins tant qu'il apparaît plusieurs fois dans le texte (l'application remplace le 1er passage trouvé)
function unique(texte, i, j, rempl) {
  let a = i, b = j, ins = rempl;
  for (let n = 0; n < 4 && texte.indexOf(texte.slice(a, b)) !== texte.lastIndexOf(texte.slice(a, b)); n++) {
    const g = texte.slice(0, a).match(/(\S+\s*)$/), d = texte.slice(b).match(/^(\s*\S+)/);
    if (n % 2 === 0 && g) { a -= g[1].length; ins = g[1] + ins; } else if (d) { b += d[1].length; ins = ins + d[1]; } else if (g) { a -= g[1].length; ins = g[1] + ins; } else break;
  }
  return { de: texte.slice(a, b), a: ins };
}

function convertir(texte, rep) {
  const out = [], vus = new Set();
  for (const m of Array.isArray(rep && rep.matches) ? rep.matches : []) {
    const cat = String(m.rule && m.rule.category && m.rule.category.id || "").toUpperCase();
    if (STYLE.has(cat)) continue;                                   // le style reste au service « style »
    const r = m.replacements && m.replacements[0] && m.replacements[0].value; if (typeof r !== "string") continue;
    const i = m.offset, j = m.offset + m.length, de0 = texte.slice(i, j);
    if (!de0.trim() || r === de0 || /[\[\]]/.test(de0) || /^\d+$/.test(de0.trim())) continue;   // marqueurs [P1], nombres seuls : on n'y touche pas
    if (/\[P\d+\]/.test(texte.slice(Math.max(0, i - 4), j + 4)) && /\[|\]/.test(texte.slice(Math.max(0, i - 4), j + 4)) && de0.length < 3) continue;
    const u = unique(texte, i, j, r); if (!u.de || u.de === u.a || u.de.length > 300 || vus.has(u.de)) continue; vus.add(u.de);
    out.push({ de: u.de, a: u.a.slice(0, 300), t: "gram", why: String(m.shortMessage || m.message || "").slice(0, 160) });
    if (out.length >= 80) break;
  }
  return out;
}

async function corriger(texte, lang, ms) {
  texte = String(texte || "").slice(0, 9000);
  if (texte.trim().length < 5) throw new Error("texte_vide");
  const L = LANGS[String(lang || "fr").slice(0, 2).toLowerCase()]; if (!L) throw new Error("langue_non_geree");
  return convertir(texte, await appel(texte, L, ms));
}

async function sante() { try { await appel("Bonjour.", "fr", 5000); return true; } catch (_) { return false; } }

module.exports = { corriger, sante, convertir, unique };
