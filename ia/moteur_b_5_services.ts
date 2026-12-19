// MOTEUR B 5/5 : autres services (fond d'affiche, logo, retouche, lecture de texte, listes, correction)
// Secrets : GEMINI_API_KEY, IA_TEXT_MODEL (lecture et texte), IA_IMAGE_MODEL (images)
// L'image est toujours reçue en base64 (avec ou sans le début « data:image/…;base64, »).

import { avecSecours, CHAINE_TEXTE, CHAINE_IMAGE } from "./modeles.ts";
import { viaPasserelle } from "./commun.ts";
import { cfActif, cfSecours, essaiMoteurs, imageLibre, texteVision, sondeAvecMemoire } from "./moteur_a.ts";
const API = "https://generativelanguage.googleapis.com/v1beta/models/";
const net = (s: unknown, n: number) => String(s ?? "").replace(/[\u0000-\u001f<>{}`]+/g, " ").replace(/\s+/g, " ").trim().slice(0, n);
const hex = (c: unknown) => (/^#[0-9a-f]{6}$/i.test(String(c)) ? String(c) : "");

function nettoyerImage(s: unknown): string {
  const t = String(s || "").replace(/^data:[^;,]+;base64,/, "").replace(/\s+/g, "");
  if (t.length < 400 || t.length > 6_000_000 || !/^[A-Za-z0-9+/=]+$/.test(t)) throw new Error("image_invalide");
  return t;
}
async function appeler(chaine: string[], body: unknown): Promise<any> {
  const key = Deno.env.get("GEMINI_API_KEY"); if (!key) throw new Error("fournisseur_non_configure");
  return await avecSecours(chaine, (m) => viaPasserelle(`${API}${m}:generateContent`, {
    method: "POST", headers: { "x-goog-api-key": key, "Content-Type": "application/json" }, body: JSON.stringify(body),
  }), (r) => r.json(), "fournisseur_");
}
const modeleTexte = () => CHAINE_TEXTE();
const modeleImage = () => CHAINE_IMAGE();

// Cloudflare d'abord (gratuit), Gemini en secours. « lire » transforme la réponse ; si la réponse de Cloudflare est inutilisable, Gemini prend le relais.
async function cfPuisGemini<T>(system: string, parts: any[], maxTokens: number, lire: (t: string) => T): Promise<T & { fournisseur?: string }> {
  return await essaiMoteurs(async () => {
    const user = parts.filter((x) => typeof x?.text === "string").map((x) => x.text).join("\n");
    const img = parts.find((x) => x?.inlineData?.data)?.inlineData?.data;
    const v: any = lire(await texteVision(system, user, img, maxTokens));
    return { ...v, fournisseur: "cloudflare" };
  }, async () => ({ ...(lire(await texteDepuis(system, parts, maxTokens)) as any), fournisseur: "gemini" }), "vision");
}
async function texteDepuis(system: string, parts: unknown[], maxTokens: number): Promise<string> {
  const j = await appeler(modeleTexte(), {
    systemInstruction: { parts: [{ text: system }] },
    contents: [{ role: "user", parts }],
    generationConfig: { maxOutputTokens: maxTokens, temperature: 0, thinkingConfig: { thinkingBudget: 0 } },
  });
  return (j?.candidates?.[0]?.content?.parts || []).map((x: any) => x?.text || "").join("").trim();
}
async function imageDepuis(prompt: string, entree?: string): Promise<{ image: string; mime: string }> {
  const parts: unknown[] = [];
  if (entree) parts.push({ inlineData: { mimeType: "image/jpeg", data: entree } });
  parts.push({ text: prompt });
  const j = await appeler(modeleImage(), { contents: [{ role: "user", parts }], generationConfig: { responseModalities: ["TEXT", "IMAGE"] } });
  const p = (j?.candidates?.[0]?.content?.parts || []).find((x: any) => x?.inlineData?.data);
  if (!p) throw new Error("image_vide");
  return { image: p.inlineData.data, mime: p.inlineData.mimeType || "image/png" };
}
function jsonLibre(t: string): any {
  const m = t.replace(/```(?:json)?/gi, "").match(/[\[{][\s\S]*[\]}]/);
  if (!m) throw new Error("reponse_illisible");
  try { return JSON.parse(m[0]); } catch (_) { throw new Error("reponse_illisible"); }
}

