// ===== Disponibilité des services : un petit essai AVANT de retirer des crédits (ou de commencer un long travail) =====
// Les résultats sont gardés en mémoire 60 s (15 s après un échec) : pas un essai par client.
// Règle d'or : un doute ne bloque jamais un service qui n'a pas de sonde (en cas d'erreur de la sonde elle-même, on laisse passer).
import * as cf from "./moteur_a.ts";
import * as moteurB from "./moteur_b.ts";
import { rpc } from "./commun.ts";

// Interrupteur de l'application administrateur (table ia_reglages, clé dispo_controle : « oui » par défaut ou « non »), relu toutes les 30 s
let ctrlOn = true, ctrlT = 0;
async function controleActif(): Promise<boolean> {
  if (String(Deno.env.get("DISPO_CONTROLE") || "").toLowerCase() === "non") return false;   // secret de secours
  if (Date.now() - ctrlT < 30000) return ctrlOn;
  ctrlT = Date.now();
  try { ctrlOn = String(await rpc("ia_reglage_get", { p_cle: "dispo_controle" }) || "oui") !== "non"; } catch (_) { /* garde le dernier choix */ }
  return ctrlOn;
}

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

// Règles de prudence : on ne bloque un service que sur une preuve nette de panne. Pour tout le reste, l'essai réel décide :
// comme les crédits ne sont retirés qu'une fois le résultat prêt, un échec réel ne coûte rien à l'utilisateur.
// Interrupteur : bouton dans l'application administrateur (ou secours : secret DISPO_CONTROLE = « non »).
export async function disponible(kind: string): Promise<boolean> {
  try {
    if (!(await controleActif())) return true;
    // Correction et style : le même moteur de texte que celui qui fera le travail (Cloudflare seul)
    if (/^(corr[1-4]|style[1-4]|corr_essai)$/.test(kind)) return await cf.sondeCF();
    // Scanner, PDF, détourage rapide : ton serveur seul
    if (kind === "scan" || kind === "pdf" || kind === "bg") {
      if (!Deno.env.get("DETOURAGE_URL")) return true;
      const e = await sondeServeur();
      if (!e) return false;
      return kind === "scan" ? e.scanner !== false : kind === "pdf" ? e.pdf !== false : true;
    }
    // Voix off : Deepgram configuré, ou la voix de ton serveur en bonne santé (la limite mensuelle est jugée par l'essai réel)
    if (kind === "voix") {
      if (Deno.env.get("DEEPGRAM_API_KEY")) return true;
      const e = Deno.env.get("DETOURAGE_URL") ? await sondeServeur() : null;
      return !!e && e.voix === true;
    }
    // Textes et documents : le moteur de texte (Cloudflare ou Gemini, l'un des deux suffit)
    if (kind === "text" || kind === "doc") {
      const ordre = cf.cfDabord() ? [cf.sondeCF, moteurB.sondeGemini] : [moteurB.sondeGemini, cf.sondeCF];
      for (const s of ordre) { if (await s()) return true; }
      return false;
    }
    return true;   // images, lecture de texte, portrait studio, services internes… : pas de sonde, l'essai réel décide
  } catch (_) { return true; }
}
