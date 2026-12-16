// MOTEUR B 2/4 : fabrication des consignes envoyées à moteur B
import { VITESSE, MARGE_DEBUT, MARGE_FIN, LANGUES, TONS, MODES, SECTEURS, TON_AUTO, resoudreTon } from "./moteur_b_1_reglages.ts";
import type { ScriptPayload } from "./moteur_b_1_reglages.ts";

export const clip = (s: unknown, n: number) => String(s ?? "").replace(/[\u0000-\u001f]+/g, " ").trim().slice(0, n);

export function budgetMots(dureeVideo: number) {
  const d = Math.min(120, Math.max(8, Number(dureeVideo) || 30));
  const dispo = Math.max(3, d - MARGE_DEBUT - MARGE_FIN - 0.8);
  const max = Math.max(6, Math.floor(dispo * VITESSE));
  const min = Math.max(5, Math.floor(max * 0.8));
  return { d, min, max };
}

export function buildScriptPrompt(p: ScriptPayload) {
  const mode = MODES[p.mode || ""] ? (p.mode as string) : "prod";
  const lang = LANGUES[(p.lang || "fr").slice(0, 2)] || "français";
  const ton = TONS[resoudreTon(p.ton, p.catCode)];
  const { d, min, max } = budgetMots(p.duree ?? 30);
  const secteur = SECTEURS[p.catCode || ""] || SECTEURS.other;

  // On ne passe que des informations fournies par l'utilisateur
  const faits: string[] = [];
  const add = (k: string, v: unknown, n = 200) => { const t = clip(v, n); if (t) faits.push(`- ${k} : ${t}`); };
  add("Nom", p.nom, 80);
  add("Catégorie", p.cat, 60);
  add("Accroche proposée", p.accroche, 160);
  add("Atouts", clip(p.atouts, 300).replace(/\s*\n\s*/g, " ; "), 300);
  add("Services/offres", clip(p.services, 300).replace(/\s*\n\s*/g, " ; "), 300);
  add("Slogan", p.slogan, 120);
  add("Prix", p.prix, 40);
  add("Appel à l'action", p.cta, 80);
  add("Téléphone", p.tel, 30);
  add("Lieu", p.lieu, 100);

  const system =
    "Tu es rédacteur publicitaire professionnel pour de petits commerces africains. " +
    "Tu écris UNIQUEMENT le texte qu'une voix lira à haute voix dans une vidéo. " +
    "Règles absolues : " +
    "(1) Utilise seulement les informations fournies. N'invente jamais de prix, de promotion, " +
    "d'adresse, de téléphone, de chiffre, de garantie ni de témoignage. Si une information manque, ne la mentionne pas. " +
    "(2) Ne donne rien d'autre que le texte à lire : pas de titre, pas de guillemets, pas de didascalies, " +
    "pas d'émojis, pas de symboles, pas de listes, pas de commentaire. " +
    "(3) Écris pour l'oreille : phrases courtes, mots simples, écris les nombres et les prix en toutes lettres " +
    "quand c'est plus naturel à lire (ex. « quinze mille francs »), sépare un numéro de téléphone en groupes de deux chiffres. " +
    "(4) Aucune promesse trompeuse, aucun mot injurieux, aucune allégation médicale, aucune comparaison dénigrante.";

  const user =
    `Langue : ${lang}.\n` +
    `Ton : ${ton}.\n` +
    `Type de vidéo : ${MODES[mode]}\n` +
    `${secteur}\n` +
    `Le texte doit sonner différemment selon le secteur : n'écris jamais un texte qui pourrait convenir à n'importe quelle activité.\n` +
    `Durée totale de la vidéo : ${Math.round(d)} secondes.\n` +
    `LONGUEUR OBLIGATOIRE : entre ${min} et ${max} mots (la voix lit environ ${VITESSE} mots par seconde). ` +
    `Ne dépasse jamais ${max} mots. Mieux vaut un peu plus court que trop long.\n` +
    `Rythme : ${d <= 15 ? "très court, 2 phrases maximum, va droit au but" :
      d <= 30 ? "3 à 4 phrases courtes" : "4 à 6 phrases courtes, avec une petite montée en intensité avant l'appel à l'action"}.\n` +
    `Termine par l'appel à l'action ou le contact s'ils sont fournis.\n\n` +
    `Informations fournies par l'utilisateur :\n${faits.length ? faits.join("\n") : "- (aucune)"}\n\n` +
    `Écris maintenant le texte à lire.`;

  return { system, user, min, max, mode, duree: d };
}

