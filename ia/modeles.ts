// MODÈLES MOTEUR B : listes de secours. Si le fournisseur retire un modèle (réponse 404/403/410),
// on essaie automatiquement le suivant de la liste, sans erreur pour l'utilisateur.
// Les secrets IA_TEXT_MODEL / IA_IMAGE_MODEL / IA_TTS_MODEL passent en premier s'ils existent.
// Remplaçants annoncés par le fournisseur : https://ai.google.dev/gemini-api/docs/deprecations

const unique = (l: (string | undefined)[]) => [...new Set(l.filter((x): x is string => !!x))];

export const CHAINE_TEXTE = () => unique([Deno.env.get("IA_TEXT_MODEL"), "gemini-2.5-flash", "gemini-3.8-flash", "gemini-3.5-flash-lite"]);
export const CHAINE_IMAGE = () => unique([Deno.env.get("IA_IMAGE_MODEL"), "gemini-2.5-flash-image", "gemini-3.1-flash-lite-image", "gemini-nano-banana-2.1"]);
export const CHAINE_VOIX_SECOURS = () => unique(["gemini-3.8-flash-lite-tts", "gemini-2.5-flash-preview-tts"]);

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