// ---------- Fond d'affiche ----------
const FOND_STYLE: Record<string, string> = {
  mariage: "elegant wedding background, soft golden light, subtle white flowers and lace near the edges, romantic, refined",
  bapteme: "joyful celebration background, soft balloons and confetti near the edges, warm and friendly",
  deces: "very sober and calm background, soft grey and white light, subtle thin lines, respectful",
  affiche: "modern commercial promotion background, dynamic abstract shapes and soft light",
  flyer: "clean modern flyer background, soft abstract shapes",
  statut: "bright modern social media background, soft gradients and abstract shapes",
};
export async function fond(p: any) {
  const style = FOND_STYLE[String(p.svcId || "")] || FOND_STYLE.affiche;
  const theme = net(String(p.theme || "").replace(/^il_/, "").replace(/_/g, " "), 40);
  const col = (Array.isArray(p.couleurs) ? p.couleurs : []).map(hex).filter(Boolean).slice(0, 3).join(", ");
  const ratio = Math.min(2.5, Math.max(0.4, Number(p.ratio) || 0.8)).toFixed(2);
  const prompt = `Poster background only. ${style}.${theme ? " Theme: " + theme + "." : ""}${col ? " Main colors: " + col + "." : ""} ` +
    `Aspect ratio about ${ratio} (width divided by height). Keep the center large, calm and low-contrast so text can be placed on top. ` +
    `ABSOLUTELY NO text, NO letters, NO numbers, NO logos, NO watermark, NO people, NO faces.`;
  // moteur A d'abord (gratuit) ; moteur B en secours si moteur A échoue (sauf CF_SECOURS_GEMINI = « non »)
  return await essaiMoteurs(async () => ({ ...(await imageLibre(prompt)), fournisseur: "cloudflare" }), () => imageDepuis(prompt), "fond");
}

// ---------- Symbole de logo ----------
export async function logo(p: any) {
  const c = (Array.isArray(p.couleurs) ? p.couleurs : []).map(hex).filter(Boolean).slice(0, 2).join(" and ");
  const prompt = `A simple flat logo symbol, icon only, for a business in this field: ${net(p.domaine, 60) || "general business"}. ` +
    `Idea: ${net(p.idee, 60) || "a clean memorable mark"}. ${c ? "Colors: " + c + ". " : ""}Style: ${net(p.style, 40) || "modern"}. ` +
    `Centered, bold clean shapes, no gradients, no shadows, on a plain pure white background. ` +
    `ABSOLUTELY NO text, NO letters, NO numbers, NO watermark, NO mockup.`;
  return await essaiMoteurs(async () => ({ ...(await imageLibre(prompt)), fournisseur: "cloudflare" }), () => imageDepuis(prompt), "logo");
}

// ---------- Retouche de photo ----------
export async function retouche(p: any) {
  const img = nettoyerImage(p.image);
  const action = String(p.action) === "fond" ? "fond" : "ameliorer";
  const prompt = action === "fond"
    ? "Replace the background of this photo with a plain, uniform, pure white background. Keep the person exactly as they are: same face, same hair, same clothes, same pose. Clean edges. Do not add anything."
    : "Improve this photo naturally: balanced lighting, better sharpness, natural colors, slight noise reduction. Keep the person and the scene exactly as they are: same face, same expression, same clothes, same background. Do not add or remove anything.";
  return await imageDepuis(prompt, img);
}

