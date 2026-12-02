// Analyse visuelle gratuite des Pins, façon « recherche par image » (Google Lens) :
//  1. segmentation vestimentaire du Pin (Xenova/segformer_b2_clothes) → une zone par pièce visible ;
//  2. chaque zone est recadrée sur fond blanc puis encodée avec Marqo-FashionSigLIP, un modèle
//     d'embeddings entraîné sur des fiches produits de mode ;
//  3. les photos du catalogue sont encodées de la même façon (recadrées sur la pièce quand elles sont portées) ;
//  4. pour chaque zone, les fiches les plus proches visuellement sont publiées dans data/pinterest-visual.json.
// Tout tourne en local (GitHub Actions, CPU) avec des modèles open source : aucune clé API, aucun coût.
//
// Usage : node scripts/pinterest-visual-match.mjs [--limit-pins N] [--limit-products N]
// Dépendance installée à la volée par le workflow : npm install --no-save @huggingface/transformers@3.8.1

import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { productSlot } from "../modules/outfits.js";
import { isMenFit } from "../modules/audience.js";
import {
  VISUAL_MATCH_VERSION, SEGMENT_GROUPS, PERSON_LABELS, TYPE_LABELS,
  dominantColor, nameColor, rgbToHex, normalizeVector, quantizeVector, dequantizeVector, rankVisualMatches, cosine, accessoryKind, hexToRgb
} from "../modules/visual-match.js";

const SEGMENTATION_MODEL = "Xenova/segformer_b2_clothes";
const EMBEDDING_MODEL = "Marqo/marqo-fashionSigLIP";
const PINS_FILE = "data/pinterest-pins.json";
const MANIFEST_FILE = "data/catalog-manifest.json";
const OUTPUT = "data/pinterest-visual.json";
const CACHE_FILE = process.env.VISUAL_CACHE_FILE || ".cache/visual-index/embeddings.json";
const PIPELINE_KEY = "v" + VISUAL_MATCH_VERSION + ".2";
const WORK_SIZE = 640;
const USER_AGENT = "Mozilla/5.0 (compatible; DRESSOPP-visual-index/1.0; +https://sopp24.github.io/DRESSOPP/)";

const args = process.argv.slice(2);
const argValue = name => { const index = args.indexOf(name); return index >= 0 ? Number(args[index + 1]) : null; };
const LIMIT_PINS = argValue("--limit-pins");
const LIMIT_PRODUCTS = argValue("--limit-products");

const transformers = await import("@huggingface/transformers").catch(() => {
  console.error("::error::Installe d'abord @huggingface/transformers (npm install --no-save @huggingface/transformers@3.8.1).");
  process.exit(1);
});
const { pipeline, SiglipVisionModel, SiglipTextModel, AutoTokenizer, AutoProcessor, RawImage, env } = transformers;
const sharp = (await import("sharp")).default;
if (process.env.HF_CACHE_DIR) env.cacheDir = process.env.HF_CACHE_DIR;

async function readJson(path, fallback) {
  try { return JSON.parse(await readFile(path, "utf8")); } catch { return fallback; }
}

async function loadCatalog() {
  const manifest = await readJson(MANIFEST_FILE, null);
  const files = manifest && Array.isArray(manifest.pages) ? manifest.pages.map(page => "data/" + page.file) : [];
  const products = [];
  for (const file of files) {
    const page = await readJson(file, { products: [] });
    products.push(...(Array.isArray(page.products) ? page.products : []));
  }
  const seen = new Set();
  return {
    generatedAt: manifest && manifest.generatedAt || null,
    products: products.filter(product => {
      if (!product || !product.id || seen.has(product.id) || !/^(https:\/\/|\.\/assets\/)/i.test(String(product.imageUrl || ""))) return false;
      seen.add(product.id);
      const expired = product.catalogStatus === "expired" || (product.expiresAt && Date.parse(product.expiresAt) <= Date.now());
      return isMenFit(product) && !expired;
    })
  };
}

