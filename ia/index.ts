// ======== commun ========
// ===== COMMUN : utilisé par les deux blocs (aucune clé ici) =====
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const J = (o: unknown, st = 200) => new Response(JSON.stringify(o), { status: st, headers: { ...CORS, "Content-Type": "application/json" } });

const URL_ = Deno.env.get("SUPABASE_URL")!, SRK = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
async function rpc(fn: string, args: Record<string, unknown>) {
  const r = await fetch(`${URL_}/rest/v1/rpc/${fn}`, {
    method: "POST",
    headers: { apikey: SRK, Authorization: `Bearer ${SRK}`, "Content-Type": "application/json" },
    body: JSON.stringify(args),
  });
  const t = await r.text();
  if (!r.ok) { let m = t; try { m = JSON.parse(t).message || t; } catch (_) {} throw new Error(m); }
  return t ? JSON.parse(t) : null;
}
const b64ToBytes = (b: string) => Uint8Array.from(atob(b), (c) => c.charCodeAt(0));
function bytesToB64(u: Uint8Array) { let s = ""; for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode(...u.subarray(i, i + 8192)); return btoa(s); }
// ======== gemini ========
// ===== BLOC GEMINI : tout ce qui utilise la clé Gemini (Google AI Studio) =====
// Secrets utilisés : GEMINI_API_KEY, IA_TEXT_MODEL, IA_TTS_MODEL
// Services : text (accroche, améliorer, texte de voix off), voix (voix off)

function wavFromPcm(pcm: Uint8Array, rate = 24000) {
  const h = new ArrayBuffer(44), v = new DataView(h), w = (o: number, t: string) => { for (let i = 0; i < t.length; i++) v.setUint8(o + i, t.charCodeAt(i)); };
  w(0, "RIFF"); v.setUint32(4, 36 + pcm.length, true); w(8, "WAVE"); w(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, "data"); v.setUint32(40, pcm.length, true);
  const out = new Uint8Array(44 + pcm.length); out.set(new Uint8Array(h), 0); out.set(pcm, 44); return out;
}


// ===================== PROMPTS (secteur, ton, durée) =====================
// =====================================================================
// YiriDesign - Génération du texte de voix off (tous les modes vidéo)
// À COLLER dans ton Edge Function (swift-processor). Aucune clé ici.
// Utilisation : const {system, user, maxMots, minMots} = buildScriptPrompt(payload)
// puis envoyer system + user à Gemini (modèle texte), et appeler
// cleanScript(sortie, maxMots) avant de renvoyer { texte } à l'application.
// =====================================================================

const VITESSE = 2.4;      // mots par seconde (même valeur que l'application)
const MARGE_DEBUT = 1.0;  // la voix démarre ~1 s après le début
const MARGE_FIN = 1.0;    // silence final

const LANGUES: Record<string, string> = {
  fr: "français", en: "anglais", ar: "arabe", es: "espagnol",
  pt: "portugais", de: "allemand", zh: "chinois (mandarin)",
};

const TONS: Record<string, string> = {
  chaleureux: "chaleureux, souriant, proche du client, comme un commerçant qui accueille",
  dynamique: "dynamique, énergique, phrases courtes et rythmées, enthousiaste sans crier",
  elegant: "calme, élégant, raffiné, phrases fluides, vocabulaire soigné",
  serieux: "posé, sérieux, rassurant, factuel, inspire la confiance",
  vente: "percutant et urgent mais honnête, phrases très courtes, insiste sur le prix et la date limite, comme une annonce de vente flash",
  jeune: "jeune, décontracté et tendance, langage naturel et familier sans vulgarité, comme on parle à un ami",
  emouvant: "émouvant, sincère et tendre, raconte une petite histoire vraie, phrases simples qui touchent le cœur",
  fete: "festif, joyeux et chaleureux, ambiance de célébration, invite tout le monde à venir",
  pro: "professionnel, clair et crédible, ton d'expert qui rassure, phrases structurées et précises",
  doux: "doux, bienveillant et rassurant, vocabulaire simple, parle de bien-être et de confiance",
  luxe: "luxueux, sensuel, mystérieux, phrases courtes et évocatrices (peau, sillage, lumière, désir), vocabulaire raffiné, jamais vulgaire ni exagéré",
};