// ---------- Photo d'identité en costume (photo de la personne + photo de tenue en référence, facultative) ----------
// Reçoit : image (la personne), ref (facultatif : seulement le vêtement, du cou vers le bas), tenue ("costume" ou "cravate"),
// couleur (sans photo modèle) : marine, noir, gris, bleu ou beige.
// fond (facultatif) : couleur "#rrggbb" choisie dans l'application ; l'IA remplace aussi le fond par cette couleur unie.
// garder (facultatif, avec fond) : photo d'identité Yiri Assist sans changement de tenue (seulement le fond).
// Le visage, la tête et le cou doivent rester identiques : l'application les remet de toute façon par-dessus.
export async function costume(p: any) {
  const img = nettoyerImage(p.image);
  const ref = p.ref ? nettoyerImage(p.ref) : "";
  const cravate = String(p.tenue) === "cravate";
  const COUL: Record<string, string> = { marine: "dark navy", noir: "black", gris: "charcoal grey", bleu: "medium blue", beige: "light beige" };
  const coul = COUL[String(p.couleur)] || COUL.marine;
  const hex = /^#[0-9a-fA-F]{6}$/.test(String(p.fond || "")) ? String(p.fond).toUpperCase() : "";
  const fondTxt = hex ? "Replace the whole background with a plain, uniform, solid color background of exactly " + hex +
    " (flat, evenly lit, no gradient, no shadow, no texture), with clean natural edges around the hair and shoulders. " : "";
  const garde = fondTxt + "Keep EXACTLY unchanged: the face, head, hair, ears, neck, skin tone, expression, head position and size, framing" + (hex ? "" : ", and the plain background") + ". " +
    "Do not change or retouch the face in any way. The shoulders must stay natural, level and facing the camera. Passport-style frontal portrait. No text, no logo, no accessories.";
  const parts: unknown[] = [{ inlineData: { mimeType: "image/jpeg", data: img } }];
  let prompt: string;
  if (p.garder && hex) {
    prompt = "This is a passport / ID photo of a person. " + fondTxt + "Keep the person's clothes exactly as they are. " + garde.slice(fondTxt.length);
  } else if (ref) {
    parts.push({ inlineData: { mimeType: "image/jpeg", data: ref } });
    prompt = "The first image is the portrait of a person. The second image shows a garment used ONLY as a style reference. " +
      "Dress the person of the first image in the same kind of garment as in the second image (same cut, color, collar, shirt and tie if any). " +
      "Never copy the face, skin, hair or body of whoever is in the second image. " + garde;
  } else {
    prompt = "Dress the person in this portrait in a well-fitted " + coul + " business suit jacket with a plain white dress shirt" +
      (cravate ? " and a plain dark tie" : " with an open collar and no tie") + ". " + garde;
  }
  parts.push({ text: prompt });
  const j = await appeler(modeleImage(), { contents: [{ role: "user", parts }], generationConfig: { responseModalities: ["TEXT", "IMAGE"] } });
  const r = (j?.candidates?.[0]?.content?.parts || []).find((x: any) => x?.inlineData?.data);
  if (!r) throw new Error("image_vide");
  return { image: r.inlineData.data, mime: r.inlineData.mimeType || "image/png", fournisseur: "gemini" };
}