async function fetchImage(url) {
  // Photos produit hébergées dans le dépôt (./assets/product-images/…) : lues directement sur le disque.
  if (/^\.\/assets\//.test(url)) {
    if (url.includes("..")) throw new Error("chemin invalide");
    return decodeImage(await readFile(url.slice(2)));
  }
  const response = await fetch(url, {
    headers: { "User-Agent": USER_AGENT, Accept: "image/avif,image/webp,image/jpeg,image/png,image/*;q=0.8" },
    redirect: "follow",
    signal: AbortSignal.timeout(20000)
  });
  if (!response.ok) throw new Error("HTTP " + response.status);
  const type = String(response.headers.get("content-type") || "");
  if (type && !/^image\//i.test(type)) throw new Error("type " + type);
  const buffer = Buffer.from(await response.arrayBuffer());
  if (!buffer.length || buffer.length > 15 * 1024 * 1024) throw new Error("taille invalide");
  return decodeImage(buffer);
}

async function decodeImage(buffer) {
  // Fond blanc pour les PNG transparents, taille de travail réduite pour accélérer la segmentation.
  const { data, info } = await sharp(buffer).rotate().flatten({ background: "#ffffff" })
    .resize(WORK_SIZE, WORK_SIZE, { fit: "inside", withoutEnlargement: true }).removeAlpha().raw()
    .toBuffer({ resolveWithObject: true });
  return { data: new Uint8ClampedArray(data), width: info.width, height: info.height };
}

async function mapLimit(items, limit, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await worker(items[index], index);
    }
  }));
  return results;
}

let segmenter, processor, visionModel, tokenizer, textModel;
async function loadModels() {
  segmenter = await pipeline("image-segmentation", SEGMENTATION_MODEL, { dtype: "q8" });
  processor = await AutoProcessor.from_pretrained(EMBEDDING_MODEL);
  visionModel = await SiglipVisionModel.from_pretrained(EMBEDDING_MODEL, { dtype: "fp32" });
  tokenizer = await AutoTokenizer.from_pretrained(EMBEDDING_MODEL);
  textModel = await SiglipTextModel.from_pretrained(EMBEDDING_MODEL, { dtype: "fp32" });
}

async function segment(image) {
  const raw = new RawImage(image.data, image.width, image.height, 3);
  const output = await segmenter(raw);
  const masks = new Map();
  output.forEach(entry => { if (entry && entry.mask) masks.set(entry.label, entry.mask.data); });
  return masks;
}

function unionMask(masks, labels, size) {
  const result = new Uint8Array(size);
  labels.forEach(label => {
    const mask = masks.get(label);
    if (mask) for (let index = 0; index < size; index += 1) if (mask[index]) result[index] = 1;
  });
  return result;
}

function regionGeometry(mask, width, height) {
  let count = 0, minX = width, minY = height, maxX = -1, maxY = -1;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (!mask[y * width + x]) continue;
      count += 1;
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
    }
  }
  return count ? { area: count / (width * height), minX, minY, maxX, maxY } : null;
}

// Recadre la zone, efface tout ce qui n'appartient pas à la pièce (fond blanc, comme une photo produit).
function cropRegion(image, mask, geometry) {
  const padX = Math.round((geometry.maxX - geometry.minX + 1) * .06), padY = Math.round((geometry.maxY - geometry.minY + 1) * .06);
  const x0 = Math.max(0, geometry.minX - padX), y0 = Math.max(0, geometry.minY - padY);
  const x1 = Math.min(image.width - 1, geometry.maxX + padX), y1 = Math.min(image.height - 1, geometry.maxY + padY);
  const width = x1 - x0 + 1, height = y1 - y0 + 1;
  const data = new Uint8ClampedArray(width * height * 3).fill(255);
  const pixels = [];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const source = (y + y0) * image.width + (x + x0);
      if (!mask || mask[source]) {
        const target = (y * width + x) * 3;
        data[target] = image.data[source * 3]; data[target + 1] = image.data[source * 3 + 1]; data[target + 2] = image.data[source * 3 + 2];
        if (mask && (x + y) % 3 === 0) pixels.push([data[target], data[target + 1], data[target + 2]]);
      }
    }
  }
  // Pièce étroite (chaussures, ceinture) : centrée sur un carré blanc pour ne pas être déformée par le redimensionnement.
  const side = Math.max(width, height);
  const square = new Uint8ClampedArray(side * side * 3).fill(255);
  const offsetX = Math.floor((side - width) / 2), offsetY = Math.floor((side - height) / 2);
  for (let y = 0; y < height; y += 1) square.set(data.subarray(y * width * 3, (y + 1) * width * 3), ((y + offsetY) * side + offsetX) * 3);
  return {
    image: new RawImage(square, side, side, 3),
    pixels,
    box: [x0 / image.width, y0 / image.height, width / image.width, height / image.height].map(value => Math.round(value * 1000) / 1000)
  };
}

