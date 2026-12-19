// ===== MOTEUR A : moteur gratuit (Workers AI) pour l'écriture des textes et les fonds réalistes des affiches « métier » =====
// Secrets (à saisir toi-même dans Supabase > Edge Functions > Secrets, jamais ailleurs) : CF_ACCOUNT_ID, CF_AI_TOKEN
// Réglages facultatifs : CF_TEXT_MODEL, CF_IMAGE_MODEL, CF_PLAFOND_IMAGE_JOUR (total par jour pour tous les clients, 30 par défaut)
// Le client ne choisit QUE le métier dans une liste : aucun texte libre n'arrive jusqu'au modèle.
import { rpc, viaPasserelle, bytesToB64 } from "./commun.ts";

const SCENES: Record<string, [string, string]> = {
  tel: ["Réparation de téléphones", "a clean phone repair workbench with smartphones, tiny screwdrivers and a magnifier"],
  pc: ["Réparation d'ordinateurs", "a computer repair bench with open laptops, a motherboard and tools"],
  info: ["Informatique et bureautique", "a modern computer training room with desks, monitors and keyboards"],
  tv: ["Télévision et électronique", "an electronics repair bench with a television, circuit boards and a soldering iron"],
  couture: ["Couture et mode", "a tailoring workshop with colourful African wax fabrics, spools of thread and scissors on a table"],
  meca: ["Mécanique automobile", "a car repair garage with a car on a lift, tools and a workbench"],
  soud: ["Soudure et métallerie", "a metal welding workshop with welding sparks, steel bars and a welding mask on a bench"],
  elec: ["Électricité et énergie solaire", "an electrician workbench with cables, switches and a solar panel"],
  bat: ["Maçonnerie et bâtiment", "a building site with bricks, a trowel, sand and a half built wall"],
  menuis: ["Menuiserie", "a carpentry workshop with wooden planks, a hammer, a saw and wood shavings"],
  coiff: ["Coiffure et beauté", "a modern hair salon with a mirror, combs, brushes and hair products on a counter"],
  patis: ["Cuisine et pâtisserie", "a bakery kitchen counter with cakes, pastries, flour and a rolling pin"],
  froid: ["Froid et climatisation", "a refrigeration repair workshop with an air conditioner unit, copper pipes and gauges"],
  resto: ["Restaurant et maquis", "a cozy West African restaurant with wooden tables, warm lighting and plates of grilled food and local dishes"],
  boutique: ["Boutique et commerce", "a neat clothing and accessories shop with colorful garments on racks, shelves and bags"],
  divers: ["Services divers", "a tidy modern work desk with notebook, tools and plants in bright natural light"],
  autre: ["Atelier professionnel", "a tidy professional workshop with tools on a wooden bench"],
};
// Types d'affiches (hors métier) : fonds réalistes sans personnes, et rôle des textes
const TYPES: Record<string, [string, string]> = {
  mariage: ["Affiche de mariage", "an elegant African wedding decoration with a white and gold floral arch, soft bokeh lights and rose petals, romantic and bright"],
  promo: ["Affiche publicitaire de promotion", "an abstract colorful promotional background with soft light rays, confetti and gentle gradients, lively and modern, empty center"],
  bapteme: ["Affiche de baptême, naissance ou anniversaire", "a soft pastel celebration scene with balloons, ribbons and fluffy clouds, joyful and gentle, empty center"],
  event: ["Affiche de soirée ou d'événement", "a stage with colorful spotlights, light beams and bokeh, festive evening atmosphere, empty center"],
  fete: ["Affiche de fête", "a festive celebration background with warm lights, colorful ribbons and soft confetti, joyful, empty center"],
  resto: ["Affiche de restaurant", "a warm restaurant table setting with plates of grilled food, spices and fresh vegetables on rustic wood, appetizing, shallow depth of field"],
};
const LANGS: Record<string, string> = { fr: "français", en: "English", ar: "العربية", es: "español", pt: "português", de: "Deutsch", zh: "中文" };
const net = (s: unknown, n: number) => String(s ?? "").replace(/[\u0000-\u001f<>{}`"\\]+/g, " ").replace(/\s+/g, " ").trim().slice(0, n);

async function cf(model: string, body: unknown): Promise<any> {
  const id = Deno.env.get("CF_ACCOUNT_ID"), tk = Deno.env.get("CF_AI_TOKEN");
  if (!id || !tk) throw new Error("fournisseur_non_configure");
  const r = await viaPasserelle(`https://api.cloudflare.com/client/v4/accounts/${id}/ai/run/${model}`, {
    method: "POST", headers: { Authorization: `Bearer ${tk}`, "Content-Type": "application/json" },
    body: JSON.stringify(body), signal: AbortSignal.timeout(50_000),
  });
  if (!r.ok) throw new Error("fournisseur_" + r.status);
  const j = await r.json();
  if (j?.success === false) throw new Error("fournisseur_refus");
  return j?.result;
}

