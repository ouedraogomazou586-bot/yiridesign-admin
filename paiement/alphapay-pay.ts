// Fonction Supabase « alphapay-pay » : paiement par la PAGE AlphaPay (le client choisit pays + opérateur), et ancien paiement direct Orange/Moov Burkina.
// Dans Supabase, le code de la fonction tient en UNE ligne : import "https://raw.githubusercontent.com/ouedraogomazou586-bot/yiridesign-admin/<commit>/paiement/alphapay-pay.ts";
// Secrets à créer TOI-MÊME dans Supabase > Edge Functions > Secrets (ne jamais me les envoyer) :
//   ALPHAPAY_SECRET_KEY   : ta clé secrète (commence par sk_test_ pour les essais, sk_live_ pour le réel)
//   ALPHAPAY_API_URL      : l'adresse EXACTE de « Initier un paiement softpay » (sans clé), copiée dans leur documentation
// SUPABASE_URL et SUPABASE_SERVICE_ROLE_KEY existent déjà automatiquement dans une fonction Supabase.
// Le prix vient de TES offres dans la base : le téléphone ne peut jamais choisir un autre prix.
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const RESEAUX = ["orange_bf", "moov_bf"];
// v469 : pays acceptés (zone FCFA : le prix en FCFA vaut autant en XOF qu'en XAF) -> indicatif, devise, nom
const PAYS: Record<string, [string, string, string, number]> = {
  bf: ["226", "XOF", "Burkina Faso", 8], ci: ["225", "XOF", "Côte d'Ivoire", 10], sn: ["221", "XOF", "Sénégal", 9],
  ml: ["223", "XOF", "Mali", 8], bj: ["229", "XOF", "Bénin", 10], tg: ["228", "XOF", "Togo", 8], ne: ["227", "XOF", "Niger", 8],
  gw: ["245", "XOF", "Guinée-Bissau", 9], cm: ["237", "XAF", "Cameroun", 9], cg: ["242", "XAF", "Congo", 9],
  ga: ["241", "XAF", "Gabon", 8], td: ["235", "XAF", "Tchad", 8], cf: ["236", "XAF", "Centrafrique", 8],
};
const paysDe = (code: string) => (code.match(/_([a-z]{2})$/) || [])[1] || "";
export function numeroPays(s: unknown, pc: string): string | null {
  const P = PAYS[pc]; if (!P) return null;
  let d = String(s ?? "").replace(/[^0-9]/g, "");
  if (d.startsWith("00" + P[0])) d = d.slice(2);
  if (d.length >= 7 && d.length <= 10 && !d.startsWith(P[0])) d = P[0] + d;
  return new RegExp("^" + P[0] + "[0-9]{7,10}$").test(d) ? "+" + d : null;
}
async function grille(URL_API: string, KEY: string): Promise<Array<Record<string, any>>> {
  const rr = await fetch(URL_API.replace(/\/payments\/softpay\/?$/, "/pricing/my-rates/"), { headers: { Authorization: `Bearer ${KEY}` } });
  const rj: any = await rr.json().catch(() => null);
  const lst = Array.isArray(rj) ? rj : Array.isArray(rj?.results) ? rj.results : Array.isArray(rj?.data) ? rj.data : Array.isArray(rj?.rates) ? rj.rates : Array.isArray(rj?.data?.results) ? rj.data.results : [];
  if (!rr.ok) throw new Error("grille_" + rr.status);
  return lst as Array<Record<string, any>>;
}

