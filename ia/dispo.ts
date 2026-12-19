// ===== Disponibilité des services : un petit essai AVANT de retirer des crédits (ou de commencer un long travail) =====
// Les résultats sont gardés en mémoire 60 s (15 s après un échec) : pas un essai par client.
// Règle d'or : un doute ne bloque jamais un service qui n'a pas de sonde (en cas d'erreur de la sonde elle-même, on laisse passer).
import * as cf from "./moteur_a.ts";
import * as moteurB from "./moteur_b.ts";

// Ton serveur (lecture de documents, PDF, détourage, voix Kokoro) : page de santé
async function sondeServeur(): Promise<Record<string, unknown> | null> {
  const url = Deno.env.get("DETOURAGE_URL");
  if (!url) return null;
  let etat: Record<string, unknown> | null = null;
  const ok = await cf.sondeAvecMemoire("vps", async () => {
    const r = await fetch(url.replace(/\/+$/, "") + "/sante", { signal: AbortSignal.timeout(6000) });
    if (!r.ok) throw new Error("vps_" + r.status);
    etat = await r.json();
    vpsEtat = etat;
  });
  return ok ? vpsEtat : null;
}
let vpsEtat: Record<string, unknown> | null = null;

// Voix payante : Deepgram répond-il ? (essai gratuit : lecture du compte)
const sondeDeepgram = () => Deno.env.get("DEEPGRAM_API_KEY")
  ? cf.sondeAvecMemoire("deepgram", async () => {
    const r = await fetch("https://api.deepgram.com/v1/auth/token", { headers: { Authorization: "Token " + Deno.env.get("DEEPGRAM_API_KEY") }, signal: AbortSignal.timeout(6000) });
    try { await r.body?.cancel(); } catch (_) {}
    if (!r.ok) throw new Error("dg_" + r.status);
  })
  : Promise.resolve(false);

const unDesDeux = async (a: () => Promise<boolean>, b: () => Promise<boolean>) => (await a()) || (await b());

export async function disponible(kind: string): Promise<boolean> {
  try {
    if (/^(corr[1-4]|style[1-4]|corr_essai|cf_|detour$|soustitres$)/.test(kind)) return await cf.sondeCF();   // Cloudflare seul
    if (kind === "scan" || kind === "pdf" || kind === "bg") {                                              // ton serveur seul
      if (!Deno.env.get("DETOURAGE_URL")) return true;
      const e = await sondeServeur();
      if (!e) return false;
      return kind === "scan" ? e.ocr !== false : kind === "pdf" ? e.pdf !== false : true;
    }
    if (kind === "voix") {
      const kokoro = async () => { if (!Deno.env.get("DETOURAGE_URL")) return false; const e = await sondeServeur(); return !!e && e.voix === true; };
      return await unDesDeux(sondeDeepgram, kokoro);
    }
    if (kind === "ocr") {                                                                                    // ton serveur d'abord, moteur de texte en secours
      const e = Deno.env.get("DETOURAGE_URL") ? await sondeServeur() : null;
      if (e && e.ocr !== false) return true;
    }
    if (kind === "studio" || kind === "voix_cf" || /^app_/.test(kind)) return true;                         // plusieurs secours ou rien d'externe : pas de sonde
    const ordre = cf.cfDabord() ? [cf.sondeCF, moteurB.sondeGemini] : [moteurB.sondeGemini, cf.sondeCF];     // moteur de texte et d'images (Cloudflare ou Gemini)
    for (const s of ordre) { if (await s()) return true; }
    return false;
  } catch (_) { return true; }
}
