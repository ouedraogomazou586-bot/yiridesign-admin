// Fonction Supabase « push » : notifications sur le téléphone (Web Push).
// Les clés de notification sont créées par le serveur lui-même et gardées dans la table push_config (personne n'a besoin de les copier).
// Actions : {action:"key"} -> clé publique ; {action:"subscribe", sub, lang} ; {action:"unsubscribe", endpoint} ;
//           {action:"send", title, body, url} (administrateur seulement) ; {action:"count"} (administrateur seulement).
import { createClient } from "jsr:@supabase/supabase-js@2";
import webpush from "npm:web-push@3.6.7";

const CORS = {
"Access-Control-Allow-Origin": "*",
"Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
"Access-Control-Allow-Methods": "POST, OPTIONS",
};
const URL_ = Deno.env.get("SUPABASE_URL") || "https://segdgrecoreoqvrqwavj.supabase.co";
const ANON = Deno.env.get("SUPABASE_ANON_KEY") || "sb_publishable_D7vXRASIe4twImyViuzW-A_d3JCvRl8";
const db = () => createClient(URL_, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

async function keys() {
const s = db();
const r = await s.from("push_config").select("public_key,private_key").eq("id", 1).maybeSingle();
if (r.data) return r.data;
const k = webpush.generateVAPIDKeys();
const w = await s.from("push_config").insert({ id: 1, public_key: k.publicKey, private_key: k.privateKey }).select("public_key,private_key").single();
if (w.data) return w.data;
const again = await s.from("push_config").select("public_key,private_key").eq("id", 1).single();
if (!again.data) throw new Error("cles_impossibles");
return again.data;
}
async function isAdmin(req: Request) {
const sb = createClient(URL_, ANON, { global: { headers: { Authorization: req.headers.get("Authorization") || "" } } });
const r = await sb.rpc("admin_ia_get");
return !r.error;
}

Deno.serve(async (req) => {
if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
const J = (o: unknown, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });
try {
const b = await req.json().catch(() => ({}));
const a = String(b?.action || "");
if (a === "key") return J({ ok: true, key: (await keys()).public_key });
if (a === "subscribe") {
const sub = b?.sub;
if (!sub?.endpoint || !/^https:\/\//.test(sub.endpoint) || !sub?.keys?.p256dh || !sub?.keys?.auth) return J({ ok: false, error: "abonnement_invalide" }, 400);
const lang = /^[a-z]{2}$/.test(String(b?.lang)) ? b.lang : "fr";
// Anti-abus : seulement les vrais services de notification des navigateurs, taille limitée, nombre total plafonné
let hote = ""; try { hote = new URL(String(sub.endpoint)).hostname; } catch { /* adresse invalide */ }
if (!/(^|\.)(googleapis\.com|mozilla\.com|push\.apple\.com|windows\.com|notify\.windows\.com|push\.services\.mozilla\.com)$/.test(hote) || JSON.stringify(sub).length > 2000) return J({ ok: false, error: "abonnement_invalide" }, 400);
const tot = await db().from("push_abonnes").select("endpoint", { count: "exact", head: true });
if ((tot.count || 0) >= 50000) return J({ ok: false, error: "indisponible" }, 503);
const r = await db().from("push_abonnes").upsert({ endpoint: String(sub.endpoint).slice(0, 800), sub, lang });
return r.error ? J({ ok: false, error: "indisponible" }, 500) : J({ ok: true });
}
if (a === "unsubscribe") {
await db().from("push_abonnes").delete().eq("endpoint", String(b?.endpoint || ""));
return J({ ok: true });
}
if (a === "count" || a === "send") {
if (!(await isAdmin(req))) return J({ ok: false, error: "refuse" }, 403);
const s = db();
if (a === "count") { const c = await s.from("push_abonnes").select("endpoint", { count: "exact", head: true }); return J({ ok: true, n: c.count || 0 }); }
const title = String(b?.title || "").slice(0, 60).trim(), body = String(b?.body || "").slice(0, 180).trim();
if (!title || !body) return J({ ok: false, error: "texte_vide" }, 400);
const url = /^\.\/(\?go=[a-z]+)?$/.test(String(b?.url || "")) ? String(b.url) : "./";
const k = await keys();
webpush.setVapidDetails("mailto:ouedraogomazou586@gmail.com", k.public_key, k.private_key);
const L = (await s.from("push_abonnes").select("endpoint,sub").limit(5000)).data || [];
let ok = 0, bad = 0; const del: string[] = [];
const payload = JSON.stringify({ title, body, url });
for (let i = 0; i < L.length; i += 50) {
await Promise.all(L.slice(i, i + 50).map(async (x: any) => {
try { await webpush.sendNotification(x.sub, payload, { TTL: 86400 }); ok++; }
catch (e: any) { bad++; if (e?.statusCode === 404 || e?.statusCode === 410) del.push(x.endpoint); }
}));
}
if (del.length) await s.from("push_abonnes").delete().in("endpoint", del);
return J({ ok: true, envoyes: ok, echecs: bad, retires: del.length });
}
return J({ ok: false, error: "action_inconnue" }, 400);
} catch (e) {
console.error("push", String((e as Error)?.message || e)); return J({ ok: false, error: "indisponible" }, 500);
}
});

