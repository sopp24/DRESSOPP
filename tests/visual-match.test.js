import test from "node:test";
import assert from "node:assert/strict";
import {
  nameColor, dominantColor, colorSimilarity, accessoryKind, quantizeVector, dequantizeVector, cosine,
  rankVisualMatches, visualMatchStrength, visualRegionSlots
} from "../modules/visual-match.js";
import { productSlot, buildOutfitIdeas, visualMatchFor } from "../modules/outfits.js";

test("nameColor lit les teintes sombres mais colorées sans les confondre avec l'anthracite", () => {
  assert.equal(nameColor([45, 60, 79]), "marine");
  assert.equal(nameColor([71, 63, 51]), "chocolat");
  assert.equal(nameColor([228, 214, 196]), "crème");
  assert.equal(nameColor([20, 20, 22]), "noir");
  assert.equal(nameColor([43, 43, 46]), "anthracite");
});

test("dominantColor écarte ombres et reflets", () => {
  const pixels = [];
  for (let index = 0; index < 60; index += 1) pixels.push([40, 72, 50]);
  for (let index = 0; index < 25; index += 1) pixels.push([6, 8, 7]);
  for (let index = 0; index < 5; index += 1) pixels.push([250, 250, 250]);
  const result = dominantColor(pixels);
  assert.equal(nameColor(result.rgb), "vert forêt");
});

test("colorSimilarity : 1 pour une même teinte, faible pour des teintes opposées", () => {
  assert.equal(colorSimilarity("#e4d6c4", "#e4d6c4"), 1);
  assert.ok(colorSimilarity("#e4d6c4", "#1a1a1a") < .1);
  assert.equal(colorSimilarity("bad", "#000000"), null);
});

test("accessoryKind reconnaît le genre d'accessoire en français et en anglais", () => {
  assert.equal(accessoryKind("Casquette en denim"), "hat");
  assert.equal(accessoryKind("Blinkerfluid Beanie"), "hat");
  assert.equal(accessoryKind("Montblanc 35mm Leather Belt"), "belt");
  assert.equal(accessoryKind("WIP Wash Bag"), "bag");
  assert.equal(accessoryKind("Lunettes de soleil"), "sunglasses");
  assert.equal(accessoryKind("Montre automatique"), "");
});

test("quantizeVector conserve la direction du vecteur", () => {
  const vector = Array.from({ length: 64 }, (_, index) => Math.sin(index + 1));
  const restored = dequantizeVector(quantizeVector(vector));
  assert.equal(restored.length, 64);
  assert.ok(cosine(vector, restored) > .999);
});

test("rankVisualMatches respecte l'emplacement, la couleur et le genre d'accessoire", () => {
  const products = [
    { id: "pull-creme", slot: "top", vector: [1, 0, 0], hex: "#e4d6c4", type: "pull" },
    { id: "pull-noir", slot: "top", vector: [1, 0, 0], hex: "#151515", type: "pull" },
    { id: "jean", slot: "bottom", vector: [1, 0, 0], hex: "#e4d6c4", type: "jean" },
    { id: "ceinture", slot: "accessory", kind: "belt", vector: [0, 1, 0] },
    { id: "sac", slot: "accessory", kind: "bag", vector: [0, 1, 0] }
  ];
  const tops = rankVisualMatches({ vector: [1, 0, 0], slots: ["top"], hex: "#e8dac6", type: "pull" }, products);
  assert.deepEqual(tops.map(entry => entry[0]), ["pull-creme", "pull-noir"]);
  const bags = rankVisualMatches({ key: "bag", vector: [0, 1, 0], slots: ["accessory"] }, products);
  assert.deepEqual(bags.map(entry => entry[0]), ["sac"]);
  assert.deepEqual(rankVisualMatches({ vector: [1, 0, 0], slots: ["top"] }, products, { minScore: 2 }), []);
});

