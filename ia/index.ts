// ===== ROUTEUR : garde le nom swift-processor. Il choisit le bloc, retire les crédits, rembourse en cas d'erreur =====
import { CORS, J, rpc } from "./commun.ts";
import * as gemini from "./gemini.ts";
import * as serveur from "./serveur.ts";

async function clipSvc(_p: any) { throw new Error("service_non_disponible"); }
async function payantAUnite(_p: any) { return {}; }   // services « app_… » : on retire seulement les crédits

// UN SEUL ENDROIT pour dire quel bloc fait quoi :
const SERVICES: Record<string, (p: any) => Promise<unknown>> = {
  text: gemini.text,     // Gemini
  voix: gemini.voix,     // Gemini
  bg: serveur.bg,        // ton serveur seul (0 F), jamais PhotoRoom
  scan: serveur.scan,    // scanner HD sur ton serveur (0 F) : crédit retiré seulement si la page est prête
  studio: (p) => serveur.bg(p, "photoroom_seul"), // Portrait studio : PhotoRoom uniquement (pas de secours serveur)
  fond: gemini.fond,     // Gemini
  logo: gemini.logo,     // Gemini
  retouche: gemini.retouche, // Gemini
  costume: gemini.costume, // Gemini (photo d'identité en costume)
  studio_ia: gemini.studioIA, // Gemini (vrai portrait studio : lumière, ombre, matériel) : crédit retiré seulement si l'image est prête
  affiche_ia: gemini.afficheIA, // Gemini (affiche ultra réaliste) : crédit retiré seulement si l'image est prête
  ocr: gemini.ocr,       // Gemini
  doc: gemini.doc,       // Gemini
  clip: clipSvc,
};

// Services dont le nom varie (app_xxx, corr1..4, style1..4, corr_essai)
function trouver(kind: string): ((p: any) => Promise<unknown>) | null {
  if (SERVICES[kind]) return SERVICES[kind];
  if (/^app_[a-z0-9_]{1,40}$/.test(kind)) return payantAUnite;
  if (/^(corr|style)[1-4]$/.test(kind) || kind === "corr_essai") return (p) => gemini.corriger(p, kind);
  return null;
}

// Services « payés une fois le résultat prêt » : on ne retire les crédits qu'après la réussite
const APRES = new Set(["bg", "studio", "studio_ia", "affiche_ia", "costume", "scan"]);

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
    const r = await fetch(`${Deno.env.get("SUPABASE_URL")}/auth/v1/user`, { headers: { apikey: Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, Authorization: `Bearer ${t}` } });
    if (!r.ok) return false;
    const u = await r.json();
    return !!(u && u.id);
  } catch (_) { return false; }
}

async function soldePhotoroom() {
  const k = Deno.env.get("PHOTOROOM_API_KEY");
  if (!k) return { ok: false, error: "cle_absente" };
  const r = await fetch("https://image-api.photoroom.com/v2/account", { headers: { "x-api-key": k }, signal: AbortSignal.timeout(15_000) });
  if (!r.ok) return { ok: false, error: "photoroom_" + r.status };
  const j = await r.json();
  return { ok: true, disponibles: j?.images?.available ?? null, inclus: j?.images?.subscription ?? null, plan: j?.plan ?? null };
}

export const handler = async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return J({ ok: false, error: "methode" }, 405);
  let b: any; try { b = await req.json(); } catch (_) { return J({ ok: false, error: "json" }, 400); }
  if (b.action === "photoroom_solde") {
    if (!(await estAdmin(req))) return J({ ok: false, error: "refuse" }, 403);
    try { return J(await soldePhotoroom()); } catch (_) { return J({ ok: false, error: "reseau" }, 502); }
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
  const svc = trouver(kind);
  if (!svc) return J({ ok: false, error: "service_inconnu" }, 400);
  const msg = (e: unknown) => String((e as Error).message || e).slice(0, 60);
  const t0 = Date.now();
  // Journal des fournisseurs (n'empêche jamais le service de répondre)
  const noter = async (prov: string, ok: boolean, secours: boolean) => {
    try { await rpc("ia_prov_log", { p_service: kind, p_fournisseur: prov, p_ok: ok, p_ms: Date.now() - t0, p_secours: secours }); } catch (_) {}
  };
  // Scanner HD gratuit (version Play) : N par jour et par appareil, aucun crédit retiré. Limite réglable par le secret SCAN_GRATUIT_JOUR.
  if (kind === "scan" && b.payload?.play === true) {
    const max = Math.max(1, Math.min(100, Number(Deno.env.get("SCAN_GRATUIT_JOUR") || 5)));
    if (!device) return J({ ok: false, error: "service_non_disponible", debite: false }, 400);
    try {
      const cfg = await rpc("get_ia", {});
      if (cfg?.actif !== true) return J({ ok: false, error: "ia_inactive", debite: false }, 402);
      const st = await rpc("ia_gratuit", { p_device: device, p_kind: "scan", p_max: max, p_prendre: false });
      if (!st?.ok) return J({ ok: false, error: "limite_du_jour", debite: false, reste: 0 }, 429);
    } catch (e) { return J({ ok: false, error: "service_non_disponible", debite: false }, 503); }
    const pl = { ...(b.payload || {}) }; delete pl.play;
    let out: Record<string, unknown>;
    try { out = await svc(pl) as Record<string, unknown>; }
    catch (e) { await noter("?", false, false); return J({ ok: false, error: msg(e), debite: false }, 502); }
    let pr: any = null;
    try { pr = await rpc("ia_gratuit", { p_device: device, p_kind: "scan", p_max: max, p_prendre: true }); } catch (_) {}
    if (pr && pr.ok === false) return J({ ok: false, error: "limite_du_jour", debite: false, reste: 0 }, 429);   // course entre deux appels : pas de résultat livré
    delete out?.fournisseur; delete out?.secours;
    await noter("serveur", true, false);
    return J({ ok: true, gratuit: true, reste: pr?.reste ?? null, ...(out as object) });
  }
  if (APRES.has(kind)) {
    // 1) vérifier le solde SANS rien retirer  2) faire le travail  3) retirer les crédits seulement si le résultat est prêt
    try { await verifier(kind, device); } catch (e) { return J({ ok: false, error: msg(e), debite: false }, 402); }
    let out: Record<string, unknown>;
    try { out = await svc(b.payload || {}) as Record<string, unknown>; }
    catch (e) { await noter(/fournisseur_(429|402|403)$/.test(msg(e)) ? "gemini_quota" : "?", false, false); return J({ ok: false, error: msg(e), debite: false }, 502); }
    let sp2: any;
    try { sp2 = await rpc("ia_spend", { p_device: device, p_kind: kind }); }
    catch (e) { return J({ ok: false, error: msg(e), debite: false }, 402); }   // pas de crédit retiré = pas de résultat livré
    const prov2 = String(out?.fournisseur || "interne"), secours2 = out?.secours === true;
    delete out?.fournisseur; delete out?.secours;
    await noter(prov2, true, secours2);
    await noterRid(sp2?.log);
    return J({ ok: true, solde: sp2.solde, cout: sp2.cout, ...(out as object) });
  }
  let sp: any;
  try { sp = await rpc("ia_spend", { p_device: device, p_kind: kind }); }
  catch (e) { return J({ ok: false, error: msg(e) }, 402); }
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
    return J({ ok: false, error: String((e as Error).message || e).slice(0, 60), rembourse: true }, 502);
  }
};

Deno.serve(handler);
