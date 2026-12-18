// YiriDesign — Worker Cloudflare « yiri-detourage »
//  - POST /detourer : détourage (Cloudflare Images, BiRefNet) — utilisé par le Portrait studio
//  - GET  /         : page de test du détourage
//  - GET  /essayage : page de TEST de l'essayage de costume (Pruna P-Image Try-On, via Cloudflare, payant à l'image)
//  - POST /essayage : essayage (formulaire : personne, costume)
// Déploiement automatique : ce dossier est relié au Worker par Workers Builds (wrangler.jsonc)
// Réglages du Worker (Settings) :
//   - Bindings : « Images » nommé IMAGES, et « Workers AI » nommé AI
//   - Variables and Secrets : CLE (mot de passe)

const STYLE = `<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>
body{font-family:system-ui,sans-serif;margin:0;padding:16px;background:#f5f5f5;color:#111}h1{font-size:20px}
input,button,select{font-size:16px;padding:10px;width:100%;box-sizing:border-box;margin:6px 0;border-radius:10px;border:1px solid #ccc;background:#fff}
button{background:#0f766e;color:#fff;border:0}#m{margin:8px 0;font-weight:600}img{display:block;max-width:100%;margin:auto;border-radius:12px}
.d{background:repeating-conic-gradient(#ddd 0 25%,#fff 0 50%) 0 0/20px 20px;border-radius:12px;margin:8px 0}.f{background:#2563eb;border-radius:12px;margin:8px 0}
.g{display:grid;grid-template-columns:1fr 1fr;gap:8px}.g p{margin:4px 0;text-align:center;font-size:13px}</style>`;

const COMMUN = `var k=document.getElementById("k");try{k.value=localStorage.getItem("cle")||"";}catch(e){}
function reduire(file,max,cb){var u=URL.createObjectURL(file),im=new Image();im.onload=function(){var s=Math.min(1,max/Math.max(im.width,im.height)),c=document.createElement("canvas");
c.width=Math.max(16,Math.floor(im.width*s));c.height=Math.max(16,Math.floor(im.height*s));c.getContext("2d").drawImage(im,0,0,c.width,c.height);URL.revokeObjectURL(u);c.toBlob(cb,"image/jpeg",0.92);};im.src=u;}
function envoyer(url,corps,entetes,fini){var m=document.getElementById("m"),t0=Date.now();m.textContent="En cours…";try{localStorage.setItem("cle",k.value);}catch(e){}
entetes["x-cle"]=k.value;fetch(url,{method:"POST",headers:entetes,body:corps}).then(function(r){if(!r.ok)return r.text().then(function(t){throw new Error(r.status+" "+t);});return r.blob();})
.then(function(b){fini(URL.createObjectURL(b));m.textContent="Terminé en "+((Date.now()-t0)/1000).toFixed(1)+" s ("+Math.round(b.size/1024)+" Ko).";}).catch(function(e){m.textContent="Échec : "+e.message;});}`;

const PAGE = `<!doctype html><html lang="fr"><head><title>Test détourage YiriDesign</title>${STYLE}</head><body>
<h1>Test du détourage Cloudflare</h1><input id="k" type="password" placeholder="Mot de passe (CLE)"><input id="f" type="file" accept="image/*">
<button id="b">Détourer</button><div id="m"></div><div class="d"><img id="r" alt=""></div><div class="f"><img id="r2" alt=""></div>
<p><a href="/essayage">→ Test de l'essayage de costume</a></p>
<script>${COMMUN}
document.getElementById("b").onclick=function(){var f=document.getElementById("f").files[0];if(!f){document.getElementById("m").textContent="Choisis d'abord une photo.";return;}
reduire(f,2000,function(b){envoyer("/detourer",b,{"Content-Type":"image/jpeg"},function(u){document.getElementById("r").src=u;document.getElementById("r2").src=u;});});};
</script></body></html>`;

const PAGE_ESSAYAGE = `<!doctype html><html lang="fr"><head><title>Test essayage YiriDesign</title>${STYLE}</head><body>
<h1>Test de l'essayage de costume</h1>
<p>1) Ta photo cadrée tête et épaules. 2) Une photo du costume à porter. Le visage d'origine est remis à la fin.</p>
<input id="k" type="password" placeholder="Mot de passe (CLE)">
<label>Photo de la personne</label><input id="f" type="file" accept="image/*">
<label>Photo du costume</label><input id="g" type="file" accept="image/*">
<button id="b">Essayer le costume</button><div id="m"></div>
<div class="g"><div><p>Avant</p><img id="o" alt=""></div><div><p>IA brute</p><img id="r" alt=""></div></div>
<p><b>Résultat final (visage d'origine remis)</b></p><canvas id="fin" style="width:100%;border-radius:12px"></canvas>
<label>Ligne du menton : place-la juste sous le menton</label><input id="ch" type="range" min="20" max="95" value="62">
<p><a href="/">← Test du détourage</a></p>
<script>${COMMUN}
var ORI=null,RES=null;
function compo(){if(!ORI||!RES)return;var W=ORI.width,H=ORI.height,cv=document.getElementById("fin");cv.width=W;cv.height=H;var x=cv.getContext("2d");
x.drawImage(RES,0,0,W,H);var a=x.getImageData(0,0,W,H),d=a.data,t0=document.createElement("canvas");t0.width=W;t0.height=H;var o0=t0.getContext("2d");o0.drawImage(ORI,0,0);var o=o0.getImageData(0,0,W,H).data;
var chin=H*document.getElementById("ch").value/100,c1=chin+0.02*H,c2=chin+0.08*H;
for(var y=0;y<H;y++){var t=y<=c1?1:(y>=c2?0:1-(y-c1)/(c2-c1));if(t<=0)continue;for(var X=0;X<W;X++){var i=(y*W+X)*4;d[i]=o[i]*t+d[i]*(1-t);d[i+1]=o[i+1]*t+d[i+1]*(1-t);d[i+2]=o[i+2]*t+d[i+2]*(1-t);}}
x.putImageData(a,0,0);x.strokeStyle="rgba(255,0,0,.6)";x.setLineDash([6,6]);x.beginPath();x.moveTo(0,chin);x.lineTo(W,chin);x.stroke();}
document.getElementById("ch").oninput=compo;
document.getElementById("b").onclick=function(){var f=document.getElementById("f").files[0],g=document.getElementById("g").files[0],m=document.getElementById("m");
if(!f||!g){m.textContent="Choisis la photo de la personne ET la photo du costume.";return;}
reduire(f,1024,function(b){var u0=URL.createObjectURL(b);document.getElementById("o").src=u0;var oi=new Image();oi.onload=function(){ORI=oi;};oi.src=u0;
reduire(g,1024,function(c){var fd=new FormData();fd.append("personne",b,"personne.jpg");fd.append("costume",c,"costume.jpg");
envoyer("/essayage",fd,{},function(u){document.getElementById("r").src=u;var ri=new Image();ri.onload=function(){RES=ri;compo();};ri.src=u;});});});};
</script></body></html>`;

