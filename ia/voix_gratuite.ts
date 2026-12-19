// VOIX OFF GRATUITES, dans cet ordre : Google Cloud (Chirp 3 HD), Deepgram (Aura-2, crédit gratuit de 200 $), Kokoro sur ton serveur (gratuit, illimité),
// puis Microsoft Azure (offre F0). Chaque fournisseur est ignoré tant que sa clé n'est pas réglée.
// Deepgram : secret DEEPGRAM_API_KEY ; plafond DEEPGRAM_TTS_PLAFOND_MOIS (1 500 000 caractères par mois par défaut, pour faire durer le crédit).
// Kokoro : rien à régler côté Supabase (il utilise DETOURAGE_URL et RELAY_KEY) ; KOKORO=non pour le couper.
// Secrets : GOOGLE_TTS_KEY ; AZURE_SPEECH_KEY + AZURE_SPEECH_REGION (ex. « westeurope »).
// Plafonds mensuels (caractères) : GOOGLE_TTS_PLAFOND_MOIS (900 000 par défaut, sous le million gratuit),
// AZURE_TTS_PLAFOND_MOIS (480 000 par défaut, sous les 500 000 gratuits). Plafond atteint : la voix passe au fournisseur suivant.
import { rpc } from "./commun.ts";
import { voixKokoro } from "./serveur.ts";
import { prononcerFr } from "./prononciation.ts";

// Voix de l'application → voix Google (Chirp 3 HD) et sexe (pour Azure), d'après le timbre affiché dans l'application
const CARTE: Record<string, { g: string; f: boolean }> = {
  Tavi: { g: "Sulafat", f: true },   Sola: { g: "Leda", f: true },     Nika: { g: "Achernar", f: true }, Kira: { g: "Kore", f: true },
  Bodi: { g: "Algieba", f: false },  Brio: { g: "Enceladus", f: false }, Lumi: { g: "Achird", f: false }, Jori: { g: "Umbriel", f: false },
  Rami: { g: "Charon", f: false },   Koda: { g: "Iapetus", f: false },  Ludo: { g: "Schedar", f: false }, Mako: { g: "Fenrir", f: false },
  femme: { g: "Kore", f: true },     homme: { g: "Charon", f: false },
};

