// Outils purs (navigateur et Node) pour l'analyse visuelle « type Google Lens » des Pins.
// Le calcul lourd (segmentation + embeddings) est fait hors ligne par scripts/pinterest-visual-match.mjs ;
// ce module ne contient que les règles déterministes testables : zones → emplacements, couleurs, vecteurs, classement.

export const VISUAL_MATCH_VERSION = 1;

// Étiquettes du modèle de segmentation vestimentaire (segformer_b2_clothes) regroupées par pièce.
export const SEGMENT_GROUPS = [
  { key: "upper", labels: ["Upper-clothes"], slots: ["top", "outerwear"], minArea: .012 },
  { key: "dress", labels: ["Dress"], slots: ["top", "outerwear"], minArea: .02 },
  { key: "lower", labels: ["Pants", "Skirt"], slots: ["bottom"], minArea: .012 },
  { key: "shoes", labels: ["Left-shoe", "Right-shoe"], slots: ["shoes"], minArea: .0025 },
  { key: "hat", labels: ["Hat"], slots: ["accessory"], minArea: .002 },
  { key: "bag", labels: ["Bag"], slots: ["accessory"], minArea: .004 },
  { key: "belt", labels: ["Belt"], slots: ["accessory"], minArea: .0015 },
  { key: "scarf", labels: ["Scarf"], slots: ["accessory"], minArea: .003 },
  { key: "sunglasses", labels: ["Sunglasses"], slots: ["accessory"], minArea: .0008 }
];
export const PERSON_LABELS = ["Hair", "Face", "Left-arm", "Right-arm", "Left-leg", "Right-leg"];

// Types de pièces proposés au classement zéro-shot (prompt anglais → vocabulaire français de l'application).
export const TYPE_LABELS = {
  upper: [
    ["t-shirt", "top", "a t-shirt"], ["débardeur", "top", "a tank top"], ["chemise", "top", "a button-up shirt"],
    ["polo", "top", "a polo shirt"], ["pull", "top", "a knitted sweater"], ["pull", "top", "a quarter-zip knit sweater"],
    ["pull", "top", "a turtleneck sweater"], ["cardigan", "top", "a cardigan"], ["sweat", "top", "a sweatshirt"],
    ["hoodie", "top", "a hoodie"], ["veste", "outerwear", "a jacket"], ["blazer", "outerwear", "a tailored blazer"],
    ["blouson", "outerwear", "a bomber jacket"], ["veste", "outerwear", "a leather jacket"], ["veste", "outerwear", "a suede jacket"],
    ["veste", "outerwear", "a denim jacket"], ["surchemise", "outerwear", "an overshirt"], ["manteau", "outerwear", "a wool coat"],
    ["trench", "outerwear", "a trench coat"], ["doudoune", "outerwear", "a puffer jacket"], ["parka", "outerwear", "a parka"],
    ["costume", "outerwear", "a suit jacket"]
  ],
  dress: [["manteau", "outerwear", "a long coat"], ["chemise", "top", "a long shirt"]],
  lower: [
    ["jean", "bottom", "jeans"], ["jean", "bottom", "baggy wide-leg jeans"], ["pantalon", "bottom", "tailored trousers"],
    ["pantalon", "bottom", "pleated wide trousers"], ["chino", "bottom", "chino pants"], ["cargo", "bottom", "cargo pants"],
    ["pantalon", "bottom", "sweatpants"], ["short", "bottom", "shorts"]
  ],
  shoes: [
    ["baskets", "shoes", "sneakers"], ["baskets", "shoes", "running shoes"], ["mocassins", "shoes", "loafers"],
    ["derbies", "shoes", "derby shoes"], ["bottes", "shoes", "boots"], ["bottes", "shoes", "chelsea boots"], ["sandales", "shoes", "sandals"]
  ],
  hat: [["casquette", "accessory", "a baseball cap"], ["bonnet", "accessory", "a beanie"], ["chapeau", "accessory", "a hat"]],
  bag: [["sac", "accessory", "a bag"]],
  belt: [["ceinture", "accessory", "a belt"]],
  scarf: [["écharpe", "accessory", "a scarf"]],
  sunglasses: [["lunettes", "accessory", "sunglasses"]]
};

