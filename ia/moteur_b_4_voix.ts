// MOTEUR B 4/4 : voix off
import { b64ToBytes, bytesToB64, viaPasserelle } from "./commun.ts";
import { wavFromPcm, resoudreTon } from "./moteur_b_1_reglages.ts";

import { avecSecours, CHAINE_VOIX_SECOURS } from "./modeles.ts";
import { voixGratuite } from "./voix_gratuite.ts";
const MODELE_TTS = "gemini-3.8-flash-tts"; // nom de la doc ; vérifie-le dans AI Studio avant de déployer

// Voix préenregistrées (noms de la documentation du fournisseur). Pour utiliser une voix créée dans AI Studio
// (« Voice design »), mets son identifiant dans les secrets VOIX_FEMME / VOIX_HOMME : aucun changement dans l'application.
const VOIX_DEFAUT: Record<string, string> = {
  femme: "Despina",   // « Smooth » : douce et fluide
  homme: "Algieba",   // « Smooth » : voix d'homme posée
};
// Voix de la bibliothèque AI Studio (noms vus dans l'interface). Choix « auto » = voix selon le produit.
const VOIX_OK = new Set(["Tavi","Bodi","Brio","Lumi","Nika","Jori","Rami","Sola","Koda","Kira","Ludo","Mako"]);
const VOIX_PAR_SECTEUR: Record<string, string> = { // suppositions d'après les descriptions : à valider à l'oreille
  parfum: "Tavi", beauty: "Nika", food: "Jori", tech: "Kira", immo: "Ludo",
  promo: "Mako", event: "Nika", mode: "Brio", other: "Koda",
};
const VOIX_PAR_TON: Record<string, Record<string, string>> = {
  luxe:       { femme: "Sulafat",  homme: "Algieba" },      // chaude / douce
  elegant:    { femme: "Despina",  homme: "Algieba" },
  chaleureux: { femme: "Achird",   homme: "Achird" },       // amicale
  dynamique:  { femme: "Puck",     homme: "Sadachbia" },    // enjouée
  serieux:    { femme: "Schedar",  homme: "Charon" },       // posée / informative
};

// Intention de jeu (rédigée en anglais : la doc recommande l'anglais pour les consignes)
const STYLES: Record<string, string> = {
  luxe:
    "A luxury perfume commercial. Intimate, sensual and mysterious, a soft low voice close to the microphone, " +
    "slow unhurried pace, gentle breathiness, elegant, never exaggerated, with calm pauses between phrases.",
  elegant:
    "Calm, elegant and refined, smooth flowing delivery, slightly slow, warm and confident.",
  chaleureux:
    "Warm and smiling, friendly like a welcoming shopkeeper, natural conversational pace.",
  dynamique:
    "Energetic and enthusiastic, upbeat and lively rhythm, a smile in the voice, without shouting.",
  serieux:
    "Steady, reassuring and confident, clear and measured, trustworthy.",
  vente:
    "Punchy, urgent but honest, brisk pace, strong emphasis on the price and the deadline, like a flash-sale announcer.",
  jeune:
    "Young, casual and trendy, relaxed and cool, natural spoken rhythm like talking to a friend, a bit of attitude.",
  emouvant:
    "Moving, sincere and tender, slow and heartfelt, with soft pauses, a story told from the heart.",
  fete:
    "Festive, joyful and exuberant, big smile, celebratory energy, inviting everyone to join the party.",
  pro:
    "Professional, clear and trustworthy, calm authority, steady measured pace, like a respected expert.",
  doux:
    "Soft, gentle and reassuring, calm and caring, slow comforting pace, quiet and kind.",
};

// Nuance ajoutée à la consigne de jeu selon le produit
const NUANCE: Record<string, string> = {
  food: "Appetizing and sensory, savoring the flavors, makes the listener hungry.",
  tech: "Modern, crisp and confident, very clear articulation, precise and enthusiastic about the benefits.",
  beauty: "Caring and radiant, gentle encouragement, self-confidence and well-being.",
  parfum: "",
  mode: "Chic, confident and stylish, with a touch of attitude.",
  promo: "Punchy and urgent but honest, brisk pace, strong emphasis on the price or the benefit.",
  event: "Joyful and festive, warm celebration, inviting everyone to take part.",
  immo: "Reassuring, trustworthy and professional, steady pace, calm authority, conveys solidity and serenity.",
  other: "",
};

