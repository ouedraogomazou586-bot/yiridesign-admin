// ===== COMMUN : utilisé par les deux blocs (aucune clé ici) =====
export const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
export const J = (o: unknown, st = 200) => new Response(JSON.stringify(o), { status: st, headers: { ...CORS, "Content-Type": "application/json" } });

const URL_ = Deno.env.get("SUPABASE_URL")!, SRK = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
export async function rpc(fn: string, args: Record<string, unknown>) {
  const r = await fetch(`${URL_}/rest/v1/rpc/${fn}`, {
    method: "POST",
    headers: { apikey: SRK, Authorization: `Bearer ${SRK}`, "Content-Type": "application/json" },
    body: JSON.stringify(args),
  });
  const t = await r.text();
  if (!r.ok) { let m = t; try { m = JSON.parse(t).message || t; } catch (_) {} throw new Error(m); }
  return t ? JSON.parse(t) : null;
}
export const b64ToBytes = (b: string) => Uint8Array.from(atob(b), (c) => c.charCodeAt(0));
export function bytesToB64(u: Uint8Array) { let s = ""; for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode(...u.subarray(i, i + 8192)); return btoa(s); }

// ===== AI Gateway (Cloudflare) : fait passer les appels d'IA (moteur A Workers AI, moteur B Google) par ta passerelle =====
// Tableau de bord des appels, des erreurs et des coûts, limites de débit réglables dans Cloudflare.
// Secrets : CF_GATEWAY (identifiant de la passerelle, ex. « yiridesign ») ; CF_ACCOUNT_ID (déjà présent) ;
// CF_GATEWAY_TOKEN seulement si la passerelle est « authentifiée ». Sans CF_GATEWAY : appel direct, comme avant.
// Si la passerelle est en panne ou mal réglée (réseau, 5xx, 401/403/404), on refait l'appel en direct : le client est servi quand même.
export function urlPasserelle(url: string): string | null {
  const gw = Deno.env.get("CF_GATEWAY"), acct = Deno.env.get("CF_ACCOUNT_ID");
  if (!gw || !acct || !/^[a-zA-Z0-9_-]{1,64}$/.test(gw)) return null;
  const base = `https://gateway.ai.cloudflare.com/v1/${acct}/${gw}`;
  const g = url.match(/^https:\/\/generativelanguage\.googleapis\.com\/(.+)$/);
  if (g) return `${base}/google-ai-studio/${g[1]}`;
  const w = url.match(/^https:\/\/api\.cloudflare\.com\/client\/v4\/accounts\/[^/]+\/ai\/run\/(.+)$/);
  if (w) return `${base}/workers-ai/${w[1]}`;
  return null;
}
export async function viaPasserelle(url: string, init: RequestInit = {}): Promise<Response> {
  const pu = urlPasserelle(url);
  if (!pu) return await fetch(url, init);
  const tk = Deno.env.get("CF_GATEWAY_TOKEN");
  const h = new Headers(init.headers || {}); if (tk) h.set("cf-aig-authorization", "Bearer " + tk);
  try {
    const r = await fetch(pu, { ...init, headers: h });
    if (r.status >= 500 || r.status === 401 || r.status === 403 || r.status === 404) {
      console.error("passerelle IA : statut " + r.status + ", appel direct");
      try { await r.body?.cancel(); } catch (_) {}
      return await fetch(url, init);
    }
    return r;
  } catch (e) {
    if ((init.signal as AbortSignal | undefined)?.aborted) throw e;   // délai dépassé : on ne relance pas
    console.error("passerelle IA injoignable, appel direct :", e instanceof Error ? e.message : e);
    return await fetch(url, init);
  }
}
