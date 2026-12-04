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
  bg: serveur.bg,        // ton serveur (PhotoRoom en secours)
  studio: serveur.bg,    // Portrait studio : même détourage, prix et journal à part
  fond: gemini.fond,     // Gemini
  logo: gemini.logo,     // Gemini
  retouche: gemini.retouche, // Gemini
  costume: gemini.costume, // Gemini (photo d'identité en costume)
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

export const handler = async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return J({ ok: false, error: "methode" }, 405);
  let b: any; try { b = await req.json(); } catch (_) { return J({ ok: false, error: "json" }, 400); }
  const kind = String(b.kind || ""), device = String(b.device || "");
  const svc = trouver(kind);
  if (!svc) return J({ ok: false, error: "service_inconnu" }, 400);
  let sp: any;
  try { sp = await rpc("ia_spend", { p_device: device, p_kind: kind }); }
  catch (e) { return J({ ok: false, error: String((e as Error).message || e).slice(0, 60) }, 402); }
  const t0 = Date.now();
  // Journal des fournisseurs (n'empêche jamais le service de répondre)
  const noter = async (prov: string, ok: boolean, secours: boolean) => {
    try { await rpc("ia_prov_log", { p_service: kind, p_fournisseur: prov, p_ok: ok, p_ms: Date.now() - t0, p_secours: secours }); } catch (_) {}
  };
  try {
    const out = await svc(b.payload || {}) as Record<string, unknown>;
    const prov = String(out?.fournisseur || (kind.startsWith("app_") ? "interne" : "gemini"));
    const secours = out?.secours === true;
    delete out?.fournisseur; delete out?.secours;   // jamais visible côté utilisateur
    await noter(prov, true, secours);
    return J({ ok: true, solde: sp.solde, cout: sp.cout, ...(out as object) });
  } catch (e) {
    await noter("?", false, false);
    try { await rpc("ia_refund", { p_log: sp.log }); } catch (_) {}
    return J({ ok: false, error: String((e as Error).message || e).slice(0, 60), rembourse: true }, 502);
  }
};

Deno.serve(handler);