function json(o, st) {
  return new Response(JSON.stringify(o), { status: st || 200, headers: { "content-type": "application/json" } });
}
function html(t) {
  return new Response(t, { headers: { "content-type": "text/html; charset=utf-8" } });
}
function typeImage(u8) {
  if (u8[0] === 0x89 && u8[1] === 0x50) return "image/png";
  if (u8[0] === 0x52 && u8[1] === 0x49) return "image/webp";
  return "image/jpeg";
}
function enB64(u8) {
  let s = "";
  for (let i = 0; i < u8.length; i += 8192) s += String.fromCharCode.apply(null, u8.subarray(i, i + 8192));
  return btoa(s);
}
async function lireImage(res) {
  // la réponse du modèle peut être : base64, « data: », une adresse https, ou un flux
  let v = res;
  if (v && typeof v === "object" && !(v instanceof ReadableStream)) v = v.image || (v.result && (v.result.image || v.result.output)) || v.output || (Array.isArray(v.images) && v.images[0]) || null;
  if (Array.isArray(v)) v = v[0];
  if (!v) return null;
  if (v instanceof ReadableStream) return new Uint8Array(await new Response(v).arrayBuffer());
  v = String(v);
  if (/^https?:\/\//.test(v)) { const r = await fetch(v); if (!r.ok) return null; return new Uint8Array(await r.arrayBuffer()); }
  v = v.replace(/^data:[^,]+,/, "");
  const bin = atob(v), out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function essayage(req, env) {
  if (!env.AI) return json({ ok: false, error: "liaison_AI_absente" }, 500);
  const fd = await req.formData();
  const p = fd.get("personne"), c = fd.get("costume");
  if (!p || typeof p === "string" || !c || typeof c === "string") return json({ ok: false, error: "photos_absentes" }, 400);
  const pu = new Uint8Array(await p.arrayBuffer()), cu = new Uint8Array(await c.arrayBuffer());
  if (pu.length > 4000000 || cu.length > 4000000) return json({ ok: false, error: "photo_trop_grosse" }, 413);
  const res = await env.AI.run("pruna/p-image-try-on", {
    person_image: "data:image/jpeg;base64," + enB64(pu),
    garment_images: ["data:image/jpeg;base64," + enB64(cu)],
    prompt: "Dress the person in the suit from the garment image. Keep the person's face, head, hair, pose, framing and background unchanged.",
    output_format: "jpg", output_quality: 95, preserve_input_size: true,
  });
  const out = await lireImage(res);
  if (!out || out.length < 1000) return json({ ok: false, error: "aucune_image", detail: JSON.stringify(res).slice(0, 300) }, 502);
  return new Response(out, { headers: { "content-type": typeImage(out), "cache-control": "no-store", "x-moteur": "pruna/p-image-try-on" } });
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (req.method === "GET" && url.pathname === "/") return html(PAGE);
    if (req.method === "GET" && url.pathname === "/essayage") return html(PAGE_ESSAYAGE);
    if (req.method !== "POST" || (url.pathname !== "/detourer" && url.pathname !== "/essayage")) {
      return new Response("YiriDesign — détourage", { status: 404 });
    }
    const cle = req.headers.get("x-cle") || "";
    if (!env.CLE || cle !== env.CLE) return json({ ok: false, error: "mot_de_passe" }, 403);
    try {
      if (url.pathname === "/essayage") return await essayage(req, env);
      if (!env.IMAGES) return json({ ok: false, error: "liaison_IMAGES_absente" }, 500);
      const n = Number(req.headers.get("content-length") || 0);
      if (n > 15000000) return json({ ok: false, error: "photo_trop_grosse" }, 413);
      if (!req.body) return json({ ok: false, error: "photo_absente" }, 400);
      const res = await env.IMAGES.input(req.body).transform({ segment: "foreground" }).output({ format: "image/png" });
      const r = res.response();
      return new Response(r.body, { headers: { "content-type": "image/png", "cache-control": "no-store", "x-moteur": "cloudflare-images" } });
    } catch (e) {
      return json({ ok: false, error: String((e && e.message) || e).slice(0, 300) }, 502);
    }
  },
};