// Structure propre à chaque mode de vidéo
const MODES: Record<string, string> = {
  prod:
    "PUBLICITÉ PRODUIT. Structure : 1) une accroche qui attire l'attention (1 phrase) ; " +
    "2) un ou deux atouts concrets du produit ; 3) le prix s'il est fourni ; " +
    "4) un appel à l'action clair (acheter, commander, appeler).",
  ad:
    "AFFICHE PUBLICITAIRE ANIMÉE (commerce, services, événement). Structure : " +
    "1) le nom ou le titre de l'offre ; 2) ce que le client y trouve (services/offres) ; " +
    "3) le slogan s'il existe ; 4) comment contacter ou venir.",
  brand:
    "PRÉSENTATION DE MARQUE OU D'ENTREPRISE. Structure : 1) le nom de l'entreprise ; " +
    "2) ce qu'elle fait et sa promesse (slogan) ; 3) une phrase de confiance ; " +
    "4) comment la contacter.",
};

// Style de voix off selon le secteur (code envoyé par l'application)
const SECTEURS: Record<string, string> = {
  food:
    "SECTEUR RESTAURANT / NOURRITURE : donne faim. Évoque les saveurs, les odeurs, la fraîcheur, " +
    "le plaisir de partager un repas. Vocabulaire sensoriel (croustillant, savoureux, fait maison). " +
    "Invite à venir goûter, commander ou se faire livrer.",
  tech:
    "SECTEUR TÉLÉPHONES / TECHNOLOGIE : mets en avant les bénéfices concrets (batterie, photo, vitesse, " +
    "garantie seulement si fournie). Ton moderne et précis. N'invente aucune caractéristique technique. " +
    "Invite à découvrir ou acheter.",
  beauty:
    "SECTEUR BEAUTÉ / COIFFURE : parle de confiance en soi, d'éclat, de soin, de bien-être. " +
    "Vocabulaire doux et valorisant, sans promesse de résultat garanti ni allégation médicale.",
  mode:
    "SECTEUR MODE / VÊTEMENTS : parle de style, d'allure, d'élégance, de tenues pour les occasions. " +
    "Évoque la matière ou les modèles seulement s'ils sont fournis. Invite à venir essayer ou commander.",
  promo:
    "SECTEUR PROMO / SOLDES : crée l'urgence honnête. Mets le prix ou l'avantage en premier. " +
    "Ne mentionne une date limite ou un pourcentage que s'ils sont fournis. Appel à l'action immédiat.",
  event:
    "SECTEUR FÊTE / MARIAGE / ÉVÉNEMENT : ambiance de joie, de célébration, de moments inoubliables. " +
    "Donne les informations pratiques fournies (lieu, date) et invite à participer ou réserver.",
  immo:
    "SECTEUR IMMOBILIER / CONSTRUCTION / SERVICES : inspire la confiance, le sérieux et la durée. " +
    "Parle de projet, de solidité, de sérénité. Invite à demander un devis ou à prendre rendez-vous.",
  parfum:
    "SECTEUR PARFUM / COSMÉTIQUES DE LUXE : évoque l'émotion, le sillage, la sensualité, l'élégance, la signature de la fragrance. " +
    "Ne décris aucune composition (notes, ingrédients) qui n'est pas fournie. Rythme lent, phrases courtes et évocatrices. " +
    "Invite à découvrir en boutique ou à commander.",
  other:
    "SECTEUR GÉNÉRAL : adapte le vocabulaire au produit ou au service décrit, sans cliché.",
};

// Ton choisi automatiquement selon le produit quand l'utilisateur laisse « Automatique »
const TON_AUTO: Record<string, string> = {
  food: "chaleureux", tech: "dynamique", beauty: "elegant", parfum: "luxe",
  mode: "elegant", promo: "dynamique", event: "chaleureux", immo: "serieux", other: "chaleureux",
};
function resoudreTon(ton?: string, catCode?: string): string {
  if (ton && TONS[ton]) return ton;                 // choix explicite de l'utilisateur
  return TON_AUTO[catCode || ""] || "chaleureux";   // « auto » ou valeur inconnue
}

