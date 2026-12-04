// ===== BLOC SERVEUR : tout ce qui tourne sur TON serveur (Clouvider / RackNerd) =====
// Secrets utilisés : DETOURAGE_URL, RELAY_KEY  (+ PHOTOROOM_API_KEY seulement en secours)
// Service : bg (détourage de photo). Aucun nom de fournisseur n'est visible pour l'utilisateur.
import { b64ToBytes, bytesToB64 } from "./commun.ts";

export async function bg(p: any) {
  const bytes = b64ToBytes(String(p.image || ""));
  if (bytes.length < 500 || bytes.length > 6_000_000) throw new Error("image_invalide");
  const url = Deno.env.get("DETOURAGE_URL"), rk = Deno.env.get("RELAY_KEY");
  const prk = Deno.env.get("PHOTOROOM_API_KEY");
  if (url && rk) {
    try {
      const r = await fetch(url, {
        method: "POST",
        headers: { "x-relay-key": rk, "Content-Type": "application/octet-stream" },
        body: bytes,
        signal: AbortSignal.timeout(110_000),
      });
      if (r.ok) return { image: bytesToB64(new Uint8Array(await r.arrayBuffer())), mime: "image/png", fournisseur: "serveur" };
      if (!prk) throw new Error("detourage_" + r.status);
    } catch (e) {
      if (!prk) throw e;
    }
  }
  if (!prk) throw new Error("fournisseur_non_configure");
  const fd = new FormData();
  fd.append("image_file", new Blob([bytes], { type: "image/jpeg" }), "photo.jpg");
  fd.append("format", "png");
  const r = await fetch("https://sdk.photoroom.com/v1/segment", { method: "POST", headers: { "x-api-key": prk }, body: fd });
  if (!r.ok) throw new Error("fournisseur_image_" + r.status);
  return { image: bytesToB64(new Uint8Array(await r.arrayBuffer())), mime: "image/png", fournisseur: "photoroom", secours: !!(url && rk) };
}
