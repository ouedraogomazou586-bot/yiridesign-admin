// ===== BLOC SERVEUR : tout ce qui tourne sur TON serveur (Clouvider / RackNerd) =====
// Secrets utilisés : DETOURAGE_URL, RELAY_KEY  (+ PHOTOROOM_API_KEY, premier choix du Portrait studio, secours ailleurs)
// Service : bg (détourage de photo). Aucun nom de fournisseur n'est visible pour l'utilisateur.
import { b64ToBytes, bytesToB64 } from "./commun.ts";

// premier : "serveur" = ton serveur SEUL (0 F) ; "photoroom" = PhotoRoom puis ton serveur ; "photoroom_seul" = PhotoRoom seul.
// Si le premier choix échoue ou n'a plus de crédit, l'autre prend le relais : le client est servi quand même.
export async function bg(p: any, premier: "serveur" | "photoroom" | "photoroom_seul" = "serveur") {
  const portrait = p?.mode === "portrait"; // photo d'identité : modèle portrait rapide, TON serveur uniquement
  const objet = p?.mode === "objet";       // produits et objets : modèle objet rapide (U²-Net), TON serveur
  const xmode = portrait ? "portrait" : objet ? "objet" : "";
  const bytes = b64ToBytes(String(p.image || ""));
  if (bytes.length < 500 || bytes.length > 6_000_000) throw new Error("image_invalide");
  const url = Deno.env.get("DETOURAGE_URL"), rk = Deno.env.get("RELAY_KEY");
  const prk = Deno.env.get("PHOTOROOM_API_KEY");

  const viaServeur = async (ms: number) => {
    const r = await fetch(url!, {
      method: "POST",
      headers: { "x-relay-key": rk!, "Content-Type": "application/octet-stream", ...(xmode ? { "x-mode": xmode } : {}), ...(xmode && p?.sortie === "masque" ? { "x-sortie": "masque" } : {}) },
      body: bytes,
      signal: AbortSignal.timeout(ms),
    });
    if (!r.ok) throw new Error("detourage_" + r.status);
    const masque = r.headers.get("x-sortie") === "masque";
    return { image: bytesToB64(new Uint8Array(await r.arrayBuffer())), mime: "image/png", fournisseur: "serveur", ...(masque ? { masque: true } : {}) };
  };
  const viaPhotoroom = async (ms: number) => {
    const fd = new FormData();
    fd.append("image_file", new Blob([bytes], { type: "image/jpeg" }), "photo.jpg");
    fd.append("format", "png");
    const r = await fetch("https://sdk.photoroom.com/v1/segment", { method: "POST", headers: { "x-api-key": prk! }, body: fd, signal: AbortSignal.timeout(ms) });
    if (!r.ok) throw new Error("image_echec_" + r.status);
    return { image: bytesToB64(new Uint8Array(await r.arrayBuffer())), mime: "image/png", fournisseur: "photoroom" };
  };

  const ordre: string[] = [];
  const seul = premier === "photoroom_seul"; // Portrait studio : PhotoRoom uniquement, ton serveur ne sait pas faire la lumière
  // v465 : plus de secours PhotoRoom pour le détourage normal (tu ne paies PhotoRoom que pour les services qui l'utilisent exprès)
  const S = !!(url && rk) && !seul, P = !!prk && premier !== "serveur";
  if (premier !== "serveur") { if (P) ordre.push("p"); if (S) ordre.push("s"); }
  else { if (S) ordre.push("s"); if (P) ordre.push("p"); }
  let derniere: unknown = new Error("fournisseur_non_configure");
  for (let i = 0; i < ordre.length; i++) {
    const second = i > 0;
    try {
      const out = ordre[i] === "p" ? await viaPhotoroom(second ? 40_000 : 25_000) : await viaServeur(portrait ? 30_000 : objet ? 60_000 : second ? 95_000 : 105_000);
      return second ? { ...out, secours: true } : out;
    } catch (e) { derniere = e; }
  }
  throw derniere;
}