async function rpc(fn: string, args: Record<string, unknown>) {
  const U = Deno.env.get("SUPABASE_URL")!, K = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const r = await fetch(`${U}/rest/v1/rpc/${fn}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", apikey: K, Authorization: `Bearer ${K}` },
    body: JSON.stringify(args),
  });
  const t = await r.text();
  let j: unknown = null; try { j = t ? JSON.parse(t) : null; } catch { /* vide */ }
  if (!r.ok) throw new Error((j as { message?: string })?.message || "rpc_" + r.status);
  return j;
}

// Numéro burkinabè : 8 chiffres, ou 226 + 8 chiffres, avec ou sans +, espaces tolérés
export function numeroBF(s: unknown): string | null {
  let d = String(s ?? "").replace(/[^0-9]/g, "");
  if (d.startsWith("00226")) d = d.slice(2);
  if (d.length === 8) d = "226" + d;
  return /^226[0-9]{8}$/.test(d) ? "+" + d : null;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const J = (o: unknown, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });
  try {
    const KEY = Deno.env.get("ALPHAPAY_SECRET_KEY"), URL_API = Deno.env.get("ALPHAPAY_API_URL");
    // Mode de la clé (test ou réel) : seul le mot est renvoyé, jamais la clé
    const b0 = await req.clone().json().catch(() => ({}));
    if (b0?.action === "mode") return J({ ok: true, mode: !KEY ? "absente" : KEY.startsWith("sk_test_") ? "test" : KEY.startsWith("sk_live_") ? "reel" : "inconnu", url: !!URL_API && /^https:\/\//.test(URL_API) });
    if (!KEY || !URL_API) return J({ ok: false, error: "non_configure" }, 503);
    // Garde-fou : l'adresse doit être une adresse web (évite qu'une clé collée par erreur soit utilisée ou écrite dans le journal)
    if (!/^https:\/\/[a-z0-9.-]+\//i.test(URL_API) || /sk_(live|test)_/i.test(URL_API)) {
      console.error("config_ko : ALPHAPAY_API_URL doit commencer par https:// (valeur masquée)");
      return J({ ok: false, error: "non_configure" }, 503);
    }
    const masque = (x: string) => x.replace(/sk_(live|test)_[A-Za-z0-9_-]+/gi, "sk_***").replace(/'[^']*'/g, "'…'");
    const b = await req.json().catch(() => ({}));
    // Question « ce réseau demande-t-il un code de confirmation avant de payer ? » (Orange Burkina)
    if (b?.action === "info") {
      const rn = String(b?.network ?? "");
      if (!RESEAUX.includes(rn)) return J({ ok: false, error: "reseau_invalide" }, 400);
      try {
        const ru = URL_API.replace(/\/payments\/softpay\/?$/, "/pricing/my-rates/");
        const rr = await fetch(ru, { headers: { Authorization: `Bearer ${KEY}` } });
        const rt = await rr.text();
        let rj: unknown = null; try { rj = JSON.parse(rt); } catch { /* pas du JSON */ }
        // tolère : tableau direct, ou { results | data | rates : [...] }
        const o = rj as Record<string, unknown> | null;
        const lst = (Array.isArray(rj) ? rj : (Array.isArray(o?.results) ? o!.results : Array.isArray(o?.data) ? o!.data : Array.isArray(o?.rates) ? o!.rates : [])) as Array<Record<string, any>>;
        const e = lst.find((x) => String(x?.network_code ?? x?.network ?? "").toLowerCase() === rn);
        if (!rr.ok || !e) {
          console.error("info_ko status=" + rr.status + " n=" + lst.length + " codes=" + lst.slice(0, 40).map((x) => x?.network_code).join(",") + " body=" + masque(rt.slice(0, 200)));
          return J({ ok: false, error: "info_indisponible", code: rr.status }, 502);
        }
        const py = e?.payin ?? {};
        return J({ ok: true, otp_required: py.otp_required === true, otp_instructions: String(py.otp_instructions ?? "").slice(0, 400) });
      } catch (err) { console.error("info_err " + masque(String((err as Error)?.message || err)).slice(0, 200)); return J({ ok: false, error: "info_indisponible" }, 502); }
    }
    if (b?.action === "reseaux") {
      try {
        const lst = await grille(URL_API, KEY);
        const out: Record<string, { pays: string; nom: string; indicatif: string; chiffres: number; reseaux: Array<Record<string, unknown>> }> = {};
        for (const x of lst) {
          const code = String(x?.network_code ?? x?.network ?? "").toLowerCase(); const pc = paysDe(code);
          if (!/^[a-z0-9_]{3,40}$/.test(code) || !PAYS[pc]) continue;
          const py = x?.payin ?? {}; if (py.is_active === false || py.enabled === false) continue;
          const nom = String(x?.network_name ?? x?.name ?? x?.network_label ?? code.replace(/_[a-z]{2}$/, "").replace(/_/g, " ")).slice(0, 40);
          (out[pc] ||= { pays: pc, nom: PAYS[pc][2], indicatif: PAYS[pc][0], chiffres: PAYS[pc][3], reseaux: [] }).reseaux.push({ code, nom, otp: py.otp_required === true, consigne: String(py.otp_instructions ?? "").slice(0, 400) });
        }
        // Le compte AlphaPay est-il passé en « frais déduits » (à la charge du marchand) ? Alors on peut utiliser LEUR page sans montrer de frais.
        const pin = lst.filter((x) => PAYS[paysDe(String(x?.network_code ?? x?.network ?? "").toLowerCase())]).map((x) => JSON.stringify(x?.payin ?? x).toUpperCase());
        const deduit = pin.length > 0 && pin.every((t) => t.includes("DEDUCT") && !t.includes("ADD_ON") && !t.includes("SURCHARGE"));
        return J({ ok: true, deduit, pays: Object.values(out).sort((a, c) => (a.pays === "bf" ? -1 : c.pays === "bf" ? 1 : a.nom.localeCompare(c.nom))) });
      } catch (e) { console.error("reseaux_err " + masque(String((e as Error)?.message || e)).slice(0, 200)); return J({ ok: false, error: "reseaux_indisponibles" }, 502); }
    }
    // ===== v466 : PAGE DE PAIEMENT ALPHAPAY (le client choisit son pays puis son opérateur sur le site AlphaPay) =====
    const BASE = URL_API.replace(/\/payments\/softpay\/?$/, "").replace(/\/+$/, "");   // ex. https://api.alphapay.me/api/v1
    const lire = (t: string) => { try { const o = JSON.parse(t); return (o && typeof o === "object" && o.data && typeof o.data === "object") ? o.data : o; } catch { return {}; } };
    if (b?.action === "checkout") {
      const dev = String(b?.device ?? ""), kd = b?.kind === "abo" ? "abo" : b?.kind === "pack" ? "pack" : "";
      const ix = Number.isInteger(b?.idx) ? Number(b.idx) : 0;
      if (!/^[A-Za-z0-9_-]{6,64}$/.test(dev) || !kd || ix < 0 || ix > 9) return J({ ok: false, error: "demande_invalide" }, 400);
      let q: { id: number; montant: number; nom: string };
      try { q = (await rpc("ap_creer", { p_device: dev, p_kind: kd, p_idx: ix, p_operateur: "Page AlphaPay" })) as typeof q; }
      catch (e) { return J({ ok: false, error: String((e as Error).message).slice(0, 80) }, 400); }
      // Frais : à la charge de YiriDesign (« DEDUCTED » = retirés de ce que tu reçois) ; le client paie juste le prix affiché.
      const corps = (frais: boolean) => JSON.stringify({
          amount: Number(q.montant).toFixed(2),
          currency: "XOF",
          description: "YiriDesign Premium - " + q.nom,
          customer_email: "client@yiridesign.com",
          customer_name: "Client YiriDesign",
          return_url: "https://yiridesign.com/?paiement=retour",
          metadata: { paiement: q.id, device: dev },   // pas de pays imposé : le client le choisit sur la page
          ...(frais ? { fee_charge_mode: "DEDUCTED" } : {}),
        });
      const envoi = (frais: boolean) => fetch(BASE + "/checkout-sessions/", { method: "POST", headers: { Authorization: `Bearer ${KEY}`, "Content-Type": "application/json", "Idempotency-Key": "yiri-" + q.id + (frais ? "" : "-b") }, body: corps(frais) });
      let rr = await envoi(true);
      if (rr.status === 400) { console.error("fee_charge_mode refusé, nouvel essai sans"); rr = await envoi(false); }   // si AlphaPay ne connaît pas ce réglage ici
      const tt = await rr.text(); const cs = lire(tt) as { id?: string; checkout_url?: string };
      if (!rr.ok || !cs?.id || !/^https:\/\//.test(String(cs.checkout_url || ""))) {
        await rpc("ap_echec_id", { p_id: q.id, p_motif: ("page refus " + rr.status + " " + tt).slice(0, 300) }).catch(() => {});
        return J({ ok: false, error: "paiement_indisponible", code: rr.status }, 502);
      }
      await rpc("ap_lier", { p_id: q.id, p_ref: String(cs.id) });
      return J({ ok: true, ref: String(cs.id), checkout_url: String(cs.checkout_url) });
    }
    if (b?.action === "verifier") {
      const ref = String(b?.ref ?? "");
      if (!/^[A-Za-z0-9_-]{6,80}$/.test(ref)) return J({ ok: false, error: "demande_invalide" }, 400);
      const rr = await fetch(BASE + "/checkout-sessions/" + encodeURIComponent(ref) + "/", { headers: { Authorization: `Bearer ${KEY}` } });
      const tt = await rr.text(); const cs = lire(tt) as { status?: string; amount?: string };
      if (!rr.ok) {
        // pas une page : paiement direct -> on vérifie la transaction (montant DEMANDÉ, car les frais sont déduits chez toi)
        const rv = await fetch(BASE + "/payments/" + encodeURIComponent(ref) + "/verify/", { headers: { Authorization: `Bearer ${KEY}` } });
        if (!rv.ok) return J({ ok: true, statut: "attente" });
        const tx = lire(await rv.text()) as { status?: string; requested_amount?: string; amount?: string | number; network?: string };
        const s2 = String(tx?.status || "").toUpperCase();
        if (s2 === "SUCCESS" || s2 === "SUCCESSFUL" || s2 === "COMPLETED") {
          const v = await rpc("ap_valider", { p_ref: ref, p_montant: Number(tx.requested_amount ?? tx.amount), p_operateur: String(tx.network ?? "") }).catch(() => null) as { ok?: boolean; error?: string } | null;
          return J({ ok: true, statut: v?.ok ? "ok" : v?.error === "montant" ? "montant" : "attente" });
        }
        if (s2 === "FAILED" || s2 === "CANCELLED") { await rpc("ap_echec", { p_ref: ref, p_motif: "direct " + s2 }).catch(() => {}); return J({ ok: true, statut: "echec" }); }
        return J({ ok: true, statut: "attente" });
      }
      const st = String(cs?.status || "").toUpperCase();
      if (st === "PAID") {
        // le montant payé est revérifié par ap_valider contre l'offre ; un 2e appel ne crédite jamais deux fois
        const v = await rpc("ap_valider", { p_ref: ref, p_montant: Number(cs.amount), p_operateur: "Page AlphaPay" }).catch(() => null) as { ok?: boolean; error?: string } | null;
        return J({ ok: true, statut: v?.ok ? "ok" : v?.error === "montant" ? "montant" : "attente" });
      }
      if (st === "EXPIRED" || st === "CANCELLED") { await rpc("ap_echec", { p_ref: ref, p_motif: "page " + st }).catch(() => {}); return J({ ok: true, statut: "echec" }); }
      return J({ ok: true, statut: "attente" });
    }
    const device = String(b?.device ?? "");
    const kind = b?.kind === "abo" ? "abo" : b?.kind === "pack" ? "pack" : "";
    const idx = Number.isInteger(b?.idx) ? Number(b.idx) : 0;
    const network = String(b?.network ?? "");
    const pc = paysDe(network);
    const phone = pc === "bf" || !pc ? numeroBF(b?.phone) : numeroPays(b?.phone, pc);
    const otp = String(b?.otp ?? "").replace(/\s/g, "");
    if (otp && !/^[A-Za-z0-9]{3,12}$/.test(otp)) return J({ ok: false, error: "otp_invalide" }, 400);
    if (!/^[A-Za-z0-9_-]{6,64}$/.test(device) || !kind || idx < 0 || idx > 9) return J({ ok: false, error: "demande_invalide" }, 400);
    if (!RESEAUX.includes(network) && !(/^[a-z0-9_]{3,40}$/.test(network) && PAYS[pc])) return J({ ok: false, error: "reseau_invalide" }, 400);
    if (!phone) return J({ ok: false, error: "numero_invalide" }, 400);

    let p: { id: number; montant: number; nom: string };
    try { p = (await rpc("ap_creer", { p_device: device, p_kind: kind, p_idx: idx, p_operateur: network === "orange_bf" ? "Orange Money" : network === "moov_bf" ? "Moov Money" : network })) as typeof p; }
    catch (e) { return J({ ok: false, error: String((e as Error).message).slice(0, 80) }, 400); }

    const r = await fetch(URL_API, {
      method: "POST",
      headers: { Authorization: `Bearer ${KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        amount: Number(p.montant).toFixed(2),
        currency: (PAYS[pc] || PAYS.bf)[1],
        country: (pc || "bf").toUpperCase(),
        description: "YiriDesign Premium - " + p.nom,
        customer: { email: "client@yiridesign.com", first_name: "Client", last_name: "YiriDesign", phone },
        network,
        fee_charge_mode: "DEDUCTED",   // frais à la charge de YiriDesign : le client paie le prix affiché
        ...(otp ? { otp } : {}),
      }),
    });
    const t = await r.text();
    let j: { id?: string; status?: string; checkout_url?: string } = {};
    try {
      const o = JSON.parse(t);
      // AlphaPay répond { success, data: { id, status, checkout_url… } }
      j = (o && typeof o === "object" && o.data && typeof o.data === "object") ? o.data : o;
    } catch { /* réponse non JSON */ }
    if (r.status === 422 && /otp/i.test(t)) {
      await rpc("ap_echec_id", { p_id: p.id, p_motif: ("refus 422 otp " + t).slice(0, 300) }).catch(() => {});
      return J({ ok: false, error: "otp_requis", code: 422 }, 422);
    }
    if (!r.ok || !j?.id) {
      await rpc("ap_echec_id", { p_id: p.id, p_motif: ("refus " + r.status + " " + t).slice(0, 300) }).catch(() => {});
      return J({ ok: false, error: "paiement_refuse", code: r.status }, 502);
    }
    const st = String(j.status || "").toUpperCase();
    if (st === "FAILED" || st === "CANCELLED" || st === "CANCELED") {
      await rpc("ap_echec_id", { p_id: p.id, p_motif: ("refus " + st + " " + t).slice(0, 300) }).catch(() => {});
      return J({ ok: false, error: "paiement_refuse", code: r.status }, 502);
    }
    await rpc("ap_lier", { p_id: p.id, p_ref: String(j.id) });
    // Si AlphaPay confirme déjà le succès, on crédite tout de suite (le webhook peut arriver avant la liaison)
    if (st === "SUCCESS" || st === "SUCCESSFUL" || st === "COMPLETED") {
      await rpc("ap_valider", { p_ref: String(j.id), p_montant: Number(p.montant), p_operateur: network }).catch(() => {});
    }
    return J({ ok: true, ref: String(j.id), checkout_url: j.checkout_url || "" });
  } catch (e) {
    return J({ ok: false, error: String((e as Error)?.message || e).slice(0, 80) }, 500);
  }
});