// Les tons « luxe » et « élégant » respirent : une courte pause après chaque phrase.
const AVEC_PAUSES = new Set(["luxe", "elegant", "emouvant", "doux"]);

function preparerTexte(texte: string, ton: string): string {
  // Le texte est lu mot à mot : on retire toute consigne entre crochets ou chevrons.
  let t = String(texte || "").replace(/\[[^\]]*\]|<[^>]*>|\{[^}]*\}/g, " ").replace(/[<>\[\]{}*_#]/g, " ").replace(/\s+/g, " ").trim().slice(0, 900);
  if (AVEC_PAUSES.has(ton)) t = t.replace(/([.!?…])\s+/g, "$1 <short pause> ");
  return t;
}


async function voixInteractions(texte: string, voix: string, consigne: string): Promise<string> {
  const r = await viaPasserelle("https://generativelanguage.googleapis.com/v1beta/interactions", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": Deno.env.get("GEMINI_API_KEY")! },
    body: JSON.stringify({
      model: Deno.env.get("IA_TTS_MODEL") || MODELE_TTS,
      input: [{ type: "user_input", content: [{ type: "text", text: texte, annotations: [{ type: "speech_metadata", style: consigne }] }] }],
      response_format: { type: "audio" },
      generation_config: { speech_config: [{ voice: voix }] },
    }),
  });
  if (!r.ok) throw new Error("voix_" + r.status);
  const j = await r.json();
  let data = "";
  for (const st of (j?.steps || [])) {
    if (st?.type !== "model_output") continue;
    for (const c of (st.content || [])) if (c?.type === "audio" && c.data) data = c.data;
  }
  if (!data) throw new Error("voix_vide");
  return data;
}
// Secours : ancienne voix préenregistrée (Kore / Charon), sans style
async function voixSecours(texte: string, homme: boolean): Promise<string> {
  const body = JSON.stringify({
    contents: [{ parts: [{ text: texte }] }],
    generationConfig: { responseModalities: ["AUDIO"], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: homme ? "Charon" : "Kore" } } } },
  });
  const j = await avecSecours(CHAINE_VOIX_SECOURS(), (m) => viaPasserelle(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent`, {
    method: "POST", headers: { "x-goog-api-key": Deno.env.get("GEMINI_API_KEY")!, "Content-Type": "application/json" }, body,
  }), (r) => r.json(), "fournisseur_voix_");
  const d = j?.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data; if (!d) throw new Error("fournisseur_voix_vide");
  return bytesToB64(wavFromPcm(b64ToBytes(d), 24000));
}
export async function voix(p: any) {
  const ton = resoudreTon(p.ton, p.catCode);
  const consigne = (STYLES[ton] + " " + (NUANCE[p.catCode || ""] || "")).trim();
  const texte = preparerTexte(p.texte || "", ton);
  if (texte.length < 3) throw new Error("texte_vide");
  const choix = VOIX_OK.has(String(p.voix)) ? String(p.voix) : "";
  const homme = String(p.voix) === "homme";
  const nom = choix || ((p.voix === "femme" || homme) ? (homme ? "Charon" : "Kore") : (VOIX_PAR_SECTEUR[p.catCode || ""] || "Koda"));
  // 1) voix gratuites (Google Chirp 3 HD, puis Azure F0), sous plafond mensuel ; 2) Gemini seulement en dernier recours
  const rythme = ["lent", "rapide"].includes(String(p.rythme)) ? String(p.rythme) : "";
  const g = await voixGratuite(texte, choix || (homme ? "homme" : p.voix === "femme" ? "femme" : nom), ton, rythme);
  if (g) return g;
  // Gemini (payant) : coupé tant que VOIX_GEMINI n'est pas réglé sur « oui »
  if (!Deno.env.get("GEMINI_API_KEY") || Deno.env.get("VOIX_GEMINI") !== "oui") throw new Error("fournisseur_non_configure");
  try {
    return { audio: await voixInteractions(texte, nom, consigne), mime: "audio/wav" };
  } catch (e) {
    console.log("voix nouvelle API en échec, secours :", String((e as Error).message));
    return { audio: await voixSecours(texte.replace(/<short pause>/g, " "), homme), mime: "audio/wav" };
  }
}

