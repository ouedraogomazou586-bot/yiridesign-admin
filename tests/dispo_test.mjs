const env = {SUPABASE_URL:"https://x.supabase.co",SUPABASE_SERVICE_ROLE_KEY:"k",CF_ACCOUNT_ID:"acc",CF_AI_TOKEN:"tok",DETOURAGE_URL:"https://vps.example/detourage",RELAY_KEY:"r",DEEPGRAM_API_KEY:"dg",GEMINI_API_KEY:"g"};
globalThis.Deno = { env: { get: (k) => env[k], set:(k,v)=>{env[k]=v;}, delete:(k)=>{delete env[k];} }, serve(){}, };
let script = [];           // scénarios de réponses par ordre
const calls = [];
globalThis.fetch = async (url, opt) => {
  const u = String(url); calls.push(u);
  for (const s of script) { if (u.includes(s.m)) { if (s.delay) await new Promise((res,rej)=>{const t=setTimeout(res,s.delay); if(opt&&opt.signal) opt.signal.addEventListener('abort',()=>{clearTimeout(t);rej(new Error('aborted'));});}); if (s.throw) throw new Error(s.throw); const v = typeof s.r==="function"? s.r():s.r; return new Response(JSON.stringify(v.body), {status:v.status||200}); } }
  return new Response("{}", {status:404});
};
const { disponible } = await import("/home/claude/yiridesign-admin/ia/dispo.ts");
const cfOk = {m:"api.cloudflare.com", r:{body:{success:true,result:{response:"ok"}}}};
const sante = (o)=>({m:"/detourage/sante", r:{body:Object.assign({ok:true,scanner:true,pdf:true,voix:true,ocr:true},o||{})}});
let n=0; const T=async(name,sc,kind,attendu,reset)=>{ script=sc; const r=await disponible(kind); const ok=r===attendu; console.log((ok?"OK  ":"ECHEC ")+name+" -> "+r+" (attendu "+attendu+")"); if(!ok) n++; };
// Les résultats sont gardés en mémoire : on change de scénario en attendant l'expiration via un faux horloge
const realNow = Date.now; let off = 0; Date.now = () => realNow() + off; const avance = (ms)=>{off+=ms;};
await T("correction, Cloudflare répond", [cfOk], "corr1", true); avance(70000);
await T("correction, réponse vide (ne doit PAS bloquer)", [{m:"api.cloudflare.com", r:{body:{success:true,result:{response:""}}}}], "corr2", true); avance(70000);
await T("correction, 1 raté isolé puis OK (ne doit PAS bloquer)", (()=>{let k=0;return [{m:"api.cloudflare.com", r:()=>k++===0?{status:500,body:{}}:{body:{success:true,result:{response:"ok"}}}}];})(), "corr3", true); avance(70000);
await T("correction, Cloudflare vraiment en panne (500 x2)", [{m:"api.cloudflare.com", r:{status:500,body:{}}}], "style1", false); avance(11000);
await T("correction, Cloudflare revenu après 11 s", [cfOk], "style2", true); avance(70000);
await T("correction, quota épuisé 429", [{m:"api.cloudflare.com", r:{status:429,body:{}}}], "corr1", false); avance(11000);
await T("scanner, serveur ok", [sante()], "scan", true); avance(70000);
await T("scanner, serveur ok mais OCR absent (ne doit PAS bloquer le scanner)", [sante({ocr:false})], "scan", true); avance(70000);
await T("pdf, convertisseur absent", [sante({pdf:false})], "pdf", false); avance(70000);
await T("pdf, convertisseur ok", [sante()], "pdf", true); avance(70000);
await T("détourage, serveur injoignable", [{m:"/detourage/sante", throw:"fetch failed"}], "bg", false); avance(11000);
await T("détourage, serveur lent (>6 s)", [{m:"/detourage/sante", delay:6500, r:{body:{ok:true}}}], "bg", false); avance(11000);
await T("détourage, serveur ok", [sante()], "bg", true); avance(70000);
await T("voix, Deepgram configuré", [], "voix", true);
env.DEEPGRAM_API_KEY=undefined; await T("voix, sans Deepgram, voix du serveur ok", [sante()], "voix", true); avance(70000);
await T("voix, sans Deepgram, voix du serveur absente", [sante({voix:false})], "voix", false); avance(70000);
await T("image (fond), aucune sonde", [], "fond", true);
await T("service interne app_video", [], "app_video", true);

const gOk={m:"generativelanguage", r:{body:{candidates:[{content:{parts:[{text:"ok"}]}}]}}};
const cfKo={m:"api.cloudflare.com", r:{status:500,body:{}}}, gKo={m:"generativelanguage", r:{status:500,body:{}}};
avance(70000); await T("texte, Cloudflare ok", [cfOk,gKo], "text", true); avance(70000);
await T("texte, Cloudflare en panne mais Gemini ok (ne doit PAS bloquer)", [cfKo,gOk], "text", true); avance(70000);
await T("texte, les deux en panne", [cfKo,gKo], "text", false); avance(70000);
await T("doc, Cloudflare ok", [cfOk,gKo], "doc", true); avance(70000);
// 30 clients au même instant = un seul essai
script=[cfOk]; calls.length=0; const rr=await Promise.all(Array.from({length:30},()=>disponible("corr1"))); console.log((rr.every(Boolean)&&calls.filter(u=>u.includes("cloudflare")).length===1?"OK  ":"ECHEC ")+"30 clients simultanés -> "+calls.filter(u=>u.includes("cloudflare")).length+" essai(s)");
env.DISPO_CONTROLE="non"; await T("interrupteur DISPO_CONTROLE=non, panne totale", [{m:"api", r:{status:500,body:{}}}], "corr1", true);

delete env.DISPO_CONTROLE; avance(31000);
await T("interrupteur admin = non, panne totale", [{m:"ia_reglage_get", r:{body:"non"}},{m:"api.cloudflare.com", r:{status:500,body:{}}}], "corr1", true); avance(31000);
await T("interrupteur admin = oui, panne totale", [{m:"ia_reglage_get", r:{body:"oui"}},{m:"api.cloudflare.com", r:{status:500,body:{}}}], "corr1", false);
console.log(n?("\n"+n+" ÉCHEC(S)"):"\nTOUT EST OK");