// Plafond total par jour (tous les clients) : protège la réserve gratuite de moteur A
const plafond = () => Math.max(1, Math.min(500, Number(Deno.env.get("CF_PLAFOND_IMAGE_JOUR") || 30)));
async function reserve(prendre: boolean) {
  const st = await rpc("ia_gratuit", { p_device: "__global", p_kind: "cf_image", p_max: plafond(), p_prendre: prendre });
  if (!st?.ok) throw new Error("service_sature");
}

// Fonds pour les affiches de l'atelier (mariage, baptême, fêtes, affiche, flyer, statut) : même consigne que le service payant, mais gratuit et limité par jour
const FOND_ATELIER: Record<string, string> = {
  mariage: "elegant wedding background, soft golden light, subtle white flowers and lace near the edges, romantic, refined",
  bapteme: "joyful celebration background, soft balloons and confetti near the edges, warm and friendly",
  fetes: "festive celebration background, warm lights, colorful ribbons and soft confetti near the edges",
  affiche: "modern commercial promotion background, dynamic abstract shapes and soft light",
  flyer: "clean modern flyer background, soft abstract shapes",
  statut: "bright modern social media background, soft gradients and abstract shapes",
};
const hexOk = (c: unknown) => /^#[0-9a-fA-F]{6}$/.test(String(c || "")) ? String(c) : "";
function promptAtelier(p: any): string {
  const style = FOND_ATELIER[String(p.svcId)];
  if (!style) throw new Error("service_non_disponible");
  const theme = net(String(p.theme || "").replace(/^il_/, "").replace(/_/g, " "), 40);
  const col = (Array.isArray(p.couleurs) ? p.couleurs : []).map(hexOk).filter(Boolean).slice(0, 3).join(", ");
  const ratio = Math.min(2.5, Math.max(0.4, Number(p.ratio) || 0.8)).toFixed(2);
  const sujet = net([p.titre, p.sous].filter(Boolean).join(" - "), 140);
  return `Poster background only. ${style}.${theme ? " Theme: " + theme + "." : ""}${sujet ? " The poster is about: " + sujet + ". Let the scenery, objects and mood match this subject, never write it." : ""}${col ? " Main colors: " + col + "." : ""} Aspect ratio about ${ratio} (width divided by height). Keep the center large, calm and low-contrast so text can be placed on top. ABSOLUTELY NO text, NO letters, NO numbers, NO logos, NO watermark, NO people, NO faces.`;
}

