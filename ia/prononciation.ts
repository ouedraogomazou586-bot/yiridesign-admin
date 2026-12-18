// Prépare le texte français pour les voix de synthèse : chiffres écrits en lettres, FCFA, noms de villes du Burkina, sigles.
// Les voix (Deepgram, Kokoro) lisent mal « 5000 FCFA » ou « Ouagadougou » ; on leur donne le texte comme on le prononce.

const U = ["zéro", "un", "deux", "trois", "quatre", "cinq", "six", "sept", "huit", "neuf", "dix", "onze", "douze", "treize", "quatorze", "quinze", "seize"];
const D: Record<number, string> = { 2: "vingt", 3: "trente", 4: "quarante", 5: "cinquante", 6: "soixante" };

function sous100(n: number, fin: boolean): string {
  if (n < 17) return U[n];
  if (n < 20) return "dix-" + U[n - 10];
  if (n < 70) {
    const d = Math.floor(n / 10), u = n % 10;
    if (u === 0) return D[d];
    return D[d] + (u === 1 ? " et un" : "-" + U[u]);
  }
  if (n < 80) { const u = n - 60; return "soixante" + (u === 11 ? " et onze" : "-" + sous100(u, false)); }
  if (n === 80) return fin ? "quatre-vingts" : "quatre-vingt";
  return "quatre-vingt-" + sous100(n - 80, false);
}

function sous1000(n: number, fin: boolean): string {
  if (n < 100) return sous100(n, fin);
  const h = Math.floor(n / 100), r = n % 100;
  const cent = h === 1 ? "cent" : U[h] + " cent" + (r === 0 && fin ? "s" : "");
  return r === 0 ? cent : cent + " " + sous100(r, fin);
}

export function nombreEnLettres(n: number): string {
  if (!Number.isFinite(n) || n < 0 || n >= 1e12) return String(n);
  if (n === 0) return "zéro";
  const parts: string[] = [];
  const mds = Math.floor(n / 1e9), mi = Math.floor((n % 1e9) / 1e6), mm = Math.floor((n % 1e6) / 1e3), r = n % 1e3;
  if (mds) parts.push(sous1000(mds, false) + (mds > 1 ? " milliards" : " milliard"));
  if (mi) parts.push(sous1000(mi, false) + (mi > 1 ? " millions" : " million"));
  if (mm) parts.push(mm === 1 ? "mille" : sous1000(mm, false) + " mille");
  if (r) parts.push(sous1000(r, true));
  return parts.join(" ");
}

export function prononcerFr(texte: string, cfa = "C F A"): string {
  let t = texte;
  // Monnaie et unités
  t = t.replace(/\b(?:F\s?CFA|FCFA|XOF|F\.?\s?CFA)\b/gi, "francs " + cfa);
  t = t.replace(/(\d)\s?%/g, "$1 pour cent");
  t = t.replace(/\bkm\b/gi, "kilomètres").replace(/\bkg\b/gi, "kilos");
  t = t.replace(/\bm²/g, "mètres carrés");
  // Noms de lieux et marques mal lus par une voix de France
  t = t.replace(/\bOuaga(dougou)?\b/gi, (_m, s) => "Waga" + (s ? "dougou" : ""));
  t = t.replace(/\bOuahigouya\b/gi, "Wahigouya").replace(/\bOuidi\b/gi, "Widi").replace(/\bOuri\b/gi, "Ouri");
  t = t.replace(/\bBobo[-\s]?Dioulasso\b/gi, "Bobo Dioulasso").replace(/\bKoudougou\b/gi, "Koudougou");
  t = t.replace(/\bWhats\s?App\b/gi, "Ouatsappe").replace(/\bFacebook\b/gi, "Faïssebouk").replace(/\bTikTok\b/gi, "Tik Tok");
  // Numéros de téléphone : une pause entre les paires de chiffres
  t = t.replace(/\b(\d{2}) (\d{2}) (\d{2}) (\d{2})\b/g, (_m, a, b, c, d) => [a, b, c, d].map((x) => nombreEnLettres(Number(x))).join(", "));
  // Nombres : 5 000, 5.000, 5000, 1 250 000 → en lettres (les décimales et numéros de téléphone sont laissés tels quels)
  t = t.replace(/(?<![\d,.])(\d{1,3}(?:[ .\u00a0\u202f]\d{3})+|\d+)(?![\d]|[.,]\d)/g, (m) => {
    const n = Number(m.replace(/[ .\u00a0\u202f]/g, ""));
    return Number.isFinite(n) && n < 1e12 ? nombreEnLettres(n) : m;
  });
  return t.replace(/\s+/g, " ").trim();
}
