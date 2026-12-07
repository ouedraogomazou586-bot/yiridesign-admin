// ===== BLOC SERVEUR : tout ce qui tourne sur TON serveur (Clouvider / RackNerd) =====
// Secrets utilisés : DETOURAGE_URL, RELAY_KEY  (+ PHOTOROOM_API_KEY, premier choix du Portrait studio, secours ailleurs)
// Services : bg (détourage de photo) et scan (scanner HD : bords, page propre, lecture du texte). Aucun nom de fournisseur n'est visible pour l'utilisateur.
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
      headers: { "x-relay-key": rk!, "Content-Type": "application/octet-stream", ...(xmode ? { "x-mode": xmode } : {}), ...(portrait && p?.play === true ? { "x-affiner": "1" } : {}), ...(xmode && p?.sortie === "masque" ? { "x-sortie": "masque" } : {}) },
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


// ===== Scanner HD : une page = une photo ; le serveur trouve les bords (ou garde ceux de l'application), redresse, nettoie et lit le texte =====
// Réponse : image (JPEG de la page propre, base64), q (4 coins en 0..1 de la photo envoyée), bords ("serveur" | "app" | "aucun"), mots (texte avec position, en 0..1 de la page), texte
export async function scan(p: any) {
  const url = Deno.env.get("DETOURAGE_URL"), rk = Deno.env.get("RELAY_KEY");
  if (!url || !rk) throw new Error("fournisseur_non_configure");
  const img = String(p?.image || "").replace(/^data:[^,]+,/, "");
  const n = b64ToBytes(img).length;
  if (n < 500 || n > 6_000_000) throw new Error("image_invalide");
  const num = (v: unknown) => typeof v === "number" && isFinite(v);
  const q = Array.isArray(p?.q) && p.q.length === 4 && p.q.every((c: any) => c && num(c.x) && num(c.y)) ? p.q.map((c: any) => ({ x: c.x, y: c.y })) : undefined;
  const body = {
    image: img, q,
    redetect: p?.redetect === true,
    rendu: ["couleur", "gris", "nb"].includes(p?.rendu) ? p.rendu : "couleur",
    lang: /^[a-z]{2}$/.test(String(p?.lang || "")) ? String(p.lang) : "fr",
    ocr: p?.ocr !== false,
  };
  const r = await fetch(url.replace(/\/+$/, "") + "/scan", {
    method: "POST",
    headers: { "x-relay-key": rk, "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(100_000),
  });
  if (!r.ok) throw new Error("scan_" + r.status);
  const j = await r.json();
  if (!j?.ok || !j?.image) throw new Error("scan_vide");
  return { image: j.image, mime: "image/jpeg", q: j.q, bords: j.bords, w: j.w, h: j.h, mots: j.mots, texte: j.texte, ocr: j.ocr, rendu: j.rendu, fournisseur: "serveur" };
}

// Lecture du texte d'une photo sur ton serveur (0 F). Si la lecture est trop incertaine (écriture à la main, photo floue),
// on lève une erreur et le routeur bascule sur Gemini.
export async function ocr(p: any) {
  const url = Deno.env.get("DETOURAGE_URL"), rk = Deno.env.get("RELAY_KEY");
  if (!url || !rk) throw new Error("fournisseur_non_configure");
  const img = String(p?.image || "").replace(/^data:[^,]+,/, "");
  const n = b64ToBytes(img).length;
  if (n < 500 || n > 6_000_000) throw new Error("image_invalide");
  const r = await fetch(url.replace(/\/+$/, "") + "/ocr", {
    method: "POST", headers: { "x-relay-key": rk, "Content-Type": "application/json" },
    body: JSON.stringify({ image: img, lang: /^[a-z]{2}$/.test(String(p?.lang || "")) ? String(p.lang) : "fr" }),
    signal: AbortSignal.timeout(70_000),
  });
  if (!r.ok) throw new Error("ocr_" + r.status);
  const j = await r.json();
  const t = String(j?.texte || "");
  if (!j?.ok || t.replace(/\s+/g, "").length < 2 || !(Number(j.conf) >= (j.mode === "epars" ? 90 : 70))) throw new Error("ocr_faible"); // photo penchée ou écriture douteuse : Gemini lit mieux
  return { texte: t.slice(0, 20000), fournisseur: "serveur" };
}

// Correction (grammaire, accords, conjugaison, orthographe) par LanguageTool sur ton serveur. Le « style » reste sur Gemini.
export async function corriger(p: any) {
  const url = Deno.env.get("DETOURAGE_URL"), rk = Deno.env.get("RELAY_KEY");
  if (!url || !rk) throw new Error("fournisseur_non_configure");
  const texte = String(p?.texte || "").slice(0, 9000);
  if (texte.trim().length < 5) throw new Error("texte_vide");
  const r = await fetch(url.replace(/\/+$/, "") + "/corriger", {
    method: "POST", headers: { "x-relay-key": rk, "Content-Type": "application/json" },
    body: JSON.stringify({ texte, lang: /^[a-z]{2}$/.test(String(p?.lang || "")) ? String(p.lang) : "fr" }),
    signal: AbortSignal.timeout(25_000),
  });
  if (!r.ok) throw new Error("corr_" + r.status);
  const j = await r.json();
  if (!j?.ok || !Array.isArray(j.c)) throw new Error("corr_vide");
  return { c: j.c, fournisseur: "serveur" };
}

// Word / Excel / PowerPoint → PDF (LibreOffice sur ton serveur, 0 F) : le crédit n'est retiré que si le PDF est prêt
export async function pdf(p: any) {
  const url = Deno.env.get("DETOURAGE_URL"), rk = Deno.env.get("RELAY_KEY");
  if (!url || !rk) throw new Error("fournisseur_non_configure");
  const f = String(p?.fichier || "").replace(/^data:[^,]+,/, "");
  const n = b64ToBytes(f).length;
  if (n < 2 || n > 5_500_000) throw new Error("fichier_invalide");   // un petit .txt ou .csv est valide ; le serveur rejette lui-même les vrais fichiers cassés (422)
  const ext = String(p?.ext || "").toLowerCase().replace(/[^a-z]/g, "").slice(0, 5);
  const r = await fetch(url.replace(/\/+$/, "") + "/pdf", {
    method: "POST", headers: { "x-relay-key": rk, "Content-Type": "application/json" },
    body: JSON.stringify({ fichier: f, ext }), signal: AbortSignal.timeout(100_000),
  });
  if (r.status === 422) throw new Error("fichier_invalide");
  if (!r.ok) throw new Error("pdf_" + r.status);
  const j = await r.json();
  if (!j?.ok || !j?.pdf) throw new Error("pdf_vide");
  return { pdf: j.pdf, mime: "application/pdf", fournisseur: "serveur" };
}