// Décors pour le Portrait studio : texte seul, JAMAIS de photo de personne envoyée au moteur. La personne découpée est collée par l'application, son visage reste donc celui de la photo.
const DECOR: Record<string, string> = {
  studio: "empty professional photo studio backdrop, smooth neutral grey wall with soft gradient light, clean floor, no objects",
  chaud: "empty cozy studio backdrop, warm beige and golden tones, soft window light on a plain wall, elegant and calm",
  bureau: "empty modern office background, softly blurred desks and large windows, bright daylight, shallow depth of field",
  salon: "empty elegant living room background, softly blurred sofa and warm lamps, cozy light, shallow depth of field",
  jardin: "empty green garden background, softly blurred trees and flowers, gentle sunlight, shallow depth of field",
  ville: "empty modern city street background, softly blurred buildings and lights, evening glow, shallow depth of field",
  marbre: "empty luxury backdrop, white marble wall with subtle veins, soft studio light, refined",
  plage: "empty tropical beach background, softly blurred sea and palm trees, bright sunny sky, shallow depth of field",
  fete: "empty festive celebration background, softly blurred colorful lights and ribbons, warm joyful mood, shallow depth of field",
};
export async function image(p: any) {
  if (p?.decor) {
    const st = DECOR[String(p.decor)];
    if (!st) throw new Error("service_non_disponible");
    const ratio = Math.min(2.5, Math.max(0.4, Number(p.ratio) || 0.8)).toFixed(2);
    await reserve(true);
    const pr = `Background photograph only. ${st}. Aspect ratio about ${ratio} (width divided by height). Keep the center calm and uncluttered. ABSOLUTELY NO people, NO faces, NO hands, NO text, NO letters, NO logos, NO watermark.`;
    const r = await cf(Deno.env.get("CF_IMAGE_MODEL") || "@cf/black-forest-labs/flux-1-schnell", { prompt: pr, steps: 4 });
    const im = String(r?.image || "");
    if (im.length < 2000) throw new Error("reponse_vide");
    return { image: im, mime: "image/jpeg", fournisseur: "cloudflare" };
  }
  if (p?.sujet) {
    // Fond de vidéo : image propre au sujet de la vidéo, sans texte ni visage
    const sujet = net(p.sujet, 160);
    if (sujet.length < 2) throw new Error("service_non_disponible");
    const col = (Array.isArray(p.couleurs) ? p.couleurs : []).map(hexOk).filter(Boolean).slice(0, 3).join(", ");
    const ratio = Math.min(2.5, Math.max(0.4, Number(p.ratio) || 0.56)).toFixed(2);
    await reserve(true);
    const pr = `Cinematic background image for a promotional video about: ${sujet}. Atmospheric scene, soft depth of field, rich lighting, related to the subject, no people, no faces, no text, no letters, no logo, no watermark.${col ? " Main colors: " + col + "." : ""} Aspect ratio about ${ratio} (width divided by height). Keep the center calm and low-contrast so text stays readable.`;
    const r = await cf(Deno.env.get("CF_IMAGE_MODEL") || "@cf/black-forest-labs/flux-1-schnell", { prompt: pr, steps: 4 });
    const im = String(r?.image || "");
    if (im.length < 2000) throw new Error("reponse_vide");
    return { image: im, mime: "image/jpeg", fournisseur: "cloudflare" };
  }
  if (p?.svcId) {
    const pr = promptAtelier(p);
    await reserve(true);
    const r = await cf(Deno.env.get("CF_IMAGE_MODEL") || "@cf/black-forest-labs/flux-1-schnell", { prompt: pr, steps: 4 });
    const im = String(r?.image || "");
    if (im.length < 2000) throw new Error("reponse_vide");
    return { image: im, mime: "image/jpeg", fournisseur: "cloudflare" };
  }
  const ty = TYPES[String(p?.type || "")];
  const OCC: Record<string, string> = {
    ann: "a joyful birthday party scene with colorful balloons, a decorated cake with candles, streamers and confetti, bright and cheerful, empty center",
    nai: "a tender newborn celebration with soft pastel balloons, a wooden cradle, tiny knitted blankets and flowers, calm and warm light, empty center",
    bap: "a serene christening celebration with white flowers, soft candles, delicate lace and gentle golden light, pure and peaceful, empty center",
  };
  const occ = String(p?.type) === "bapteme" ? OCC[String(p?.occ || "")] : "";
  const fete = String(p?.type) === "fete" ? net(p?.fete, 50) : "";
  const contenu = net(p?.contenu, 160);
  const sc: [string, string] = fete && ty ? [ty[0], `a festive background for the celebration "${fete}", respectful decorations fitting this celebration in West Africa, warm lights, ribbons, soft confetti, joyful, empty center`] : occ && ty ? [ty[0], occ] : (ty || SCENES[String(p?.metier || "")] || SCENES.autre);
  await reserve(true);
  const prompt = `${ty ? "High quality realistic background image of" : "Photorealistic professional photograph of"} ${sc[1]}${contenu ? ", themed around this poster content (let scenery, objects and mood match it, never write it): " + contenu : ""}, soft natural light, shallow depth of field, wide composition with empty space, no text, no letters, no logos, no people, background image for an advertising poster`;
  const res = await cf(Deno.env.get("CF_IMAGE_MODEL") || "@cf/black-forest-labs/flux-1-schnell", { prompt, steps: 4 });
  const img = String(res?.image || "");
  if (img.length < 2000) throw new Error("reponse_vide");
  return { image: img, mime: "image/jpeg", fournisseur: "cloudflare" };
}