// Nettoie la sortie du modèle et garantit qu'elle tient dans la durée.
export function cleanScript(sortie: string, maxMots: number): string {
  let t = String(sortie || "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/[*_#>`~\[\]]/g, "")
    .replace(/^\s*(texte|voix off|script)\s*:\s*/i, "")
    .replace(/["«»“”]/g, "")
    .replace(/[\u{1F000}-\u{1FFFF}\u{2600}-\u{27BF}]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
  const mots = t.split(" ").filter(Boolean);
  if (mots.length > maxMots) {
    // coupe à la dernière fin de phrase qui rentre ; sinon coupe nette
    const coupe = mots.slice(0, maxMots).join(" ");
    const i = Math.max(coupe.lastIndexOf("."), coupe.lastIndexOf("!"), coupe.lastIndexOf("?"));
    t = i > coupe.length * 0.5 ? coupe.slice(0, i + 1) : coupe.replace(/[,;:\s]+$/, "") + ".";
  }
  return t.slice(0, 700);
}


// ---------------------------------------------------------------------
// Bouton "✨ Écrire avec l'IA" (accroche + atouts) : même adaptation au secteur.
// Payload reçu : { nom, cat, catCode, prix, lang }  (sans payload.script)
// Réponse attendue par l'application : { ok:true, accroche:"...", atouts:["...","..."] }
// Demande à moteur B une sortie JSON puis fais JSON.parse (try/catch).
// ---------------------------------------------------------------------
export function buildTextPrompt(p: { nom?: string; cat?: string; catCode?: string; prix?: string; lang?: string }) {
  const lang = LANGUES[(p.lang || "fr").slice(0, 2)] || "français";
  const secteur = SECTEURS[p.catCode || ""] || SECTEURS.other;
  const system =
    "Tu es rédacteur publicitaire pour de petits commerces africains. N'invente aucun prix, chiffre, " +
    "garantie ni promotion. Réponds uniquement par un objet JSON valide, sans texte autour.";
  const user =
    `Langue : ${lang}.\n${secteur}\n` +
    `Produit ou sujet : ${clip(p.nom, 80)}. Catégorie : ${clip(p.cat, 60)}.${p.prix ? " Prix : " + clip(p.prix, 40) + "." : ""}\n` +
    `Écris : "accroche" = une phrase courte (12 mots maximum) dont le vocabulaire est propre à ce secteur ; ` +
    `"atouts" = 3 atouts très courts (5 mots maximum chacun), crédibles pour ce type de produit, sans chiffre inventé.\n` +
    `Format : {"accroche":"...","atouts":["...","...","..."]}`;
  return { system, user };
}


// ---------------------------------------------------------------------
// Bouton "✨ Améliorer avec l'IA" sur les affiches.
// Payload reçu (kind "text", payload.improve === 1) :
//   { improve:1, svc:"Faire-part de mariage", svcId:"mariage", lang,
//     textes:[{k:"titre", l:"Titre principal", v:"...", edit:1|0}, ...] }
// Réponse attendue : { ok:true, textes:{ titre:"...", sous:"...", details:"...", libre:"..." } }
// (l'application n'applique que sous, titre, details, libre ; le reste est ignoré)
// ---------------------------------------------------------------------
export function buildImprovePrompt(p: { svc?: string; svcId?: string; lang?: string; textes?: { k: string; l: string; v: string; edit?: number }[] }) {
  const lang = LANGUES[(p.lang || "fr").slice(0, 2)] || "français";
  const ID: Record<string, string> = {
    mariage: "faire-part de mariage : ton chaleureux, élégant, respectueux des familles",
    bapteme: "invitation de baptême ou d'anniversaire : ton joyeux, familial",
    affiche: "affiche publicitaire : percutant, clair, orienté action",
  };
  const style = ID[p.svcId || ""] || `document de type « ${clip(p.svc, 60)} » : ton adapté à ce type de document`;
  const lignes = (p.textes || []).slice(0, 12).map(t =>
    `- ${clip(t.k, 20)} (${clip(t.l, 50)})${t.edit ? " [À AMÉLIORER]" : " [CONTEXTE, ne pas modifier]"} : ${clip(t.v, 500) || "(vide)"}`).join("\n");
  const system =
    "Tu es rédacteur et correcteur professionnel pour petits commerces et familles africaines. " +
    "Tu améliores des textes d'affiches : orthographe, clarté, style, vocabulaire adapté au type d'affiche. " +
    "Règles absolues : n'invente JAMAIS de date, d'heure, de lieu, de prix, de nom, de téléphone, de chiffre ni de promesse. " +
    "Garde tous les faits fournis, tels quels. Si un champ est vide, laisse-le vide ou ne le renvoie pas. " +
    "Ne modifie jamais les champs [CONTEXTE]. Garde chaque texte court (titre : 8 mots max ; introduction : 15 mots max). " +
    "Réponds uniquement par un objet JSON valide, sans texte autour, sans markdown.";
  const user =
    `Langue : ${lang}.\nType : ${style}.\nChamps :\n${lignes}\n\n` +
    `Renvoie {"titre":"...","sous":"...","details":"...","libre":"..."} avec seulement les champs [À AMÉLIORER] ` +
    `que tu changes réellement. Pour "details", garde une information par ligne.`;
  return { system, user };
}

// Après la réponse de moteur B : garde seulement les champs autorisés.
export function cleanImprove(brut: string): Record<string, string> {
  let o: any = {};
  try { o = JSON.parse(String(brut).replace(/^```(?:json)?|```$/gim, "").trim()); } catch { return {}; }
  const out: Record<string, string> = {};
  for (const k of ["titre", "sous", "details", "libre"]) {
    if (typeof o?.[k] === "string" && o[k].trim()) out[k] = o[k].replace(/[*_#`]/g, "").trim().slice(0, k === "details" ? 600 : 160);
  }
  return out;
}


// ---------------------------------------------------------------------
// Bouton "✨ Fond avec l'IA" (affiches) : IA d'images. À ACTIVER seulement après vérification
// du prix par image et du droit d'usage commercial du fournisseur.
// Payload (kind "fond") : { svcId, titre, sous, couleurs:[bg,ac,ac2], ratio, lang }
// Réponse attendue : { ok:true, image:"<base64>", mime:"image/png" }
// Ajoute aussi un prix "fond" dans ta config get_ia (prix.fond), sinon le bouton répond "pas disponible".
// ---------------------------------------------------------------------
export const FOND_STYLE: Record<string, string> = {
  mariage: "elegant wedding background, soft golden light, subtle white flowers and lace near the edges, romantic, refined",
  bapteme: "joyful celebration background, soft balloons and confetti near the edges, warm and friendly",
  deces: "very sober and calm background, soft grey and white light, subtle thin lines, respectful",
  affiche: "modern commercial promotion background, dynamic abstract shapes and soft light",
  flyer: "clean modern flyer background, soft abstract shapes",
  statut: "bright modern social media background, soft gradients and abstract shapes",
};
export function buildFondPrompt(p: { svcId?: string; titre?: string; couleurs?: string[]; ratio?: number }) {
  const style = FOND_STYLE[p.svcId || ""] || FOND_STYLE.affiche;
  const col = (p.couleurs || []).filter(c => /^#[0-9a-f]{6}$/i.test(c)).join(", ");
  return (
    `Poster background only. ${style}. ` + (col ? `Main colors: ${col}. ` : "") +
    `Vertical format, aspect ratio about ${p.ratio ? p.ratio.toFixed(2) : "0.80"}. ` +
    `Keep the center large, calm and low-contrast so text can be placed on top. ` +
    `ABSOLUTELY NO text, NO letters, NO numbers, NO logos, NO watermark, NO people, NO faces.`
  );
}


// ===================== TEXTE (moteur B) =====================
