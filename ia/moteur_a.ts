// ===== MOTEUR A : moteur gratuit (Workers AI) pour l'écriture des textes et les fonds réalistes des affiches « métier » =====
// Secrets (à saisir toi-même dans Supabase > Edge Functions > Secrets, jamais ailleurs) : CF_ACCOUNT_ID, CF_AI_TOKEN
// Réglages facultatifs : CF_TEXT_MODEL, CF_IMAGE_MODEL, CF_PLAFOND_IMAGE_JOUR (total par jour pour tous les clients, 30 par défaut)
// Le client ne choisit QUE le métier dans une liste : aucun texte libre n'arrive jusqu'au modèle.
import { rpc } from "./commun.ts";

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
const LANGS: Record<string, string> = { fr: "français", en: "English", ar: "العربية", es: "español", pt: "português", de: "Deutsch", zh: "中文" };
const net = (s: unknown, n: number) => String(s ?? "").replace(/[\u0000-\u001f<>{}`"\\]+/g, " ").replace(/\s+/g, " ").trim().slice(0, n);

async function cf(model: string, body: unknown): Promise<any> {
  const id = Deno.env.get("CF_ACCOUNT_ID"), tk = Deno.env.get("CF_AI_TOKEN");
  if (!id || !tk) throw new Error("fournisseur_non_configure");
  const r = await fetch(`https://api.cloudflare.com/client/v4/accounts/${id}/ai/run/${model}`, {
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

export async function image(p: any) {
  const sc = SCENES[String(p?.metier || "")] || SCENES.autre;
  await reserve(false);
  const prompt = `Photorealistic professional photograph of ${sc[1]}, soft natural light, shallow depth of field, wide composition with empty space, no text, no letters, no logos, no people, background image for an advertising poster`;
  const res = await cf(Deno.env.get("CF_IMAGE_MODEL") || "@cf/black-forest-labs/flux-1-schnell", { prompt, steps: 4 });
  const img = String(res?.image || "");
  if (img.length < 2000) throw new Error("reponse_vide");
  try { await reserve(true); } catch (_) { /* compteur indisponible : le résultat est livré quand même */ }
  return { image: img, mime: "image/jpeg", fournisseur: "cloudflare" };
}

export async function texte(p: any) {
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
export const cfSecours = () => String(Deno.env.get("CF_SECOURS_GEMINI") || "").toLowerCase() !== "non";

export async function texteLibre(system: string, user: string, maxTokens: number): Promise<string> {
  const res = await cf(Deno.env.get("CF_TEXT_MODEL") || "@cf/meta/llama-3.1-8b-instruct", { messages: [{ role: "system", content: system }, { role: "user", content: user }], max_tokens: maxTokens, temperature: 0.7 });
  const r = res?.response;
  const t = (typeof r === "string" ? r : r ? JSON.stringify(r) : "").trim();
  if (!t) throw new Error("reponse_vide");
  return t;
}

export async function imageLibre(prompt: string): Promise<{ image: string; mime: string }> {
  await reserve(false);
  const res = await cf(Deno.env.get("CF_IMAGE_MODEL") || "@cf/black-forest-labs/flux-1-schnell", { prompt: String(prompt).slice(0, 1800), steps: 4 });
  const img = String(res?.image || "");
  if (img.length < 2000) throw new Error("reponse_vide");
  try { await reserve(true); } catch (_) { /* compteur indisponible : le résultat est livré quand même */ }
  return { image: img, mime: "image/jpeg" };
}