// Rédaction du CV (profil, expérience) et des lettres : on ne reformule que ce que la personne a donné, sans inventer
export function redacPrompt(p: any): { system: string; user: string; max: number } {
  const cible = ["lettre", "profil", "exp"].includes(String(p?.cible)) ? String(p.cible) : "profil";
  const lang = LANGS[String(p?.lang || "fr")] || LANGS.fr;
  const champs = (Array.isArray(p?.champs) ? p.champs : []).slice(0, 10).map((c: any) => `- ${net(c?.l, 40)} : ${net(c?.v, 300)}`).filter((l: string) => l.length > 6).join("\n");
  if (!champs) throw new Error("service_non_disponible");
  const consigne: Record<string, string> = {
    profil: "Écris un profil professionnel de 2 à 3 phrases, à la première personne ou sans sujet, clair et sincère.",
    exp: "Écris 3 à 4 lignes de missions et de réalisations, une par ligne, commençant par un verbe d'action, sans puces ni numéros.",
    lettre: "Écris le corps d'une lettre de candidature ou de demande, poli et sincère, de 90 à 150 mots, avec formule de politesse finale, sans objet ni adresse.",
  };
  const system = `Tu aides une personne en Afrique de l'Ouest à rédiger un document professionnel. Langue : ${lang}. N'invente aucun fait, aucun chiffre, aucun diplôme, aucune entreprise : utilise seulement les informations données. Réponds UNIQUEMENT avec le texte final, sans titre ni commentaire.`;
  const user = `${consigne[cible]}\nInformations données :\n${champs}`;
  return { system, user, max: cible === "lettre" ? 450 : 260 };
}
export function cleanRedac(t: string, cible: string): string {
  let o = String(t || "").replace(/```[a-z]*/gi, "").replace(/^\s*(voici|here is)[^\n]*\n+/i, "").replace(/\*\*/g, "").trim();
  if (cible !== "lettre") o = o.replace(/^[\-•*\d.)\s]+/gm, "").trim();
  return o.slice(0, cible === "lettre" ? 1600 : 700);
}

// Phrases à choisir (3 propositions) : phrase avant le prénom (baptême, naissance, anniversaire) ou formule d'hommage (décès : jamais de fait inventé)
async function phrasesType(p: any) {
  const ty = String(p?.type || "");
  const lang = LANGS[String(p?.lang || "fr")] || LANGS.fr;
  let system = "", user = "";
  if (ty === "bapteme") {
    const occ = ({ ann: "un anniversaire", nai: "une naissance", bap: "un baptême" } as Record<string, string>)[String(p?.occ)] || "un baptême";
    const age = /^\d{1,3}$/.test(String(p?.age || "")) ? ` L'enfant a ${p.age} ans.` : "";
    system = `Tu écris de courtes phrases chaleureuses pour une affiche en Afrique de l'Ouest. Réponds UNIQUEMENT avec un objet JSON valide : {"p":["phrase 1","phrase 2","phrase 3"]}. Langue : ${lang}. Chaque phrase : 6 mots maximum, placée juste AVANT le prénom de l'enfant sur l'affiche, donc elle se termine de façon que le prénom suive naturellement. N'écris aucun prénom, aucun numéro, aucun prix, aucun fait inventé.`;
    user = `Occasion : ${occ}.${age} Donne 3 phrases différentes.`;
  } else if (ty === "deces") {
    const ton = ({ chr: "chrétien", mus: "musulman", neu: "neutre et laïque" } as Record<string, string>)[String(p?.ton)] || "neutre et laïque";
    system = `Tu écris de courtes formules d'hommage respectueuses pour un avis de décès en Afrique de l'Ouest. Réponds UNIQUEMENT avec un objet JSON valide : {"p":["formule 1","formule 2","formule 3"]}. Langue : ${lang}. Ton : ${ton}. Chaque formule : 9 mots maximum. N'écris aucun nom, aucune date, aucun âge, aucun lien de parenté, aucun fait sur la personne : seulement une formule de condoléances ou de prière.`;
    user = "Donne 3 formules différentes.";
  } else throw new Error("service_non_disponible");
  const res = await cf(Deno.env.get("CF_TEXT_MODEL") || "@cf/meta/llama-3.1-8b-instruct", { messages: [{ role: "system", content: system }, { role: "user", content: user }], max_tokens: 160, temperature: 0.8 });
  let o: any = res?.response;
  if (typeof o === "string") { const m = o.match(/\{[\s\S]*\}/); if (!m) throw new Error("reponse_illisible"); try { o = JSON.parse(m[0]); } catch (_) { throw new Error("reponse_illisible"); } }
  const L = (Array.isArray(o?.p) ? o.p : []).map((x: unknown) => net(x, 70)).filter((x: string) => x.length > 3).slice(0, 3);
  if (!L.length) throw new Error("reponse_vide");
  return { p: L, fournisseur: "cloudflare" };
}