// Palette de référence (sRGB) alignée sur le vocabulaire couleur de l'application.
export const COLOR_PALETTE = [
  ["noir", [22, 22, 24]], ["anthracite", [58, 60, 64]], ["gris", [128, 128, 130]], ["gris", [175, 175, 175]],
  ["blanc", [246, 246, 244]], ["écru", [236, 230, 214]], ["crème", [232, 222, 196]], ["beige", [208, 190, 158]],
  ["camel", [190, 145, 95]], ["marron", [120, 80, 50]], ["chocolat", [78, 50, 34]], ["kaki", [140, 132, 90]],
  ["olive", [96, 98, 52]], ["vert", [60, 130, 70]], ["vert forêt", [36, 70, 46]], ["bleu ciel", [150, 190, 225]],
  ["bleu", [60, 100, 170]], ["bleu", [95, 120, 150]], ["marine", [30, 40, 70]], ["bordeaux", [110, 30, 45]],
  ["rouge", [190, 35, 40]], ["rose", [225, 160, 170]], ["jaune", [230, 200, 60]], ["orange", [225, 120, 40]],
  ["violet", [110, 70, 140]], ["prune", [90, 45, 70]]
];

function srgbToLinear(value) {
  const channel = value / 255;
  return channel <= .04045 ? channel / 12.92 : Math.pow((channel + .055) / 1.055, 2.4);
}
export function rgbToLab(rgb) {
  const [r, g, b] = rgb.map(srgbToLinear);
  const x = (r * .4124 + g * .3576 + b * .1805) / .95047;
  const y = (r * .2126 + g * .7152 + b * .0722);
  const z = (r * .0193 + g * .1192 + b * .9505) / 1.08883;
  const f = t => t > .008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116;
  const fx = f(x), fy = f(y), fz = f(z);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}
const PALETTE_LAB = COLOR_PALETTE.map(([name, rgb]) => [name, rgbToLab(rgb)]);
const ACHROMATIC = new Set(["noir", "anthracite", "gris", "blanc"]);
export function nameColor(rgb) {
  const lab = rgbToLab(rgb);
  // Une teinte sombre mais nettement colorée (marine, chocolat, vert forêt) ne doit pas être lue « anthracite ».
  const chroma = Math.hypot(lab[1], lab[2]);
  const chromatic = chroma >= (lab[0] < 35 ? 6 : 9);
  let best = "", distance = Infinity;
  PALETTE_LAB.forEach(([name, ref]) => {
    if (chromatic && ACHROMATIC.has(name)) return;
    const value = Math.hypot(lab[0] - ref[0], lab[1] - ref[1], lab[2] - ref[2]);
    if (value < distance) { distance = value; best = name; }
  });
  return best;
}
export function rgbToHex(rgb) {
  return "#" + rgb.map(value => Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, "0")).join("");
}