interface ScriptPayload {
  catCode?: string;     // food | tech | beauty | parfum | mode | promo | event | immo | other
  mode?: string;        // "prod" | "ad" | "brand"
  duree?: number;       // durée TOTALE de la vidéo en secondes
  ton?: string;         // auto | chaleureux | dynamique | elegant | serieux | luxe
  lang?: string;        // fr, en, ...
  nom?: string;         // produit ou entreprise
  cat?: string;         // catégorie
  prix?: string;
  accroche?: string;
  atouts?: string;      // lignes séparées par \n
  slogan?: string;
  services?: string;    // lignes séparées par \n
  cta?: string;
  tel?: string;
  lieu?: string;
}

const clip = (s: unknown, n: number) => String(s ?? "").replace(/[\u0000-\u001f]+/g, " ").trim().slice(0, n);

function budgetMots(dureeVideo: number) {
  const d = Math.min(120, Math.max(8, Number(dureeVideo) || 30));
  const dispo = Math.max(3, d - MARGE_DEBUT - MARGE_FIN - 0.8);
  const max = Math.max(6, Math.floor(dispo * VITESSE));
  const min = Math.max(5, Math.floor(max * 0.8));
  return { d, min, max };
}

function buildScriptPrompt(p: ScriptPayload) {
  const mode = MODES[p.mode || ""] ? (p.mode as string) : "prod";
  const lang = LANGUES[(p.lang || "fr").slice(0, 2)] || "français";
  const ton = TONS[resoudreTon(p.ton, p.catCode)];
  const { d, min, max } = budgetMots(p.duree ?? 30);
  const secteur = SECTEURS[p.catCode || ""] || SECTEURS.other;

  // On ne passe que des informations fournies par l'utilisateur
  const faits: string[] = [];
  const add = (k: string, v: unknown, n = 200) => { const t = clip(v, n); if (t) faits.push(`- ${k} : ${t}`); };
  add("Nom", p.nom, 80);
  add("Catégorie", p.cat, 60);
  add("Accroche proposée", p.accroche, 160);
  add("Atouts", clip(p.atouts, 300).replace(/\s*\n\s*/g, " ; "), 300);
  add("Services/offres", clip(p.services, 300).replace(/\s*\n\s*/g, " ; "), 300);
  add("Slogan", p.slogan, 120);
  add("Prix", p.prix, 40);
  add("Appel à l'action", p.cta, 80);
  add("Téléphone", p.tel, 30);
  add("Lieu", p.lieu, 100);

  const system =
    "Tu es rédacteur publicitaire professionnel pour de petits commerces africains. " +
    "Tu écris UNIQUEMENT le texte qu'une voix lira à haute voix dans une vidéo. " +
    "Règles absolues : " +
    "(1) Utilise seulement les informations fournies. N'invente jamais de prix, de promotion, " +
    "d'adresse, de téléphone, de chiffre, de garantie ni de témoignage. Si une information manque, ne la mentionne pas. " +
    "(2) Ne donne rien d'autre que le texte à lire : pas de titre, pas de guillemets, pas de didascalies, " +
    "pas d'émojis, pas de symboles, pas de listes, pas de commentaire. " +
    "(3) Écris pour l'oreille : phrases courtes, mots simples, écris les nombres et les prix en toutes lettres " +
    "quand c'est plus naturel à lire (ex. « quinze mille francs »), sépare un numéro de téléphone en groupes de deux chiffres. " +
    "(4) Aucune promesse trompeuse, aucun mot injurieux, aucune allégation médicale, aucune comparaison dénigrante.";

  const user =
    `Langue : ${lang}.\n` +
    `Ton : ${ton}.\n` +
    `Type de vidéo : ${MODES[mode]}\n` +
    `${secteur}\n` +
    `Le texte doit sonner différemment selon le secteur : n'écris jamais un texte qui pourrait convenir à n'importe quelle activité.\n` +
    `Durée totale de la vidéo : ${Math.round(d)} secondes.\n` +
    `LONGUEUR OBLIGATOIRE : entre ${min} et ${max} mots (la voix lit environ ${VITESSE} mots par seconde). ` +
    `Ne dépasse jamais ${max} mots. Mieux vaut un peu plus court que trop long.\n` +
    `Rythme : ${d <= 15 ? "très court, 2 phrases maximum, va droit au but" :
      d <= 30 ? "3 à 4 phrases courtes" : "4 à 6 phrases courtes, avec une petite montée en intensité avant l'appel à l'action"}.\n` +
    `Termine par l'appel à l'action ou le contact s'ils sont fournis.\n\n` +
    `Informations fournies par l'utilisateur :\n${faits.length ? faits.join("\n") : "- (aucune)"}\n\n` +
    `Écris maintenant le texte à lire.`;

  return { system, user, min, max, mode, duree: d };
}

