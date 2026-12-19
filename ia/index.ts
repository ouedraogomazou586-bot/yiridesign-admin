// ===== ROUTEUR : garde le nom swift-processor. Il choisit le bloc, retire les crédits, rembourse en cas d'erreur =====
import { CORS, J, rpc } from "./commun.ts";
import * as moteurB from "./moteur_b.ts";
import * as serveur from "./serveur.ts";
import * as cf from "./moteur_a.ts";
import { voixPlay } from "./voix_gratuite.ts";
import { resoudreTon } from "./moteur_b_1_reglages.ts";
let modeT = 0;
async function chargerMoteur() {   // choix « cloudflare / gemini » fait dans l'application administrateur, relu toutes les 30 s
  if (Date.now() - modeT < 30000) return;
  modeT = Date.now();
  try { cf.fixerMode(String(await rpc("ia_reglage_get", { p_cle: "moteur" }) || "cloudflare")); } catch (_) { /* garde le dernier choix */ }
}

async function clipSvc(_p: any) { throw new Error("service_non_disponible"); }
async function payantAUnite(_p: any) { return {}; }   // services « app_… » : on retire seulement les crédits

// UN SEUL ENDROIT pour dire quel bloc fait quoi :
const SERVICES: Record<string, (p: any) => Promise<unknown>> = {
  text: moteurB.text,     // moteur B
  voix: moteurB.voix,     // moteur B
  bg: serveur.bg,        // ton serveur seul (0 F), jamais moteur C
  pdf: serveur.pdf,      // Word / Excel / PowerPoint → PDF sur ton serveur (0 F) : crédit retiré seulement si le PDF est prêt
  scan: serveur.scan,    // scanner HD sur ton serveur (0 F) : crédit retiré seulement si la page est prête
  detour: (p) => serveur.bg(p, "cloudflare_seul"), // détourage Cloudflare gratuit (tête nette pour le costume de la photo), sans secours payant
  studio: (p) => serveur.bg(p, "cloudflare"), // Portrait studio : Cloudflare Images d'abord (gratuit), moteur C en secours ; sans secrets DETOURAGE_CF_* : moteur C seul, comme avant
  fond: moteurB.fond,     // moteur B
  logo: moteurB.logo,     // moteur B
  retouche: moteurB.retouche, // moteur B
  costume: moteurB.costume, // moteur B (photo d'identité en costume)
  studio_ia: moteurB.studioIA, // moteur B (vrai portrait studio : lumière, ombre, matériel) : crédit retiré seulement si l'image est prête
  affiche_ia: moteurB.afficheIA, // moteur B (affiche ultra réaliste) : crédit retiré seulement si l'image est prête
  ocr: async (p) => { if (p?.play !== true) return await moteurB.ocr(p); try { return await serveur.ocr(p); } catch (_) { return await moteurB.ocr(p); } }, // ton serveur d'abord (0 F), moteur B si la lecture est trop incertaine
  doc: moteurB.doc,       // moteur B
  cf_texte: (p) => (p?.redac || p?.improve) ? moteurB.text(p) : cf.texte(p),   // CV et « Améliorer » : même rédaction que le service payant (moteur A d'abord)
  cf_image: cf.image,
  cf_doc: cf.document,   // résumé, traduction, ton, titres automatiques (gratuit, Cloudflare)
  soustitres: cf.calage, // sous-titres calés sur la voix off (Cloudflare Whisper), gratuit
  voix_cf: (p) => voixPlay(p, resoudreTon),      // voix off Cloudflare gratuite : inactive tant que le secret CF_TTS_MODEL n'est pas réglé    // moteur A (gratuit) : fond réaliste des affiches métier, version Play et APK seulement
  clip: clipSvc,
};

// Services dont le nom varie (app_xxx, corr1..4, style1..4, corr_essai)
function trouver(kind: string): ((p: any) => Promise<unknown>) | null {
  if (SERVICES[kind]) return SERVICES[kind];
  if (/^app_[a-z0-9_]{1,40}$/.test(kind)) return payantAUnite;
  if (/^(corr|style)[1-4]$/.test(kind) || kind === "corr_essai") {
    // corrections de grammaire : LanguageTool sur ton serveur d'abord, moteur B en secours (et pour le style)
    if (/^style/.test(kind)) return (p) => moteurB.corriger(p, kind);
    return async (p) => { if (p?.play !== true) return await moteurB.corriger(p, kind); try { return await serveur.corriger(p); } catch (_) { return await moteurB.corriger(p, kind); } };
  }
  return null;
}