const PIN_VISUAL = {
  regions: [
    { key: "upper", slot: "top", slots: ["top"], floor: .5, weight: 1, matches: [["a", .9], ["b", .7], ["c", .52]] },
    { key: "lower", slot: "bottom", slots: ["bottom"], floor: .5, weight: 1, matches: [["j", .8]] }
  ],
  indexedIds: new Set(["a", "b", "c", "d", "j", "k"])
};

test("visualMatchStrength classe les fiches et pénalise une photo comparée et jugée différente", () => {
  assert.equal(visualMatchStrength({ id: "a" }, PIN_VISUAL, "top"), 1);
  assert.ok(visualMatchStrength({ id: "b" }, PIN_VISUAL, "top") < 1);
  assert.ok(visualMatchStrength({ id: "c" }, PIN_VISUAL, "top") < visualMatchStrength({ id: "b" }, PIN_VISUAL, "top"));
  assert.equal(visualMatchStrength({ id: "d" }, PIN_VISUAL, "top"), -.3);
  assert.equal(visualMatchStrength({ id: "inconnu" }, PIN_VISUAL, "top"), 0);
  assert.equal(visualMatchStrength({ id: "a" }, PIN_VISUAL, "shoes"), 0);
  assert.deepEqual(visualRegionSlots(PIN_VISUAL).sort(), ["bottom", "top"]);
});

test("productSlot lit le premier vêtement du nom avant la description ou la marque", () => {
  assert.equal(productSlot({ name: "Sweat col montant zippé", description: "À porter avec un jean brut." }), "top");
  assert.equal(productSlot({ name: "CONVERTIBLE SHIRT", description: "Pairs well with wide trousers" }), "top");
  assert.equal(productSlot({ name: "Nudie Jeans Barney Worker Overshirt", brand: "Nudie Jeans" }), "top");
  assert.equal(productSlot({ name: "Black Denim Jacket" }), "outerwear");
  assert.equal(productSlot({ name: "Denim Small Logo Cap" }), "accessory");
  assert.equal(productSlot({ name: "Metropolis Series Extrafine Merino Wool Beanie", brand: "Metropolis Series Extrafine Merino Wool Beanie" }), "accessory");
  assert.equal(productSlot({ name: "Cirage liquide baskets" }), "other");
  assert.equal(productSlot({ name: "Jean loose 100% coton" }), "bottom");
});

test("buildOutfitIdeas privilégie les pièces qui ressemblent à la photo du Pin", () => {
  const base = { gender: "men", genderVerified: true, menFit: "men", url: "https://example.com/p", availabilityStatus: "available", catalogStatus: "active" };
  const catalogue = [
    { ...base, id: "pull-texte", name: "Pull col roulé laine crème", price: 80, colors: ["Crème"], materials: ["Laine"] },
    { ...base, id: "pull-photo", name: "Pull col rond", price: 80 },
    { ...base, id: "jean", name: "Jean droit", price: 70 },
    { ...base, id: "baskets", name: "Baskets cuir", price: 90 }
  ];
  const pin = {
    id: "p1", title: "Pull crème", imageUrl: "https://i.pinimg.com/x.jpg",
    visualAnalysis: { version: 5, audience: "men", isFashion: true, summary: "Pull crème en laine, jean, baskets", pieces: [{ slot: "top", type: "pull", color: "crème", material: "laine" }] },
    visualMatch: {
      regions: [{ key: "upper", slot: "top", slots: ["top"], floor: .5, weight: 1, matches: [["pull-photo", .9]] }],
      indexedIds: new Set(["pull-texte", "pull-photo"])
    }
  };
  assert.equal(visualMatchFor(catalogue[1], pin), 1);
  const [idea] = buildOutfitIdeas([pin], [], catalogue, [], {}, {});
  const top = idea.items.find(entry => entry.slot === "top");
  assert.equal(top.product.id, "pull-photo");
  assert.ok(top.visual > .9);
});