// Textes courts pour les autres affiches : promo (titre), resto (titre + phrase), event (titre + thème), mariage (petit titre)
async function texteType(p: any) {
  const ty = String(p?.type || "");
  if (p?.phrases) return await phrasesType(p);
  const lang = LANGS[String(p?.lang || "fr")] || LANGS.fr;
  const champs: Record<string, string> = {
    promo: '{"t":"titre d\'offre percutant en majuscules, 4 mots maximum"}',
    resto: '{"t":"titre de menu appétissant, 4 mots maximum","s":"petite phrase gourmande, 6 mots maximum"}',
    event: '{"t":"titre d\'événement accrocheur, 5 mots maximum","s":"thème ou invitation, 7 mots maximum"}',
    fete: '{"t":"message de voeux chaleureux et respectueux pour la fête, 6 mots maximum"}',
    mariage: '{"kicker":"petit titre romantique au-dessus des prénoms, 4 mots maximum"}',
  };
  if (!champs[ty]) throw new Error("service_non_disponible");
  const system = `Tu écris des textes courts et percutants pour une affiche en Afrique de l'Ouest. Réponds UNIQUEMENT avec un objet JSON valide, sans autre texte. Langue : ${lang}. Pas de numéro de téléphone, pas de prix, pas de nom de marque, pas de nom de personne.`;
  const user = `Type d'affiche : ${TYPES[ty]?.[0] || ty}${ty === "fete" ? " : " + net(p?.fete, 50) : ""}. Donne ce JSON : ${champs[ty]}`;
  const res = await cf(Deno.env.get("CF_TEXT_MODEL") || "@cf/meta/llama-3.1-8b-instruct", { messages: [{ role: "system", content: system }, { role: "user", content: user }], max_tokens: 120, temperature: 0.8 });
  let o: any = res?.response;
  if (typeof o === "string") { const m = o.match(/\{[\s\S]*\}/); if (!m) throw new Error("reponse_illisible"); try { o = JSON.parse(m[0]); } catch (_) { throw new Error("reponse_illisible"); } }
  if (!o || typeof o !== "object") throw new Error("reponse_illisible");
  const out: Record<string, string> = {};
  const permis: Record<string, string[]> = { promo: ["t"], resto: ["t", "s"], event: ["t", "s"], mariage: ["kicker"], fete: ["t"] };
  for (const k of permis[ty]) { const v = net(o[k], k === "t" ? 40 : 60); if (v) out[k] = (ty === "promo" || ty === "event") && k === "t" ? v.toUpperCase() : v; }
  if (!Object.keys(out).length) throw new Error("reponse_vide");
  return { ...out, fournisseur: "cloudflare" };
}

export async function texte(p: any) {
  if (p?.redac) { const { system, user, max } = redacPrompt(p); const t = cleanRedac(await texteLibre(system, user, max), String(p.cible)); if (t.length < 15) throw new Error("reponse_vide"); return { texte: t, fournisseur: "cloudflare" }; }
  if (p?.type) return await texteType(p);
  const sc = SCENES[String(p?.metier || "")] || SCENES.autre;
  const lang = LANGS[String(p?.lang || "fr")] || LANGS.fr;
  const mode = p?.mode === "atel" ? "un atelier qui présente ses services" : "un centre de formation qui présente son programme";
  const system = `Tu écris des textes courts et percutants pour une affiche publicitaire en Afrique de l'Ouest. Réponds UNIQUEMENT avec un objet JSON valide, sans autre texte. Langue : ${lang}. Pas de numéro de téléphone, pas de prix, pas de nom de marque.`;
  const user = `Métier : ${sc[0]}. Annonce d'${mode}. Donne ce JSON : {"sous":"sous-titre de 6 mots maximum","liste":["5 à 7 points, 5 mots maximum chacun"],"avantages":["3 avantages, 3 mots maximum chacun"],"slogan":["3 mots courts, un par ligne"],"pied":["2 lignes de 6 mots maximum, une phrase d'appel à l'action"]}`;
  const res = await cf(Deno.env.get("CF_TEXT_MODEL") || "@cf/meta/llama-3.1-8b-instruct", { messages: [{ role: "system", content: system }, { role: "user", content: user }], max_tokens: 400, temperature: 0.7 });
  let o: any = res?.response;
  if (typeof o === "string") { const m = o.match(/\{[\s\S]*\}/); if (!m) throw new Error("reponse_illisible"); try { o = JSON.parse(m[0]); } catch (_) { throw new Error("reponse_illisible"); } }
  if (!o || typeof o !== "object") throw new Error("reponse_illisible");
  const L = (a: unknown, n: number, m: number) => (Array.isArray(a) ? a : []).map((x) => net(x, m)).filter(Boolean).slice(0, n);
  const liste = L(o.liste, 7, 60), avantages = L(o.avantages, 3, 24);
  if (liste.length < 3 || avantages.length < 2) throw new Error("reponse_vide");
  return { sous: net(o.sous, 48), liste, avantages, slogan: L(o.slogan, 3, 16), pied: L(o.pied, 2, 40), fournisseur: "cloudflare" };
}