// Nettoie la sortie du modèle et garantit qu'elle tient dans la durée.
function cleanScript(sortie: string, maxMots: number): string {
  let t = String(sortie || "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/[*_#>`~\[\]]/g, "")
    .replace(/^\s*(texte|voix off|script)\s*:\s*/i, "")
    .replace(/["«»“”]/g, "")
    .replace(/[\u{1F000}-\u{1FFFF}\u{2600}-\u{27BF}]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
  const mots = t.split(" ").filter(Boolean);
  if (mots.length > maxMots) {
    // coupe à la dernière fin de phrase qui rentre ; sinon coupe nette
    const coupe = mots.slice(0, maxMots).join(" ");
    const i = Math.max(coupe.lastIndexOf("."), coupe.lastIndexOf("!"), coupe.lastIndexOf("?"));
    t = i > coupe.length * 0.5 ? coupe.slice(0, i + 1) : coupe.replace(/[,;:\s]+$/, "") + ".";
  }
  return t.slice(0, 700);
}


// ---------------------------------------------------------------------
// Bouton "✨ Écrire avec l'IA" (accroche + atouts) : même adaptation au secteur.
// Payload reçu : { nom, cat, catCode, prix, lang }  (sans payload.script)
// Réponse attendue par l'application : { ok:true, accroche:"...", atouts:["...","..."] }
// Demande à Gemini une sortie JSON puis fais JSON.parse (try/catch).
// ---------------------------------------------------------------------
function buildTextPrompt(p: { nom?: string; cat?: string; catCode?: string; prix?: string; lang?: string }) {
  const lang = LANGUES[(p.lang || "fr").slice(0, 2)] || "français";
  const secteur = SECTEURS[p.catCode || ""] || SECTEURS.other;
  const system =
    "Tu es rédacteur publicitaire pour de petits commerces africains. N'invente aucun prix, chiffre, " +
    "garantie ni promotion. Réponds uniquement par un objet JSON valide, sans texte autour.";
  const user =
    `Langue : ${lang}.\n${secteur}\n` +
    `Produit ou sujet : ${clip(p.nom, 80)}. Catégorie : ${clip(p.cat, 60)}.${p.prix ? " Prix : " + clip(p.prix, 40) + "." : ""}\n` +
    `Écris : "accroche" = une phrase courte (12 mots maximum) dont le vocabulaire est propre à ce secteur ; ` +
    `"atouts" = 3 atouts très courts (5 mots maximum chacun), crédibles pour ce type de produit, sans chiffre inventé.\n` +
    `Format : {"accroche":"...","atouts":["...","...","..."]}`;
  return { system, user };
}


// ---------------------------------------------------------------------
// Bouton "✨ Améliorer avec l'IA" sur les affiches.
// Payload reçu (kind "text", payload.improve === 1) :
//   { improve:1, svc:"Faire-part de mariage", svcId:"mariage", lang,
//     textes:[{k:"titre", l:"Titre principal", v:"...", edit:1|0}, ...] }
// Réponse attendue : { ok:true, textes:{ titre:"...", sous:"...", details:"...", libre:"..." } }
// (l'application n'applique que sous, titre, details, libre ; le reste est ignoré)
// ---------------------------------------------------------------------
function buildImprovePrompt(p: { svc?: string; svcId?: string; lang?: string; textes?: { k: string; l: string; v: string; edit?: number }[] }) {
  const lang = LANGUES[(p.lang || "fr").slice(0, 2)] || "français";
  const ID: Record<string, string> = {
    mariage: "faire-part de mariage : ton chaleureux, élégant, respectueux des familles",
    bapteme: "invitation de baptême ou d'anniversaire : ton joyeux, familial",
    affiche: "affiche publicitaire : percutant, clair, orienté action",
  };
  const style = ID[p.svcId || ""] || `document de type « ${clip(p.svc, 60)} » : ton adapté à ce type de document`;
  const lignes = (p.textes || []).slice(0, 12).map(t =>
    `- ${clip(t.k, 20)} (${clip(t.l, 50)})${t.edit ? " [À AMÉLIORER]" : " [CONTEXTE, ne pas modifier]"} : ${clip(t.v, 500) || "(vide)"}`).join("\n");
  const system =
    "Tu es rédacteur et correcteur professionnel pour petits commerces et familles africaines. " +
    "Tu améliores des textes d'affiches : orthographe, clarté, style, vocabulaire adapté au type d'affiche. " +
    "Règles absolues : n'invente JAMAIS de date, d'heure, de lieu, de prix, de nom, de téléphone, de chiffre ni de promesse. " +
    "Garde tous les faits fournis, tels quels. Si un champ est vide, laisse-le vide ou ne le renvoie pas. " +
    "Ne modifie jamais les champs [CONTEXTE]. Garde chaque texte court (titre : 8 mots max ; introduction : 15 mots max). " +
    "Réponds uniquement par un objet JSON valide, sans texte autour, sans markdown.";
  const user =
    `Langue : ${lang}.\nType : ${style}.\nChamps :\n${lignes}\n\n` +
    `Renvoie {"titre":"...","sous":"...","details":"...","libre":"..."} avec seulement les champs [À AMÉLIORER] ` +
    `que tu changes réellement. Pour "details", garde une information par ligne.`;
  return { system, user };
}

// Après la réponse de Gemini : garde seulement les champs autorisés.
function cleanImprove(brut: string): Record<string, string> {
  let o: any = {};
  try { o = JSON.parse(String(brut).replace(/^```(?:json)?|```$/gim, "").trim()); } catch { return {}; }
  const out: Record<string, string> = {};
  for (const k of ["titre", "sous", "details", "libre"]) {
    if (typeof o?.[k] === "string" && o[k].trim()) out[k] = o[k].replace(/[*_#`]/g, "").trim().slice(0, k === "details" ? 600 : 160);
  }
  return out;
}


// ---------------------------------------------------------------------
// Bouton "✨ Fond avec l'IA" (affiches) : IA d'images. À ACTIVER seulement après vérification
// du prix par image et du droit d'usage commercial du fournisseur.
// Payload (kind "fond") : { svcId, titre, sous, couleurs:[bg,ac,ac2], ratio, lang }
// Réponse attendue : { ok:true, image:"<base64>", mime:"image/png" }
// Ajoute aussi un prix "fond" dans ta config get_ia (prix.fond), sinon le bouton répond "pas disponible".
// ---------------------------------------------------------------------
const FOND_STYLE: Record<string, string> = {
  mariage: "elegant wedding background, soft golden light, subtle white flowers and lace near the edges, romantic, refined",
  bapteme: "joyful celebration background, soft balloons and confetti near the edges, warm and friendly",
  deces: "very sober and calm background, soft grey and white light, subtle thin lines, respectful",
  affiche: "modern commercial promotion background, dynamic abstract shapes and soft light",
  flyer: "clean modern flyer background, soft abstract shapes",
  statut: "bright modern social media background, soft gradients and abstract shapes",
};
function buildFondPrompt(p: { svcId?: string; titre?: string; couleurs?: string[]; ratio?: number }) {
  const style = FOND_STYLE[p.svcId || ""] || FOND_STYLE.affiche;
  const col = (p.couleurs || []).filter(c => /^#[0-9a-f]{6}$/i.test(c)).join(", ");
  return (
    `Poster background only. ${style}. ` + (col ? `Main colors: ${col}. ` : "") +
    `Vertical format, aspect ratio about ${p.ratio ? p.ratio.toFixed(2) : "0.80"}. ` +
    `Keep the center large, calm and low-contrast so text can be placed on top. ` +
    `ABSOLUTELY NO text, NO letters, NO numbers, NO logos, NO watermark, NO people, NO faces.`
  );
}


// ===================== TEXTE (Gemini) =====================
async function geminiTexte(system: string, user: string, maxTokens: number): Promise<string> {
  const key = Deno.env.get("GEMINI_API_KEY"); if (!key) throw new Error("fournisseur_non_configure");
  const model = Deno.env.get("IA_TEXT_MODEL") || "gemini-2.5-flash";
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: "POST", headers: { "x-goog-api-key": key, "Content-Type": "application/json" },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: "user", parts: [{ text: user }] }],
      generationConfig: { maxOutputTokens: maxTokens, temperature: 0.8, thinkingConfig: { thinkingBudget: 0 } },
    }),
  });
  if (!r.ok) throw new Error("fournisseur_texte_" + r.status);
  const j = await r.json();
  const t = (j?.candidates?.[0]?.content?.parts || []).map((x: any) => x?.text || "").join("").trim();
  if (!t) throw new Error("reponse_vide");
  return t;
}
function jsonDe(t: string): any {
  const m = t.match(/\{[\s\S]*\}/); if (!m) throw new Error("reponse_illisible");
  try { return JSON.parse(m[0]); } catch (_) { throw new Error("reponse_illisible"); }
}
async function text(p: any) {
  if (p.script) {                       // texte de la voix off
    const { system, user, max } = buildScriptPrompt(p);
    const t = cleanScript(await geminiTexte(system, user, 600), max);
    if (t.length < 5) throw new Error("reponse_vide");
    return { texte: t };
  }
  if (p.improve) {                      // « Améliorer avec l'IA » des affiches
    const { system, user } = buildImprovePrompt(p);
    return { textes: cleanImprove(await geminiTexte(system, user, 700)) };
  }
  const { system, user } = buildTextPrompt(p);   // accroche + atouts selon le secteur
  const o = jsonDe(await geminiTexte(system, user, 300));
  return { accroche: String(o.accroche || "").slice(0, 100), atouts: (Array.isArray(o.atouts) ? o.atouts : []).slice(0, 5).map((x: unknown) => String(x).slice(0, 60)) };
}

// ===================== VOIX (Gemini TTS) =====================
const MODELE_TTS = "gemini-3.8-flash-tts"; // nom de la doc ; vérifie-le dans AI Studio avant de déployer

// Voix préenregistrées (noms de la doc Google). Pour utiliser une voix créée dans AI Studio
// (« Voice design »), mets son identifiant dans les secrets VOIX_FEMME / VOIX_HOMME : aucun changement dans l'application.
const VOIX_DEFAUT: Record<string, string> = {
  femme: "Despina",   // « Smooth » : douce et fluide
  homme: "Algieba",   // « Smooth » : voix d'homme posée
};
// Voix de la bibliothèque AI Studio (noms vus dans l'interface). Choix « auto » = voix selon le produit.
const VOIX_OK = new Set(["Tavi","Bodi","Brio","Lumi","Nika","Jori","Rami","Sola","Koda","Kira","Ludo","Mako"]);
const VOIX_PAR_SECTEUR: Record<string, string> = { // suppositions d'après les descriptions : à valider à l'oreille
  parfum: "Tavi", beauty: "Nika", food: "Jori", tech: "Kira", immo: "Ludo",
  promo: "Mako", event: "Nika", mode: "Brio", other: "Koda",
};
const VOIX_PAR_TON: Record<string, Record<string, string>> = {
  luxe:       { femme: "Sulafat",  homme: "Algieba" },      // chaude / douce
  elegant:    { femme: "Despina",  homme: "Algieba" },
  chaleureux: { femme: "Achird",   homme: "Achird" },       // amicale
  dynamique:  { femme: "Puck",     homme: "Sadachbia" },    // enjouée
  serieux:    { femme: "Schedar",  homme: "Charon" },       // posée / informative
};

// Intention de jeu (rédigée en anglais : la doc recommande l'anglais pour les consignes)
const STYLES: Record<string, string> = {
  luxe:
    "A luxury perfume commercial. Intimate, sensual and mysterious, a soft low voice close to the microphone, " +
    "slow unhurried pace, gentle breathiness, elegant, never exaggerated, with calm pauses between phrases.",
  elegant:
    "Calm, elegant and refined, smooth flowing delivery, slightly slow, warm and confident.",
  chaleureux:
    "Warm and smiling, friendly like a welcoming shopkeeper, natural conversational pace.",
  dynamique:
    "Energetic and enthusiastic, upbeat and lively rhythm, a smile in the voice, without shouting.",
  serieux:
    "Steady, reassuring and confident, clear and measured, trustworthy.",
  vente:
    "Punchy, urgent but honest, brisk pace, strong emphasis on the price and the deadline, like a flash-sale announcer.",
  jeune:
    "Young, casual and trendy, relaxed and cool, natural spoken rhythm like talking to a friend, a bit of attitude.",
  emouvant:
    "Moving, sincere and tender, slow and heartfelt, with soft pauses, a story told from the heart.",
  fete:
    "Festive, joyful and exuberant, big smile, celebratory energy, inviting everyone to join the party.",
  pro:
    "Professional, clear and trustworthy, calm authority, steady measured pace, like a respected expert.",
  doux:
    "Soft, gentle and reassuring, calm and caring, slow comforting pace, quiet and kind.",
};

// Nuance ajoutée à la consigne de jeu selon le produit
const NUANCE: Record<string, string> = {
  food: "Appetizing and sensory, savoring the flavors, makes the listener hungry.",
  tech: "Modern, crisp and confident, very clear articulation, precise and enthusiastic about the benefits.",
  beauty: "Caring and radiant, gentle encouragement, self-confidence and well-being.",
  parfum: "",
  mode: "Chic, confident and stylish, with a touch of attitude.",
  promo: "Punchy and urgent but honest, brisk pace, strong emphasis on the price or the benefit.",
  event: "Joyful and festive, warm celebration, inviting everyone to take part.",
  immo: "Reassuring, trustworthy and professional, steady pace, calm authority, conveys solidity and serenity.",
  other: "",
};

// Les tons « luxe » et « élégant » respirent : une courte pause après chaque phrase.
const AVEC_PAUSES = new Set(["luxe", "elegant", "emouvant", "doux"]);

function preparerTexte(texte: string, ton: string): string {
  // Le texte est lu mot à mot : on retire toute consigne entre crochets ou chevrons.
  let t = String(texte || "").replace(/\[[^\]]*\]|<[^>]*>|\{[^}]*\}/g, " ").replace(/[<>\[\]{}*_#]/g, " ").replace(/\s+/g, " ").trim().slice(0, 900);
  if (AVEC_PAUSES.has(ton)) t = t.replace(/([.!?…])\s+/g, "$1 <short pause> ");
  return t;
}


async function voixInteractions(texte: string, voix: string, consigne: string): Promise<string> {
  const r = await fetch("https://generativelanguage.googleapis.com/v1beta/interactions", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": Deno.env.get("GEMINI_API_KEY")! },
    body: JSON.stringify({
      model: Deno.env.get("IA_TTS_MODEL") || MODELE_TTS,
      input: [{ type: "user_input", content: [{ type: "text", text: texte, annotations: [{ type: "speech_metadata", style: consigne }] }] }],
      response_format: { type: "audio" },
      generation_config: { speech_config: [{ voice: voix }] },
    }),
  });
  if (!r.ok) throw new Error("voix_" + r.status);
  const j = await r.json();
  let data = "";
  for (const st of (j?.steps || [])) {
    if (st?.type !== "model_output") continue;
    for (const c of (st.content || [])) if (c?.type === "audio" && c.data) data = c.data;
  }
  if (!data) throw new Error("voix_vide");
  return data;
}
// Secours : ancienne voix préenregistrée (Kore / Charon), sans style
async function voixSecours(texte: string, homme: boolean): Promise<string> {
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-preview-tts:generateContent`, {
    method: "POST", headers: { "x-goog-api-key": Deno.env.get("GEMINI_API_KEY")!, "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ parts: [{ text: texte }] }],
      generationConfig: { responseModalities: ["AUDIO"], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: homme ? "Charon" : "Kore" } } } },
    }),
  });
  if (!r.ok) throw new Error("fournisseur_voix_" + r.status);
  const j = await r.json(); const d = j?.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data; if (!d) throw new Error("fournisseur_voix_vide");
  return bytesToB64(wavFromPcm(b64ToBytes(d), 24000));
}
async function voix(p: any) {
  if (!Deno.env.get("GEMINI_API_KEY")) throw new Error("fournisseur_non_configure");
  const ton = resoudreTon(p.ton, p.catCode);
  const consigne = (STYLES[ton] + " " + (NUANCE[p.catCode || ""] || "")).trim();
  const texte = preparerTexte(p.texte || "", ton);
  if (texte.length < 3) throw new Error("texte_vide");
  const choix = VOIX_OK.has(String(p.voix)) ? String(p.voix) : "";
  const homme = String(p.voix) === "homme";
  const nom = choix || ((p.voix === "femme" || homme) ? (homme ? "Charon" : "Kore") : (VOIX_PAR_SECTEUR[p.catCode || ""] || "Koda"));
  try {
    return { audio: await voixInteractions(texte, nom, consigne), mime: "audio/wav" };
  } catch (e) {
    console.log("voix nouvelle API en échec, secours :", String((e as Error).message));
    return { audio: await voixSecours(texte.replace(/<short pause>/g, " "), homme), mime: "audio/wav" };
  }
}

// ======== serveur ========
// ===== BLOC SERVEUR : tout ce qui tourne sur TON serveur (Clouvider / RackNerd) =====
// Secrets utilisés : DETOURAGE_URL, RELAY_KEY  (+ PHOTOROOM_API_KEY seulement en secours)
// Service : bg (détourage de photo). Aucun nom de fournisseur n'est visible pour l'utilisateur.

async function bg(p: any) {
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
      if (r.ok) return { image: bytesToB64(new Uint8Array(await r.arrayBuffer())), mime: "image/png" };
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
  return { image: bytesToB64(new Uint8Array(await r.arrayBuffer())), mime: "image/png" };
}
// ======== index ========
// ===== ROUTEUR : garde le nom swift-processor. Il choisit le bloc, retire les crédits, rembourse en cas d'erreur =====

async function clipSvc(_p: any) { throw new Error("service_non_disponible"); }

// UN SEUL ENDROIT pour dire quel bloc fait quoi :
const SERVICES: Record<string, (p: any) => Promise<unknown>> = {
  text: text,     // Gemini
  voix: voix,     // Gemini
  bg: bg,        // ton serveur (PhotoRoom en secours)
  clip: clipSvc,
};

const handler = async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return J({ ok: false, error: "methode" }, 405);
  let b: any; try { b = await req.json(); } catch (_) { return J({ ok: false, error: "json" }, 400); }
  const kind = String(b.kind || ""), device = String(b.device || "");
  if (!SERVICES[kind]) return J({ ok: false, error: "service_inconnu" }, 400);
  let sp: any;
  try { sp = await rpc("ia_spend", { p_device: device, p_kind: kind }); }
  catch (e) { return J({ ok: false, error: String((e as Error).message || e).slice(0, 60) }, 402); }
  try {
    const out = await SERVICES[kind](b.payload || {});
    return J({ ok: true, solde: sp.solde, cout: sp.cout, ...(out as object) });
  } catch (e) {
    try { await rpc("ia_refund", { p_log: sp.log }); } catch (_) {}
    return J({ ok: false, error: String((e as Error).message || e).slice(0, 60), rembourse: true }, 502);
  }
};

Deno.serve(handler);
