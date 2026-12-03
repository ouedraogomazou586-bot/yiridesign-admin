// GEMINI 3/4 : appel à Gemini pour le texte (accroche, améliorer, texte de voix off)
import { buildScriptPrompt, cleanScript, buildImprovePrompt, cleanImprove, buildTextPrompt } from "./gemini_2_prompts.ts";

async function geminiTexte(system: string, user: string, maxTokens: number): Promise<string> {
  const key = Deno.env.get("GEMINI_API_KEY"); if (!key) throw new Error("fournisseur_non_configure");
  const model = Deno.env.get("IA_TEXT_MODEL") || "gemini-2.5-flash";
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: "POST", headers: { "x-goog-api-key": key, "Content-Type": "application/json" },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: "user", parts: [{ text: user }] }],
      generationConfig: { maxOutputTokens: maxTokens, temperature: 0.8, thinkingConfig: { thinkingBudget: 0 } },
    }),
  });
  if (!r.ok) throw new Error("fournisseur_texte_" + r.status);
  const j = await r.json();
  const t = (j?.candidates?.[0]?.content?.parts || []).map((x: any) => x?.text || "").join("").trim();
  if (!t) throw new Error("reponse_vide");
  return t;
}
function jsonDe(t: string): any {
  const m = t.match(/\{[\s\S]*\}/); if (!m) throw new Error("reponse_illisible");
  try { return JSON.parse(m[0]); } catch (_) { throw new Error("reponse_illisible"); }
}
export async function text(p: any) {
  if (p.script) {                       // texte de la voix off
    const { system, user, max } = buildScriptPrompt(p);
    const t = cleanScript(await geminiTexte(system, user, 600), max);
    if (t.length < 5) throw new Error("reponse_vide");
    return { texte: t };
  }
  if (p.improve) {                      // « Améliorer avec l'IA » des affiches
    const { system, user } = buildImprovePrompt(p);
    return { textes: cleanImprove(await geminiTexte(system, user, 700)) };
  }
  const { system, user } = buildTextPrompt(p);   // accroche + atouts selon le secteur
  const o = jsonDe(await geminiTexte(system, user, 300));
  return { accroche: String(o.accroche || "").slice(0, 100), atouts: (Array.isArray(o.atouts) ? o.atouts : []).slice(0, 5).map((x: unknown) => String(x).slice(0, 60)) };
}

// ===================== VOIX (Gemini TTS) =====================