// ===== Remplacement de moteur B par moteur A pour le texte des affiches et le fond d'affiche (pas la voix off, pas les retouches) =====
// Actif dès que CF_ACCOUNT_ID et CF_AI_TOKEN existent. Le secret CF_REMPLACE = « non » remet tout chez moteur B.
// Si moteur A échoue (réserve du jour épuisée, panne), moteur B répond à sa place, sauf si CF_SECOURS_GEMINI = « non » : le client payant est toujours servi.
export const cfActif = () => !!Deno.env.get("CF_ACCOUNT_ID") && !!Deno.env.get("CF_AI_TOKEN") && String(Deno.env.get("CF_REMPLACE") || "").toLowerCase() !== "non";
// Moteur principal choisi dans l'application administrateur (table ia_reglages) : « cloudflare » (par défaut) ou « gemini ».
let modeMoteur = "cloudflare";
export const fixerMode = (m: string) => { modeMoteur = m === "gemini" ? "gemini" : "cloudflare"; };
export const modeActuel = () => modeMoteur;
export const cfDabord = () => cfActif() && modeMoteur !== "gemini";
// Essaie le moteur principal, puis l'autre en secours (Cloudflare en secours de Gemini : seulement si ses clés existent ; Gemini en secours de Cloudflare : sauf CF_SECOURS_GEMINI = « non »)
export async function essaiMoteurs<T>(cloudflare: () => Promise<T>, gemini: () => Promise<T>, nom = "moteur"): Promise<T> {
  if (cfDabord()) {
    try { return await cloudflare(); }
    catch (e) { console.log(nom + " (cloudflare) : " + String((e as Error).message || e).slice(0, 60)); if (!cfSecours()) throw e; }
    return await gemini();
  }
  try { return await gemini(); }
  catch (e) {
    console.log(nom + " (gemini) : " + String((e as Error).message || e).slice(0, 60));
    if (!cfActif()) throw e;
    return await cloudflare();
  }
}
export const cfSecours = () => String(Deno.env.get("CF_SECOURS_GEMINI") || "").toLowerCase() !== "non";

export async function texteLibre(system: string, user: string, maxTokens: number, modele?: string): Promise<string> {
  const res = await cf(modele || Deno.env.get("CF_TEXT_MODEL") || "@cf/meta/llama-3.1-8b-instruct", { messages: [{ role: "system", content: system }, { role: "user", content: user }], max_tokens: maxTokens, temperature: 0.7 });
  const r = res?.response;
  const t = (typeof r === "string" ? r : r ? JSON.stringify(r) : "").trim();
  if (!t) throw new Error("reponse_vide");
  return t;
}

export async function imageLibre(prompt: string): Promise<{ image: string; mime: string }> {
  await reserve(true);
  const res = await cf(Deno.env.get("CF_IMAGE_MODEL") || "@cf/black-forest-labs/flux-1-schnell", { prompt: String(prompt).slice(0, 1800), steps: 4 });
  const img = String(res?.image || "");
  if (img.length < 2000) throw new Error("reponse_vide");
  return { image: img, mime: "image/jpeg" };
}


// ===== Voix off Cloudflare (gratuite) : PRÊTE MAIS INACTIVE =====
// À activer quand Cloudflare proposera une voix française gratuite : secret CF_TTS_MODEL (identifiant du modèle, ex. « @cf/... »),
// facultatifs CF_TTS_CHAMP (nom du champ texte du modèle, « text » par défaut) et CF_TTS_LANG (« fr » par défaut, « - » pour ne pas l'envoyer).
// Côté application, l'option apparaît « bientôt disponible » tant que le drapeau public voix_cloudflare n'est pas activé.
export async function voix(p: any) {
  const model = Deno.env.get("CF_TTS_MODEL"), id = Deno.env.get("CF_ACCOUNT_ID"), tk = Deno.env.get("CF_AI_TOKEN");
  if (!model || !id || !tk) throw new Error("service_non_disponible");
  const texte = String(p?.texte || "").replace(/\[[^\]]*\]|<[^>]*>|\{[^}]*\}/g, " ").replace(/\s+/g, " ").trim().slice(0, 900);
  if (texte.length < 3) throw new Error("texte_vide");
  const body: Record<string, string> = { [Deno.env.get("CF_TTS_CHAMP") || "text"]: texte };
  const lang = Deno.env.get("CF_TTS_LANG") || "fr";
  if (lang !== "-") body.lang = lang;
  const r = await viaPasserelle(`https://api.cloudflare.com/client/v4/accounts/${id}/ai/run/${model}`, {
    method: "POST", headers: { Authorization: `Bearer ${tk}`, "Content-Type": "application/json" },
    body: JSON.stringify(body), signal: AbortSignal.timeout(60_000),
  });
  if (!r.ok) throw new Error("voix_cf_" + r.status);
  const ct = r.headers.get("content-type") || "";
  if (ct.includes("application/json")) {
    const j = await r.json();
    const a = j?.result?.audio || j?.audio;
    if (!a) throw new Error("voix_cf_vide");
    return { audio: String(a).replace(/^data:[^,]+,/, ""), mime: "audio/mpeg", fournisseur: "cloudflare" };
  }
  const u = new Uint8Array(await r.arrayBuffer());
  if (u.length < 500) throw new Error("voix_cf_vide");
  return { audio: bytesToB64(u), mime: ct || "audio/mpeg", fournisseur: "cloudflare" };
}