// Services « payés une fois le résultat prêt » : on ne retire les crédits qu'après la réussite
const APRES = new Set(["bg", "studio", "studio_ia", "affiche_ia", "costume", "scan", "pdf"]);


// Services offerts dans la version Play (avec publicité), et leur limite par jour et par appareil (réglable par les secrets PLAY_GRATUIT_SCAN, _OCR, _BG, _CORR)
function kindGratuit(kind: string): string {
  if (kind === "scan" || kind === "ocr" || kind === "bg" || kind === "pdf" || kind === "studio" || kind === "detour" || kind === "voix_cf" || kind === "soustitres") return kind;
  if (kind === "cf_doc") return "cfdoc";
  if (kind === "cf_texte" || kind === "cf_image") return "cf";   // un seul compteur pour les créations IA gratuites (texte ou fond)
  if (/^corr[1-4]$/.test(kind) || kind === "corr_essai") return "corr";
  return "";
}
// Limites réglées dans l'application administrateur (table gratuit_limites), lues avec 60 s de mémoire ; sinon secrets, sinon valeurs par défaut
let limCache: { t: number; v: Record<string, number> } = { t: 0, v: {} };
async function limitesAdmin(): Promise<Record<string, number>> {
  if (Date.now() - limCache.t < 60000) return limCache.v;
  try { const r = await rpc("gratuit_limites_get", {}); limCache = { t: Date.now(), v: (r && typeof r === "object") ? r as Record<string, number> : {} }; }
  catch (_e) { limCache = { t: Date.now() - 50000, v: limCache.v }; }
  return limCache.v;
}
async function limiteJour(kg: string): Promise<number> {
  const defaut: Record<string, number> = { scan: 5, ocr: 10, bg: 10, corr: 20, pdf: 5, cf: 4, studio: 5, detour: 10, voix_cf: 3, soustitres: 30, cfdoc: 8 };
  const adm = Number((await limitesAdmin())[kg] || 0);
  if (adm > 0) return Math.max(1, Math.min(200, adm));
  const env = Number(Deno.env.get("PLAY_GRATUIT_" + kg.toUpperCase()) || (kg === "scan" ? Deno.env.get("SCAN_GRATUIT_JOUR") : "") || 0);
  return Math.max(1, Math.min(200, env > 0 ? env : defaut[kg] || 5));
}

// Le moteur du service répond-il en ce moment ? (essai minimal gardé en mémoire ; un doute ne bloque jamais les services qui n'ont pas de sonde)
async function disponible(kind: string): Promise<boolean> {
  try {
    if (kind === "voix" || /^app_/.test(kind)) return true;
    if (/^(corr[1-4]|style[1-4]|corr_essai|cf_)/.test(kind)) return await cf.sondeCF();   // Cloudflare seul
    const ordre = cf.cfDabord() ? [cf.sondeCF, moteurB.sondeGemini] : [moteurB.sondeGemini, cf.sondeCF];
    for (const sonde of ordre) { if (await sonde()) return true; }
    return false;
  } catch (_) { return true; }
}

async function verifier(kind: string, device: string) {
  const cfg = await rpc("get_ia", {});
  if (cfg?.actif !== true) throw new Error("ia_inactive");
  const prix = Number(cfg?.prix?.[kind] || 0);
  if (!(prix > 0)) throw new Error("service_non_disponible");
  const st = await rpc("ia_statut", { p_device: device });
  if (!st?.abo && !(Number(st?.solde) >= prix)) throw new Error("solde_insuffisant");
}