// ---------- Affiche ultra réaliste (Yiri Assist) ----------
// Reçoit : type (mariage, anniversaire, bapteme, deces, fete, promo, religieux, diplome), style (voir STYLES),
// photos (0 à 2 images base64 des personnes), format (portrait, carre, story),
// textes (facultatif, option B : l'IA écrit aussi les textes) { titre, noms, date, lieu, message, contact }.
// Mode normal (A) : l'IA crée seulement l'image, SANS AUCUN TEXTE ; l'application écrit les textes par-dessus (orthographe exacte).
const TYPES: Record<string, string> = {
  mariage: "a wedding celebration poster (couple, love, elegance)",
  anniversaire: "a birthday celebration poster (joy, celebration)",
  bapteme: "a baptism / naming ceremony poster (newborn, family, blessing)",
  deces: "a respectful funeral / memorial tribute poster (dignity, peace, remembrance, calm and sober)",
  fete: "a party / evening celebration poster (festive night, music, friends)",
  promo: "a professional commercial advertising poster for a business or product",
  religieux: "a religious event poster (spiritual, peaceful, uplifting)",
  diplome: "a graduation / diploma celebration poster (pride, success, academic)",
};
const STYLES: Record<string, string> = {
  dore: "luxurious gold and champagne tones, soft bokeh lights, refined and elegant",
  faso: "West African elegance with Faso Dan Fani woven fabric patterns and warm Sahel colors",
  wax: "vibrant African wax print patterns, bold joyful colors, modern African fashion",
  royal: "royal and majestic atmosphere, deep burgundy and gold, grand interior with soft light",
  floral: "romantic floral setting, roses and soft pastel flowers, gentle natural light",
  moderne: "modern minimalist design, clean composition, soft gradient background, editorial look",
  nuit: "elegant night scene with starry sky and warm string lights, magical mood",
  nature: "outdoor setting in golden hour, garden or savanna landscape, warm sunlight",
  studio: "professional photo studio portrait, perfect lighting, seamless backdrop, magazine quality",
  fete: "festive celebration lights, confetti and balloons, dynamic and joyful",
};
const FORMATS: Record<string, [string, string]> = { portrait: ["4:5", "vertical portrait 4:5"], carre: ["1:1", "square 1:1"], story: ["9:16", "vertical 9:16"] };
export async function afficheIA(p: any) {
  const type = TYPES[String(p.type)] ? String(p.type) : "mariage";
  const style = STYLES[String(p.style)] ? String(p.style) : "dore";
  const fmt = FORMATS[String(p.format)] || FORMATS.portrait;
  const photos = (Array.isArray(p.photos) ? p.photos : []).slice(0, 2).map(nettoyerImage);
  const T = p.textes && typeof p.textes === "object" ? p.textes : null;
  const parts: unknown[] = photos.map((d: string) => ({ inlineData: { mimeType: "image/jpeg", data: d } }));
  const avecGens = photos.length > 0;
  let prompt = `Create an ultra-realistic, high-end photographic ${TYPES[type]}. Style: ${STYLES[style]}. Format: ${fmt[1]}. ` +
    (avecGens
      ? `Feature the ${photos.length > 1 ? "people from the reference photos together" : "person (or people) from the reference photo"} as the main subject. ` +
        `Keep their faces, skin tone, hair and identity EXACTLY as in the photos (no beautification that changes the face). Natural, flattering pose and lighting, realistic proportions. `
      : `No identifiable real person; use decorative elements and objects that fit the occasion. `) +
    `Professional color grading, sharp details, depth of field, premium print quality. `;
  if (T) {
    const q = (k: string, n: number) => net(T[k], n);
    const lignes = [["Title", q("titre", 60)], ["Names", q("noms", 80)], ["Date", q("date", 60)], ["Place", q("lieu", 80)], ["Message", q("message", 140)], ["Contact", q("contact", 60)]].filter((x) => x[1]);
    prompt += `Integrate this text on the poster with elegant, highly legible typography that matches the style. Spell every word EXACTLY as written, letter by letter, keep accents: ` +
      lignes.map((x) => `${x[0]}: "${x[1]}"`).join("; ") + `. No other text, no watermark.`;
  } else {
    prompt += `Leave a calm, uncluttered area at the top and at the bottom of the image (about one quarter each) so text can be added later. ` +
      `ABSOLUTELY NO text, NO letters, NO numbers, NO logos, NO watermark anywhere in the image.`;
  }
  parts.push({ text: prompt });
  const corps = (cadre: boolean) => ({ contents: [{ role: "user", parts }], generationConfig: { responseModalities: ["TEXT", "IMAGE"], ...(cadre ? { imageConfig: { aspectRatio: fmt[0] } } : {}) } });
  let j: any;
  try { j = await appeler(modeleImage(), corps(true)); }
  catch (e) { if (/_400$/.test(String((e as Error).message))) j = await appeler(modeleImage(), corps(false)); else throw e; }   // ancien modèle sans réglage de format
  const r = (j?.candidates?.[0]?.content?.parts || []).find((x: any) => x?.inlineData?.data);
  if (!r) throw new Error("image_vide");
  return { image: r.inlineData.data, mime: r.inlineData.mimeType || "image/png", fournisseur: "gemini" };
}