// ===================== SOUS-TITRES CALÉS SUR LA VOIX (Cloudflare Whisper) =====================
// L'application envoie la voix off (petit fichier WAV en base64) et son texte ; Whisper renvoie l'instant où chaque mot est prononcé.
// Réglages facultatifs : CF_WHISPER_MODEL (par défaut @cf/openai/whisper-large-v3-turbo).
export async function calage(p: any) {
  const audio = String(p?.audio || "");
  if (audio.length < 2000) throw new Error("audio_vide");
  if (audio.length > 6_000_000) throw new Error("audio_trop_long");
  const lang = String(p?.lang || "").toLowerCase().slice(0, 2);   // sans langue : Whisper la reconnaît seul
  const corps: Record<string, unknown> = { audio, task: "transcribe" };
  if (/^[a-z]{2}$/.test(lang)) corps.language = lang;
  const txt = String(p?.texte || "").replace(/\s+/g, " ").trim().slice(0, 600);
  if (txt) corps.initial_prompt = txt;
  const res = await cf(Deno.env.get("CF_WHISPER_MODEL") || "@cf/openai/whisper-large-v3-turbo", corps);
  const brut: any[] = [];
  if (Array.isArray(res?.segments)) for (const sg of res.segments) for (const w of (sg?.words || [])) brut.push(w);
  if (!brut.length && Array.isArray(res?.words)) brut.push(...res.words);
  const mots = brut
    .map((w) => [String(w?.word ?? w?.text ?? "").trim().slice(0, 40), Math.round(Number(w?.start) * 100) / 100, Math.round(Number(w?.end) * 100) / 100])
    .filter((m) => m[0] && isFinite(m[1] as number) && isFinite(m[2] as number))
    .slice(0, 3000);
  if (!mots.length) throw new Error("reponse_vide");
  return { mots, fournisseur: "cloudflare" };
}

// ===== Texte et lecture d'image par Cloudflare (remplace Gemini quand c'est possible) =====
// Texte seul : CF_SCRIPT_MODEL (Llama 3.3 70B par défaut). Avec une photo : CF_VISION_MODEL (Llama 4 Scout par défaut).
export async function texteVision(system: string, user: string, imageB64: string | undefined, maxTokens: number): Promise<string> {
  const corps = imageB64
    ? { messages: [{ role: "user", content: [{ type: "text", text: system + "\n\n" + user }, { type: "image_url", image_url: { url: "data:image/jpeg;base64," + imageB64 } }] }], max_tokens: maxTokens, temperature: 0 }
    : { messages: [{ role: "system", content: system }, { role: "user", content: user }], max_tokens: maxTokens, temperature: 0 };
  const modele = imageB64 ? (Deno.env.get("CF_VISION_MODEL") || "@cf/meta/llama-4-scout-17b-16e-instruct") : (Deno.env.get("CF_SCRIPT_MODEL") || "@cf/meta/llama-3.3-70b-instruct-fp8-fast");
  const res = await cf(modele, corps);
  const r = res?.response ?? res?.choices?.[0]?.message?.content;
  const t = (typeof r === "string" ? r : r ? JSON.stringify(r) : "").trim();
  if (!t) throw new Error("reponse_vide");
  return t;
}