// Réservé au compte administrateur connecté (les utilisateurs de l'application n'ont pas de compte)
async function estAdmin(req: Request): Promise<boolean> {
  const t = (req.headers.get("authorization") || "").replace(/^Bearer /i, "");
  if (!t) return false;
  try {
    // vérifie le rôle d'administrateur dans la base (et pas seulement l'existence d'un compte connecté)
    const r = await fetch(`${Deno.env.get("SUPABASE_URL")}/rest/v1/rpc/admin_ia_get`, {
      method: "POST", headers: { apikey: Deno.env.get("SUPABASE_ANON_KEY") || "sb_publishable_D7vXRASIe4twImyViuzW-A_d3JCvRl8", Authorization: `Bearer ${t}`, "Content-Type": "application/json" }, body: "{}",
    });
    try { await r.body?.cancel(); } catch (_) {}
    return r.ok;
  } catch (_) { return false; }
}

async function soldeMoteurC() {
  const k = Deno.env.get("PHOTOROOM_API_KEY");
  if (!k) return { ok: false, error: "cle_absente" };
  const r = await fetch("https://image-api.photoroom.com/v2/account", { headers: { "x-api-key": k }, signal: AbortSignal.timeout(15_000) });
  if (!r.ok) return { ok: false, error: "photoroom_" + r.status };
  const j = await r.json();
  return { ok: true, disponibles: j?.images?.available ?? null, inclus: j?.images?.subscription ?? null, plan: j?.plan ?? null };
}

// ===== Turnstile (Cloudflare) : vérifie qu'un vrai humain demande un service GRATUIT =====
// Secrets : TURNSTILE_SECRET (clé secrète du widget) et TURNSTILE_MODE :
//   absent ou "off" -> rien ne change ; "observer" -> on vérifie et on note le résultat, sans jamais bloquer ;
//   "bloquer" -> une demande gratuite sans jeton valide est refusée (aucun essai compté, rien n'est débité).
// Un jeton ne sert qu'une fois ; l'application en demande un par appel gratuit.
export async function verifierTurnstile(jeton: unknown, ip: string): Promise<"off" | "ok" | "absent" | "invalide" | "erreur"> {
  const mode = Deno.env.get("TURNSTILE_MODE") || "off", secret = Deno.env.get("TURNSTILE_SECRET");
  if (mode === "off" || !secret) return "off";
  const t = typeof jeton === "string" ? jeton.trim() : "";
  if (!t || t.length > 2048) return "absent";
  try {
    const fd = new FormData(); fd.append("secret", secret); fd.append("response", t); if (ip) fd.append("remoteip", ip);
    const r = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body: fd, signal: AbortSignal.timeout(8_000) });
    const j = await r.json();
    return j?.success === true ? "ok" : "invalide";
  } catch (_) { return "erreur"; }   // Cloudflare injoignable : jamais une raison de bloquer un vrai client
}