// Pixels de la pièce sur une photo packshot : tout ce qui s'écarte nettement de la couleur du fond (bords de l'image).
function foregroundPixels(image) {
  const border = [];
  const push = index => border.push([image.data[index * 3], image.data[index * 3 + 1], image.data[index * 3 + 2]]);
  for (let x = 0; x < image.width; x += 4) { push(x); push((image.height - 1) * image.width + x); }
  for (let y = 0; y < image.height; y += 4) { push(y * image.width); push(y * image.width + image.width - 1); }
  const background = [0, 1, 2].map(channel => border.map(pixel => pixel[channel]).sort((a, b) => a - b)[Math.floor(border.length / 2)]);
  const pixels = [];
  for (let index = 0; index < image.width * image.height; index += 3) {
    const pixel = [image.data[index * 3], image.data[index * 3 + 1], image.data[index * 3 + 2]];
    if (Math.hypot(pixel[0] - background[0], pixel[1] - background[1], pixel[2] - background[2]) > 32) pixels.push(pixel);
  }
  return pixels.length > 200 ? pixels : [];
}

async function embedImage(rawImage) {
  const inputs = await processor(rawImage);
  const { image_embeds } = await visionModel(inputs);
  return normalizeVector(image_embeds.data);
}

let typeVectors = null;
// Visuels qui ne sont pas des photos de vêtement (logo de marque, visuel texte, image vide) : exclus de l'index.
const JUNK_LABELS = [["", "junk", "a brand logo"], ["", "junk", "black text on a white background"], ["", "junk", "a website banner"]];
async function loadTypeVectors() {
  typeVectors = {};
  for (const [group, labels] of Object.entries({ ...TYPE_LABELS, junk: JUNK_LABELS })) {
    const texts = labels.map(entry => "a photo of " + entry[2] + " for men");
    const inputs = tokenizer(texts, { padding: "max_length", truncation: true });
    const { text_embeds } = await textModel(inputs);
    const size = text_embeds.dims[1];
    typeVectors[group] = labels.map((entry, index) => ({ type: entry[0], slot: entry[1], prompt: entry[2], vector: normalizeVector(text_embeds.data.slice(index * size, (index + 1) * size)) }));
  }
}

function classifyType(group, vector) {
  const options = typeVectors[group] || [];
  if (!options.length) return null;
  const logits = options.map(option => cosine(vector, option.vector) * 100);
  const max = Math.max(...logits);
  const exp = logits.map(value => Math.exp(value - max));
  const total = exp.reduce((sum, value) => sum + value, 0);
  // Plusieurs prompts peuvent désigner le même type français : leurs probabilités s'additionnent.
  const byType = new Map();
  options.forEach((option, index) => {
    const key = option.type + "|" + option.slot;
    const previous = byType.get(key) || { type: option.type, slot: option.slot, probability: 0, prompt: option.prompt, best: 0 };
    previous.probability += exp[index] / total;
    if (exp[index] > previous.best) { previous.best = exp[index]; previous.prompt = option.prompt; }
    byType.set(key, previous);
  });
  const ranked = Array.from(byType.values()).sort((a, b) => b.probability - a.probability);
  const slotProbability = slot => ranked.filter(entry => entry.slot === slot).reduce((sum, entry) => sum + entry.probability, 0);
  return { ...ranked[0], slotProbability };
}

// Seuils de similarité en dessous desquels une fiche n'est plus « visuellement proche » (calibrés sur le tableau mode).
const MIN_SCORE = { upper: .55, dress: .55, lower: .55, shoes: .45, hat: .4, bag: .4, belt: .4, scarf: .4, sunglasses: .4 };
function isJunkImage(vector) {
  const garments = Object.entries(typeVectors).filter(([group]) => group !== "junk").flatMap(([, options]) => options);
  const bestGarment = Math.max(...garments.map(option => cosine(vector, option.vector)));
  const bestJunk = Math.max(...typeVectors.junk.map(option => cosine(vector, option.vector)));
  return bestJunk > bestGarment + .02;
}

const GROUP_FOR_SLOT = { top: ["upper"], outerwear: ["upper"], bottom: ["lower"], shoes: ["shoes"], accessory: [] };

