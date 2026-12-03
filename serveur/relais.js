// Relais YiriDesign : envoie les demandes de paiement vers l'API de paiement
// depuis CE serveur (adresse IP fixe). Aucune dépendance : Node.js 18+ suffit.
// Les secrets ne sont PAS dans ce fichier : ils sont dans /etc/yiri-relais.env
"use strict";
const http = require("http");

const PORT = Number(process.env.PORT || 8080);           // Caddy reçoit le HTTPS et transmet ici
const RELAY_KEY = process.env.RELAY_KEY || "";            // code secret partagé avec Supabase
const TARGET = process.env.MONEYFUSION_API_URL || "";     // lien secret de l'API de paiement
const MAX_BODY = 64 * 1024;                               // 64 Ko maximum par demande

if (!RELAY_KEY || RELAY_KEY.length < 32 || !/^https:\/\//.test(TARGET)) {
  console.error("Configuration incomplète : RELAY_KEY (32 caractères min.) et MONEYFUSION_API_URL (https) sont obligatoires.");
  process.exit(1);
}

function same(a, b) {               // comparaison à temps constant
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

function reply(res, code, obj) {
  res.writeHead(code, { "content-type": "application/json" });
  res.end(JSON.stringify(obj));
}

http.createServer((req, res) => {
  if (req.method === "GET" && req.url === "/sante") return reply(res, 200, { ok: true });
  if (req.method !== "POST" || req.url !== "/paiement") return reply(res, 404, { erreur: "introuvable" });
  if (!same(String(req.headers["x-relay-key"] || ""), RELAY_KEY)) return reply(res, 401, { erreur: "refusé" });

  let size = 0;
  const parts = [];
  req.on("data", (c) => {
    size += c.length;
    if (size > MAX_BODY) { reply(res, 413, { erreur: "trop grand" }); req.destroy(); return; }
    parts.push(c);
  });
  req.on("end", async () => {
    if (res.writableEnded) return;
    const body = Buffer.concat(parts).toString("utf8");
    try { JSON.parse(body); } catch { return reply(res, 400, { erreur: "JSON invalide" }); }
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 20000);
      const r = await fetch(TARGET, {            // seule adresse autorisée : pas de relais ouvert
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
        signal: ctrl.signal,
      });
      clearTimeout(t);
      const txt = await r.text();
      res.writeHead(r.status, { "content-type": r.headers.get("content-type") || "application/json" });
      res.end(txt);
    } catch (e) {
      reply(res, 502, { erreur: "service de paiement injoignable" });
    }
  });
}).listen(PORT, "127.0.0.1", () => console.log("Relais prêt sur le port " + PORT));