// ---------- Outils de document gratuits : résumé, traduction, ton, titres automatiques (service cf_doc) ----------
const DOC_LANGS: Record<string, string> = { fr: "français", en: "anglais", ar: "arabe", es: "espagnol", pt: "portugais", de: "allemand", zh: "chinois" };
const DOC_TONS: Record<string, string> = {
  formel: "plus formel et professionnel (vouvoiement si le texte s'adresse à quelqu'un)",
  simple: "plus simple, avec des mots courants et des phrases courtes, facile à comprendre",
  court: "plus court et direct, en supprimant les répétitions, sans perdre d'information importante",
  chaleureux: "plus chaleureux et humain, sans exagérer",
};
const propre = (t: string) => t.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").replace(/^```[a-z]*\n?|```$/gim, "").trim();
export async function document(p: any) {
  const mode = String(p?.mode || "");
  const texte = String(p?.texte || "").replace(/\r\n?/g, "\n").slice(0, 9000);
  if (texte.trim().length < 20) throw new Error("texte_vide");
  const lang = DOC_LANGS[String(p?.lang || "fr")] || "français";
  const garde = "Garde tels quels les marqueurs comme [P1], [P2], les noms propres, les chiffres, les dates et les montants. N'invente aucun fait. Ne mets aucun commentaire ni introduction : réponds uniquement avec le résultat.";
  let system = "", max = 1500;
  if (mode === "resume") {
    system = `Tu résumes des documents. Écris un résumé fidèle de 3 à 6 phrases courtes, dans la langue du texte (${lang} si elle n'est pas évidente). ` + garde; max = 500;
  } else if (mode === "resume_par") {
    system = "Tu résumes des documents. Le texte est une suite de paragraphes numérotés [n]. Pour CHAQUE paragraphe, écris une seule ligne : son numéro [n] suivi d'un résumé de 20 mots maximum, dans la langue du texte. Une ligne par paragraphe, sans en sauter. " + garde; max = 1200;
  } else if (mode === "traduire") {
    const cible = DOC_LANGS[String(p?.cible || "")];
    if (!cible) throw new Error("service_non_disponible");
    system = `Tu es traducteur professionnel. Traduis le texte en ${cible}. Garde exactement la même structure : une ligne traduite pour chaque ligne d'origine, les lignes vides restent vides, les puces restent des puces. ` + garde; max = 3500;
  } else if (mode === "ton") {
    const ton = DOC_TONS[String(p?.ton || "")];
    if (!ton) throw new Error("service_non_disponible");
    system = `Tu es rédacteur professionnel. Réécris le texte pour qu'il soit ${ton}. Même langue que le texte. Garde le sens, les faits et la même structure : une ligne réécrite pour chaque ligne d'origine, les lignes vides restent vides. ` + garde; max = 3500;
  } else if (mode === "plan") {
    system = "Tu structures des documents. Le texte est une suite de paragraphes numérotés [n]. Propose 3 à 12 titres de parties, courts (6 mots maximum), dans la langue du texte. " +
      "Pour chaque titre, indique le numéro n du paragraphe AVANT lequel il doit être placé. Les numéros doivent exister dans le texte et être croissants. " +
      'Réponds uniquement en JSON : {"t":[{"n":0,"titre":"..."}]}'; max = 600;
  } else throw new Error("service_non_disponible");
  const sortie = await texteVision(system, texte, undefined, max);
  if (mode === "plan") {
    const m = sortie.replace(/```(?:json)?/gi, "").match(/\{[\s\S]*\}/);
    if (!m) throw new Error("reponse_illisible");
    let o: any; try { o = JSON.parse(m[0]); } catch (_) { throw new Error("reponse_illisible"); }
    const dispo = new Set([...texte.matchAll(/^\[(\d{1,5})\]/gm)].map((x) => Number(x[1])));
    const t = (Array.isArray(o?.t) ? o.t : []).map((x: any) => ({ n: Number(x?.n), titre: net(x?.titre, 70) })).filter((x: any) => x.titre && dispo.has(x.n)).slice(0, 12);
    if (!t.length) throw new Error("reponse_vide");
    return { t, fournisseur: "cloudflare" };
  }
  const r = propre(sortie).slice(0, 9500);
  if (r.length < 5) throw new Error("reponse_vide");
  return { texte: r, fournisseur: "cloudflare" };
}

// ---------- Sonde de disponibilité (avant de retirer des crédits) ----------
// Un très petit essai, gardé en mémoire 60 s (15 s après un échec), pour savoir si le moteur répond avant de facturer.
const sondes: Record<string, { t: number; ok: boolean }> = {};
const enCours: Record<string, Promise<boolean>> = {};
export function sondeAvecMemoire(nom: string, essai: () => Promise<unknown>): Promise<boolean> {
  const m = sondes[nom];
  if (m && Date.now() - m.t < (m.ok ? 60_000 : 10_000)) return Promise.resolve(m.ok);
  if (enCours[nom]) return enCours[nom];   // plusieurs clients au même instant : un seul essai pour tous
  enCours[nom] = (async () => {
    // Fiabilité : un échec n'est retenu qu'après DEUX essais à quelques instants d'écart (un raté isolé ne doit jamais bloquer un service)
    let ok = false;
    for (let k = 0; k < 2 && !ok; k++) {
      if (k > 0) await new Promise((r) => setTimeout(r, 800));
      try { await Promise.race([essai(), new Promise((_, rej) => setTimeout(() => rej(new Error("delai")), 7000))]); ok = true; } catch (_) { ok = false; }
    }
    sondes[nom] = { t: Date.now(), ok };
    return ok;
  })().finally(() => { delete enCours[nom]; });
  return enCours[nom];
}
export const sondeCF = () => cfActif()
  ? sondeAvecMemoire("cf", () => texteVision("Réponds ok.", "ok", undefined, 3).catch((e) => { if (/reponse_vide/.test(String((e as Error).message || e))) return "ok"; throw e; }))
  : Promise.resolve(false);