async function analyzePinImage(pin) {
  const image = await fetchImage(pin.imageUrl);
  const masks = await segment(image);
  const size = image.width * image.height;
  const regions = [];
  for (const group of SEGMENT_GROUPS) {
    const mask = unionMask(masks, group.labels, size);
    const geometry = regionGeometry(mask, image.width, image.height);
    if (!geometry || geometry.area < group.minArea) continue;
    const crop = cropRegion(image, mask, geometry);
    const vector = await embedImage(crop.image);
    const type = classifyType(group.key, vector);
    const color = dominantColor(crop.pixels);
    const slot = type ? type.slot : group.slots[0];
    // Haut du corps : si le modèle hésite entre veste et haut, la zone reste ouverte aux deux emplacements.
    const slots = group.key === "upper" || group.key === "dress"
      ? (type && type.slotProbability(slot) > .8 ? [slot] : ["outerwear", "top"].sort(value => value === slot ? -1 : 1))
      : group.slots.slice();
    regions.push({
      key: group.key,
      slot,
      slots,
      type: type ? type.type : "",
      typeLabel: type ? type.prompt : "",
      typeScore: type ? Math.round(type.probability * 100) / 100 : null,
      color: color ? nameColor(color.rgb) : "",
      hex: color ? rgbToHex(color.rgb) : "",
      secondaryColor: color && color.secondary ? nameColor(color.secondary) : "",
      area: Math.round(geometry.area * 1000) / 1000,
      box: crop.box,
      vector: quantizeVector(vector)
    });
  }
  const whole = await embedImage(new RawImage(image.data, image.width, image.height, 3));
  return { regions, whole: quantizeVector(whole), aspect: Math.round(image.width / image.height * 1000) / 1000 };
}

// Photo produit : si la pièce est portée (visage, bras, jambes visibles), on recadre sur la zone correspondante.
const TYPE_GROUP_FOR_SLOT = { top: "upper", outerwear: "upper", bottom: "lower", shoes: "shoes" };
async function analyzeProductImage(product, slot) {
  const image = await fetchImage(product.imageUrl);
  const size = image.width * image.height;
  let crop = null, worn = false;
  if (slot !== "accessory") {
    const masks = await segment(image);
    const person = regionGeometry(unionMask(masks, PERSON_LABELS, size), image.width, image.height);
    worn = Boolean(person && person.area > .02);
    if (worn) {
      const groups = SEGMENT_GROUPS.filter(group => (GROUP_FOR_SLOT[slot] || []).includes(group.key));
      const mask = unionMask(masks, groups.flatMap(group => group.labels), size);
      const geometry = regionGeometry(mask, image.width, image.height);
      if (geometry && geometry.area > .02) crop = cropRegion(image, mask, geometry);
    }
  }
  const vector = await embedImage(crop ? crop.image : new RawImage(image.data, image.width, image.height, 3));
  if (isJunkImage(vector)) return { junk: true, at: new Date().toISOString() };
  const pixels = crop ? crop.pixels : worn ? [] : foregroundPixels(image);
  const color = pixels.length ? dominantColor(pixels) : null;
  const type = TYPE_GROUP_FOR_SLOT[slot] ? classifyType(TYPE_GROUP_FOR_SLOT[slot], vector) : null;
  return {
    vector: quantizeVector(vector), worn, cropped: Boolean(crop),
    hex: color ? rgbToHex(color.rgb) : "", color: color ? nameColor(color.rgb) : "",
    type: type ? type.type : ""
  };
}

