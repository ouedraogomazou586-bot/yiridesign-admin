// MODÈLES GEMINI : listes de secours. Si Google retire un modèle (réponse 404/403/410),
// on essaie automatiquement le suivant de la liste, sans erreur pour l'utilisateur.
// Les secrets IA_TEXT_MODEL / IA_IMAGE_MODEL / IA_TTS_MODEL passent en premier s'ils existent.
// Remplaçants annoncés par Google : https://ai.google.dev/gemini-api/docs/deprecations

const unique = (l: (string | undefined)[]) => [...new Set(l.filter((x): x is string => !!x))];

export const CHAINE_TEXTE = () => unique([Deno.env.get("IA_TEXT_MODEL"), "gemini-3.5-flash-lite", "gemini-3.8-flash"]);
export const CHAINE_IMAGE = () => unique([Deno.env.get("IA_IMAGE_MODEL"), "gemini-2.5-flash-image", "gemini-3.1-flash-lite-image", "gemini-nano-banana-2.1"]);
export const CHAINE_VOIX_SECOURS = () => unique(["gemini-3.8-flash-lite-tts"]);

// Le réglage de « réflexion » dépend du modèle : la génération 2.5 lit thinkingBudget, la 3.x lit thinkingLevel.
// La réflexion compte dans maxOutputTokens : on ajoute une marge quand elle ne peut pas être au minimum.
export function reglagesTexte(modele: string, maxTokens: number) {
  if (modele.startsWith("gemini-2.5-")) return { maxOutputTokens: maxTokens, thinkingConfig: { thinkingBudget: 0 } };
  if (/^gemini-3\.\d+-flash-lite/.test(modele)) return { maxOutputTokens: maxTokens, thinkingConfig: { thinkingLevel: "minimal" } };
  if (/^gemini-3\.\d+-flash/.test(modele)) return { maxOutputTokens: maxTokens + 1000, thinkingConfig: { thinkingLevel: "low" } };
  return { maxOutputTokens: maxTokens + 1000 };   // autre modèle (secret IA_TEXT_MODEL) : réglage par défaut de Google
}

// Statuts qui veulent dire « ce modèle n'existe plus ou n'est plus accessible » : on passe au suivant.
export const MODELE_PERDU = (status: number) => status === 404 || status === 403 || status === 410;

export async function avecSecours<T>(chaine: string[], appel: (modele: string) => Promise<Response>, lire: (r: Response) => Promise<T>, prefixe: string): Promise<T> {
  let dernier = 0;
  for (const m of chaine) {
    const r = await appel(m);
    if (r.ok) {
      if (m !== chaine[0]) console.log(`modèle de secours utilisé : ${m} (au lieu de ${chaine[0]})`);
      return await lire(r);
    }
    dernier = r.status;
    console.log(`modèle ${m} : réponse ${r.status}`);
    if (!MODELE_PERDU(r.status)) break;   // autre erreur (quota, serveur…) : inutile de changer de modèle
  }
  throw new Error(prefixe + dernier);
}
