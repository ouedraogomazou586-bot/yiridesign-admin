// ===== BLOC SERVEUR : tout ce qui tourne sur TON serveur (Clouvider / RackNerd) =====
// Secrets utilisés : DETOURAGE_URL, RELAY_KEY  (+ PHOTOROOM_API_KEY, premier choix du Portrait studio, secours ailleurs)
// Services : bg (détourage de photo) et scan (scanner HD : bords, page propre, lecture du texte). Aucun nom de fournisseur n'est visible pour l'utilisateur.
import { b64ToBytes, bytesToB64, rpc, viaPasserelle } from "./commun.ts";

// premier : "serveur" = ton serveur SEUL (0 F) ; "photoroom" = moteur C puis ton serveur ; "photoroom_seul" = moteur C seul.
// Si le premier choix échoue ou n'a plus de crédit, l'autre prend le relais : le client est servi quand même.
// ===== Détourage par Cloudflare Images (Worker « yiri-detourage », modèle BiRefNet) =====
// Secrets : DETOURAGE_CF_URL (adresse du Worker) et DETOURAGE_CF_KEY (même valeur que la variable CLE du Worker).
// Gratuit jusqu'à 5 000 photos par mois ; au-delà, ou en cas d'échec, Photoroom prend le relais.
export const cfDetourageActif = () => !!(Deno.env.get("DETOURAGE_CF_URL") && Deno.env.get("DETOURAGE_CF_KEY"));
async function viaCloudflare(bytes: Uint8Array, ms: number) {
  const url = Deno.env.get("DETOURAGE_CF_URL")!.replace(/\/+$/, "") + "/detourer";
  const r = await fetch(url, {
    method: "POST",
    headers: { "x-cle": Deno.env.get("DETOURAGE_CF_KEY")!, "Content-Type": "image/jpeg" },
    body: bytes, signal: AbortSignal.timeout(ms),
  });
  if (!r.ok) throw new Error("cf_detourage_" + r.status);
  if (!String(r.headers.get("content-type") || "").includes("image/png")) throw new Error("cf_detourage_format");
  const out = new Uint8Array(await r.arrayBuffer());
  if (out.length < 1000) throw new Error("cf_detourage_vide");
  return { image: bytesToB64(out), mime: "image/png", fournisseur: "cloudflare" };
}

