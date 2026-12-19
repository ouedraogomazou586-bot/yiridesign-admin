// MOTEUR B 3/4 : appel à moteur B pour le texte (accroche, améliorer, texte de voix off)
import { avecSecours, CHAINE_TEXTE } from "./modeles.ts";
import { viaPasserelle } from "./commun.ts";
import { cfActif, cfSecours, essaiMoteurs, texteLibre, redacPrompt, cleanRedac } from "./moteur_a.ts";
import { buildScriptPrompt, cleanScript, buildImprovePrompt, cleanImprove, buildTextPrompt } from "./moteur_b_2_prompts.ts";

// moteur A d'abord (gratuit) pour le texte des affiches et le texte de la voix off ; moteur B en secours.
async function texteIA(system: string, user: string, maxTokens: number, cf: boolean, modele?: string): Promise<{ t: string; f: string }> {
  if (cf) return await essaiMoteurs(async () => ({ t: await texteLibre(system, user, maxTokens, modele), f: "cloudflare" }), async () => ({ t: await moteurBTexte(system, user, maxTokens), f: "gemini" }), "texte");
  return { t: await moteurBTexte(system, user, maxTokens), f: "gemini" };
}
async function moteurBTexte(system: string, user: string, maxTokens: number): Promise<string> {
  const key = Deno.env.get("GEMINI_API_KEY"); if (!key) throw new Error("fournisseur_non_configure");
  const j = await avecSecours(CHAINE_TEXTE(), (model) => viaPasserelle(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: "POST", headers: { "x-goog-api-key": key, "Content-Type": "application/json" },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: "user", parts: [{ text: user }] }],
      generationConfig: { maxOutputTokens: maxTokens, temperature: 0.8, thinkingConfig: { thinkingBudget: 0 } },
    }),
  }), (r) => r.json(), "fournisseur_texte_");
  const t = (j?.candidates?.[0]?.content?.parts || []).map((x: any) => x?.text || "").join("").trim();
  if (!t) throw new Error("reponse_vide");
  return t;
}
function jsonDe(t: string): any {
  const m = t.match(/\{[\s\S]*\}/); if (!m) throw new Error("reponse_illisible");
  try { return JSON.parse(m[0]); } catch (_) { throw new Error("reponse_illisible"); }
}
export async function text(p: any) {
  if (p.redac) {                        // CV et lettres : « Améliorer avec Yiri Assist »
    const { system, user, max } = redacPrompt(p);
    const r = await texteIA(system, user, max, true);
    const t = cleanRedac(r.t, String(p.cible));
    if (t.length < 15) throw new Error("reponse_vide");
    return { texte: t, fournisseur: r.f };
  }
  if (p.script) {                       // texte de la voix off
    // Cloudflare d'abord (modèle plus grand que pour les affiches : meilleur français ; secret CF_SCRIPT_MODEL pour en changer), moteur B en secours
    const { system, user, max } = buildScriptPrompt(p);
    let r = await texteIA(system, user, 600, true, Deno.env.get("CF_SCRIPT_MODEL") || "@cf/meta/llama-3.3-70b-instruct-fp8-fast");
    let t = cleanScript(r.t, max);
    if (t.length < 20 && r.f === "cloudflare" && cfSecours() && Deno.env.get("GEMINI_API_KEY")) { r = { t: await moteurBTexte(system, user, 600), f: "gemini" }; t = cleanScript(r.t, max); }
    if (t.length < 5) throw new Error("reponse_vide");
    return { texte: t, fournisseur: r.f };
  }
  if (p.improve) {                      // « Améliorer avec l'IA » des affiches
    const { system, user } = buildImprovePrompt(p);
    const r = await texteIA(system, user, 700, true);
    return { textes: cleanImprove(r.t), fournisseur: r.f };
  }
  const { system, user } = buildTextPrompt(p);   // accroche + atouts selon le secteur
  const r = await texteIA(system, user, 300, true), o = jsonDe(r.t);
  return { accroche: String(o.accroche || "").slice(0, 100), atouts: (Array.isArray(o.atouts) ? o.atouts : []).slice(0, 5).map((x: unknown) => String(x).slice(0, 60)), fournisseur: r.f };
}

// ===================== VOIX (moteur B TTS) =====================