// Couleur dominante d'une liste de pixels RGB.
// Couleur principale : moyenne des pixels de luminance médiane (les ombres et reflets sont écartés,
// sinon un pull vert forêt ou une veste en daim chocolat sortent « noir »).
// Couleur secondaire : k-moyennes, seulement si un second groupe couvre au moins 25 % de la pièce.
export function dominantColor(pixels, k = 3) {
  const list = Array.isArray(pixels) ? pixels.filter(pixel => Array.isArray(pixel) && pixel.length >= 3) : [];
  if (!list.length) return null;
  const luminance = pixel => .2126 * pixel[0] + .7152 * pixel[1] + .0722 * pixel[2];
  const sorted = list.slice().sort((a, b) => luminance(a) - luminance(b));
  const trimmed = sorted.slice(Math.floor(sorted.length * .3), Math.max(Math.floor(sorted.length * .3) + 1, Math.ceil(sorted.length * .92)));
  const main = [0, 1, 2].map(channel => Math.round(trimmed.reduce((sum, pixel) => sum + pixel[channel], 0) / trimmed.length));
  let centers = Array.from({ length: Math.min(k, sorted.length) }, (_, index) =>
    sorted[Math.floor((index + .5) * sorted.length / Math.min(k, sorted.length))].slice(0, 3));
  const assignment = new Array(list.length).fill(0);
  for (let iteration = 0; iteration < 8; iteration += 1) {
    const sums = centers.map(() => [0, 0, 0, 0]);
    list.forEach((pixel, index) => {
      let best = 0, bestDistance = Infinity;
      centers.forEach((center, centerIndex) => {
        const value = (pixel[0] - center[0]) ** 2 + (pixel[1] - center[1]) ** 2 + (pixel[2] - center[2]) ** 2;
        if (value < bestDistance) { bestDistance = value; best = centerIndex; }
      });
      assignment[index] = best;
      sums[best][0] += pixel[0]; sums[best][1] += pixel[1]; sums[best][2] += pixel[2]; sums[best][3] += 1;
    });
    centers = centers.map((center, index) => sums[index][3] ? [sums[index][0] / sums[index][3], sums[index][1] / sums[index][3], sums[index][2] / sums[index][3]] : center);
  }
  const counts = centers.map((_, index) => assignment.filter(value => value === index).length);
  const order = counts.map((count, index) => [count, index]).sort((a, b) => b[0] - a[0]);
  const mainName = nameColor(main);
  const secondary = order.map(entry => [entry[0] / list.length, centers[entry[1]].map(Math.round)])
    .find(entry => entry[0] >= .25 && nameColor(entry[1]) !== mainName && colorDistance(entry[1], main) > 25);
  return { rgb: main, share: trimmed.length / list.length, secondary: secondary ? secondary[1] : null };
}
export function colorDistance(a, b) {
  const la = rgbToLab(a), lb = rgbToLab(b);
  return Math.hypot(la[0] - lb[0], la[1] - lb[1], la[2] - lb[2]);
}
export function hexToRgb(hex) {
  const match = /^#?([0-9a-f]{6})$/i.exec(String(hex || ""));
  if (!match) return null;
  const value = parseInt(match[1], 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}
// 1 = même teinte, 0 = teintes opposées (ΔE76 ≥ 60).
export function colorSimilarity(hexA, hexB) {
  const a = hexToRgb(hexA), b = hexToRgb(hexB);
  if (!a || !b) return null;
  return Math.max(0, 1 - colorDistance(a, b) / 60);
}

// Genre d'accessoire lu dans un nom de produit (aligné sur les zones de segmentation).
export function accessoryKind(value) {
  const text = String(value == null ? "" : value).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  if (/\b(lunettes?|sunglasses|glasses)\b/.test(text)) return "sunglasses";
  if (/\b(casquettes?|caps?|bonnets?|beanies?|chapeaux?|hats?|bob|bucket)\b/.test(text)) return "hat";
  if (/\b(ceintures?|belts?)\b/.test(text)) return "belt";
  if (/\b(echarpes?|scarf|scarves|foulards?|cravates?|ties?)\b/.test(text)) return "scarf";
  if (/\b(sacs?|bags?|totes?|cabas|besaces?|backpacks?|sacoches?)\b/.test(text)) return "bag";
  return "";
}

// Vecteurs : normalisation, cosinus, compression int8 (base64) pour le cache des embeddings.
export function normalizeVector(vector) {
  const values = Array.from(vector || [], Number);
  const norm = Math.sqrt(values.reduce((sum, value) => sum + value * value, 0)) || 1;
  return values.map(value => value / norm);
}
export function cosine(a, b) {
  if (!a || !b || a.length !== b.length) return 0;
  let dot = 0, na = 0, nb = 0;
  for (let index = 0; index < a.length; index += 1) { dot += a[index] * b[index]; na += a[index] * a[index]; nb += b[index] * b[index]; }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}
function bytesToBase64(bytes) {
  if (typeof Buffer !== "undefined") return Buffer.from(bytes).toString("base64");
  let binary = ""; bytes.forEach(value => { binary += String.fromCharCode(value); }); return btoa(binary);
}
function base64ToBytes(text) {
  if (typeof Buffer !== "undefined") return new Uint8Array(Buffer.from(text, "base64"));
  const binary = atob(text); return Uint8Array.from(binary, character => character.charCodeAt(0));
}
export function quantizeVector(vector) {
  const values = normalizeVector(vector);
  const scale = Math.max(1e-6, ...values.map(Math.abs)) / 127;
  const bytes = new Uint8Array(values.length);
  values.forEach((value, index) => { bytes[index] = (Math.round(value / scale) + 256) % 256; });
  return { scale: Number(scale.toPrecision(6)), data: bytesToBase64(bytes) };
}
export function dequantizeVector(entry) {
  if (!entry || typeof entry.data !== "string") return null;
  const bytes = base64ToBytes(entry.data);
  return Array.from(bytes, value => (value > 127 ? value - 256 : value) * Number(entry.scale || 1));
}

// Classe les produits d'un ou plusieurs emplacements par similarité visuelle avec une zone du Pin.
// `products` : [{ id, slot, vector, hex?, type?, kind? }] ; `region` : { vector, slots, hex?, type?, key? }.
// Score = similarité de forme/texture (cosinus FashionSigLIP) + bonus couleur réelle + bonus type identique.
// Renvoie [[id, score]] triés, score arrondi au millième.
export function rankVisualMatches(region, products, options = {}) {
  const limit = options.limit || 12;
  const allowed = new Set(region && region.slots || []);
  const accessoryRegion = region && region.key && ["hat", "bag", "belt", "scarf", "sunglasses"].includes(region.key);
  const scored = (products || []).filter(product => product && product.vector && (!allowed.size || allowed.has(product.slot)))
    // Un accessoire n'est comparé qu'à un accessoire du même genre (lunettes ↔ lunettes, sac ↔ sac).
    .filter(product => !accessoryRegion || product.kind === region.key)
    .map(product => {
      let score = cosine(region.vector, product.vector);
      const color = region.hex && product.hex ? colorSimilarity(region.hex, product.hex) : null;
      if (color !== null) score += (color - .5) * (options.colorWeight == null ? .24 : options.colorWeight);
      if (region.type && product.type && region.type === product.type) score += options.typeWeight == null ? .1 : options.typeWeight;
      return [product.id, Math.round(score * 1000) / 1000];
    }).sort((a, b) => b[1] - a[1]);
  const floor = options.minScore == null ? 0 : options.minScore;
  return scored.filter(entry => entry[1] >= floor).slice(0, limit);
}

// Score visuel d'un produit pour un Pin, à partir des correspondances précalculées (−0,3 à 1).
// Pour chaque zone compatible : position du score entre le seuil de la zone (floor) et le meilleur résultat.
// Un produit indexé mais absent des correspondances d'une zone visible de son emplacement reçoit un léger malus :
// la photo a été comparée et ne ressemble pas à la pièce du Pin.
export function visualMatchStrength(product, pinVisual, slot) {
  if (!product || !pinVisual || !Array.isArray(pinVisual.regions)) return 0;
  const regions = pinVisual.regions.filter(region => !slot || !Array.isArray(region.slots) || region.slots.includes(slot));
  if (!regions.length) return 0;
  let best = null;
  regions.forEach(region => {
    const matches = Array.isArray(region.matches) ? region.matches : [];
    const index = matches.findIndex(entry => entry[0] === product.id);
    if (index < 0) return;
    const floor = Number(region.floor) || 0;
    const top = Math.max(Number(matches[0][1]) || 0, floor + .1);
    const relative = Math.max(0, Math.min(1, (Number(matches[index][1]) - floor) / (top - floor)));
    const value = (.25 + .75 * relative) * (region.weight == null ? 1 : Number(region.weight));
    if (best === null || value > best) best = value;
  });
  if (best !== null) return Math.max(0, Math.min(1, best));
  const indexed = pinVisual.indexedIds;
  return indexed && typeof indexed.has === "function" && indexed.has(product.id) ? -.3 : 0;
}

// Emplacements réellement visibles d'après la segmentation (plus fiable que l'inventaire du modèle de langage).
export function visualRegionSlots(pinVisual) {
  if (!pinVisual || !Array.isArray(pinVisual.regions)) return [];
  const slots = new Set();
  pinVisual.regions.forEach(region => { if (region.slot) slots.add(region.slot); });
  return Array.from(slots);
}