export async function bg(p: any, premier: "serveur" | "photoroom" | "photoroom_seul" | "cloudflare" | "cloudflare_seul" = "serveur") {
  const portrait = p?.mode === "portrait"; // photo d'identité : modèle portrait rapide, TON serveur uniquement
  const objet = p?.mode === "objet";       // produits et objets : modèle objet rapide (U²-Net), TON serveur
  const xmode = portrait ? "portrait" : objet ? "objet" : "";
  const bytes = b64ToBytes(String(p.image || ""));
  if (bytes.length < 500 || bytes.length > 6_000_000) throw new Error("image_invalide");
  const url = Deno.env.get("DETOURAGE_URL"), rk = Deno.env.get("RELAY_KEY");
  const prk = Deno.env.get("PHOTOROOM_API_KEY");

  const viaServeur = async (ms: number) => {
    const r = await fetch(url!, {
      method: "POST",
      headers: { "x-relay-key": rk!, "Content-Type": "application/octet-stream", ...(xmode ? { "x-mode": xmode } : {}), ...(portrait && p?.play === true ? { "x-affiner": "1" } : {}), ...(xmode && p?.sortie === "masque" ? { "x-sortie": "masque" } : {}) },
      body: bytes,
      signal: AbortSignal.timeout(ms),
    });
    if (!r.ok) throw new Error("detourage_" + r.status);
    const masque = r.headers.get("x-sortie") === "masque";
    return { image: bytesToB64(new Uint8Array(await r.arrayBuffer())), mime: "image/png", fournisseur: "serveur", ...(masque ? { masque: true } : {}) };
  };
  const viaMoteurC = async (ms: number) => {
    const fd = new FormData();
    fd.append("image_file", new Blob([bytes], { type: "image/jpeg" }), "photo.jpg");
    fd.append("format", "png");
    const r = await fetch("https://sdk.photoroom.com/v1/segment", { method: "POST", headers: { "x-api-key": prk! }, body: fd, signal: AbortSignal.timeout(ms) });
    if (!r.ok) throw new Error("image_echec_" + r.status);
    return { image: bytesToB64(new Uint8Array(await r.arrayBuffer())), mime: "image/png", fournisseur: "photoroom" };
  };

  // Détourage gratuit (costume de la photo) : Cloudflare SEUL, jamais de service payant ; en cas d'échec l'application utilise son détourage du téléphone
  if (premier === "cloudflare_seul") {
    if (!cfDetourageActif()) throw new Error("fournisseur_non_configure");
    return await viaCloudflare(bytes, 45_000);
  }
  // Portrait studio : Cloudflare d'abord (gratuit), puis Photoroom (moteur C) en secours ; jamais ton serveur
  if (premier === "cloudflare") {
    let err: unknown = new Error("fournisseur_non_configure");
    if (cfDetourageActif()) {
      try { return await viaCloudflare(bytes, 45_000); }
      catch (e) { err = e; console.error("détourage Cloudflare en échec, secours Photoroom :", e instanceof Error ? e.message : e); }
    }
    if (prk) { const out = await viaMoteurC(cfDetourageActif() ? 40_000 : 25_000); return cfDetourageActif() ? { ...out, secours: true } : out; }
    throw err;
  }
  const ordre: string[] = [];
  const seul = premier === "photoroom_seul"; // Portrait studio : moteur C uniquement, ton serveur ne sait pas faire la lumière
  // v465 : plus de secours moteur C pour le détourage normal (tu ne paies moteur C que pour les services qui l'utilisent exprès)
  const S = !!(url && rk) && !seul, P = !!prk && premier !== "serveur";
  if (premier !== "serveur") { if (P) ordre.push("p"); if (S) ordre.push("s"); }
  else { if (S) ordre.push("s"); if (P) ordre.push("p"); }
  let derniere: unknown = new Error("fournisseur_non_configure");
  for (let i = 0; i < ordre.length; i++) {
    const second = i > 0;
    try {
      const out = ordre[i] === "p" ? await viaMoteurC(second ? 40_000 : 25_000) : await viaServeur(portrait ? 30_000 : objet ? 60_000 : second ? 95_000 : 105_000);
      return second ? { ...out, secours: true } : out;
    } catch (e) { derniere = e; }
  }
  throw derniere;
}