async function main() {
  const pinsFeed = await readJson(PINS_FILE, { pins: [] });
  let pins = (pinsFeed.pins || []).filter(pin => pin && pin.id && /^https:\/\/i\.pinimg\.com\//.test(String(pin.imageUrl || "")));
  // Les Pins écartés par l'analyse sémantique (femme, non vestimentaire) ne sont pas indexés.
  pins = pins.filter(pin => !(pin.visualAnalysis && pin.visualAnalysis.audience === "women"));
  if (LIMIT_PINS) pins = pins.slice(0, LIMIT_PINS);
  const catalog = await loadCatalog();
  let products = catalog.products.map(product => ({ product, slot: productSlot(product) })).filter(entry => entry.slot !== "other");
  if (LIMIT_PRODUCTS) products = products.slice(0, LIMIT_PRODUCTS);

  const cache = await readJson(CACHE_FILE, {});
  if (cache.pipeline !== PIPELINE_KEY) { cache.pipeline = PIPELINE_KEY; cache.pins = {}; cache.products = {}; }
  cache.pins = cache.pins || {}; cache.products = cache.products || {};

  console.log("Chargement des modèles (" + SEGMENTATION_MODEL + ", " + EMBEDDING_MODEL + ")…");
  await loadModels();
  await loadTypeVectors();

  let pinDone = 0, pinFailed = 0;
  for (const pin of pins) {
    if (cache.pins[pin.imageUrl] && cache.pins[pin.imageUrl].aspect) continue;
    try {
      cache.pins[pin.imageUrl] = await analyzePinImage(pin);
      pinDone += 1;
    } catch (error) {
      pinFailed += 1;
      console.warn("Pin " + pin.id + " non analysé : " + (error && error.message || error));
    }
  }
  console.log("Pins : " + pinDone + " analysé(s), " + pinFailed + " échec(s), " + (pins.length - pinDone - pinFailed) + " déjà en cache.");

  let productDone = 0, productFailed = 0;
  const startedAt = Date.now();
  await mapLimit(products, 2, async entry => {
    const key = entry.product.imageUrl + "|" + entry.slot;
    const previous = cache.products[key];
    // Les images inaccessibles sont retentées après trois jours.
    if (previous && (previous.vector || previous.junk || Date.now() - Date.parse(previous.at || 0) < 3 * 86400000)) return;
    try {
      cache.products[key] = await analyzeProductImage(entry.product, entry.slot);
      productDone += 1;
      if (productDone % 25 === 0) console.log("  … " + productDone + " photo(s) produit encodée(s) (" + Math.round((Date.now() - startedAt) / 1000) + " s)");
    } catch (error) {
      productFailed += 1;
      cache.products[key] = { error: String(error && error.message || error).slice(0, 120), at: new Date().toISOString() };
    }
  });
  const junk = products.filter(entry => (cache.products[entry.product.imageUrl + "|" + entry.slot] || {}).junk).length;
  console.log("Produits : " + productDone + " encodé(s), " + productFailed + " image(s) inaccessible(s), " + junk + " visuel(s) non vestimentaire(s) écarté(s).");

  await mkdir(dirname(CACHE_FILE), { recursive: true });
  await writeFile(CACHE_FILE, JSON.stringify(cache), "utf8");

  const index = products.map(entry => {
    const cached = cache.products[entry.product.imageUrl + "|" + entry.slot];
    return cached && cached.vector ? {
      id: entry.product.id, slot: entry.slot, vector: dequantizeVector(cached.vector),
      hex: cached.hex || "", type: cached.type || "", kind: entry.slot === "accessory" ? accessoryKind(entry.product.name + " " + (entry.product.category || "")) : ""
    } : null;
  }).filter(Boolean);

  const output = {
    version: VISUAL_MATCH_VERSION,
    generatedAt: new Date().toISOString(),
    models: { segmentation: SEGMENTATION_MODEL, embedding: EMBEDDING_MODEL },
    catalogGeneratedAt: catalog.generatedAt,
    indexedProducts: index.length,
    // Fiches dont la photo a été comparée : absentes des correspondances d'une zone = jugées différentes.
    indexedIds: index.map(entry => entry.id),
    pins: {}
  };
  pins.forEach(pin => {
    const analysis = cache.pins[pin.imageUrl];
    if (!analysis) return;
    const regions = analysis.regions.map(region => {
      const vector = dequantizeVector(region.vector);
      const { vector: _ignored, ...rest } = region;
      // Les noms de couleur sont recalculés à chaque passage : une évolution de la palette ne demande pas de réanalyse.
      if (rest.hex) rest.color = nameColor(hexToRgb(rest.hex));
      const floor = MIN_SCORE[region.key] || .5;
      return { ...rest, floor, weight: region.key === "upper" || region.key === "lower" ? 1 : region.key === "shoes" ? .9 : .7, matches: rankVisualMatches({ ...region, vector }, index, { limit: 30, minScore: floor }) };
    });
    const whole = dequantizeVector(analysis.whole);
    output.pins[pin.id] = {
      imageUrl: pin.imageUrl,
      aspect: analysis.aspect || null,
      regions,
      similar: rankVisualMatches({ vector: whole }, index, { limit: 8, colorWeight: 0, typeWeight: 0 })
    };
  });
  // Une ligne par Pin : fichier compact, mais diff Git lisible d'un passage à l'autre.
  const { pins: outputPins, ...header } = output;
  const lines = Object.entries(outputPins).map(([id, value]) => JSON.stringify(id) + ":" + JSON.stringify(value));
  const serialized = JSON.stringify(header).slice(0, -1) + ',"pins":{\n' + lines.join(",\n") + "\n}}\n";
  JSON.parse(serialized);
  await writeFile(OUTPUT, serialized, "utf8");
  console.log("Correspondances visuelles écrites pour " + Object.keys(output.pins).length + " Pin(s) sur " + index.length + " photo(s) produit.");
}

main().catch(error => {
  console.error("::error::" + (error && error.stack || error));
  process.exitCode = 1;
});