// ---------- Portrait studio Yiri Assist : un vrai studio (lumière, ombre, matériel) ----------
// Reçoit : image (la personne), ambiance (voir STUDIOS), format (portrait, carre, story).
const STUDIOS: Record<string, string> = {
  gris: "a classic professional photo studio with a seamless medium-grey paper backdrop, a large softbox key light at 45 degrees, a fill reflector and a subtle rim light, soft natural shadow behind the person",
  blanc: "a bright high-key studio with a seamless white backdrop, even soft lighting from two large softboxes, a clean soft shadow on the floor",
  noir: "a low-key dramatic studio with a black backdrop, a Rembrandt key light from a strip box, a strong rim light separating the hair and shoulders from the background, deep elegant shadows",
  couleur: "a modern fashion studio with a colored seamless backdrop that harmonizes with the clothes, a beauty dish key light, a crisp soft shadow behind the person",
  bureau: "a corporate headshot setup with a softly blurred modern office in the background, soft window-like key light, professional business portrait look",
  plateau: "a real professional photo studio seen wide: visible softboxes on stands, a large umbrella light, a backdrop roll and a realistic studio floor around the person, behind-the-scenes photoshoot atmosphere",
  dore: "a glamorous studio with warm golden lighting, amber gels, elegant out-of-focus bokeh lights in the background",
  nature: "an outdoor professional portrait session at golden hour, the sun as a warm rim light, a reflector as fill, a soft green background with shallow depth of field",
};
export async function studioIA(p: any) {
  const img = nettoyerImage(p.image);
  const amb = STUDIOS[String(p.ambiance)] ? String(p.ambiance) : "gris";
  const fmt = FORMATS[String(p.format)] || FORMATS.portrait;
  const prompt = "Turn this photo into a high-end professional studio portrait, as if photographed with a full-frame camera and an 85mm lens. " +
    "Setting: " + STUDIOS[amb] + ". " +
    "Keep the person's face, identity, skin tone, hairstyle, expression, body shape and clothes EXACTLY the same; do not beautify or change any facial feature. " +
    "Relight the person realistically so the light and shadows on the face, hair, clothes and body match the studio lights, with accurate skin texture, sharp eyes and professional color grading. " +
    "Natural, flattering pose kept as in the photo. Format: " + fmt[1] + ". No text, no watermark, no logo.";
  const parts: unknown[] = [{ inlineData: { mimeType: "image/jpeg", data: img } }, { text: prompt }];
  const corps = (cadre: boolean) => ({ contents: [{ role: "user", parts }], generationConfig: { responseModalities: ["TEXT", "IMAGE"], ...(cadre ? { imageConfig: { aspectRatio: fmt[0] } } : {}) } });
  let j: any;
  try { j = await appeler(modeleImage(), corps(true)); }
  catch (e) { if (/_400$/.test(String((e as Error).message))) j = await appeler(modeleImage(), corps(false)); else throw e; }
  const r = (j?.candidates?.[0]?.content?.parts || []).find((x: any) => x?.inlineData?.data);
  if (!r) throw new Error("image_vide");
  return { image: r.inlineData.data, mime: r.inlineData.mimeType || "image/png", fournisseur: "gemini" };
}

// ---------- Lecture améliorée du texte d'une image ----------
export async function ocr(p: any) {
  const img = nettoyerImage(p.image);
  return await cfPuisGemini(
    "Tu es un outil de transcription. Recopie fidèlement TOUT le texte visible dans l'image, dans l'ordre de lecture, en gardant les retours à la ligne. " +
    "N'ajoute aucun commentaire, ne traduis pas, n'invente rien. Si rien n'est lisible, réponds par un texte vide.",
    [{ inlineData: { mimeType: "image/jpeg", data: img } }, { text: "Transcris le texte de cette image." }], 4000,
    (t) => { t = t.replace(/^```[a-z]*\s*|```\s*$/gi, "").trim(); if (t.replace(/\s+/g, "").length < 2) throw new Error("aucun_texte"); return { texte: t.slice(0, 20000) }; });
}