// ===== Scanner HD : une page = une photo ; le serveur trouve les bords (ou garde ceux de l'application), redresse, nettoie et lit le texte =====
// Réponse : image (JPEG de la page propre, base64), q (4 coins en 0..1 de la photo envoyée), bords ("serveur" | "app" | "aucun"), mots (texte avec position, en 0..1 de la page), texte
export async function scan(p: any) {
  const t0 = Date.now();
  const url = Deno.env.get("DETOURAGE_URL"), rk = Deno.env.get("RELAY_KEY");
  if (!url || !rk) throw new Error("fournisseur_non_configure");
  const img = String(p?.image || "").replace(/^data:[^,]+,/, "");
  const n = b64ToBytes(img).length;
  if (n < 500 || n > 6_000_000) throw new Error("image_invalide");
  const num = (v: unknown) => typeof v === "number" && isFinite(v);
  const q = Array.isArray(p?.q) && p.q.length === 4 && p.q.every((c: any) => c && num(c.x) && num(c.y)) ? p.q.map((c: any) => ({ x: c.x, y: c.y })) : undefined;
  const body = {
    image: img, q,
    redetect: p?.redetect === true,
    rendu: ["couleur", "gris", "nb"].includes(p?.rendu) ? p.rendu : "couleur",
    lang: /^[a-z]{2}$/.test(String(p?.lang || "")) ? String(p.lang) : "fr",
    ocr: p?.ocr !== false,
  };
  const r = await fetch(url.replace(/\/+$/, "") + "/scan", {
    method: "POST",
    headers: { "x-relay-key": rk, "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(100_000),
  });
  if (!r.ok) throw new Error("scan_" + r.status);
  const j = await r.json();
  if (!j?.ok || !j?.image) throw new Error("scan_vide");
  let texte = j.texte, relu = "", avis = "";
  if (body.ocr) {
    try { const t = await relireCF(j.image, j.mots, j.ocr, body.lang, 135_000 - (Date.now() - t0)); if (t.texte) { texte = t.texte; relu = "cf"; } avis = t.avis; }
    catch (e) { console.error("scan : relecture Cloudflare impossible", e instanceof Error ? e.message : e); }
  }
  // mots (avec leur position) restent ceux du serveur : ils servent au texte invisible du PDF ; « texte » (copier, partager) peut venir de la relecture
  return { image: j.image, mime: "image/jpeg", q: j.q, bords: j.bords, w: j.w, h: j.h, mots: j.mots, texte, ocr: j.ocr, rendu: j.rendu, ...(relu ? { relu } : {}), ...(avis ? { avis } : {}), fournisseur: "serveur" };
}

// ===== Renfort de lecture (Cloudflare Workers AI, modèle de vision) =====
// Appelé SEULEMENT si la lecture du serveur (Tesseract) est faible : page vide de mots, confiance moyenne basse, ou beaucoup de mots douteux.
// Secrets déjà utilisés par moteur A : CF_ACCOUNT_ID, CF_AI_TOKEN. Réglages facultatifs : CF_VISION_MODEL, CF_PLAFOND_RELECTURE_JOUR (100 par défaut),
// SCAN_RELECTURE ("0" pour couper). En cas d'échec, de délai ou de plafond atteint : on garde simplement le texte du serveur.
const LANGUE: Record<string, string> = { fr: "français", en: "anglais", ar: "arabe", es: "espagnol", pt: "portugais", de: "allemand", zh: "chinois" };
export function lectureFaible(mots: unknown, etat: unknown): boolean {
  const M = Array.isArray(mots) ? mots.filter((m: any) => m && typeof m.t === "string") : [];
  if (etat === "vide") return true;                       // aucun mot reconnu : écriture à la main, photo floue… ou page sans texte (le modèle le dira)
  if (etat !== "ok" || M.length === 0) return false;      // lecture absente ou en erreur sur le serveur : rien à comparer
  const conf = M.reduce((a: number, m: any) => a + (Number(m.c) || 0), 0) / M.length;
  const douteux = M.filter((m: any) => (Number(m.c) || 0) < 60).length / M.length;
  return conf < 88 || douteux > 0.12;   // seuils resserrés : la relecture Cloudflare intervient plus souvent pour un texte plus juste
}
export function nettoyerRelecture(t: string): string {
  let s = String(t || "").replace(/\r/g, "").trim();
  s = s.replace(/^```[a-z]*\n?/i, "").replace(/\n?```$/, "").trim();
  if (/^(je ne peux|je suis désolé|désolé|i can'?t|i cannot|i'?m sorry|sorry)/i.test(s)) return "";
  if (/^\[?(aucun texte|no text)\]?\.?$/i.test(s)) return "";
  return s.slice(0, 20000);
}
async function relireCF(imageB64: string, mots: unknown, etat: unknown, lang: string, resteMs = 30_000): Promise<{ texte: string; avis: string }> {
  const vide = { texte: "", avis: "" };
  if (Deno.env.get("SCAN_RELECTURE") === "0" || resteMs < 12_000) return vide; // la fonction a une durée limitée : pas de relecture si le serveur a déjà pris presque tout le temps
  const id = Deno.env.get("CF_ACCOUNT_ID"), tk = Deno.env.get("CF_AI_TOKEN");
  if (!id || !tk || !lectureFaible(mots, etat)) return vide;
  const max = Math.max(1, Math.min(2000, Number(Deno.env.get("CF_PLAFOND_RELECTURE_JOUR") || 200)));
  const st = await rpc("ia_gratuit", { p_device: "__global", p_kind: "cf_relecture", p_max: max, p_prendre: true });
  if (!st?.ok) return vide;                                  // plafond du jour atteint : on n'entame pas la réserve gratuite
  const model = Deno.env.get("CF_VISION_MODEL") || "@cf/meta/llama-4-scout-17b-16e-instruct";
  const consigne = "Tu es un outil de transcription (OCR). Recopie EXACTEMENT le texte visible sur cette page scannée, langue principale : " + (LANGUE[lang] || "français") +
    ". Garde l'ordre de lecture et les retours à la ligne. N'invente rien, ne corrige rien, ne traduis rien, n'ajoute aucun commentaire. " +
    "Si un mot est illisible, écris [illisible]. S'il n'y a aucun texte, réponds seulement : [aucun texte].";
  const avisP = avisPhoto(imageB64, id, tk, model, Math.min(25_000, resteMs));
  const r = await viaPasserelle(`https://api.cloudflare.com/client/v4/accounts/${id}/ai/run/${model}`, {
    method: "POST", headers: { Authorization: `Bearer ${tk}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      messages: [{ role: "user", content: [{ type: "text", text: consigne }, { type: "image_url", image_url: { url: "data:image/jpeg;base64," + imageB64 } }] }],
      max_tokens: 3000, temperature: 0,
    }),
    signal: AbortSignal.timeout(Math.min(30_000, resteMs)),
  });
  if (!r.ok) throw new Error("relecture_" + r.status);
  const jr = await r.json();
  if (jr?.success === false) throw new Error("relecture_refus");
  const res = jr?.result, brut = typeof res?.response === "string" ? res.response : (res?.choices?.[0]?.message?.content ?? "");
  const t = nettoyerRelecture(String(brut));
  // garde-fou : la relecture ne doit pas être beaucoup plus pauvre que la lecture du serveur
  const avant = Array.isArray(mots) ? (mots as any[]).map((m) => m?.t || "").join(" ").replace(/\s+/g, "").length : 0;
  const avis = await avisP;
  if (t.replace(/\s+/g, "").length < Math.max(2, avant * 0.5)) return { texte: "", avis };
  return { texte: t, avis };
}
// Avis sur la photo (un seul mot) : aide la personne à refaire une meilleure photo. Échec ou doute : aucun avis.
async function avisPhoto(imageB64: string, id: string, tk: string, model: string, ms: number): Promise<string> {
  try {
    const r = await viaPasserelle(`https://api.cloudflare.com/client/v4/accounts/${id}/ai/run/${model}`, {
      method: "POST", headers: { Authorization: `Bearer ${tk}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        messages: [{ role: "user", content: [{ type: "text", text: "Look at this scanned document page. Answer with exactly ONE word among: ok, blurry, dark, cutoff, glare. blurry = text out of focus; dark = too dark or shadowed; cutoff = part of the page is missing at an edge; glare = bright reflection hides text; ok = readable." }, { type: "image_url", image_url: { url: "data:image/jpeg;base64," + imageB64 } }] }],
        max_tokens: 6, temperature: 0,
      }),
      signal: AbortSignal.timeout(ms),
    });
    if (!r.ok) return "";
    const jr = await r.json();
    const res = jr?.result, brut = String(typeof res?.response === "string" ? res.response : (res?.choices?.[0]?.message?.content ?? "")).toLowerCase();
    const m = brut.match(/blurry|dark|cutoff|glare/);
    return m ? m[0] : "";
  } catch { return ""; }
}

// Lecture du texte d'une photo sur ton serveur (0 F). Si la lecture est trop incertaine (écriture à la main, photo floue),
// on lève une erreur et le routeur bascule sur moteur B.
export async function ocr(p: any) {
  const url = Deno.env.get("DETOURAGE_URL"), rk = Deno.env.get("RELAY_KEY");
  if (!url || !rk) throw new Error("fournisseur_non_configure");
  const img = String(p?.image || "").replace(/^data:[^,]+,/, "");
  const n = b64ToBytes(img).length;
  if (n < 500 || n > 6_000_000) throw new Error("image_invalide");
  const r = await fetch(url.replace(/\/+$/, "") + "/ocr", {
    method: "POST", headers: { "x-relay-key": rk, "Content-Type": "application/json" },
    body: JSON.stringify({ image: img, lang: /^[a-z]{2}$/.test(String(p?.lang || "")) ? String(p.lang) : "fr" }),
    signal: AbortSignal.timeout(70_000),
  });
  if (!r.ok) throw new Error("ocr_" + r.status);
  const j = await r.json();
  const t = String(j?.texte || "");
  if (!j?.ok || t.replace(/\s+/g, "").length < 2 || !(Number(j.conf) >= (j.mode === "epars" ? 90 : 70))) throw new Error("ocr_faible"); // photo penchée ou écriture douteuse : moteur B lit mieux
  return { texte: t.slice(0, 20000), fournisseur: "serveur" };
}

// Correction (grammaire, accords, conjugaison, orthographe) par LanguageTool sur ton serveur. Le « style » reste sur moteur B.
export async function corriger(p: any) {
  const url = Deno.env.get("DETOURAGE_URL"), rk = Deno.env.get("RELAY_KEY");
  if (!url || !rk) throw new Error("fournisseur_non_configure");
  const texte = String(p?.texte || "").slice(0, 9000);
  if (texte.trim().length < 5) throw new Error("texte_vide");
  const r = await fetch(url.replace(/\/+$/, "") + "/corriger", {
    method: "POST", headers: { "x-relay-key": rk, "Content-Type": "application/json" },
    body: JSON.stringify({ texte, lang: /^[a-z]{2}$/.test(String(p?.lang || "")) ? String(p.lang) : "fr" }),
    signal: AbortSignal.timeout(25_000),
  });
  if (!r.ok) throw new Error("corr_" + r.status);
  const j = await r.json();
  if (!j?.ok || !Array.isArray(j.c)) throw new Error("corr_vide");
  return { c: j.c, fournisseur: "serveur" };
}

// Word / Excel / PowerPoint → PDF (LibreOffice sur ton serveur, 0 F) : le crédit n'est retiré que si le PDF est prêt
export async function pdf(p: any) {
  const url = Deno.env.get("DETOURAGE_URL"), rk = Deno.env.get("RELAY_KEY");
  if (!url || !rk) throw new Error("fournisseur_non_configure");
  const f = String(p?.fichier || "").replace(/^data:[^,]+,/, "");
  const n = b64ToBytes(f).length;
  if (n < 2 || n > 5_500_000) throw new Error("fichier_invalide");   // un petit .txt ou .csv est valide ; le serveur rejette lui-même les vrais fichiers cassés (422)
  const ext = String(p?.ext || "").toLowerCase().replace(/[^a-z]/g, "").slice(0, 5);
  const r = await fetch(url.replace(/\/+$/, "") + "/pdf", {
    method: "POST", headers: { "x-relay-key": rk, "Content-Type": "application/json" },
    body: JSON.stringify({ fichier: f, ext }), signal: AbortSignal.timeout(100_000),
  });
  if (r.status === 422) throw new Error("fichier_invalide");
  if (!r.ok) throw new Error("pdf_" + r.status);
  const j = await r.json();
  if (!j?.ok || !j?.pdf) throw new Error("pdf_vide");
  return { pdf: j.pdf, mime: "application/pdf", fournisseur: "serveur" };
}

// Voix off française gratuite sur ton serveur (Kokoro, licence Apache 2.0) : installée par « bash modele.sh voix »
let kokoroOccupe = false;   // une seule voix à la fois (serveur à 1 processeur)
export async function voixKokoro(texte: string, vitesse?: number): Promise<string> {
  if (kokoroOccupe) throw new Error("kokoro_occupe");
  kokoroOccupe = true;
  try { return await voixKokoroRun(texte, vitesse); } finally { kokoroOccupe = false; }
}
async function voixKokoroRun(texte: string, vitesse?: number): Promise<string> {
  const url = Deno.env.get("DETOURAGE_URL"), rk = Deno.env.get("RELAY_KEY");
  if (!url || !rk) throw new Error("fournisseur_non_configure");
  const r = await fetch(url.replace(/\/+$/, "") + "/voix", {
    method: "POST", headers: { "x-relay-key": rk, "Content-Type": "application/json" },
    body: JSON.stringify({ texte: String(texte).slice(0, 900), vitesse: vitesse && vitesse >= 0.5 && vitesse <= 1.3 ? vitesse : Number(Deno.env.get("KOKORO_VITESSE") || 0.85) }),
    signal: AbortSignal.timeout(110_000),
  });
  if (!r.ok) throw new Error("kokoro_" + r.status);
  const j = await r.json();
  if (!j?.ok || !j.audio) throw new Error("kokoro_vide");
  return String(j.audio);
}
