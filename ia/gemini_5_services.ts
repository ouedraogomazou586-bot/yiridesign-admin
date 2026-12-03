// GEMINI 5/5 : autres services (fond d'affiche, logo, retouche, lecture de texte, listes, correction)
// Secrets : GEMINI_API_KEY, IA_TEXT_MODEL (lecture et texte), IA_IMAGE_MODEL (images)
// L'image est toujours reçue en base64 (avec ou sans le début « data:image/…;base64, »).

const API = "https://generativelanguage.googleapis.com/v1beta/models/";
const net = (s: unknown, n: number) => String(s ?? "").replace(/[\u0000-\u001f<>{}`]+/g, " ").replace(/\s+/g, " ").trim().slice(0, n);
const hex = (c: unknown) => (/^#[0-9a-f]{6}$/i.test(String(c)) ? String(c) : "");

function nettoyerImage(s: unknown): string {
  const t = String(s || "").replace(/^data:[^;,]+;base64,/, "").replace(/\s+/g, "");
  if (t.length < 400 || t.length > 6_000_000 || !/^[A-Za-z0-9+/=]+$/.test(t)) throw new Error("image_invalide");
  return t;
}
async function appeler(model: string, body: unknown): Promise<any> {
  const key = Deno.env.get("GEMINI_API_KEY"); if (!key) throw new Error("fournisseur_non_configure");
  const r = await fetch(`${API}${model}:generateContent`, {
    method: "POST", headers: { "x-goog-api-key": key, "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error("fournisseur_" + r.status);
  return await r.json();
}
const modeleTexte = () => Deno.env.get("IA_TEXT_MODEL") || "gemini-2.5-flash";
const modeleImage = () => Deno.env.get("IA_IMAGE_MODEL") || "gemini-2.5-flash-image";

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
  return await imageDepuis(prompt);
}

// ---------- Symbole de logo ----------
export async function logo(p: any) {
  const c = (Array.isArray(p.couleurs) ? p.couleurs : []).map(hex).filter(Boolean).slice(0, 2).join(" and ");
  const prompt = `A simple flat logo symbol, icon only, for a business in this field: ${net(p.domaine, 60) || "general business"}. ` +
    `Idea: ${net(p.idee, 60) || "a clean memorable mark"}. ${c ? "Colors: " + c + ". " : ""}Style: ${net(p.style, 40) || "modern"}. ` +
    `Centered, bold clean shapes, no gradients, no shadows, on a plain pure white background. ` +
    `ABSOLUTELY NO text, NO letters, NO numbers, NO watermark, NO mockup.`;
  return await imageDepuis(prompt);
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
// Le visage, la tête et le cou doivent rester identiques : l'application les remet de toute façon par-dessus.
export async function costume(p: any) {
  const img = nettoyerImage(p.image);
  const ref = p.ref ? nettoyerImage(p.ref) : "";
  const cravate = String(p.tenue) === "cravate";
  const COUL: Record<string, string> = { marine: "dark navy", noir: "black", gris: "charcoal grey", bleu: "medium blue", beige: "light beige" };
  const coul = COUL[String(p.couleur)] || COUL.marine;
  const garde = "Keep EXACTLY unchanged: the face, head, hair, ears, neck, skin tone, expression, head position and size, framing, and the plain background. " +
    "Do not change or retouch the face in any way. The shoulders must stay natural, level and facing the camera. Passport-style frontal portrait. No text, no logo, no accessories.";
  const parts: unknown[] = [{ inlineData: { mimeType: "image/jpeg", data: img } }];
  let prompt: string;
  if (ref) {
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
  return { image: r.inlineData.data, mime: r.inlineData.mimeType || "image/png" };
}

// ---------- Lecture améliorée du texte d'une image ----------
export async function ocr(p: any) {
  const img = nettoyerImage(p.image);
  const t = await texteDepuis(
    "Tu es un outil de transcription. Recopie fidèlement TOUT le texte visible dans l'image, dans l'ordre de lecture, en gardant les retours à la ligne. " +
    "N'ajoute aucun commentaire, ne traduis pas, n'invente rien. Si rien n'est lisible, réponds par un texte vide.",
    [{ inlineData: { mimeType: "image/jpeg", data: img } }, { text: "Transcris le texte de cette image." }], 4000);
  if (t.replace(/\s+/g, "").length < 2) throw new Error("aucun_texte");
  return { texte: t.slice(0, 20000) };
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
  const t = await texteDepuis(
    "Tu lis une photo de " + (type === "menu" ? "menu de restaurant" : type === "facture" ? "facture" : "liste de prix") + ". " +
    "Recopie seulement ce qui est écrit. N'invente aucun nom ni aucun prix. Si un prix n'est pas lisible, laisse-le vide. " +
    "Les prix s'écrivent en chiffres sans devise ni espace (ex. 2500). " + forme + ". Uniquement du JSON valide, sans texte autour.",
    [{ inlineData: { mimeType: "image/jpeg", data: img } }, { text: "Lis cette photo." }], 3000);
  const o = jsonLibre(t);
  const L = Array.isArray(o?.items) ? o.items : [];
  const items = L.slice(0, 120).map((i: any) => ({
    sec: net(i?.sec, 60), n: net(i?.n, 80), p: net(i?.p, 20).replace(/[^0-9.,]/g, ""), q: net(i?.q, 10).replace(/[^0-9.,]/g, ""),
  })).filter((i: any) => i.n);
  return { items };
}

// ---------- Correction de grammaire et de style (corr1..4, style1..4, corr_essai) ----------
export async function corriger(p: any, kind = "corr") {
  const texte = String(p.texte || "").slice(0, 9000);
  if (texte.trim().length < 5) throw new Error("texte_vide");
  const style = /^style/.test(kind);
  const lang = net(p.lang || "fr", 5);
  const t = await texteDepuis(
    "Tu es correcteur professionnel. Langue du texte : " + lang + ". " +
    (style
      ? "Propose seulement des améliorations de style (formulation plus claire, élégante, naturelle), sans changer le sens ni les faits. "
      : "Corrige seulement les fautes de grammaire, d'accord, de conjugaison, d'orthographe et de ponctuation. Ne change ni le style ni le sens. ") +
    "Pour chaque correction, « de » doit être le passage EXACT recopié du texte (quelques mots), « a » le passage corrigé. " +
    "Garde tels quels les marqueurs comme [P1], [P2]. N'invente ni fait, ni nom, ni chiffre. Si tout est correct, renvoie une liste vide. " +
    'Réponds uniquement en JSON : {"c":[{"de":"...","a":"...","t":"' + (style ? "style" : "gram") + '","why":"explication courte"}]}',
    [{ text: texte }], 2500);
  const o = jsonLibre(t);
  const L = Array.isArray(o?.c) ? o.c : [];
  const c = L.slice(0, 80).map((x: any) => ({
    de: String(x?.de ?? "").slice(0, 300), a: String(x?.a ?? "").slice(0, 300),
    t: style ? "style" : "gram", why: net(x?.why, 160),
  })).filter((x: any) => x.de && x.de !== x.a && texte.includes(x.de));
  return { c };
}