// ---------- Remplir une liste depuis une photo (menu, facture, liste de prix) ----------
export async function doc(p: any) {
  const img = nettoyerImage(p.image);
  const type = ["menu", "facture", "liste"].includes(String(p.type)) ? String(p.type) : "liste";
  const forme = type === "menu"
    ? 'Réponds par {"items":[{"sec":"nom de la section ou vide","n":"nom du plat","p":"prix"}]}'
    : type === "facture"
      ? 'Réponds par {"items":[{"n":"désignation","q":"quantité","p":"prix unitaire"}]}'
      : 'Réponds par {"items":[{"n":"nom de l\'article","p":"prix"}]}';
  return await cfPuisGemini(
    "Tu lis une photo de " + (type === "menu" ? "menu de restaurant" : type === "facture" ? "facture" : "liste de prix") + ". " +
    "Recopie seulement ce qui est écrit. N'invente aucun nom ni aucun prix. Si un prix n'est pas lisible, laisse-le vide. " +
    "Les prix s'écrivent en chiffres sans devise ni espace (ex. 2500). " + forme + ". Uniquement du JSON valide, sans texte autour.",
    [{ inlineData: { mimeType: "image/jpeg", data: img } }, { text: "Lis cette photo." }], 3000, (t) => {
      const o = jsonLibre(t);
      const L = Array.isArray(o?.items) ? o.items : [];
      const items = L.slice(0, 120).map((i: any) => ({
        sec: net(i?.sec, 60), n: net(i?.n, 80), p: net(i?.p, 20).replace(/[^0-9.,]/g, ""), q: net(i?.q, 10).replace(/[^0-9.,]/g, ""),
      })).filter((i: any) => i.n);
      if (!items.length) throw new Error("aucun_texte");
      return { items };
    });
}

// Correction : Cloudflare uniquement, sans repli sur Gemini (choix du propriétaire)
async function cfSeul<T>(system: string, parts: any[], maxTokens: number, lire: (t: string) => T): Promise<T & { fournisseur?: string }> {
  const user = parts.filter((x) => typeof x?.text === "string").map((x) => x.text).join("\n");
  const v: any = lire(await texteVision(system, user, undefined, maxTokens));
  return { ...v, fournisseur: "cloudflare" };
}
// ---------- Correction de grammaire et de style (corr1..4, style1..4, corr_essai) ----------
export async function corriger(p: any, kind = "corr") {
  const texte = String(p.texte || "").slice(0, 9000);
  if (texte.trim().length < 5) throw new Error("texte_vide");
  const style = /^style/.test(kind);
  const lang = net(p.lang || "fr", 5);
  return await cfSeul(
    "Tu es correcteur professionnel. Langue du texte : " + lang + ". " +
    (style
      ? "Propose seulement des améliorations de style (formulation plus claire, élégante, naturelle), sans changer le sens ni les faits. "
      : "Corrige seulement les fautes de grammaire, d'accord, de conjugaison, d'orthographe et de ponctuation. Ne change ni le style ni le sens. ") +
    "Pour chaque correction, « de » doit être le passage EXACT recopié du texte (quelques mots), « a » le passage corrigé. " +
    "Garde tels quels les marqueurs comme [P1], [P2]. N'invente ni fait, ni nom, ni chiffre. Si tout est correct, renvoie une liste vide. " +
    'Réponds uniquement en JSON : {"c":[{"de":"...","a":"...","t":"' + (style ? "style" : "gram") + '","why":"explication courte"}]}',
    [{ text: texte }], 2500, (t) => {
      const o = jsonLibre(t);
      if (!Array.isArray(o?.c)) throw new Error("reponse_illisible");
      const c = o.c.slice(0, 80).map((x: any) => ({
        de: String(x?.de ?? "").slice(0, 300), a: String(x?.a ?? "").slice(0, 300),
        t: style ? "style" : "gram", why: net(x?.why, 160),
      })).filter((x: any) => x.de && x.de !== x.a && texte.includes(x.de));
      return { c };
    });
}

// Sonde Gemini : un essai minimal (1 mot), gardé en mémoire 60 s
export const sondeGemini = () => sondeAvecMemoire("gemini", () => texteDepuis("Réponds ok.", [{ text: "ok" }], 3));
