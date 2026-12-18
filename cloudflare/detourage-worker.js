// YiriDesign — détourage de photo par Cloudflare Images (modèle BiRefNet), version de TEST.
// À coller dans un Worker Cloudflare nommé « yiri-detourage ».
// Réglages du Worker (Settings) :
//   - Bindings : ajouter « Images » avec le nom IMAGES
//   - Variables and Secrets : ajouter le secret CLE (un mot de passe que tu choisis)
// Page de test : ouvrir l'adresse du Worker dans le navigateur, choisir une photo, comparer.
// Appel par le serveur : POST /detourer, en-tête « x-cle », corps = la photo (JPEG ou PNG) → PNG transparent.

const PAGE = `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Test détourage YiriDesign</title><style>
body{font-family:system-ui,sans-serif;margin:0;padding:16px;background:#f5f5f5;color:#111}
h1{font-size:20px}input,button{font-size:16px;padding:10px;width:100%;box-sizing:border-box;margin:6px 0;border-radius:10px;border:1px solid #ccc}
button{background:#0f766e;color:#fff;border:0}#m{margin:8px 0;font-weight:600}
.d{background:repeating-conic-gradient(#ddd 0 25%,#fff 0 50%) 0 0/20px 20px;border-radius:12px;margin:8px 0}
img{display:block;max-width:100%;margin:auto}.f{background:#2563eb;border-radius:12px;margin:8px 0}</style></head><body>
<h1>Test du détourage Cloudflare</h1>
<input id="k" type="password" placeholder="Mot de passe (secret CLE)">
<input id="f" type="file" accept="image/*">
<button id="b">Détourer</button><div id="m"></div>
<div class="d"><img id="r" alt=""></div><div class="f"><img id="r2" alt=""></div>
<script>
var k=document.getElementById("k");try{k.value=localStorage.getItem("cle")||"";}catch(e){}
function reduire(file,cb){var u=URL.createObjectURL(file),im=new Image();im.onload=function(){var s=Math.min(1,2000/Math.max(im.width,im.height)),c=document.createElement("canvas");
c.width=Math.round(im.width*s);c.height=Math.round(im.height*s);c.getContext("2d").drawImage(im,0,0,c.width,c.height);URL.revokeObjectURL(u);c.toBlob(cb,"image/jpeg",0.92);};im.src=u;}
document.getElementById("b").onclick=function(){var f=document.getElementById("f").files[0],m=document.getElementById("m");
if(!f){m.textContent="Choisis d'abord une photo.";return;}try{localStorage.setItem("cle",k.value);}catch(e){}
m.textContent="Détourage en cours…";var t0=Date.now();
reduire(f,function(b){fetch("/detourer",{method:"POST",headers:{"x-cle":k.value,"Content-Type":"image/jpeg"},body:b}).then(function(r){
if(!r.ok)return r.text().then(function(t){throw new Error(r.status+" "+t);});return r.blob();}).then(function(png){
var u=URL.createObjectURL(png);document.getElementById("r").src=u;document.getElementById("r2").src=u;
m.textContent="Terminé en "+((Date.now()-t0)/1000).toFixed(1)+" s ("+Math.round(png.size/1024)+" Ko). Regarde surtout les cheveux et les contours.";
}).catch(function(e){m.textContent="Échec : "+e.message;});});};
</script></body></html>`;

function json(o, st) {
  return new Response(JSON.stringify(o), { status: st || 200, headers: { "content-type": "application/json" } });
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (req.method === "GET" && url.pathname === "/") {
      return new Response(PAGE, { headers: { "content-type": "text/html; charset=utf-8" } });
    }
    if (req.method === "POST" && url.pathname === "/detourer") {
      const cle = req.headers.get("x-cle") || "";
      if (!env.CLE || cle !== env.CLE) return json({ ok: false, error: "mot_de_passe" }, 403);
      if (!env.IMAGES) return json({ ok: false, error: "liaison_IMAGES_absente" }, 500);
      const n = Number(req.headers.get("content-length") || 0);
      if (n > 15000000) return json({ ok: false, error: "photo_trop_grosse" }, 413);
      if (!req.body) return json({ ok: false, error: "photo_absente" }, 400);
      try {
        const res = await env.IMAGES.input(req.body).transform({ segment: "foreground" }).output({ format: "image/png" });
        const r = res.response();
        return new Response(r.body, { headers: { "content-type": "image/png", "cache-control": "no-store", "x-moteur": "cloudflare-images" } });
      } catch (e) {
        return json({ ok: false, error: String((e && e.message) || e).slice(0, 300) }, 502);
      }
    }
    return new Response("YiriDesign — détourage", { status: 404 });
  },
};