export const handler = async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return J({ ok: false, error: "methode" }, 405);
  const cl = Number(req.headers.get("content-length") || 0); if (cl > 30_000_000) return J({ ok: false, error: "trop_gros" }, 413);   // plafond de taille (30 Mo)
  let b: any; try { b = await req.json(); } catch (_) { return J({ ok: false, error: "json" }, 400); }
  if (b.action === "photoroom_solde") {
    if (!(await estAdmin(req))) return J({ ok: false, error: "refuse" }, 403);
    try { return J(await soldeMoteurC()); } catch (_) { return J({ ok: false, error: "reseau" }, 502); }
  }
  const device = String(b.device || "");
  // Remboursement automatique : le client n'a pas reçu (ou pas pu afficher) le résultat d'un appel déjà débité.
  // L'appel est retrouvé par son numéro aléatoire (rid), seulement pour le même téléphone, une seule fois, dans les 30 minutes.
  const rid = /^[a-f0-9]{16,40}$/.test(String(b.rid || "")) ? String(b.rid) : "";
  if (b.action === "rembourser") {
    if (!rid || !device) return J({ ok: false, error: "rid" }, 400);
    try { return J(await rpc("ia_rid_rembourser", { p_rid: rid, p_device: device, p_motif: String(b.motif || "").slice(0, 40) }) || { ok: false }); }
    catch (_) { return J({ ok: false, error: "indisponible" }); }
  }
  const noterRid = async (log: unknown) => { if (rid && log != null) { try { await rpc("ia_rid_note", { p_rid: rid, p_device: device, p_kind: String(b.kind || ""), p_log: String(log) }); } catch (_) {} } };
  const kind = String(b.kind || "");
  await chargerMoteur();
  const svc = trouver(kind);
  if (!svc) return J({ ok: false, error: "service_inconnu" }, 400);
  const msg = (e: unknown) => String((e as Error).message || e).slice(0, 60);
  // Message renvoyé à l'application : jamais le nom d'un fournisseur ni un code technique (les détails restent dans les journaux du serveur)
  const pub = (e: unknown) => { const m = msg(e); return /gemini|google|deepgram|kokoro|cloudflare|azure|whisper|llama|flux|photoroom|supabase|openai|anthropic|turnstile|\bcf_|https?:|\d{3}|fournisseur_(?!non_configure)/i.test(m) ? "service_indisponible" : m; };
  const t0 = Date.now();
  // Journal des fournisseurs (n'empêche jamais le service de répondre)
  const noter = async (prov: string, ok: boolean, secours: boolean) => {
    try { await rpc("ia_prov_log", { p_service: kind, p_fournisseur: prov, p_ok: ok, p_ms: Date.now() - t0, p_secours: secours }); } catch (_) {}
  };
  // Version Play : certains services sont gratuits (avec publicité côté application), N par jour et par appareil, aucun crédit retiré.
  // Le drapeau « play » dans la demande active aussi les moteurs de ton serveur (lecture, correcteur, contours fins) ; sans lui, tout reste comme avant.
  const kg = kindGratuit(kind);
  if (kg && b.payload?.play === true) {
    const max = await limiteJour(kg);
    // Portrait studio gratuit : plafond global propre (150 par jour par défaut, secret STUDIO_PLAFOND_JOUR), pour rester dans les 5 000 détourages gratuits par mois de Cloudflare et limiter le secours payant Photoroom
    // Portrait studio et détourage Cloudflare : un plafond global COMMUN (160 par jour par défaut, secret CF_IMAGES_PLAFOND_JOUR), pour rester sous les 5 000 détourages gratuits par mois de Cloudflare
    const cfImg = kg === "studio" || kg === "detour";
    // Plafonds globaux par défaut pour les services qui consomment le quota gratuit Cloudflare (réglables : FREE_PLAFOND_<SERVICE>, ex. FREE_PLAFOND_SOUSTITRES)
    const GM_DEFAUT: Record<string, number> = { soustitres: 200, cf: 500, voix_cf: 200 };
    const gm = Math.max(0, Math.min(100000, Number((cfImg ? Deno.env.get("CF_IMAGES_PLAFOND_JOUR") || Deno.env.get("STUDIO_PLAFOND_JOUR") || 160 : 0) || Deno.env.get("FREE_PLAFOND_" + kg.toUpperCase()) || GM_DEFAUT[kg] || Deno.env.get("FREE_PLAFOND_JOUR") || 3000)));
    const gk = cfImg ? "g_cfimg" : "g_" + kg;
    if (!device) return J({ ok: false, error: "service_non_disponible", debite: false }, 400);
    const ts = await verifierTurnstile(b.payload?.ts, (req.headers.get("cf-connecting-ip") || req.headers.get("x-forwarded-for") || "").split(",")[0].trim());
    if (ts !== "off") {
      try { await rpc("ia_prov_log", { p_service: "turnstile", p_fournisseur: ts, p_ok: ts === "ok", p_ms: Date.now() - t0, p_secours: false }); } catch (_) {}
      if ((ts === "absent" || ts === "invalide") && Deno.env.get("TURNSTILE_MODE") === "bloquer") return J({ ok: false, error: "verification_robot", debite: false }, 403);
    }
    if (b.payload && typeof b.payload === "object") delete b.payload.ts;
    let pr: any = null;
    try {
      const cfg = await rpc("get_ia", {});
      if (cfg?.actif !== true) return J({ ok: false, error: "ia_inactive", debite: false }, 402);
      // Réservation AVANT le travail (opération atomique côté base) : des demandes lancées en parallèle ne peuvent plus passer toutes la vérification.
      if (gm > 0) { const g0 = await rpc("ia_gratuit", { p_device: "__global", p_kind: gk, p_max: gm, p_prendre: false }); if (!g0?.ok) return J({ ok: false, error: "service_sature", debite: false, reste: 0 }, 429); }
      pr = await rpc("ia_gratuit", { p_device: device, p_kind: kg, p_max: max, p_prendre: true });
      if (!pr?.ok) return J({ ok: false, error: "limite_du_jour", debite: false, reste: 0 }, 429);
      // Plafond global par jour (tous les appareils) : le numéro d'appareil est déclaré par l'application, un tricheur pourrait en inventer à l'infini.
      if (gm > 0) { const g = await rpc("ia_gratuit", { p_device: "__global", p_kind: gk, p_max: gm, p_prendre: true }); if (!g?.ok) return J({ ok: false, error: "service_sature", debite: false, reste: 0 }, 429); }
    } catch (_e) { return J({ ok: false, error: "service_non_disponible", debite: false }, 503); }
    let out: Record<string, unknown>;
    try { out = await svc({ ...(b.payload || {}), play: true }) as Record<string, unknown>; }
    catch (e) {
      await noter("?", false, false);
      // l'essai n'est pas perdu si le service a échoué (fonction facultative côté base ; sans elle, l'essai reste compté)
      try { await rpc("ia_gratuit_rendre", { p_device: device, p_kind: kg }); } catch (_e) { /* fonction absente */ }
      return J({ ok: false, error: pub(e), debite: false }, 502);
    }
    const prov = String(out?.fournisseur || "serveur"), secours = out?.secours === true;
    delete out?.fournisseur; delete out?.secours;
    await noter(prov, true, secours);
    return J({ ok: true, gratuit: true, reste: pr?.reste ?? null, ...(out as object) });
  }
  if (APRES.has(kind)) {
    // 1) vérifier le solde SANS rien retirer  2) faire le travail  3) retirer les crédits seulement si le résultat est prêt
    try { await verifier(kind, device); } catch (e) { return J({ ok: false, error: pub(e), debite: false }, 402); }
    let out: Record<string, unknown>;
    try { out = await svc(b.payload || {}) as Record<string, unknown>; }
    catch (e) { await noter(/fournisseur_(429|402|403)$/.test(msg(e)) ? "gemini_quota" : "?", false, false); return J({ ok: false, error: pub(e), debite: false }, 502); }
    let sp2: any;
    try { sp2 = await rpc("ia_spend", { p_device: device, p_kind: kind }); }
    catch (e) { return J({ ok: false, error: pub(e), debite: false }, 402); }   // pas de crédit retiré = pas de résultat livré
    const prov2 = String(out?.fournisseur || "interne"), secours2 = out?.secours === true;
    delete out?.fournisseur; delete out?.secours;
    await noter(prov2, true, secours2);
    await noterRid(sp2?.log);
    return J({ ok: true, solde: sp2.solde, cout: sp2.cout, ...(out as object) });
  }
  // Avant de retirer le moindre crédit : le moteur répond-il ? Sinon on refuse tout de suite, sans rien débiter (donc rien à rembourser).
  if (!(await disponible(kind))) return J({ ok: false, error: "service_indisponible", debite: false }, 503);
  let sp: any;
  try { sp = await rpc("ia_spend", { p_device: device, p_kind: kind }); }
  catch (e) { return J({ ok: false, error: pub(e) }, 402); }
  try {
    const out = await svc(b.payload || {}) as Record<string, unknown>;
    const prov = String(out?.fournisseur || (kind.startsWith("app_") ? "interne" : "gemini"));
    const secours = out?.secours === true;
    delete out?.fournisseur; delete out?.secours;   // jamais visible côté utilisateur
    await noter(prov, true, secours);
    await noterRid(sp?.log);
    return J({ ok: true, solde: sp.solde, cout: sp.cout, ...(out as object) });
  } catch (e) {
    await noter(/fournisseur_(429|402|403)$/.test(String((e as Error).message || e)) ? "gemini_quota" : "?", false, false);
    try { await rpc("ia_refund", { p_log: sp.log }); } catch (_) {}
    return J({ ok: false, error: pub(e), rembourse: true }, 502);
  }
};

Deno.serve(handler);
