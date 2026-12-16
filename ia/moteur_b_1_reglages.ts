// MOTEUR B 1/4 : réglages (tons, secteurs, langues) et petit utilitaire audio

export function wavFromPcm(pcm: Uint8Array, rate = 24000) {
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
// puis envoyer system + user à moteur B (modèle texte), et appeler
// cleanScript(sortie, maxMots) avant de renvoyer { texte } à l'application.
// =====================================================================

export const VITESSE = 2.4;      // mots par seconde (même valeur que l'application)
export const MARGE_DEBUT = 1.0;  // la voix démarre ~1 s après le début
export const MARGE_FIN = 1.0;    // silence final

export const LANGUES: Record<string, string> = {
  fr: "français", en: "anglais", ar: "arabe", es: "espagnol",
  pt: "portugais", de: "allemand", zh: "chinois (mandarin)",
};

export const TONS: Record<string, string> = {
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
export const MODES: Record<string, string> = {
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
export const SECTEURS: Record<string, string> = {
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
export const TON_AUTO: Record<string, string> = {
  food: "chaleureux", tech: "dynamique", beauty: "elegant", parfum: "luxe",
  mode: "elegant", promo: "dynamique", event: "chaleureux", immo: "serieux", other: "chaleureux",
};
export function resoudreTon(ton?: string, catCode?: string): string {
  if (ton && TONS[ton]) return ton;                 // choix explicite de l'utilisateur
  return TON_AUTO[catCode || ""] || "chaleureux";   // « auto » ou valeur inconnue
}

export interface ScriptPayload {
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