// Langue du texte (les voix Google dépendent de la langue ; les voix Azure « multilingues » la reconnaissent seules)
function langue(t: string): string {
  if (/[\u0600-\u06FF]/.test(t)) return "ar-XA";
  if (/[\u4e00-\u9fff]/.test(t)) return "cmn-CN";
  const w = " " + t.toLowerCase().replace(/[^a-zà-ÿ' ]+/g, " ") + " ";
  const M: Record<string, string[]> = {
    "fr-FR": ["le", "la", "les", "et", "avec", "pour", "nous", "vous", "des", "est", "chez", "votre"],
    "en-US": ["the", "and", "you", "your", "with", "for", "our", "is", "now", "get"],
    "es-ES": ["el", "los", "las", "con", "para", "nuestro", "usted", "y", "tu", "ahora"],
    "pt-BR": ["você", "com", "para", "nosso", "não", "os", "e", "sua", "agora", "seu"],
    "de-DE": ["der", "die", "das", "und", "mit", "für", "ihr", "wir", "ist", "jetzt"],
  };
  let best = "fr-FR", bs = 0;
  for (const [l, mots] of Object.entries(M)) { const s = mots.reduce((a, m) => a + (w.split(" " + m + " ").length - 1), 0); if (s > bs) { bs = s; best = l; } }
  return best;
}

// Moteur de voix gratuite choisi dans l'application administrateur (table ia_reglages, clé voix_moteur) : « deepgram » (défaut) ou « kokoro » ; relu toutes les 30 s
let vmMode = "deepgram", vmT = 0;
async function voixMoteur(): Promise<string> {
  if (Date.now() - vmT < 30000) return vmMode;
  vmT = Date.now();
  try { vmMode = String(await rpc("ia_reglage_get", { p_cle: "voix_moteur" }) || "deepgram") === "kokoro" ? "kokoro" : "deepgram"; } catch (_) { /* garde le dernier choix */ }
  return vmMode;
}

async function reserver(cle: string, n: number, defaut: number): Promise<boolean> {
  const nom = cle === "tts_google" ? "GOOGLE_TTS_PLAFOND_MOIS" : cle === "tts_deepgram" ? "DEEPGRAM_TTS_PLAFOND_MOIS" : "AZURE_TTS_PLAFOND_MOIS";
  const max = Math.max(0, Number(Deno.env.get(nom) || defaut));
  try { const r = await rpc("ia_compteur_mois", { p_cle: cle, p_ajout: n, p_max: max }); return r?.ok === true; }
  catch (e) { console.log("compteur voix indisponible : " + String((e as Error).message).slice(0, 80)); return false; }  // sans compteur : on ne prend aucun risque
}

async function google(texte: string, nomApp: string): Promise<string> {
  const key = Deno.env.get("GOOGLE_TTS_KEY")!;
  const lc = langue(texte), v = (CARTE[nomApp] || CARTE.Koda).g;
  const r = await fetch("https://texttospeech.googleapis.com/v1/text:synthesize", {
    method: "POST", headers: { "x-goog-api-key": key, "Content-Type": "application/json" },
    body: JSON.stringify({ input: { text: texte }, voice: { languageCode: lc, name: `${lc}-Chirp3-HD-${v}` }, audioConfig: { audioEncoding: "LINEAR16", sampleRateHertz: 24000 } }),
    signal: AbortSignal.timeout(45_000),
  });
  if (!r.ok) throw new Error("google_tts_" + r.status);
  const j = await r.json();
  if (!j?.audioContent) throw new Error("google_tts_vide");
  return j.audioContent;   // WAV (LINEAR16 avec en-tête) en base64
}

// Deepgram Aura-2 : voix françaises Agathe (femme) et Hector (homme) ; anglais : Thalia et Apollo
// Rythme choisi par l'utilisateur (lent / normal / rapide) : Deepgram n'a pas de réglage de vitesse, on change légèrement la cadence de lecture du fichier
// Vitesse finale = (ton du texte) x (rythme choisi). Ex. luxe + lent = 0,92 x 0,88
export function facteurVitesse(ton: string, rythme: string): number {
  const base = ["luxe", "elegant", "emouvant", "doux", "serieux"].includes(ton) ? 0.92 : (["dynamique", "vente", "fete", "jeune"].includes(ton) ? 1.06 : 1);
  const r = rythme === "lent" ? 0.88 : rythme === "rapide" ? 1.12 : 1;
  return Math.min(1.2, Math.max(0.78, base * r));
}
async function deepgram(texte: string, nomApp: string, fa = 1): Promise<string> {
  const f = (CARTE[nomApp] || CARTE.Koda).f, lc = langue(texte);
  const modele = lc === "fr-FR" ? (f ? "aura-2-agathe-fr" : "aura-2-hector-fr") : (f ? "aura-2-thalia-en" : "aura-2-apollo-en");
  const r = await fetch(`https://api.deepgram.com/v1/speak?model=${modele}&encoding=linear16&sample_rate=24000&container=wav`, {
    method: "POST", headers: { Authorization: "Token " + Deno.env.get("DEEPGRAM_API_KEY"), "Content-Type": "application/json" },
    body: JSON.stringify({ text: texte.slice(0, 1900) }), signal: AbortSignal.timeout(45_000),
  });
  if (!r.ok) throw new Error("deepgram_" + r.status);
  const b = new Uint8Array(await r.arrayBuffer());
  if (b.length < 2000) throw new Error("deepgram_vide");
  if (fa && Math.abs(fa - 1) > 0.01 && b[0] === 0x52 && b[1] === 0x49 && b[8] === 0x57) {
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength), sr = dv.getUint32(24, true), br = dv.getUint32(28, true);
    if (sr === 24000) { dv.setUint32(24, Math.round(sr * fa), true); dv.setUint32(28, Math.round(br * fa), true); }
  }
  let s = ""; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
async function azure(texte: string, nomApp: string, ton: string, rythme = ""): Promise<string> {
  const key = Deno.env.get("AZURE_SPEECH_KEY")!, reg = Deno.env.get("AZURE_SPEECH_REGION")!;
  const f = (CARTE[nomApp] || CARTE.Koda).f;
  const voix = f ? (Deno.env.get("AZURE_VOIX_FEMME") || "fr-FR-VivienneMultilingualNeural") : (Deno.env.get("AZURE_VOIX_HOMME") || "fr-FR-RemyMultilingualNeural");
  const pc = Math.round((facteurVitesse(ton, rythme) - 1) * 100), vitesse = (pc > 0 ? "+" : "") + pc + "%";
  const ssml = `<speak version="1.0" xml:lang="fr-FR" xmlns="http://www.w3.org/2001/10/synthesis"><voice name="${voix}"><prosody rate="${vitesse}">${esc(texte)}</prosody></voice></speak>`;
  const r = await fetch(`https://${reg}.tts.speech.microsoft.com/cognitiveservices/v1`, {
    method: "POST",
    headers: { "Ocp-Apim-Subscription-Key": key, "Content-Type": "application/ssml+xml", "X-Microsoft-OutputFormat": "riff-24khz-16bit-mono-pcm", "User-Agent": "yiridesign" },
    body: ssml, signal: AbortSignal.timeout(45_000),
  });
  if (!r.ok) throw new Error("azure_tts_" + r.status);
  const b = new Uint8Array(await r.arrayBuffer());
  if (b.length < 2000) throw new Error("azure_tts_vide");
  let s = ""; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}

// Renvoie { audio, mime, fournisseur } ou null si aucune voix gratuite n'est disponible (pas de clé, plafond atteint, panne).
// Voix off de la version Play (gratuite avec publicité) : Deepgram puis Kokoro, 30 s conseillées, 35 s au plus (≈ 420 caractères)
export const VOIX_PLAY_MAX = 420;
export async function voixPlay(p: any, resoudreTon: (t?: string, c?: string) => string) {
  const texte = String(p?.texte || "").replace(/\[[^\]]*\]|<[^>]*>|\{[^}]*\}/g, " ").replace(/\s+/g, " ").trim();
  if (texte.length < 3) throw new Error("texte_vide");
  if (texte.length > VOIX_PLAY_MAX) throw new Error("texte_trop_long");
  const nom = String(p?.voix) === "homme" ? "homme" : "femme";
  const rythme = ["lent", "rapide"].includes(String(p?.rythme)) ? String(p.rythme) : "";
  const etat: { plafond?: boolean } = {};
  const g = await voixGratuite(texte, nom, resoudreTon(p?.ton, p?.catCode), rythme, etat);
  if (!g) throw new Error(etat.plafond ? "service_indisponible" : "fournisseur_non_configure");   // tout est épuisé ou en panne (pas de voix de femme à la place d'une voix d'homme)
  return g;
}
// etat.plafond passe à true quand le plafond mensuel de Deepgram est atteint : on NE bascule PAS sur Kokoro (sauf secret KOKORO_APRES_PLAFOND = « oui »)
export async function voixGratuite(texte: string, nomApp: string, ton: string, rythme = "", etat: { plafond?: boolean } = {}): Promise<{ audio: string; mime: string; fournisseur: string } | null> {
  const t = texte.replace(/<short pause>/g, " ").replace(/\s+/g, " ").trim();
  if (Deno.env.get("GOOGLE_TTS_KEY") && await reserver("tts_google", t.length, 900_000)) {
    try { return { audio: await google(t, nomApp), mime: "audio/wav", fournisseur: "google_tts" }; }
    catch (e) { console.log("voix Google : " + String((e as Error).message).slice(0, 60)); }
  }
  const lc = langue(t);
  let dgPlafond = false;
  const kokoroSeul = (await voixMoteur()) === "kokoro";   // choix de l'administrateur : Deepgram mis de côté (son crédit n'est pas utilisé)
  if (!kokoroSeul && Deno.env.get("DEEPGRAM_API_KEY") && (lc === "fr-FR" || lc === "en-US")) {
    if (!(await reserver("tts_deepgram", t.length, 1_500_000))) dgPlafond = true;
    else try { return { audio: await deepgram(lc === "fr-FR" ? prononcerFr(t) : t, nomApp, Math.min(1.1, Math.max(0.9, facteurVitesse(ton, rythme)))), mime: "audio/wav", fournisseur: "deepgram_tts" }; }
    catch (e) { console.log("voix Deepgram : " + String((e as Error).message).slice(0, 60)); }
  }
  if (dgPlafond && String(Deno.env.get("KOKORO_APRES_PLAFOND") || "").toLowerCase() !== "oui") { etat.plafond = true; return null; }
  if (lc === "fr-FR" && (CARTE[nomApp] || CARTE.Koda).f && Deno.env.get("KOKORO") !== "non" && Deno.env.get("DETOURAGE_URL")) {
    try { return { audio: await voixKokoro(prononcerFr(t, "séfa"), Math.min(1.1, Number(Deno.env.get("KOKORO_VITESSE") || 0.85) * facteurVitesse(ton, rythme))), mime: "audio/wav", fournisseur: "kokoro" }; }
    catch (e) { console.log("voix Kokoro : " + String((e as Error).message).slice(0, 60)); }
  }
  if (Deno.env.get("AZURE_SPEECH_KEY") && Deno.env.get("AZURE_SPEECH_REGION") && await reserver("tts_azure", t.length, 480_000)) {
    try { return { audio: await azure(t, nomApp, ton, rythme), mime: "audio/wav", fournisseur: "azure_tts" }; }
    catch (e) { console.log("voix Azure : " + String((e as Error).message).slice(0, 60)); }
  }
  return null;
}
