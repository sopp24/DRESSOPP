import { loadState, saveState, clearState } from "./modules/store.js";
import { createInitialState, normalizeProduct, productIdentity, seasonFor, rankProducts, deriveLearnedPreferences, matchesFilters, isMenFit, registerMenMerchants, decisionHistory, diversifyProducts } from "./modules/engine.js";
import { getPersistenceNotice, PINTEREST_BOARD_URL } from "./modules/integrations.js";
import { inferPinterestTags, inferPinterestFeatures, isMenswearPin, buildOutfitIdeas, productSlot, outfitTotalPrice, visualPieces } from "./modules/outfits.js";
import { syncCommunityProfile, deleteCommunityProfile, buildCommunitySignals } from "./modules/community.js";
import { requestAgentRecommendations, orderProductsByAgent, selectAgentCandidates, recommendLocally } from "./modules/agent.js";

const main = document.querySelector("#app-main");
const modalRoot = document.querySelector("#modal-root");
const toastRoot = document.querySelector("#toast-root");
const saveStatus = document.querySelector("#save-status");

const LIQUID_GLASS_TARGETS = ".topbar, .mobile-nav, .mobile-nav button, .filter-menu-trigger, .deck-action";
function updateLiquidGlassLight(event) {
  const target = event.target;
  if (!target || typeof target.closest !== "function") return;
  const surface = target.closest(LIQUID_GLASS_TARGETS);
  if (!surface) return;
  const bounds = surface.getBoundingClientRect();
  if (!bounds.width || !bounds.height) return;
  const x = Math.max(0, Math.min(100, ((event.clientX - bounds.left) / bounds.width) * 100));
  const y = Math.max(0, Math.min(100, ((event.clientY - bounds.top) / bounds.height) * 100));
  surface.style.setProperty("--glass-x", x.toFixed(1) + "%");
  surface.style.setProperty("--glass-y", y.toFixed(1) + "%");
}
document.addEventListener("pointermove", updateLiquidGlassLight, { passive:true });
document.addEventListener("pointerdown", updateLiquidGlassLight, { passive:true });
let state = null;
let currentView = "discover";
const showcaseRequestedView = new URLSearchParams(window.location.search).get("showcase");
const showcaseView = ["discover", "training", "wardrobe", "outfits"].includes(showcaseRequestedView) ? showcaseRequestedView : null;
const showcaseParams = new URLSearchParams(window.location.search);
const showcaseFeaturedProductId = showcaseView ? showcaseParams.get("demoProductId") : null;
const showcaseBoardExport = Boolean(showcaseView && showcaseParams.get("boardExport") === "1");
if (showcaseView) {
  currentView = showcaseView;
  document.body.classList.add("showcase-embed");
  if (window.matchMedia("(max-width: 850px)").matches) document.body.classList.add("showcase-embed--mobile");
  if (showcaseBoardExport) document.body.classList.add("showcase-embed--export");
}
let deckActionPending = false;
let currentOutfitIdeas = [];
let discoveryFiltersOpen = false;
// Entraînement : les épingles Pinterest sont repliées par défaut pour garder la page lisible.
const TRAINING_PINS_PREVIEW = 8;
let trainingPinsExpanded = false;
// Tenues : les propositions s'affichent par lots pour que la page reste fluide (69 looks ≈ 40 000 px sur mobile).
const OUTFITS_PAGE_SIZE = 12;
let outfitsVisibleCount = OUTFITS_PAGE_SIZE;
let modalReturnFocus = null;
const modalFocusObserver = typeof MutationObserver === "function" ? new MutationObserver(function() {
  const dialog = modalRoot.querySelector('[role="dialog"]');
  if (!dialog) return;
  dialog.setAttribute("tabindex", "-1");
  const firstField = dialog.querySelector('input:not([type="hidden"]):not([disabled]), select:not([disabled]), textarea:not([disabled])');
  const firstControl = firstField || dialog.querySelector('button:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])');
  (firstControl || dialog).focus({ preventScroll: true });
}) : null;
if (modalFocusObserver) modalFocusObserver.observe(modalRoot, { childList: true });
let toastTimer = null;
let persistPending = false;
let persistRevision = 0;
let persistPromise = Promise.resolve();
let pinterestFeed = { privacy: "UNKNOWN", pins: [], lastSync: null, newPinIds: [] };
// Correspondances visuelles précalculées (segmentation + embeddings FashionSigLIP) : data/pinterest-visual.json.
let pinterestVisual = null;
// Rattache à chaque Pin ses zones détectées et les fiches visuellement proches.
function attachPinterestVisual(pins) {
  if (!pinterestVisual || !pinterestVisual.pins) return;
  const indexedIds = new Set(Array.isArray(pinterestVisual.indexedIds) ? pinterestVisual.indexedIds : []);
  (pins || []).forEach(function(pin) {
    const entry = pin && pinterestVisual.pins[String(pin.id)];
    // L'analyse n'est valable que pour l'image analysée : un Pin dont l'image a changé attend le prochain passage.
    if (entry && (!entry.imageUrl || entry.imageUrl === pin.imageUrl)) pin.visualMatch = Object.assign({}, entry, { indexedIds: indexedIds });
  });
}
let catalogMeta = {
  status: "needs-configuration", productCount: 0, liveProductCount: 0,
  curatedProductCount: 0, sources: [], syncedAt: null,
  message: "Catalogue multi-sources gratuit prêt à être actualisé."
};
let communityConfig = { enabled:false, apiKey:"", projectId:"" };
let communitySignals = { positive:{}, negative:{}, neighbors:0 };
let communityStatus = "Partage désactivé";
let lastCommunitySyncCount = 0;
let communitySyncPending = false;
let aiAgentConfig = { enabled:false, endpoint:"" };
let aiAgentState = { status:"unconfigured", recommendations:[], message:"", searchHints:[], candidateCount:0 };
let aiAgentPending = false;
let aiAgentLastActionCount = 0;
let aiAgentController = null;
let catalogManifest = null;
let catalogProducts = [];
let activeSwipeCleanup = null;
let catalogDirectory = [];
let catalogLoadedPages = new Set();
let catalogPagePending = false;
let catalogNextPending = false;
let catalogLastManifestCheck = 0;
let catalogRetryAfter = 0;
// Graine propre à chaque session : l'ordre des cartes varie d'une session à l'autre, mais reste stable tant que rien ne change.
const SESSION_SEED = (function() {
  let seed = "";
  try { seed = sessionStorage.getItem("dressopp.sessionSeed") || ""; } catch (error) { seed = ""; }
  if (!seed) {
    seed = Math.random().toString(36).slice(2) + Date.now().toString(36);
    try { sessionStorage.setItem("dressopp.sessionSeed", seed); } catch (error) { /* stockage indisponible : la graine reste en mémoire */ }
  }
  return seed;
})();
let undoPinnedId = null;
let undoChain = 0;
let deckPreviewProducts = [];
const preloadedDeckImages = new Map();
function deckRankOptions(training) {
  return { training: training, communitySignals: communitySignals, seed: SESSION_SEED, pinFirstId: undoPinnedId };
}


const RETAILER_GROUPS = [
  { title: "Multimarques & essentiels", items: [
    ["Zalando", "https://www.zalando.fr/catalogue/"], ["ASOS", "https://www.asos.com/fr/"],
    ["ABOUT YOU", "https://www.aboutyou.fr/"], ["La Redoute", "https://www.laredoute.fr/"],
    ["Galeries Lafayette", "https://www.galerieslafayette.com/"], ["Printemps", "https://www.printemps.com/"]
  ]},
  { title: "Accessible & casual", items: [
    ["UNIQLO", "https://www.uniqlo.com/fr/fr/"], ["Zara", "https://www.zara.com/fr/"],
    ["BZB", "https://www.b-z-b.com/"], ["Pull & Bear", "https://www.pullandbear.com/fr/"],
    ["Bershka", "https://www.bershka.com/fr/"], ["H&M", "https://www2.hm.com/fr_fr/index.html"],
    ["Mango", "https://shop.mango.com/fr/homme"], ["Celio", "https://www.celio.com/"],
    ["Jules", "https://www.jules.com/"], ["Weekday", "https://www.weekday.com/"],
    ["Kiabi", "https://www.kiabi.com/"], ["C&A", "https://www.c-and-a.com/fr/fr/shop"]
  ]},
  { title: "Premium, casual & heritage", items: [
    ["COS", "https://www.cos.com/fr-fr/"], ["ARKET", "https://www.arket.com/fr-fr/"],
    ["Massimo Dutti", "https://www.massimodutti.com/fr/"], ["Levi's", "https://www.levi.com/FR/fr_FR/"],
    ["Carhartt WIP", "https://www.carhartt-wip.com/fr"], ["Jack & Jones", "https://www.jackjones.com/fr-fr/"],
    ["Charles Tyrwhitt", "https://www.charlestyrwhitt.com/fr/"], ["Lacoste", "https://www.lacoste.com/fr/"],
    ["Fred Perry", "https://www.fredperry.com/"], ["Tommy Hilfiger", "https://fr.tommy.com/"],
    ["Polo Ralph Lauren", "https://www.ralphlauren.fr/"], ["Lothaire", "https://www.lothaire.fr/"]
  ]},
  { title: "Luxe & seconde main", items: [
    ["Louis Vuitton", "https://fr.louisvuitton.com/"], ["Dior", "https://www.dior.com/fr_fr/"],
    ["24S", "https://www.24s.com/"], ["Vestiaire Collective", "https://fr.vestiairecollective.com/"]
  ]},
  { title: "Sneakers & sport", items: [
    ["Nike", "https://www.nike.com/fr/"], ["adidas", "https://www.adidas.fr/"],
    ["New Balance", "https://www.newbalance.fr/"], ["Puma", "https://eu.puma.com/fr/fr"],
    ["ASICS", "https://www.asics.com/fr/fr-fr/"], ["Converse", "https://www.converse.com/fr/"],
    ["Courir", "https://www.courir.com/fr/"], ["JD Sports", "https://www.jdsports.fr/"],
    ["Foot Locker", "https://www.footlocker.fr/"], ["Snipes", "https://www.snipes.com/"],
    ["Decathlon", "https://www.decathlon.fr/"]
  ]},
  { title: "Chaussures & sous-vêtements", items: [
    ["Sarenza", "https://www.sarenza.com/"], ["Spartoo", "https://www.spartoo.com/"],
    ["Calvin Klein", "https://www.calvinklein.fr/"], ["Undiz", "https://www.undiz.com/"]
  ]}
];

const OBJECTIVES = ["Vêtements", "Chaussures", "Sous-vêtements", "Accessoires"];
const STYLES = ["Classique", "Créatif", "Classe", "Sport", "Été", "Preppy", "Smart Casual", "Casual", "Streetwear", "Vintage", "Workwear", "Heritage"];
const SEASONS = ["Printemps", "Automne", "Été", "Hiver", "Toute saison"];

function esc(value) {
  return String(value == null ? "" : value).replace(/[&<>"']/g, function(character) {
    return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[character];
  });
}
function normalizeWords(value) {
  return String(value || "").split(/[,;|]/).map(function(item) { return item.trim(); }).filter(Boolean);
}
function formatPrice(value) {
  if (value == null || !Number.isFinite(Number(value))) return "Information non disponible";
  return new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR", maximumFractionDigits: 2 }).format(Number(value));
}
function productById(id) {
  const product = state.products.find(function(item) { return item.id === id; }) || null;
  return product && isMenFit(product) ? product : null;
}
function isLiked(id) {
  return state.likedProducts.some(function(item) { return item.productId === id; });
}
function hasRated(id) {
  return state.interactions.likes.concat(state.interactions.dislikes).some(function(item) { return item.productId === id; });
}
function safeExternalUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : "";
  } catch (error) { return ""; }
}
function safeImageUrl(value) {
  if (typeof value !== "string" || !value.trim()) return "";
  const candidate = value.trim();
  if (/^data:image\/(?:png|jpe?g|webp|gif|avif);base64,/i.test(candidate)) return candidate;
  if (/^\.\/assets\/product-images\/[a-z0-9_-]+\.(?:jpe?g|png|webp|avif)$/i.test(candidate)) return candidate;
  return safeExternalUrl(candidate);
}
function productImageCandidates(product) {
  const item = product || {};
  const catalogProduct = catalogProducts.find(entry => String(entry.id) === String(item.id)) ||
    catalogProducts.find(entry => entry.url && item.url && safeExternalUrl(entry.url) === safeExternalUrl(item.url)) ||
    catalogProducts.find(entry => productIdentity(entry) === productIdentity(item)) || null;
  const rawCandidates = [
    catalogProduct && catalogProduct.imageUrl,item.imageUrl,
    catalogProduct && catalogProduct.imageFallbackUrl,item.imageFallbackUrl,
    item.image,item.photo
  ];
  return {
    urls: Array.from(new Set(rawCandidates.map(safeImageUrl).filter(Boolean))),
    debug: {
      catalogCount: catalogProducts.length,
      requestedId: String(item.id || ""),
      matchFound: Boolean(catalogProduct),
      matchedId: String(catalogProduct && catalogProduct.id || ""),
      matchedImage: String(catalogProduct && catalogProduct.imageUrl || ""),
      itemImage: String(item.imageUrl || item.image || item.photo || "")
    }
  };
}
function productImageMarkup(product, label, options) {
  const lookup = productImageCandidates(product);
  const opts = options || {};
  const extraFallbacks = Array.isArray(opts.fallbackUrls) ? opts.fallbackUrls : [];
  return imageMarkup(lookup.urls[0] || "", label || (product && product.name) || "Photo du produit", {
    eager: opts.eager === true,
    fallbackUrls: lookup.urls.slice(1).concat(extraFallbacks)
  });
}
function updateSaveStatus(message, status) {
  if (!saveStatus) return;
  saveStatus.classList.toggle("is-saving", status === "saving");
  saveStatus.classList.toggle("is-error", status === "error");
  const label = saveStatus.querySelector("span");
  if (label) label.textContent = message;
}
function communityActionCount() {
  return (state && state.interactions ? state.interactions.likes.length + state.interactions.dislikes.length : 0) +
    (state && state.likedProducts ? state.likedProducts.length : 0);
}
async function refreshCommunity(showFeedback) {
  if (showcaseView || !state || !state.settings.communitySharing) return;
  if (!communityConfig.enabled || !communityConfig.apiKey || !communityConfig.projectId) {
    communityStatus = "À configurer · voir le guide communautaire gratuit";
    if (showFeedback) showToast("Configure d’abord Firebase gratuit en suivant le guide communautaire.", false);
    return;
  }
  if (communitySyncPending) return;
  communitySyncPending = true;
  try {
    const result = await syncCommunityProfile(state, communityConfig);
    if (!result.configured) {
      communityStatus = "Configuration Firebase manquante";
      return;
    }
    if (!result.synced) {
      communityStatus = result.message || "Quelques décisions supplémentaires sont nécessaires.";
      return;
    }
    communitySignals = buildCommunitySignals(result.profiles, state);
    lastCommunitySyncCount = communityActionCount();
    communityStatus = "Profil de goûts pseudonymisé actualisé · " + communitySignals.neighbors + " profil(s) similaire(s)";
    if (showFeedback) showToast("Recommandations communautaires activées.", false);
    if (currentView === "settings") render();
  } catch (error) {
    communityStatus = "Synchronisation indisponible · " + error.message;
    if (showFeedback) showToast("La communauté n’a pas pu être synchronisée : " + error.message, false);
  } finally {
    communitySyncPending = false;
  }
}
function aiAgentActionCount() {
  if (!state) return 0;
  const interactions = state.interactions || {};
  const saveCount = Array.isArray(interactions.saves) && interactions.saves.length
    ? interactions.saves.length : (state.likedProducts ? state.likedProducts.length : 0);
  return (Array.isArray(interactions.likes) ? interactions.likes.length : 0) +
    (Array.isArray(interactions.dislikes) ? interactions.dislikes.length : 0) + saveCount;
}
function aiAgentInspirations() {
  return pinterestPinCards().slice(0,12).map(function(pin) {
    const visual = pin.visualAnalysis && pin.visualAnalysis.isFashion !== false ? pin.visualAnalysis : {};
    const visualFeatures = inferPinterestFeatures(pin);
    const hiddenSignals = Object.values(visualFeatures).flat();
    const pieces = visualPieces(visual).slice(0,12).map(function(piece) {
      return { type:piece.type || "", slot:piece.slot || productSlot({name:piece.type || ""}),
        color:piece.color || "", material:piece.material || "", cut:piece.cut || "",
        pattern:piece.pattern || "", details:Array.isArray(piece.details) ? piece.details.slice(0,6) : [],
        keywords:Array.isArray(piece.keywords) ? piece.keywords.slice(0,4) : [], prominence:piece.prominence || "" };
    });
    return { title:pin.title || "", summary:visual.summary || "", layering:visual.layering || "",
      outfitFormula:visual.outfitFormula || "",
      tags:Array.from(new Set([...(Array.isArray(pin.tags) ? pin.tags : []),...hiddenSignals])),
      styleTags:Array.isArray(visual.styleTags) ? visual.styleTags : visualFeatures.styleTags,
      colors:Array.isArray(visual.colors) ? visual.colors : visualFeatures.colors,
      materials:Array.isArray(visual.materials) ? visual.materials : visualFeatures.materials,
      cuts:Array.isArray(visual.cuts) ? visual.cuts : visualFeatures.cuts,
      patterns:Array.isArray(visual.patterns) ? visual.patterns : visualFeatures.patterns, pieces,
      searchQueries:Array.isArray(visual.searchQueries) ? visual.searchQueries.slice(0,6) : [] };
  });
}
function aiAgentContextSignature(training) {
  const settings = state.settings || {}, profile = state.profile || {};
  const products = selectAgentCandidates(rankProducts(state.products,state,{training:training,communitySignals:communitySignals}),50);
  return JSON.stringify({
    objective:settings.objective, style:settings.style, season:settings.season, maxPrice:settings.maxPrice,
    discoveryLevel:training ? settings.trainingDiscoveryLevel : settings.discoveryLevel,
    sizes:profile.sizes || {}, preferredStyles:profile.preferredStyles || [], excludedStyles:profile.excludedStyles || [],
    favoriteBrands:profile.favoriteBrands || [], excludedBrands:profile.excludedBrands || [],
    preferredColors:profile.preferredColors || [], excludedColors:profile.excludedColors || [],
    preferredMaterials:profile.preferredMaterials || [], excludedMaterials:profile.excludedMaterials || [],
    preferredCuts:profile.preferredCuts || [], excludedCuts:profile.excludedCuts || [], comfort:profile.comfort, fit:profile.fit,
    candidateIds:products.map(product => product.id), inspirations:aiAgentInspirations()
  });
}
async function runAiAgent(showFeedback) {
  if (!state || aiAgentPending) return;
  const training = currentView === "training";
  const ranked = rankProducts(state.products,state,{training:training,communitySignals:communitySignals});
  const candidates = selectAgentCandidates(ranked,50);
  if (!candidates.length) {
    aiAgentState = { status:"empty", recommendations:[], message:"Aucun article n’est disponible avec ces filtres. Élargis la catégorie, le style ou le budget, ou attends la prochaine collecte.", searchHints:[], candidateCount:0, provider:"local" };
    render();
    return;
  }

  const requestActionCount = aiAgentActionCount();
  const requestContext = aiAgentContextSignature(training);
  const inspirations = aiAgentInspirations();
  const localResult = recommendLocally(state,candidates,inspirations,14);
  aiAgentPending = true;
  aiAgentState = { status:"loading", recommendations:[], message:"Analyse locale de tes goûts, votes et inspirations…", searchHints:[], candidateCount:candidates.length, provider:"local" };
  aiAgentLastActionCount = requestActionCount;
  render();

  try {
    let result = localResult;
    let provider = "local";
    let remoteNotice = "";
    const remoteConfigured = !showcaseView && Boolean(aiAgentConfig.enabled && aiAgentConfig.endpoint);
    if (!showcaseView && state.settings.aiAgentConsent && remoteConfigured) {
      try {
        const controller = new AbortController();
        aiAgentController = controller;
        result = await requestAgentRecommendations(aiAgentConfig.endpoint,state,candidates,inspirations,{signal:controller.signal});
        provider = "cloudflare";
      } catch (error) {
        if (error && error.name === "AbortError") throw error;
        remoteNotice = " Le service Cloudflare n’a pas répondu (" + error.message + ") ; la sélection locale prend le relais.";
        result = localResult;
        provider = "local";
      } finally {
        aiAgentController = null;
      }
    }
    const contextChanged = aiAgentActionCount() !== requestActionCount ||
      (currentView === "training") !== training || aiAgentContextSignature(training) !== requestContext;
    if (contextChanged) {
      aiAgentState = { status:"stale", recommendations:[], message:"Tes filtres ou tes derniers retours ont changé pendant l’analyse. Relance le personal shopper.", searchHints:[], candidateCount:result.candidateCount, provider:provider };
      if (showFeedback) showToast("Tes choix ont changé pendant l’analyse. Relance le personal shopper.",false);
    } else {
      aiAgentState = {
        status:"ready", recommendations:result.recommendations, message:(result.message || "") + remoteNotice,
        searchHints:result.searchHints || [], candidateCount:result.candidateCount || candidates.length, provider:provider
      };
      if (showFeedback) showToast(result.recommendations.length + " recommandations préparées par " + (provider === "cloudflare" ? "l’IA Cloudflare" : "l’agent local") + ".",false);
    }
  } catch (error) {
    if (!state.settings.aiAgentConsent || (error && error.name === "AbortError")) {
      aiAgentState = {
        status:"ready", recommendations:localResult.recommendations,
        message:localResult.message, searchHints:localResult.searchHints,
        candidateCount:localResult.candidateCount, provider:"local"
      };
    } else {
      aiAgentState = { status:"error", recommendations:[], message:"L’analyse locale a rencontré un problème : " + error.message + ". Le classement normal reste actif.", searchHints:[], candidateCount:candidates.length, provider:"local" };
      if (showFeedback) showToast("L’agent n’a pas pu terminer l’analyse : " + error.message,false);
    }
  } finally {
    aiAgentController = null;
    aiAgentPending = false;
    const actionDelta = aiAgentActionCount() - aiAgentLastActionCount;
    const autoEnabled = state && state.settings.aiAgentAutoRefresh;
    const shouldRefresh = Boolean(autoEnabled && actionDelta >= 3);
    if (shouldRefresh && (currentView === "discover" || currentView === "training")) {
      aiAgentLastActionCount = aiAgentActionCount();
      runAiAgent(false);
    } else if (currentView === "discover" || currentView === "training") render();
  }
}
function renderAiAgentPanel() {
  const configured = Boolean(aiAgentConfig.enabled && aiAgentConfig.endpoint);
  const consent = Boolean(state.settings.aiAgentConsent);
  const ready = aiAgentState.status === "ready";
  const status = aiAgentPending ? "Analyse en cours" :
    ready ? (aiAgentState.provider === "cloudflare" ? "IA Cloudflare prête" : "Agent local prêt") :
    aiAgentState.status === "error" ? "Erreur d’analyse" :
    configured ? (consent ? "Cloudflare autorisé · mode hybride" : "Mode local privé") : "Mode local privé";
  const consentControl = configured
    ? '<label class="ai-agent-consent"><input id="ai-agent-consent" type="checkbox" ' + (consent ? "checked" : "") + '><span>Autoriser aussi l’envoi temporaire de mes préférences générales, de mes derniers retours et des résumés des articles candidats à Cloudflare pour utiliser le modèle génératif. Sans cette case, l’analyse reste entièrement sur cet appareil.</span></label>'
    : '<p class="ai-agent-help">Le personal shopper local est actif sans compte, clé API ni transfert de données. Le modèle génératif distant n’est pas configuré ; tu peux déjà utiliser l’agent local.</p>';
  const autoControl = '<label class="ai-agent-auto"><input id="ai-agent-auto" type="checkbox" ' + (state.settings.aiAgentAutoRefresh ? "checked" : "") + '> Actualiser l’analyse après trois nouvelles décisions (localement, ou avec Cloudflare si autorisé)</label>';
  const button = '<button class="button-primary button-small" type="button" data-action="run-ai-agent" ' + (aiAgentPending ? "disabled" : "") + '>' + (aiAgentPending ? "Analyse…" : ready ? "Actualiser mes recommandations" : "Lancer mon personal shopper") + '</button>';
  const hints = ready && aiAgentState.searchHints.length
    ? '<div class="ai-agent-hints"><span>Signaux retenus :</span>' + aiAgentState.searchHints.map(function(item) { return "<span>" + esc(item) + "</span>"; }).join("") + "</div>" : "";
  const note = ready ? '<p class="ai-agent-result-note">' + aiAgentState.recommendations.length + " articles classés parmi " + aiAgentState.candidateCount + " candidats · " + (aiAgentState.provider === "cloudflare" ? "modèle génératif Cloudflare" : "analyse locale privée") + ".</p>" : "";
  return '<section class="panel ai-agent-panel" aria-label="Personal shopper IA"><div class="ai-agent-top"><div><span class="eyebrow">Ton personal shopper</span><h2>Agent IA SLEEK</h2><p>Il croise tes inspirations, ton profil, ta garde-robe et tes décisions pour sélectionner les prochaines pièces.</p></div><span class="ai-agent-status ' + (ready ? "is-ready" : aiAgentPending ? "is-loading" : "") + '">' + esc(status) + '</span></div>' +
    consentControl +
    '<div class="ai-agent-controls">' + button + autoControl + '</div>' +
    (aiAgentState.message ? '<p class="ai-agent-message">' + esc(aiAgentState.message) + '</p>' : "") + note + hints +
    '<p class="ai-agent-disclaimer">Le mode local ne transmet aucune donnée. Le mode Cloudflare est facultatif et n’est utilisé qu’après ton accord. L’agent classe uniquement des produits réels déjà présents dans SLEEK : il ne fabrique ni article, ni prix, ni disponibilité.</p>' +
    '<a class="ai-agent-guide" href="https://github.com/sopp24/SLEEK/blob/main/docs/AI-AGENT.md" target="_blank" rel="noopener noreferrer">Détails de l’agent et confidentialité ↗</a></section>';
}
function aiAgentReason(productId) {
  if (aiAgentState.status !== "ready") return "";
  const item = aiAgentState.recommendations.find(function(entry) { return entry.productId === productId; });
  return item && item.reason ? '<p class="ai-agent-product-reason"><strong>Pourquoi l’IA le propose :</strong> ' + esc(item.reason) + '</p>' : "";
}
function invalidateAiAgentResults() {
  if (aiAgentState.status !== "ready" && !aiAgentPending) return;
  aiAgentState = {
    status:"stale", recommendations:[],
    message:"Ton dernier choix a été pris en compte. Relance l’agent pour obtenir une sélection actualisée.",
    searchHints:[], candidateCount:aiAgentState.candidateCount
  };
}
function persist() {
  // Une session board/demo travaille uniquement en mémoire : aucun accès à IndexedDB ou localStorage.
  if (showcaseView) {
    updateSaveStatus("Prêt", "ok");
    return Promise.resolve({ ok:true, demo:true, persisted:false });
  }
  persistRevision += 1;
  if (persistPending) return persistPromise;

  persistPending = true;
  updateSaveStatus("Sauvegarde…", "saving");
  persistPromise = (async function() {
    let result = null;
    try {
      let savedRevision = -1;
      do {
        savedRevision = persistRevision;
        result = await saveState(state);
        if (!result.ok) {
          updateSaveStatus("Échec de la sauvegarde locale", "error");
          showToast("La sauvegarde locale a échoué. Exporte tes données avant de quitter.", false);
          return result;
        }
        state.updatedAt = result.updatedAt;
        const communityCount = communityActionCount();
        if (state.settings.communitySharing && communityConfig.enabled &&
            communityCount >= 3 && communityCount - lastCommunitySyncCount >= 3) {
          lastCommunitySyncCount = communityCount;
          refreshCommunity(false);
        }
        const agentCount = aiAgentActionCount();
        if (state.settings.aiAgentAutoRefresh && state.settings.aiAgentConsent &&
            aiAgentConfig.enabled && agentCount >= 3 &&
            agentCount - aiAgentLastActionCount >= 3) {
          if (aiAgentPending) { /* L'agent vérifiera le compteur à la fin de l'analyse. */ }
          else {
            aiAgentLastActionCount = agentCount;
            runAiAgent(false);
          }
        }
      } while (savedRevision !== persistRevision);

      updateSaveStatus(result.warning ? "Sauvegarde locale de secours" : "Données enregistrées sur cet appareil", "ok");
      return result;
    } catch (error) {
      updateSaveStatus("Échec de la sauvegarde", "error");
      showToast("Erreur de sauvegarde : " + error.message, false);
      return { ok: false, error: error.message };
    } finally {
      persistPending = false;
    }
  })();
  return persistPromise;
}
function imageMarkup(url, label, options) {
  const opts = options || {};
  const primary = safeImageUrl(url);
  if (primary) {
    const priority = opts.eager ? ' loading="eager" fetchpriority="high"' : ' loading="lazy"';
    const fallbacks = Array.isArray(opts.fallbackUrls)
      ? Array.from(new Set(opts.fallbackUrls.map(safeImageUrl).filter(candidate => candidate && candidate !== primary)))
      : [];
    const fallbackAttribute = fallbacks.length ? ' data-fallback-srcs="' + esc(JSON.stringify(fallbacks)) + '"' : "";
    return '<img class="product-photo" src="' + esc(primary) + '" alt="' + esc(label || "Photo du produit") + '"' + priority + fallbackAttribute + ' referrerpolicy="strict-origin-when-cross-origin" decoding="async">';
  }
  return '<div class="image-fallback"><span class="hanger" aria-hidden="true">⌁</span><small>Photo non renseignée</small></div>';
}
function renderPageHeading(eyebrow, title, description, actions) {
  return '<div class="page-heading"><div><span class="eyebrow">' + esc(eyebrow) + '</span><h1>' + esc(title) + '</h1><p>' + esc(description) + '</p></div><div class="heading-actions">' + (actions || "") + '</div></div>';
}
function selectOption(value, current, label) {
  return '<option value="' + esc(value) + '"' + (value === current ? " selected" : "") + ">" + esc(label || value) + "</option>";
}
function renderFilterBar(training) {
  const settings = state.settings;
  const saved = settings.savedFilters || [];
  const selectedLevel = training ? settings.trainingDiscoveryLevel : settings.discoveryLevel;
  return '<div class="discovery-filter-menu">' +
    '<button class="filter-menu-trigger" type="button" data-action="toggle-filters" aria-expanded="' + (discoveryFiltersOpen ? "true" : "false") + '" aria-controls="discovery-filter-panel"><span aria-hidden="true">☷</span><span>Filtres</span>' +
    ((settings.objective !== "Vêtements" || settings.style !== "Tous" || settings.season !== seasonFor(new Date()) || settings.maxPrice != null) ? '<i class="filter-active-dot" aria-hidden="true"></i><span class="sr-only"> (filtres actifs)</span>' : '') + '</button>' +
    '<section id="discovery-filter-panel" class="panel filter-bar' + (discoveryFiltersOpen ? ' is-open' : '') + '" aria-label="Filtres de découverte" ' + (discoveryFiltersOpen ? '' : 'hidden') + '>' +
    '<div class="field"><label for="objective-filter">Objectif</label><select id="objective-filter" data-filter="objective">' +
      OBJECTIVES.map(function(item) { return selectOption(item, settings.objective); }).join("") +
      selectOption("Tout", settings.objective, "Toutes les catégories") + '</select></div>' +
    '<div class="field"><label for="style-filter">Style</label><select id="style-filter" data-filter="style">' +
      selectOption("Tous", settings.style, "Tous les styles") + STYLES.map(function(item) { return selectOption(item, settings.style); }).join("") +
      '</select></div>' +
    '<div class="field"><label for="season-filter">Saison</label><select id="season-filter" data-filter="season">' +
      selectOption(seasonFor(new Date()), settings.season, "Saison actuelle · " + seasonFor(new Date())) +
      SEASONS.filter(function(item) { return item !== seasonFor(new Date()); }).map(function(item) { return selectOption(item, settings.season); }).join("") +
      '</select></div>' +
    '<div class="field"><label for="price-filter">Budget maximum</label><div class="price-input-wrap"><input id="price-filter" data-filter="maxPrice" type="number" min="0" step="1" value="' + (settings.maxPrice == null ? "" : esc(settings.maxPrice)) + '" placeholder="Sans limite"><span class="price-input-currency" aria-hidden="true">€</span></div></div>' +
    '<div class="field"><label for="preset-filter">Mes filtres enregistrés</label><select id="preset-filter" data-filter="preset">' +
      selectOption("", "", saved.length ? "Charger un filtre" : "Aucun filtre enregistré") +
      saved.map(function(item, index) { return selectOption(String(index), "", item.name || ("Filtre " + (index + 1))); }).join("") +
      '</select></div>' +
    '<div class="filter-footer"><label class="discovery-level"><span>Mes goûts</span><input type="range" min="0" max="100" step="1" data-filter="' + (training ? "trainingDiscoveryLevel" : "discoveryLevel") + '" value="' + esc(selectedLevel) + '"><span>Découverte</span><output id="discovery-output">' + esc(selectedLevel) + '%</output></label>' +
    '<div class="filter-tools"><button class="button-quiet button-small" type="button" data-action="save-filters">＋ Enregistrer ces filtres</button><button class="button-primary button-small" type="button" data-action="toggle-filters">Appliquer</button></div></div></section></div>';
}
const DEFAULT_DISCOVERY_FILTERS = function() { return { objective: "Vêtements", style: "Tous", season: seasonFor(new Date()), maxPrice: null }; };
function filtersAreDefault(settings) {
  const defaults = DEFAULT_DISCOVERY_FILTERS();
  return settings.objective === defaults.objective && settings.style === defaults.style &&
    settings.season === defaults.season && (settings.maxPrice == null || settings.maxPrice === "");
}
// Quand les filtres sont trop étroits : combien d'articles reviendraient en en retirant un seul ?
function relaxedFilterHints(training) {
  const current = { objective: state.settings.objective, style: state.settings.style, season: state.settings.season, maxPrice: state.settings.maxPrice };
  const attempts = [
    ["maxPrice", null, "sans limite de budget"], ["style", "Tous", "tous styles confondus"],
    ["season", "Toute saison", "toutes saisons"], ["objective", "Tout", "toutes catégories"]
  ];
  return attempts.filter(function(attempt) { return current[attempt[0]] !== attempt[1] && current[attempt[0]] != null && current[attempt[0]] !== ""; }).map(function(attempt) {
    const relaxed = Object.assign({}, current); relaxed[attempt[0]] = attempt[1];
    const count = rankProducts(state.products, state, { training: training, filters: relaxed, skipDiversify: true }).length;
    return count ? count + " article" + (count > 1 ? "s" : "") + " " + attempt[2] : "";
  }).filter(Boolean);
}
function renderEmptyProducts(training) {
  let title, body, extra = "";
  if (catalogPagePending) {
    title = "On prépare la suite";
    body = "SLEEK charge le prochain lot de produits vérifiés.";
  } else if (!state.products.length) {
    title = "Ton dressing commence ici";
    body = "Le catalogue se remplit par rotations de boutiques et se charge par pages. Tu peux aussi ajouter une fiche vérifiable manuellement.";
  } else {
    const matching = rankProducts(state.products, state, { training: training, includeSeen: true, skipDiversify: true }).length;
    if (matching) {
      title = "Tu as tout parcouru";
      body = "Tous les articles disponibles avec ces filtres ont déjà reçu une réponse. Élargis ta sélection ou reviens après la prochaine collecte.";
    } else {
      title = "Aucun article ne correspond à ces filtres";
      body = "Élargis ton budget, change de style ou sélectionne une autre saison pour relancer la découverte.";
    }
    const hints = relaxedFilterHints(training);
    if (hints.length) extra = '<p class="empty-hints">En assouplissant : ' + esc(hints.join(" · ")) + '.</p>';
  }
  const canReset = Boolean(state.products.length) && !catalogPagePending && !filtersAreDefault(state.settings);
  return '<div class="empty-state"><div class="empty-mark">＋</div><h2>' + title + '</h2><p>' + body + '</p>' + extra + '<div class="empty-actions">' +
    (canReset ? '<button class="button-secondary" type="button" data-action="reset-discovery-filters">Réinitialiser les filtres</button>' : '') +
    '<button class="button-primary" type="button" data-action="add-product">Ajouter un article</button>' +
    '<button class="button-secondary" type="button" data-action="import-catalog">Importer un catalogue JSON</button></div></div>';
}
function renderShowcaseNoMatches() {
  return '<section class="empty-state demo-complete-state" role="status">' +
    '<div class="empty-mark" aria-hidden="true">⌕</div>' +
    '<span class="eyebrow">MODE DÉMO · 10 ARTICLES</span>' +
    '<h2>Aucun article ne correspond à tes filtres</h2>' +
    '<p>La sélection de démonstration reste limitée à ses 10 articles. Réinitialise les filtres pour reprendre ton exploration.</p>' +
    '<div class="empty-actions"><button class="button-primary" type="button" data-action="reset-demo-filters">Réinitialiser les filtres</button></div>' +
    '</section>';
}
function showcaseDemoComplete() {
  if (!showcaseView || !state || !Array.isArray(state.products) || !state.products.length) return false;
  const reviewedIds = new Set();
  const collectReviewed = function(items) {
    (Array.isArray(items) ? items : []).forEach(function(item) {
      if (item && item.productId != null) reviewedIds.add(String(item.productId));
    });
  };
  collectReviewed(state.interactions && state.interactions.likes);
  collectReviewed(state.interactions && state.interactions.dislikes);
  collectReviewed(state.interactions && state.interactions.saves);
  collectReviewed(state.likedProducts);
  return state.products.every(function(product) {
    return product && reviewedIds.has(String(product.id));
  });
}
function renderShowcaseDemoComplete() {
  const count = state && Array.isArray(state.products) ? state.products.length : 10;
  return '<section class="empty-state demo-complete-state" role="status" aria-live="polite">' +
    '<div class="empty-mark" aria-hidden="true">✓</div>' +
    '<span class="eyebrow">DÉMO TERMINÉE</span>' +
    '<h2>Tu as parcouru les ' + count + ' articles de la démo !</h2>' +
    '<p>Tu es arrivé au bout de cette version de démonstration. Tes choix sont restés limités à cette session : ton dressing réel n’a pas été modifié.</p>' +
    '<div class="empty-actions"><button class="button-primary" type="button" data-action="restart-demo">Recommencer la démo</button></div>' +
    '</section>';
}
function productColorSwatch(value) {
  const key = String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
  const palette = {
    "noir":"#171717","black":"#171717","blanc":"#ffffff","white":"#ffffff",
    "ecru":"#eee9db","creme":"#eee9db","cream":"#eee9db","beige":"#d9c6a5",
    "gris":"#929292","grey":"#929292","gray":"#929292","anthracite":"#454545",
    "marron":"#76513b","brown":"#76513b","chocolat":"#563a2b","camel":"#b58a5b",
    "bordeaux":"#6b1832","burgundy":"#6b1832","rouge":"#c51d32","red":"#c51d32",
    "rose":"#d99ba9","pink":"#d99ba9","vert":"#55704d","green":"#55704d",
    "olive":"#77764a","kaki":"#77764a","bleu":"#526f91","blue":"#526f91",
    "marine":"#243a58","navy":"#243a58","bleu ciel":"#a8c9df","jaune":"#e4c75b",
    "orange":"#d9863e","violet":"#80628f","prune":"#67405f"
  };
  if (palette[key]) return palette[key];
  // « Bleu foncé », « Vert kaki », « BLEU/BLANC », « Black / Cypress » : on retient le premier mot de couleur connu.
  const words = key.split(/[^a-z]+/).filter(Boolean);
  for (let index = 0; index < words.length; index++) {
    const pair = words[index] + " " + (words[index + 1] || "");
    if (palette[pair]) return palette[pair];
    if (palette[words[index]]) return palette[words[index]];
  }
  return "#a5a5a5";
}
// Codes de composition des étiquettes (CO, PES, WO…) traduits en matières lisibles.
const MATERIAL_CODES = { co:"Coton", pes:"Polyester", pl:"Polyester", wo:"Laine", wv:"Laine vierge", ea:"Élasthanne", el:"Élasthanne", vi:"Viscose", cv:"Viscose", pa:"Polyamide", li:"Lin", se:"Soie", ac:"Acrylique", pc:"Acrylique", cmd:"Modal", md:"Modal", ly:"Lyocell", cli:"Lyocell", ws:"Cachemire", pu:"Polyuréthane" };
function readableMaterial(value) {
  const text = String(value || "").trim();
  return MATERIAL_CODES[text.toLowerCase()] || text;
}
function renderProductAttributes(product) {
  const colors = Array.isArray(product.colors) ? product.colors.filter(Boolean).slice(0, 4) : [];
  const materials = Array.isArray(product.materials) ? Array.from(new Set(product.materials.filter(Boolean).map(readableMaterial))).slice(0, 4) : [];
  if (!colors.length && !materials.length) return "";
  const groups = [];
  if (colors.length) {
    const colorValues = colors.map(function(color) {
      return '<span class="product-color-value"><i aria-hidden="true" style="background:' + productColorSwatch(color) + '"></i>' + esc(color) + '</span>';
    }).join("");
    groups.push('<div class="product-attribute-group"><strong>Couleur' + (colors.length > 1 ? 's' : '') + ' :</strong><span class="product-attribute-values">' + colorValues + '</span></div>');
  }
  if (materials.length) {
    const materialValues = materials.map(function(material) { return esc(material); }).join('<span class="attribute-separator">·</span>');
    groups.push('<div class="product-attribute-group"><strong>Matière' + (materials.length > 1 ? 's' : '') + ' :</strong><span class="product-attribute-values">' + materialValues + '</span></div>');
  }
  return '<div class="product-attributes">' + groups.join("") + '</div>';
}
function renderProductReview(product) {
  const rating = Number(product.productRating);
  const hasRating = Number.isFinite(rating) && rating > 0 && rating <= 5;
  const count = Number(product.productRatingCount);
  const ratingSource = product.productRatingSource || "Source marchand";
  const ratingText = hasRating
    ? '<p class="product-review-note"><strong>★ ' + rating.toFixed(1).replace(".", ",") + '/5</strong>' +
      (Number.isFinite(count) && count > 0 ? ' · ' + count.toLocaleString("fr-FR") + ' avis' : '') +
      ' <span>· ' + esc(ratingSource) + '</span></p>'
    : '';
  const merchantRating = Number(product.merchantRating);
  const hasMerchantRating = Number.isFinite(merchantRating) && merchantRating > 0 && merchantRating <= 5;
  const merchantCount = Number(product.merchantRatingCount);
  const merchantSource = product.merchantRatingSource || "Source marchand";
  const merchantRatingText = hasMerchantRating
    ? '<p class="product-review-note merchant-review-note"><strong>Fiabilité marchand : ★ ' + merchantRating.toFixed(1).replace(".", ",") + '/5</strong>' +
      (Number.isFinite(merchantCount) && merchantCount > 0 ? ' · ' + merchantCount.toLocaleString("fr-FR") + ' avis' : '') +
      ' <span>· ' + esc(merchantSource) + '</span></p>'
    : '';
  const verified = product.verifiedAt ? new Date(product.verifiedAt).toLocaleDateString("fr-FR") : "";
  let freshness = "";
  if (product.catalogStatus === "stale") {
    freshness = '<p class="product-freshness is-stale">Flux marchand non actualisé · fiche conservée dans ta liste</p>';
  } else if (product.sourceType === "curated") {
    freshness = '<p class="product-freshness">Prix relevé le ' + esc(verified || "5 novembre 2026") + ' · disponibilité à confirmer sur la boutique</p>';
  } else if (product.sourceType === "public-web") {
    freshness = '<p class="product-freshness">Fiche publique vérifiée le ' + esc(verified) + ' · prix et stock à confirmer sur la boutique</p>';
  }
  return ratingText + merchantRatingText + freshness;
}

async function refreshCatalogManifest(force) {
  if (!force && Date.now() - catalogLastManifestCheck < 90000) return catalogManifest;
  catalogLastManifestCheck = Date.now();
  try {
    const response = await fetch("./data/catalog-manifest.json", { cache:"no-store" });
    if (!response.ok) return catalogManifest;
    const incoming = await response.json();
    if (!incoming || !Array.isArray(incoming.pages)) return catalogManifest;
    if (!catalogManifest || incoming.generatedAt !== catalogManifest.generatedAt) {
      catalogManifest = incoming;
      // Les produits des nouvelles collectes sont append-only : recharger les pages
      // permet de récupérer les fiches récentes sans effacer l'historique local.
      catalogLoadedPages = new Set();
    } else {
      catalogManifest = incoming;
    }
  } catch (error) {
    console.warn("Manifeste du catalogue non actualisé.", error);
  }
  try {
    const response = await fetch("./data/catalog-meta.json", { cache:"no-store" });
    if (response.ok) catalogMeta = await response.json();
  } catch (error) { console.warn("Métadonnées du catalogue non actualisées.", error); }
  return catalogManifest;
}
function mergeCatalogPageProducts(items) {
  const normalizedItems = (items || []).map(normalizeProduct).filter(function(product) {
    return product.id && product.name && product.url && isMenFit(product);
  });
  const catalogById = new Map((catalogProducts || []).map(product => [product.id, product]));
  normalizedItems.forEach(product => catalogById.set(product.id, product));
  catalogProducts = Array.from(catalogById.values());

  const byIdentity = new Map();
  (state.products || []).forEach(function(product) {
    byIdentity.set(productIdentity(product), product);
  });
  let added = 0;
  normalizedItems.forEach(function(product) {
    const identity = productIdentity(product);
    const existing = byIdentity.get(identity);
    if (existing && existing.sourceType !== "public-web") return;
    if (!existing) added += 1;
    byIdentity.set(identity, product);
  });
  state.products = Array.from(byIdentity.values());
  return added;
}
async function loadCatalogPage(pageIndex) {
  if (!catalogManifest || !Array.isArray(catalogManifest.pages) || catalogPagePending) return 0;
  const page = catalogManifest.pages[pageIndex];
  if (!page || catalogLoadedPages.has(page.file)) return 0;
  catalogPagePending = true;
  try {
    const response = await fetch("./data/" + page.file.replace(/^data\//, ""), { cache:"no-store" });
    if (!response.ok) throw new Error("Page catalogue HTTP " + response.status);
    const payload = await response.json();
    const added = mergeCatalogPageProducts(payload.products || []);
    catalogLoadedPages.add(page.file);
    catalogRetryAfter = 0;
    if (added) await persist();
    return added;
  } catch (error) {
    console.warn("Chargement d’une page catalogue impossible.", error);
    catalogRetryAfter = Date.now() + 30000;
    return 0;
  } finally {
    catalogPagePending = false;
  }
}
async function loadNextCatalogPage() {
  if (!state || catalogPagePending || catalogNextPending || Date.now() < catalogRetryAfter) return false;
  catalogNextPending = true;
  let totalAdded = 0;
  try {
    await refreshCatalogManifest(false);
    if (!catalogManifest || !Array.isArray(catalogManifest.pages)) return false;
    while (true) {
      let index = catalogManifest.pages.findIndex(page => !catalogLoadedPages.has(page.file));
      if (index < 0) {
        await refreshCatalogManifest(false);
        if (!catalogManifest || !Array.isArray(catalogManifest.pages)) break;
        index = catalogManifest.pages.findIndex(page => !catalogLoadedPages.has(page.file));
      }
      if (index < 0) break;

      const added = await loadCatalogPage(index);
      totalAdded += added;
      const isDiscovering = currentView === "discover" || currentView === "training";
      if (isDiscovering && added) render();

      // En grille, un lot suffit dès qu'il apporte des fiches nouvelles.
      if (currentView === "discover" && state.settings.discoveryView === "grid" && added) break;

      // En mode swipe, continuer au-delà des lots vides ou déjà vus jusqu'à
      // ce qu'il reste un vrai tampon de propositions, ou que les pages soient épuisées.
      if (isDiscovering) {
        const available = rankProducts(state.products,state,{
          training:currentView === "training",communitySignals:communitySignals,skipDiversify:true
        }).length;
        if (available >= 8) break;
      } else if (added) {
        render();
        break;
      }
    }
    return totalAdded > 0;
  } finally {
    catalogNextPending = false;
  }
}
function maybePrefetchCatalog() {
  if (!state || (currentView !== "discover" && currentView !== "training") || catalogPagePending || catalogNextPending) return;
  const available = rankProducts(state.products,state,{
    training:currentView === "training",communitySignals:communitySignals,skipDiversify:true
  }).length;
  if (available <= 8) loadNextCatalogPage();
}

function renderCatalogStatus() {
  const liveCount = Number(catalogMeta.liveProductCount) ||
    state.products.filter(product => product.sourceType === "public-web" && product.catalogStatus === "active").length;
  const curatedCount = Number(catalogMeta.curatedProductCount) ||
    state.products.filter(product => product.sourceType === "curated").length;
  const syncedAt = catalogMeta.syncedAt ? new Date(catalogMeta.syncedAt).toLocaleString("fr-FR") : "Pas encore actualisé";
  const directoryCount = catalogDirectory.length || Number(catalogMeta.directoryCount) || 200;
  const pageCount = Number(catalogMeta.pageCount) || (catalogManifest && catalogManifest.pageCount) || 0;
  const connected = catalogMeta.status === "connected" || catalogMeta.status === "partial";
  const sourceLabel = Array.isArray(catalogMeta.sources) && catalogMeta.sources.length
    ? catalogMeta.sources.slice(0, 8).join(" · ") + (catalogMeta.sources.length > 8 ? " · +" + (catalogMeta.sources.length - 8) : "")
    : "Les boutiques accessibles seront détectées automatiquement";
  const message = connected
    ? "Dernière rotation : " + syncedAt + " · " + Number(catalogMeta.scannedSourceCount || catalogMeta.attemptedSourceCount || 0) + " boutique(s) explorée(s) sur " + directoryCount
    : "Catalogue de " + directoryCount + " enseignes en rotation ; les premières collectes sont publiées progressivement.";
  return '<section class="catalog-status panel ' + (connected ? "is-connected" : "is-pending") + '" aria-label="État du catalogue public">' +
    '<div class="catalog-status-main"><span class="eyebrow">Catalogue public multi-boutiques</span><strong>' + liveCount + ' article(s) publics exploitables</strong>' +
    '<p>' + esc(message) + '</p><small>' + esc(sourceLabel) + '</small></div><div class="catalog-status-side"><span>' +
    curatedCount + ' référence(s) éditoriale(s) · ' + pageCount + ' page(s) de catalogue</span><a class="button-quiet button-small" href="https://github.com/sopp24/SLEEK/blob/main/data/merchant-directory.json" target="_blank" rel="noopener noreferrer">Répertoire des ' + directoryCount + ' enseignes ↗</a></div></section>';
}
function renderRetailerDirectory() {
  const directoryCount = catalogDirectory.length || Number(catalogMeta.directoryCount) || 200;
  const groups = RETAILER_GROUPS.map(function(group) {
    return '<div class="retailer-group"><h3>' + esc(group.title) + '</h3><div class="retailer-links">' +
      group.items.map(function(item) {
        return '<a class="retailer-link" href="' + esc(item[1]) + '" target="_blank" rel="noopener noreferrer"><span>' + esc(item[0]) + '</span><i aria-hidden="true">↗</i></a>';
      }).join("") + '</div></div>';
  }).join("");
  const allDirectory = Array.isArray(catalogDirectory) && catalogDirectory.length
    ? Array.from(new Set(catalogDirectory.map(item => item.segment))).map(function(segment) {
        const items = catalogDirectory.filter(item => item.segment === segment);
        return '<div class="retailer-group"><h3>' + esc(segment) + '</h3><div class="retailer-links">' +
          items.map(function(item) {
            return '<a class="retailer-link" href="' + esc(item.url) + '" target="_blank" rel="noopener noreferrer"><span>' + esc(item.name) + '</span><i aria-hidden="true">↗</i></a>';
          }).join("") + '</div></div>';
      }).join("")
    : '<p class="retailer-disclaimer">Le répertoire complet des enseignes est disponible dans data/merchant-directory.json.</p>';
  return '<section class="panel retailer-directory"><div class="retailer-directory-heading"><div><span class="eyebrow">Tes sources</span><h2>Explorer les boutiques</h2>' +
    '<p>Les flux autorisés alimentent le swipe. Les ' + directoryCount + ' enseignes du répertoire sont classées par univers et par gamme de prix.</p></div>' +
    '<a class="button-quiet button-small" href="https://www.facebook.com/ads/library/?active_status=active&ad_type=ALL&country=FR" target="_blank" rel="noopener noreferrer">Meta Ad Library ↗</a></div>' +
    '<div class="retailer-groups">' + groups + '</div>' +
    '<details class="retailer-directory-expanded"><summary>Voir les ' + directoryCount + ' enseignes du répertoire</summary><div class="retailer-groups">' + allDirectory + '</div></details>' +
    '<p class="retailer-disclaimer">La Meta Ad Library donne accès à des publicités publiques, pas à ton fil publicitaire Instagram personnalisé. Les avis d’article ne sont pas assimilés à une note de fiabilité du marchand.</p></section>';
}
function renderDeckCard(product, training) {
  const imageLookup = productImageCandidates(product);
  const productImages = imageLookup.urls;
  const productImageUrl = productImages[0] || "";
  const imageDebug = esc(JSON.stringify(imageLookup.debug));
  // Certaines fiches répètent le nom du produit dans le champ marque : on affiche alors la boutique.
  const comparable = function(value) { return String(value || "").toLowerCase().replace(/\s+/g, " ").trim(); };
  const sameAsName = function(value) { return comparable(value) === comparable(product.name); };
  const brand = [product.brand, product.merchant, product.source].find(function(value) { return value && !sameAsName(value); }) || "Marque non renseignée";
  const price = formatPrice(product.price);
  const articleUrl = safeExternalUrl(product.url);
  const saved = isLiked(product.id);
  const originalLink = articleUrl
    ? '<a class="product-original-link" href="' + esc(articleUrl) + '" target="_blank" rel="noopener noreferrer"><span>Voir l’article original</span><i aria-hidden="true">↗</i></a>'
    : '<button class="product-original-link" type="button" data-action="details" data-id="' + esc(product.id) + '"><span>Voir la fiche produit</span><i aria-hidden="true">↗</i></button>';
  return '<div class="deck-card-wrap" id="active-product-wrap"><article class="product-card" id="active-product-card" data-product-id="' + esc(product.id) + '" data-image-url="' + esc(productImageUrl) + '" data-image-debug="' + imageDebug + '" role="group" tabindex="0" aria-labelledby="active-product-title" aria-describedby="deck-keyboard-hint deck-touch-hint" aria-keyshortcuts="ArrowLeft ArrowRight ArrowDown Control+Z Meta+Z">' +
    '<div class="product-visual">' + imageMarkup(productImageUrl, product.name, {eager:true,fallbackUrls:productImages.slice(1)}) + '</div>' +
    '<div class="swipe-tint" aria-hidden="true"></div>' +
    '<div class="swipe-stamp swipe-stamp-nope" aria-hidden="true">NON</div><div class="swipe-stamp swipe-stamp-like" aria-hidden="true">OUI</div><div class="swipe-stamp swipe-stamp-save" aria-hidden="true">AJOUTÉ</div>' +
    '<div class="product-info"><div class="product-copy">' +
      '<h2 class="product-title" id="active-product-title">' + esc(product.name) + '</h2>' +
      '<div class="product-brand-price"><span>' + esc(brand) + '</span><i aria-hidden="true">•</i><strong>' + esc(price) + '</strong></div>' +
    '</div>' + renderProductAttributes(product) +
    '<div class="product-card-links">' + originalLink + '</div></div>' +
    '</article>' +
    '<div class="deck-actions" aria-label="Actions sur cet article">' +
    '<button class="deck-action deck-action-undo" type="button" data-action="undo" ' + (state.interactions.lastAction ? "" : "disabled") + ' aria-label="Annuler la dernière action" title="Annuler la dernière action"><img class="deck-action-icon" src="./assets/rewind.webp" alt="" aria-hidden="true" draggable="false"></button>' +
    '<button class="deck-action deck-action-no" type="button" data-action="vote" data-vote="no" data-id="' + esc(product.id) + '" aria-label="Passer" title="Passer"><img class="deck-action-icon" src="./assets/cross.webp" alt="" aria-hidden="true" draggable="false"></button>' +
    '<button class="deck-action deck-action-save' + (saved ? ' is-selected' : '') + '" type="button" data-action="save-list" data-id="' + esc(product.id) + '" aria-label="' + (saved ? 'Déjà dans ma liste' : 'Ajouter à ma liste') + '" aria-pressed="' + String(saved) + '" title="' + (saved ? 'Dans ma liste' : 'Ajouter à ma liste') + '"><img class="deck-action-icon" src="./assets/star.webp" alt="" aria-hidden="true" draggable="false"></button>' +
    '<button class="deck-action deck-action-yes" type="button" data-action="vote" data-vote="yes" data-id="' + esc(product.id) + '" aria-label="J’aime" title="J’aime"><img class="deck-action-icon" src="./assets/fav.webp" alt="" aria-hidden="true" draggable="false"></button>' +
    '<button class="deck-action deck-action-share" type="button" data-action="share-product" data-id="' + esc(product.id) + '" aria-label="Partager cet article" title="Partager"><img class="deck-action-icon" src="./assets/share.webp" alt="" aria-hidden="true" draggable="false"></button>' +
    '</div>' +
    '<p class="deck-hint deck-hint-desktop" id="deck-keyboard-hint">← Passer · ↓ Ajouter à ma liste · → J’aime · Entrée : détails · ⌘/Ctrl + Z : annuler</p>' +
    '<p class="deck-hint deck-hint-touch" id="deck-touch-hint" aria-hidden="true">Glisse à gauche ou à droite · Vers le bas pour ajouter à ta liste</p>' +
    '</div>';
}
function renderGridCards(products, options) {
  const opts = options || {};
  if (!products.length) return renderEmptyProducts(false);
  return '<div class="product-grid">' + products.map(function(product) {
    const liked = isLiked(product.id);
    return '<article class="grid-card"><button class="grid-image" type="button" data-action="details" data-id="' + esc(product.id) + '" aria-label="Voir la fiche produit : ' + esc(product.name) + '" title="Voir les détails">' +
      productImageMarkup(product, product.name) + '</button><div class="grid-content"><span class="product-brand">' + esc(product.brand || "Marque non renseignée") + '</span>' +
      '<h3 class="product-title">' + esc(product.name) + '</h3>' + aiAgentReason(product.id) + '<div class="product-meta"><span>' + esc(product.merchant || product.source) + '</span><i class="meta-dot"></i><span>' + esc(product.objective) + '</span></div>' +
      '<div class="grid-bottom"><span class="grid-price">' + esc(formatPrice(product.price)) + '</span><div class="grid-actions">' +
      '<button class="mini-icon-button" type="button" data-action="details" data-id="' + esc(product.id) + '" aria-label="Voir les détails">↗</button>' +
      (opts.wardrobe ? '<button class="mini-icon-button" type="button" data-action="remove-favorite" data-id="' + esc(product.id) + '" aria-label="Retirer de ma liste">−</button>' :
        '<button class="mini-icon-button ' + (liked ? "is-liked" : "") + '" type="button" data-action="' + (liked ? "remove-favorite" : "save-list") + '" data-id="' + esc(product.id) + '" aria-label="' + (liked ? "Retirer de ma liste" : "Ajouter à ma liste") + '">' + (liked ? "♥" : "♡") + '</button>') +
      '</div></div></div></article>';
  }).join("") + '</div>';
}
function renderDiscover(training) {
  const locallyRanked = rankProducts(state.products, state, deckRankOptions(training));
  let products = aiAgentState.status === "ready"
    ? diversifyProducts(orderProductsByAgent(locallyRanked, aiAgentState.recommendations), {
        seed: SESSION_SEED + ":" + decisionHistory(state).length, exploration: 0, limit: 40,
        history: decisionHistory(state).map(function(event) { return { product: event.product, at: event.at }; })
      })
    : locallyRanked;
  // Le produit d’ouverture est fixé uniquement pour la première carte de la démo.
  // Dès la première action (oui/non/favori), le classement normal reprend la main.
  if (showcaseView && showcaseFeaturedProductId && !state.interactions.lastAction) {
    const featuredIndex = products.findIndex(function(product) {
      return String(product.id) === String(showcaseFeaturedProductId);
    });
    if (featuredIndex > 0) {
      products = [products[featuredIndex]].concat(products.slice(0, featuredIndex), products.slice(featuredIndex + 1));
    }
  }
  deckPreviewProducts = products.slice(1, 4);
  const yesCount = state.interactions.likes.length;
  const savedCount = state.likedProducts.length;
  const rejected = state.interactions.dislikes.length;
  // Le board desktop reprend la présentation classique de la page Découvrir :
  // carte produit claire et actions sous la fiche. Le layout app reste actif ailleurs.
  const desktopBoardShowcase = showcaseView === "discover" &&
    !document.body.classList.contains("showcase-embed--mobile");
  const heading = training
    ? renderPageHeading("Élargis ton univers", "Entraînement", "Explore volontairement de nouvelles coupes, matières et associations. Tes réponses Oui et Non affinent le profil, sans ajout automatique à ta liste.", '<button class="button-secondary" type="button" data-view="discover">Retour à Découvrir</button>')
    : "";
  const appToolbar = !training
    ? '<div class="discovery-app-toolbar"><div class="discovery-app-controls">' + renderFilterBar(false) + '</div></div>'
    : "";
  const body = products.length ? renderDeckCard(products[0],training) : (showcaseView ? (showcaseDemoComplete() ? renderShowcaseDemoComplete() : renderShowcaseNoMatches()) : renderEmptyProducts(training));
  const trainingFilter = training ? renderFilterBar(true) : "";
  const trainingExtras = training
    ? '<div class="deck-topline"><span><strong>Exploration active</strong> · ' + products.length + ' article(s) à découvrir</span><span>Nouveauté prioritaire</span></div>' +
      '<aside class="deck-aside"><section class="panel aside-card"><h2 class="aside-title">Ton évolution <span>en direct</span></h2>' +
      '<p>Chaque décision affine ton profil. Une consultation reste un signal léger ; tes réponses Oui et Non comptent davantage.</p>' +
      '<div class="aside-stat"><div class="stat-box"><strong>' + yesCount + '</strong><small>Oui</small></div><div class="stat-box"><strong>' + rejected + '</strong><small>Non</small></div><div class="stat-box"><strong>' + savedCount + '</strong><small>Dans ma liste</small></div></div></section>' +
      '<section class="panel aside-card"><h2 class="aside-title">Équilibre du moment <span>' + esc(state.settings.trainingDiscoveryLevel) + '% découverte</span></h2>' +
      '<p>Le mode Entraînement donne plus de poids à la nouveauté pour élargir ton terrain de jeu.</p></section></aside>' +
      '<section class="panel training-pins-panel' + (trainingPinsExpanded ? ' is-expanded' : '') + '" id="training-pins"><div class="training-pins-heading"><span class="eyebrow">Tes références visuelles</span><h2>Pins Pinterest</h2><p>Les épingles synchronisées nourrissent ton exploration. Choisis-en une pour composer une tenue.</p></div>' + renderInspirations() +
      (Math.min(pinterestPinCards().length, 80) > TRAINING_PINS_PREVIEW ? '<div class="training-pins-more"><button class="button-secondary" type="button" data-action="toggle-training-pins" aria-expanded="' + String(trainingPinsExpanded) + '" aria-controls="training-pins">' + (trainingPinsExpanded ? 'Réduire la liste des épingles' : 'Afficher toutes les épingles (' + Math.min(pinterestPinCards().length, 80) + ')') + '</button></div>' : '') + '</section>' +
      renderCatalogStatus() + renderRetailerDirectory() + renderAiAgentPanel()
    : "";
  const appPresentation = !training && !desktopBoardShowcase;
  return '<div class="discovery-page' + (appPresentation ? ' discovery-page--app' : '') + '">' +
    (training ? heading + trainingFilter : appToolbar) +
    '<div class="discovery-layout discovery-layout--swipe"><section class="deck-column">' +
    (training ? trainingExtras.split('<aside')[0] : "") + body + '</section>' +
    (training ? '<div class="training-support">' + trainingExtras.slice(trainingExtras.indexOf('<aside')) + '</div>' : "") +
    '</div></div>';
}
function renderWardrobe() {
  const heading = renderPageHeading("Tes pièces retenues", "Ma garde-robe", "Tous tes coups de cœur au même endroit. Retirer un favori ne crée pas de rejet dans ton profil de style.", '<button class="button-primary" type="button" data-action="add-product">＋ Ajouter un article</button>');
  const wardrobeFilters = state.settings.wardrobeFilters || { objective: "Tout", style: "Tous", season: "Toute saison", maxPrice: null };
  const favorites = state.likedProducts.map(function(item) { return productById(item.productId); }).filter(Boolean).filter(function(product) { return isMenFit(product) && matchesFilters(product, wardrobeFilters); });
  const sorted = favorites.slice().sort(function(a, b) {
    const sort = state.settings.wardrobeSort || "recent";
    if (sort === "price-asc") return (a.price == null ? Infinity : a.price) - (b.price == null ? Infinity : b.price);
    if (sort === "price-desc") return (b.price == null ? -Infinity : b.price) - (a.price == null ? -Infinity : a.price);
    if (sort === "name") return a.name.localeCompare(b.name, "fr");
    const dateA = state.likedProducts.find(function(item) { return item.productId === a.id; });
    const dateB = state.likedProducts.find(function(item) { return item.productId === b.id; });
    return new Date(dateB ? dateB.addedAt : 0) - new Date(dateA ? dateA.addedAt : 0);
  });
  const cards = renderGridCards(sorted, { wardrobe: true });
  return heading + '<div class="toolbar"><div class="toolbar-left"><input class="search-input" type="search" data-search="wardrobe" placeholder="Nom, marque, matière, couleur…" aria-label="Rechercher dans ma garde-robe"></div>' +
    '<div class="toolbar-right"><select data-wardrobe-filter="objective" aria-label="Filtrer par catégorie">' + selectOption("Tout", wardrobeFilters.objective, "Toutes catégories") + OBJECTIVES.map(function(item) { return selectOption(item, wardrobeFilters.objective); }).join("") + '</select>' +
    '<select data-wardrobe-filter="style" aria-label="Filtrer par style">' + selectOption("Tous", wardrobeFilters.style, "Tous les styles") + STYLES.map(function(item) { return selectOption(item, wardrobeFilters.style); }).join("") + '</select>' +
    '<select data-wardrobe-filter="season" aria-label="Filtrer par saison">' + selectOption("Toute saison", wardrobeFilters.season) + SEASONS.filter(function(item) { return item !== "Toute saison"; }).map(function(item) { return selectOption(item, wardrobeFilters.season); }).join("") + '</select>' +
    '<input type="number" min="0" step="1" data-wardrobe-filter="maxPrice" aria-label="Prix maximum" placeholder="Prix max €" value="' + (wardrobeFilters.maxPrice == null ? "" : esc(wardrobeFilters.maxPrice)) + '">' +
    '<span class="result-count" aria-live="polite">' + favorites.length + ' pièce' + (favorites.length > 1 ? 's' : '') + '</span><select data-sort="wardrobe" aria-label="Trier les favoris">' +
    selectOption("recent", state.settings.wardrobeSort || "recent", "Ajouts récents") + selectOption("price-asc", state.settings.wardrobeSort || "recent", "Prix croissant") +
    selectOption("price-desc", state.settings.wardrobeSort || "recent", "Prix décroissant") + selectOption("name", state.settings.wardrobeSort || "recent", "Nom") + '</select></div></div>' +
    '<div id="wardrobe-grid">' + (favorites.length ? cards : state.likedProducts.length ? '<div class="empty-state"><div class="empty-mark" aria-hidden="true">⌕</div><h2>Aucune pièce ne correspond à ces filtres</h2><p>Ta garde-robe contient ' + state.likedProducts.length + ' article' + (state.likedProducts.length > 1 ? 's' : '') + ', mais aucun ne passe la catégorie, le style, la saison ou le prix choisis.</p><div class="empty-actions"><button class="button-primary" type="button" data-action="reset-wardrobe-filters">Réinitialiser les filtres</button></div></div>' : '<div class="empty-state"><div class="empty-mark">♡</div><h2>Ta garde-robe est encore vide</h2><p>Les articles que tu ajoutes à ta liste dans Découvrir apparaîtront ici. Tu peux aussi ajouter un produit manuellement.</p><div class="empty-actions"><button class="button-primary" type="button" data-view="discover">Commencer à découvrir</button><button class="button-secondary" type="button" data-action="add-product">Ajouter un article</button></div></div>') + '</div>';
}
function pinterestPinCards() {
  const remote = (pinterestFeed.pins || []).filter(isMenswearPin).map(function(pin) {
    const id = String(pin.id);
    return {
      id: id, pinId: id, title: [pin.title, pin.description, pin.altText].map(function(value) { return String(value || "").trim(); }).find(Boolean) || "Épingle Pinterest",
      description: pin.description || pin.altText || "",
      imageUrl: pin.imageUrl || "", sourceUrl: pin.pinUrl || "https://www.pinterest.com/pin/" + encodeURIComponent(id) + "/",
      visualAnalysis: pin.visualAnalysis || null, visualMatch: pin.visualMatch || null, tags: inferPinterestTags(pin), importedAt: pin.createdAt || null,
      fromFeed: true, origin: "Pinterest", kind: "outfit"
    };
  });
  const local = (state.inspirations || []).filter(function(pin) { return pin.source === "Pinterest" && isMenswearPin(pin); }).map(function(pin) {
    return Object.assign({ origin: "Pinterest", kind: "outfit" }, pin);
  });
  const seen = new Set();
  return remote.concat(local).filter(function(pin) {
    const key = pin.pinId || pin.sourceUrl || pin.id;
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
// ——— Analyse visuelle « type Google Lens » : pièces détectées sur la photo et fiches qui leur ressemblent ———
const LENS_TYPE_LABELS = { "t-shirt":"T-shirt", "débardeur":"Débardeur", chemise:"Chemise", polo:"Polo", pull:"Pull", cardigan:"Cardigan",
  sweat:"Sweat", hoodie:"Hoodie", veste:"Veste", blazer:"Blazer", blouson:"Blouson", surchemise:"Surchemise", manteau:"Manteau",
  trench:"Trench", doudoune:"Doudoune", parka:"Parka", costume:"Veste de costume", jean:"Jean", pantalon:"Pantalon", chino:"Chino",
  cargo:"Cargo", short:"Short", baskets:"Baskets", mocassins:"Mocassins", derbies:"Derbies", bottes:"Bottes", sandales:"Sandales",
  casquette:"Casquette", bonnet:"Bonnet", chapeau:"Chapeau", sac:"Sac", ceinture:"Ceinture", "écharpe":"Écharpe", lunettes:"Lunettes" };
function lensRegionLabel(region) {
  return LENS_TYPE_LABELS[region.type] || outfitSlotLabel(region.slot);
}
function lensSafeColor(value) {
  return /^#[0-9a-f]{6}$/i.test(String(value || "")) ? value : "#777777";
}
// Fiches proposables pour une zone : seulement des articles actifs du catalogue chargé, jamais de fiche inventée.
function lensMatchProducts(region, limit) {
  const seen = new Set();
  return (Array.isArray(region.matches) ? region.matches : []).map(function(entry) { return productById(entry[0]); })
    .filter(function(product) {
      if (!product || seen.has(product.id) || product.catalogStatus === "stale" || product.catalogStatus === "expired" || product.availabilityStatus === "out_of_stock") return false;
      if (product.expiresAt && Date.parse(product.expiresAt) <= Date.now()) return false;
      seen.add(product.id);
      return true;
    }).slice(0, limit || 3);
}
// Repères posés sur la photo du Pin, recalculés pour un affichage « object-fit: cover » de ratio `frameAspect`.
function lensHotspots(pin, frameAspect) {
  const visual = pin && pin.visualMatch;
  if (!visual || !Array.isArray(visual.regions) || !visual.aspect) return "";
  const imageAspect = Number(visual.aspect), frame = Number(frameAspect) || 1;
  return visual.regions.filter(function(region) { return Array.isArray(region.box) && region.box.length === 4 && lensMatchProducts(region, 1).length; }).map(function(region) {
    let x = region.box[0] + region.box[2] / 2, y = region.box[1] + region.box[3] / 2;
    if (imageAspect < frame) y = y * frame / imageAspect - (frame / imageAspect - 1) / 2;
    else x = x * imageAspect / frame - (imageAspect / frame - 1) / 2;
    if (x < .04 || x > .96 || y < .04 || y > .96) return "";
    const label = lensRegionLabel(region) + (region.color ? " " + region.color : "");
    return '<span class="lens-hotspot" style="left:' + (x * 100).toFixed(1) + '%;top:' + (y * 100).toFixed(1) + '%" title="' + esc(label) + '"><span class="sr-only">' + esc(label) + '</span></span>';
  }).join("");
}
function renderLensPieces(pin, options) {
  const visual = pin && pin.visualMatch;
  if (!visual || !Array.isArray(visual.regions) || !visual.regions.length) return "";
  const opts = options || {};
  const order = { upper:0, dress:1, lower:2, shoes:3, hat:4, bag:5, belt:6, scarf:7, sunglasses:8 };
  const rank = function(region) { return Object.prototype.hasOwnProperty.call(order, region.key) ? order[region.key] : 9; };
  const rows = visual.regions.slice().sort(function(a,b) { return rank(a) - rank(b); }).map(function(region) {
    const matches = lensMatchProducts(region, opts.limit || 3);
    const thumbs = matches.map(function(product) {
      return '<button class="lens-match" type="button" data-action="details" data-id="' + esc(product.id) + '" aria-label="' + esc("Article ressemblant : " + product.name + (product.price != null ? ", " + formatPrice(product.price) : "")) + '" title="' + esc(product.name) + '">' + productImageMarkup(product, product.name) + '</button>';
    }).join("");
    return '<li class="lens-piece"><span class="lens-swatch" style="--swatch:' + lensSafeColor(region.hex) + '" aria-hidden="true"></span>' +
      '<span class="lens-piece-label"><strong>' + esc(lensRegionLabel(region)) + '</strong>' + (region.color ? ' <span>' + esc(region.color) + '</span>' : '') +
      (thumbs ? '' : '<small class="lens-no-match">Aucun article assez proche dans le catalogue</small>') + '</span>' +
      (thumbs ? '<span class="lens-matches">' + thumbs + '</span>' : '') + '</li>';
  }).join("");
  return '<div class="lens-pieces"><small>' + esc(opts.title || "Repéré sur la photo · articles ressemblants") + '</small><ul>' + rows + '</ul></div>';
}
function renderPinterestPieceAnalysis(pin) {
  // L'analyse photo (segmentation + comparaison d'images) remplace la liste textuelle quand elle est disponible.
  const lens = renderLensPieces(pin);
  if (lens) return lens;
  const visual = pin && pin.visualAnalysis;
  const pieces = visualPieces(visual).slice(0,12);
  if (!pieces.length) return "";
  const labels = {outerwear:"Veste / manteau",top:"Haut",bottom:"Bas",shoes:"Chaussures",accessory:"Accessoire"};
  const rows = pieces.map(function(piece) {
    const slot = piece.slot || productSlot({name:piece.type || ""});
    const attributes = [piece.type,piece.color,piece.material,piece.cut,piece.pattern]
      .concat(Array.isArray(piece.details) ? piece.details : []).filter(Boolean);
    const description = Array.from(new Set(attributes)).join(" · ");
    return '<span><strong>' + esc(labels[slot] || "Pièce") + ' :</strong> ' + esc(description || piece.type || "Détail visible") + '</span>';
  });
  return '<div class="inspiration-piece-analysis"><small>Pièces repérées dans la photo</small><div class="inspiration-tags">' + rows.join("") + '</div></div>';
}
function renderInspirations() {
  const items = pinterestPinCards().slice(0,80);
  const unseen = items.filter(function(item) {
    return item.fromFeed && !(state.seenPinterestPins || []).includes(String(item.pinId));
  });
  const lastSync = pinterestFeed.lastSync ? new Date(pinterestFeed.lastSync).toLocaleString("fr-FR") : "Aucune synchronisation réussie";
  const heading = renderPageHeading("Tes inspirations de style", "Pinterest", "Les épingles synchronisées et celles que tu ajoutes servent à apprendre tes préférences et à composer des tenues.",
    '<a class="button-secondary" href="' + esc(PINTEREST_BOARD_URL) + '" target="_blank" rel="noopener noreferrer">Ouvrir mon tableau ↗</a><button class="button-primary" type="button" data-action="add-inspiration">＋ Ajouter un Pin</button>');
  const cards = items.length ? '<div class="inspiration-grid">' + items.map(function(item) {
    const seen = item.fromFeed && (state.seenPinterestPins || []).includes(String(item.pinId));
    const newBadge = item.fromFeed && !seen ? '<span class="pin-new-badge">NOUVEAU</span>' : '';
    const sourceLabel = "Pinterest · " + (item.importedAt ? new Date(item.importedAt).toLocaleDateString("fr-FR") : "Ajout manuel");
    const link = safeExternalUrl(item.sourceUrl)
      ? '<a class="button-quiet button-small" data-mark-seen-on-open="' + esc(item.pinId || item.id) + '" href="' + esc(safeExternalUrl(item.sourceUrl)) + '" target="_blank" rel="noopener noreferrer">Voir le Pin ↗</a>'
      : '<span class="button-quiet button-small">Pin ajouté manuellement</span>';
    return '<article class="inspiration-card"><div class="inspiration-image">' + imageMarkup(item.imageUrl,item.title) + lensHotspots(item, 4 / 4.6) + newBadge + '</div><div class="inspiration-copy"><strong>' + esc(item.title || "Inspiration Pinterest") + '</strong><small>' + esc(sourceLabel) + '</small>' +
      '<div class="inspiration-tags">' + (item.tags || []).slice(0,8).map(function(tag) { return '<span>' + esc(tag) + '</span>'; }).join("") + '</div>' +
      renderPinterestPieceAnalysis(item) +
      '<div class="grid-bottom">' + link +
      (item.fromFeed && !seen ? '<button class="button-secondary button-small" type="button" data-action="mark-pin-seen" data-id="' + esc(item.pinId) + '">Marquer comme vu</button>' : '') +
      (item.kind !== "detail" ? '<button class="button-primary button-small pin-compose-button" type="button" data-action="use-pin-outfit" data-id="' + esc(item.pinId || item.id) + '"><span aria-hidden="true">✦</span> Composer la tenue</button>' : '') +
      '</div></div></article>';
  }).join("") + '</div>' : '<div class="empty-state"><div class="empty-mark">⌁</div><h2>Aucune épingle Pinterest chargée</h2><p>Synchronise ton tableau mode ou ajoute directement une inspiration pour commencer à personnaliser tes propositions.</p><div class="empty-actions"><a class="button-primary" href="' + esc(PINTEREST_BOARD_URL) + '" target="_blank" rel="noopener noreferrer">Ouvrir mon tableau Pinterest ↗</a><button class="button-secondary" type="button" data-action="add-inspiration">Ajouter un Pin</button></div></div>';
  const pinterestStatus = pinterestFeed.privacy === "PUBLIC"
    ? "Tableau Pinterest synchronisé"
    : "En attente de la prochaine synchronisation Pinterest";
  return heading +
    '<div class="pinterest-status-strip"><div><strong>' + items.length + '</strong><span>épingle(s) disponibles</span><strong>' + unseen.length + '</strong><span>nouvelle(s) épingle(s)</span></div><div><small>' + esc(pinterestStatus) + '</small><small>Dernière synchronisation : ' + esc(lastSync) + '</small></div></div>' +
    '<div class="source-note pinterest-notice">Les photos, descriptions et caractéristiques visuelles des Pins servent à personnaliser les propositions. Les inspirations ne sont pas présentées comme des articles marchands et ne reçoivent jamais de faux prix ou liens.</div>' +
    cards;
}
function outfitPinKey(pin) {
  return String(pin && (pin.pinId || pin.id || pin.sourceUrl || pin.pinUrl) || "");
}
function getOutfitFilters() {
  const saved = state.settings.outfitFilters || {};
  const fallbackStyles = state.settings.style && state.settings.style !== "Tous"
    ? [state.settings.style]
    : (state.profile.preferredStyles || []);
  return {
    styles:Array.isArray(saved.styles) ? saved.styles : fallbackStyles,
    season:saved.season || "Toute saison",
    maxPrice:saved.maxPrice == null || saved.maxPrice === "" ? null : Number(saved.maxPrice)
  };
}
function renderOutfitFilters() {
  const filters = getOutfitFilters();
  const selected = new Set(filters.styles);
  return '<section class="panel outfit-filter-panel">' +
    '<div class="outfit-filter-heading"><div><span class="eyebrow">Personnalise les propositions</span><strong>Quels looks te correspondent ?</strong><small>Chaque look part d’une de tes épingles Pinterest.</small></div>' +
    '<button class="button-quiet button-small" type="button" data-action="reset-outfit-filters">Réinitialiser</button></div>' +
    '<div class="outfit-filter-row"><div class="outfit-style-filter"><span class="outfit-filter-label">Styles</span><div class="outfit-style-options">' +
    STYLES.map(function(style) {
      return '<label class="outfit-style-option' + (selected.has(style) ? ' is-selected' : '') + '"><input type="checkbox" data-outfit-style value="' + esc(style) + '"' + (selected.has(style) ? ' checked' : '') + '><span>' + esc(style) + '</span></label>';
    }).join("") +
    '</div></div><div class="outfit-extra-filters"><div class="field"><label for="outfit-season">Saison</label><select id="outfit-season" data-outfit-filter="season">' +
    selectOption("Toute saison",filters.season) + SEASONS.filter(function(item) { return item !== "Toute saison"; }).map(function(item) { return selectOption(item,filters.season); }).join("") +
    '</select></div><div class="field outfit-budget-field"><label for="outfit-budget">Budget total du look</label><div class="price-input-wrap"><input id="outfit-budget" data-outfit-filter="maxPrice" type="number" min="0" step="1" value="' + (filters.maxPrice == null ? "" : esc(filters.maxPrice)) + '" placeholder="Sans limite"><span class="price-input-currency" aria-hidden="true">€</span></div></div></div></div>' +
    '<p class="field-hint outfit-filter-note">Les pièces sont choisies d’après tes épingles, ton profil, tes tailles et ce budget.</p>' +
    '</section>';
}
function renderOutfitProposalCard(idea) {
  const pin = idea.pin;
  const pinId = outfitPinKey(pin);
  const savedOutfit = (state.savedOutfits || []).some(function(item) { return item.pinId === pinId; });
  const feedback = state.outfitFeedback && state.outfitFeedback[pinId] && state.outfitFeedback[pinId].vote || "";
  const summary = pin.visualAnalysis && pin.visualAnalysis.summary || pin.description || "";
  const productPreviews = idea.items.slice(0,3).map(function(entry) {
    return '<div class="outfit-proposal-piece">' + productImageMarkup(entry.product,entry.product.name) + '</div>';
  }).join("");
  const tags = idea.tags.slice(0,5).map(function(tag) { return '<span>' + esc(tag) + '</span>'; }).join("");
  const missingLabels = (idea.missingSlots || []).map(outfitSlotLabel).join(", ");
  const total = idea.totalPrice == null ? "Prix total à confirmer" : formatPrice(idea.totalPrice);
  return '<article class="panel outfit-proposal-card">' +
    '<button class="outfit-proposal-open" type="button" data-action="show-outfit" data-id="' + esc(pinId) + '" aria-label="Voir la tenue ' + esc(pin.title || "inspirée de Pinterest") + '">' +
    '<div class="outfit-proposal-image">' + imageMarkup(pin.imageUrl,pin.title || summary || "Inspiration Pinterest") + '<span class="outfit-source-pill">Pinterest</span><span class="outfit-piece-count">' + idea.items.length + ' pièces</span></div>' +
    '<div class="outfit-proposal-copy"><span class="eyebrow">' + esc(idea.tags.slice(0,2).join(" · ") || "Inspiration de ton tableau") + '</span><h2>' + esc(pin.title || "Une silhouette à adopter") + '</h2>' +
    (summary ? '<p>' + esc(String(summary).slice(0,130)) + '</p>' : '') +
    '<div class="inspiration-tags">' + tags + '</div><div class="outfit-proposal-preview">' + productPreviews + '</div>' +
    '<div class="outfit-proposal-meta"><strong>' + esc(total) + '</strong><span>' + idea.items.length + ' articles associés</span></div>' +
    (missingLabels ? '<small class="outfit-missing-note">À compléter : ' + esc(missingLabels) + '</small>' : '<small class="outfit-missing-note is-complete">✓ Les 3 pièces essentielles sont réunies</small>') +
    '</div></button>' +
    '<div class="outfit-proposal-actions">' +
    '<button class="button-primary button-small" type="button" data-action="show-outfit" data-id="' + esc(pinId) + '">Voir la tenue <span aria-hidden="true">↗</span></button>' +
    (savedOutfit ? '<span class="outfit-saved-label">✓ Dans Mes tenues</span>' : '<button class="button-secondary button-small" type="button" data-action="save-full-outfit" data-id="' + esc(pinId) + '">♡ Enregistrer le look</button>') +
    '<div class="outfit-quick-feedback"><button type="button" data-action="rate-outfit" data-id="' + esc(pinId) + '" data-vote="yes" aria-label="J’aime ce style" aria-pressed="' + String(feedback === "yes") + '" class="' + (feedback === "yes" ? "is-selected" : "") + '">✓</button><button type="button" data-action="rate-outfit" data-id="' + esc(pinId) + '" data-vote="no" aria-label="Ce style ne me plaît pas" aria-pressed="' + String(feedback === "no") + '" class="' + (feedback === "no" ? "is-selected" : "") + '">×</button></div>' +
    '</div></article>';
}
function renderSavedOutfitCard(saved, pinsById) {
  const referencePin = pinsById.get(saved.pinId) || (isMenswearPin(saved.reference) ? saved.reference : null);
  if (!referencePin) return "";
  const pin = referencePin;
  const products = (saved.productIds || []).map(productById).filter(Boolean);
  return '<article class="panel outfit-proposal-card outfit-saved-card">' +
    '<button class="outfit-proposal-open" type="button" data-action="open-saved-outfit" data-id="' + esc(saved.pinId) + '">' +
    '<div class="outfit-proposal-image">' + imageMarkup(pin.imageUrl || saved.imageUrl,pin.title || saved.title || "Tenue enregistrée") + '<span class="outfit-source-pill">Favori</span><span class="outfit-piece-count">' + products.length + ' pièces</span></div>' +
    '<div class="outfit-proposal-copy"><span class="eyebrow">Enregistrée le ' + esc(saved.savedAt ? new Date(saved.savedAt).toLocaleDateString("fr-FR") : "—") + '</span><h2>' + esc(pin.title || saved.title || "Ma tenue") + '</h2>' +
    '<div class="outfit-proposal-preview">' + products.slice(0,3).map(function(product) { return '<div class="outfit-proposal-piece">' + productImageMarkup(product,product.name) + '</div>'; }).join("") + '</div>' +
    '<div class="outfit-proposal-meta"><strong>' + esc(products.length + " articles dans ta garde-robe") + '</strong><span>Tenue sauvegardée</span></div></div></button>' +
    '<div class="outfit-proposal-actions"><button class="button-primary button-small" type="button" data-action="open-saved-outfit" data-id="' + esc(saved.pinId) + '">Ouvrir la tenue ↗</button>' +
    '<button class="button-quiet button-small" type="button" data-action="remove-saved-outfit" data-id="' + esc(saved.pinId) + '">Retirer des favoris</button></div></article>';
}
function renderOutfits() {
  const pinterestPins = pinterestPinCards().filter(function(pin) { return pin.origin === "Pinterest" && pin.kind !== "detail" && pin.imageUrl; });
  const pinsById = new Map(pinterestPins.map(function(pin) { return [outfitPinKey(pin),pin]; }));
  const wardrobe = state.likedProducts.map(function(item) { return productById(item.productId); }).filter(Boolean);
  const dislikedIds = (state.interactions.dislikes || []).map(function(item) { return item.productId; });
  const feedbacks = state.outfitFeedback && typeof state.outfitFeedback === "object" ? state.outfitFeedback : {};
  const filters = getOutfitFilters();
  const ideas = buildOutfitIdeas(pinterestPins,wardrobe,state.products,dislikedIds,feedbacks,{
    styles:filters.styles,season:filters.season,maxPrice:filters.maxPrice,profile:state.profile
  }).filter(function(idea) { return idea.items.length >= 2; });
  currentOutfitIdeas = ideas;
  if (state.selectedPinterestPin) {
    ideas.sort(function(a,b) {
      const selected = String(state.selectedPinterestPin);
      return Number(outfitPinKey(b.pin) === selected) - Number(outfitPinKey(a.pin) === selected);
    });
  }
  const savedOutfits = (Array.isArray(state.savedOutfits) ? state.savedOutfits : []).filter(function(saved) {
    return pinsById.has(String(saved.pinId || "")) || isMenswearPin(saved.reference);
  });
  const savedView = state.settings.outfitLibraryView === "saved";
  const feedbackValues = Object.values(feedbacks);
  const approvedCount = feedbackValues.filter(function(item) { return item && item.vote === "yes"; }).length;
  const rejectedCount = feedbackValues.filter(function(item) { return item && item.vote === "no"; }).length;
  const heading = renderPageHeading("Des looks guidés par tes inspirations", "Tenues", "Chaque proposition part d’un Pin Pinterest, puis sélectionne des pièces du catalogue et de ta garde-robe selon ton style, tes préférences et ton budget.",
    '<a class="button-secondary" href="' + esc(PINTEREST_BOARD_URL) + '" target="_blank" rel="noopener noreferrer">Voir Pinterest ↗</a>');
  const tabs = '<div class="outfit-library-tabs" role="tablist" aria-label="Tenues proposées et favorites">' +
    '<button type="button" role="tab" data-action="toggle-outfit-library" data-view-mode="discover" aria-selected="' + String(!savedView) + '" class="' + (!savedView ? "is-active" : "") + '">Suggestions <span>' + ideas.length + '</span></button>' +
    '<button type="button" role="tab" data-action="toggle-outfit-library" data-view-mode="saved" aria-selected="' + String(savedView) + '" class="' + (savedView ? "is-active" : "") + '">Mes tenues <span>' + savedOutfits.length + '</span></button></div>';
  if (savedView) {
    return heading + tabs + (savedOutfits.length
      ? '<div class="outfit-proposal-grid">' + savedOutfits.slice().sort(function(a,b) { return new Date(b.savedAt || 0) - new Date(a.savedAt || 0); }).map(function(saved) { return renderSavedOutfitCard(saved,pinsById); }).join("") + '</div>'
      : '<div class="empty-state"><div class="empty-mark">♡</div><h2>Pas encore de tenue favorite</h2><p>Ouvre un look dans « Suggestions », puis enregistre la tenue complète. Ses pièces rejoindront aussi ta garde-robe.</p><div class="empty-actions"><button class="button-primary" type="button" data-action="toggle-outfit-library" data-view-mode="discover">Découvrir les tenues</button></div></div>');
  }
  if (!pinterestPins.length) {
    return heading + tabs + '<div class="empty-state"><div class="empty-mark">⌁</div><h2>Aucune inspiration Pinterest disponible</h2><p>Les propositions de tenues sont exclusivement générées depuis les épingles Pinterest synchronisées ou ajoutées manuellement dans tes inspirations. </p><div class="empty-actions"><button class="button-primary" type="button" data-view="training">Voir mes inspirations Pinterest</button><a class="button-secondary" href="' + esc(PINTEREST_BOARD_URL) + '" target="_blank" rel="noopener noreferrer">Ouvrir Pinterest ↗</a></div></div>';
  }
  const intro = '<div class="outfit-intro panel"><div><strong>' + ideas.length + ' look(s) correspondant aux critères</strong><p>' +
    (filters.styles.length ? "Styles : " + esc(filters.styles.join(", ")) + " · " : "Tous les styles · ") +
    esc(filters.season) + (filters.maxPrice == null ? " · Sans budget maximum" : " · " + esc(formatPrice(filters.maxPrice)) + " maximum par tenue") +
    '</p><div class="outfit-feedback-summary"><span>' + approvedCount + ' style(s) aimé(s)</span><span>' + rejectedCount + ' à éviter</span></div></div><button class="button-secondary button-small" type="button" data-view="wardrobe">Voir mes vêtements · ' + wardrobe.length + '</button></div>';
  const visibleIdeas = ideas.slice(0,outfitsVisibleCount);
  const cards = visibleIdeas.map(renderOutfitProposalCard).join("");
  const moreOutfits = ideas.length > visibleIdeas.length
    ? '<div class="outfits-more"><p>' + visibleIdeas.length + ' looks affichés sur ' + ideas.length + '</p><button class="button-secondary" type="button" data-action="show-more-outfits">Afficher ' + Math.min(OUTFITS_PAGE_SIZE,ideas.length - visibleIdeas.length) + ' looks de plus</button></div>' : '';
  const noMatches = '<div class="empty-state"><div class="empty-mark">✦</div><h2>Aucune composition ne passe ces critères</h2><p>Essaie un autre style, une autre saison ou un budget plus souple. Les inspirations restent exclusivement issues de Pinterest.</p><button class="button-secondary" type="button" data-action="reset-outfit-filters">Élargir les critères</button></div>';
  return heading + tabs + renderOutfitFilters() + intro +
    (ideas.length ? '<div class="outfit-proposal-grid">' + cards + '</div>' + moreOutfits : noMatches);
}
function outfitSlotLabel(slot) {
  return ({top:"Haut",bottom:"Bas",shoes:"Chaussures",outerwear:"Veste / manteau",accessory:"Accessoire"})[slot] || "Pièce";
}
function openOutfitDetail(idea) {
  if (!idea || !idea.pin) return;
  const pin = idea.pin;
  const pinId = outfitPinKey(pin);
  const items = (idea.items || []).filter(function(entry) { return entry && entry.product; });
  const existingFavorite = (state.savedOutfits || []).find(function(item) { return item.pinId === pinId; });
  const isSaved = Boolean(existingFavorite);
  const totalAmount = outfitTotalPrice(items);
  const total = totalAmount == null ? "Prix total à confirmer" : formatPrice(totalAmount);
  const summary = pin.visualAnalysis && pin.visualAnalysis.summary || pin.description || "";
  const missingLabels = (idea.missingSlots || []).map(outfitSlotLabel).join(", ");
  const slides = items.map(function(entry,index) {
    const product = entry.product;
    const liked = isLiked(product.id);
    const url = safeExternalUrl(product.url);
    return '<article class="outfit-carousel-card" data-outfit-slide="' + index + '">' +
      '<div class="outfit-carousel-image">' + productImageMarkup(product,product.name) + '<span class="outfit-carousel-slot">' + esc(outfitSlotLabel(entry.slot)) + '</span>' +
      (entry.visual >= .55 ? '<span class="outfit-visual-match is-strong">Très proche de la photo</span>' : entry.visual >= .3 ? '<span class="outfit-visual-match">Proche de la photo</span>' : '') + '<span class="outfit-carousel-index">' + (index+1) + ' / ' + items.length + '</span></div>' +
      '<div class="outfit-carousel-copy"><span class="product-brand">' + esc(product.brand || product.merchant || "Marque non renseignée") + '</span><h3>' + esc(product.name) + '</h3>' +
      '<strong class="outfit-carousel-price">' + esc(formatPrice(product.price)) + '</strong><p>' + esc(product.description || (product.colors || []).join(" · ") || "Fiche produit enregistrée dans le catalogue.") + '</p>' +
      '<div class="outfit-carousel-actions">' +
      (liked ? '<span class="outfit-in-wardrobe">✓ Dans Vêtements</span>' : '<button class="button-primary button-small" type="button" data-action="save-outfit-piece" data-id="' + esc(product.id) + '" data-pin-id="' + esc(pinId) + '">＋ Ajouter à Vêtements</button>') +
      '<button class="button-secondary button-small" type="button" data-action="details" data-id="' + esc(product.id) + '">Détails</button>' +
      (url ? '<a class="button-quiet button-small" href="' + esc(url) + '" target="_blank" rel="noopener noreferrer">Boutique ↗</a>' : '') +
      '</div></div></article>';
  }).join("");
  modalRoot.innerHTML = '<div class="modal-backdrop outfit-modal-backdrop"><section class="modal modal-wide outfit-detail-modal" role="dialog" aria-modal="true" aria-labelledby="outfit-detail-title" data-modal-content>' +
    '<div class="modal-head outfit-detail-head"><div class="outfit-detail-reference">' + imageMarkup(pin.imageUrl,pin.title || "Inspiration Pinterest") +
    '<div><span class="eyebrow">Inspiration Pinterest</span><h2 id="outfit-detail-title">' + esc(pin.title || "Une tenue inspirée de ton tableau") + '</h2>' +
    (summary ? '<p>' + esc(String(summary).slice(0,220)) + '</p>' : '') +
    '<div class="inspiration-tags">' + (idea.tags || []).slice(0,6).map(function(tag) { return '<span>' + esc(tag) + '</span>'; }).join("") + '</div>' +
    '<strong class="outfit-detail-total">' + esc(total) + '</strong>' +
    renderLensPieces(pin, { limit: 4, title: "Repéré sur la photo · autres articles ressemblants" }) +
    (missingLabels ? '<p class="outfit-missing-note">Pièces essentielles à compléter : ' + esc(missingLabels) + '.</p>' : '<p class="outfit-missing-note is-complete">✓ Haut, bas et chaussures réunis</p>') +
    '</div></div>' +
    '<button class="close-button" type="button" data-action="close-modal" aria-label="Fermer">×</button></div>' +
    '<div class="outfit-detail-toolbar"><div><strong>Les pièces de ce look</strong><small>' + items.length + ' article(s) · fais défiler pour les découvrir</small></div><div class="outfit-carousel-controls">' +
    '<button type="button" data-action="outfit-carousel-prev" aria-label="Articles précédents">‹</button><button type="button" data-action="outfit-carousel-next" aria-label="Articles suivants">›</button></div></div>' +
    (items.length ? '<div class="outfit-product-carousel" id="outfit-product-carousel">' + slides + '</div>' : '<div class="empty-state"><h2>Aucune pièce disponible</h2><p>Le catalogue ne contient pas encore d’article suffisamment proche de cette inspiration.</p></div>') +
    '<div class="outfit-detail-footer"><p>Enregistrer le look ajoute la tenue à <strong>Mes tenues</strong> et chaque article à <strong>Vêtements</strong>. Tu peux aussi ne garder que certaines pièces.</p>' +
    (isSaved ? '<button class="button-secondary" type="button" data-action="remove-saved-outfit" data-id="' + esc(pinId) + '">Retirer de Mes tenues</button>' :
      '<button class="button-primary" type="button" data-action="save-full-outfit" data-id="' + esc(pinId) + '"' + (items.length < 2 ? " disabled" : "") + '>♡ Enregistrer toute la tenue</button>') +
    '</div></section></div>';
  const backdrop = modalRoot.querySelector(".modal-backdrop");
  backdrop.addEventListener("click",function(event) { if(event.target === backdrop) closeModal(); });
  attachImageFallbacks(modalRoot);
  focusModal();
}
function saveOutfitPiece(productId, pinId) {
  const product = productById(productId);
  if (!product) return;
  if (isLiked(productId)) { showToast("Cette pièce est déjà dans Vêtements",false); return; }
  const createdAt = new Date().toISOString();
  state.likedProducts.push({productId:productId,addedAt:createdAt});
  state.interactions.saves = Array.isArray(state.interactions.saves) ? state.interactions.saves : [];
  state.interactions.saves.push({productId:productId,createdAt:createdAt,view:"outfits"});
  state.interactions.lastAction = {productId:productId,action:"save",createdAt:createdAt};
  persist();
  render();
  const idea = currentOutfitIdeas.find(item => outfitPinKey(item.pin) === String(pinId));
  if (idea) openOutfitDetail(idea);
  showToast("Pièce ajoutée à Vêtements",true);
}
function saveFullOutfit(pinId) {
  const idea = currentOutfitIdeas.find(item => outfitPinKey(item.pin) === String(pinId));
  if (!idea || !idea.items || idea.items.length < 2) return;
  state.savedOutfits = Array.isArray(state.savedOutfits) ? state.savedOutfits : [];
  if (state.savedOutfits.some(item => item.pinId === String(pinId))) {
    showToast("Cette tenue est déjà dans Mes tenues",false);
    return;
  }
  const savedAt = new Date().toISOString();
  const productIds = [];
  let addedCount = 0;
  idea.items.forEach(function(entry) {
    const product = entry.product;
    if (!product || productIds.includes(product.id)) return;
    productIds.push(product.id);
    if (!isLiked(product.id)) {
      state.likedProducts.push({productId:product.id,addedAt:savedAt});
      state.interactions.saves = Array.isArray(state.interactions.saves) ? state.interactions.saves : [];
      state.interactions.saves.push({productId:product.id,createdAt:savedAt,view:"outfits"});
      addedCount += 1;
    }
  });
  state.savedOutfits.push({
    pinId:String(pinId),title:idea.pin.title || "Tenue Pinterest",description:idea.pin.description || "",
    imageUrl:idea.pin.imageUrl || "",sourceUrl:idea.pin.sourceUrl || "",
    tags:idea.tags || [],productIds:productIds,savedAt:savedAt
  });
  state.interactions.lastAction = null;
  persist();
  render();
  const updatedIdea = currentOutfitIdeas.find(item => outfitPinKey(item.pin) === String(pinId)) || idea;
  openOutfitDetail(updatedIdea);
  showToast("Tenue ajoutée à Mes tenues et " + addedCount + " pièce(s) ajoutée(s) à Vêtements",false);
}
function openSavedOutfit(pinId) {
  const saved = (state.savedOutfits || []).find(item => item.pinId === String(pinId));
  if (!saved) return;
  const liveIdea = currentOutfitIdeas.find(item => outfitPinKey(item.pin) === String(pinId));
  const pin = liveIdea && liveIdea.pin || Object.assign({
    id:saved.pinId,pinId:saved.pinId,origin:"Pinterest",kind:"outfit"
  },saved.reference || {},{
    title:saved.title,imageUrl:saved.imageUrl,description:saved.description,sourceUrl:saved.sourceUrl
  });
  const products = (saved.productIds || []).map(productById).filter(Boolean);
  const idea = liveIdea ? Object.assign({},liveIdea,{items:products.map(product => ({
    product,slot:productSlot(product),isSaved:true
  }))}) : {
    pin:pin,tags:saved.tags || [],items:products.map(product => ({product,slot:productSlot(product),isSaved:true}))
  };
  openOutfitDetail(idea);
}
function removeSavedOutfit(pinId) {
  state.savedOutfits = (state.savedOutfits || []).filter(item => item.pinId !== String(pinId));
  persist();
  render();
  closeModal();
  showToast("Tenue retirée de Mes tenues ; les pièces restent dans Vêtements",false);
}
function scrollOutfitCarousel(direction) {
  const track = modalRoot.querySelector("#outfit-product-carousel");
  if (!track) return;
  const slide = track.querySelector(".outfit-carousel-card");
  const distance = slide ? slide.getBoundingClientRect().width + 14 : track.clientWidth * .8;
  track.scrollBy({left:direction * distance,behavior:"smooth"});
}
function renderProfile() {
  const profile = state.profile;
  const sizes = profile.sizes || {};
  return renderPageHeading("Personnalisation", "Mon profil", "Décris librement tes préférences. Tous les champs sont facultatifs ; une fois enregistrés, ils influencent le classement des prochaines pièces.", "") +
    '<form id="profile-form"><section class="panel section-panel"><h2 class="section-title">Mes tailles</h2><div class="form-grid three">' +
    profileField("Tops", "size-tops", sizes.tops) + profileField("Bas", "size-bottoms", sizes.bottoms) + profileField("Vestes & manteaux", "size-outerwear", sizes.outerwear) +
    profileField("Chaussures", "size-shoes", sizes.shoes) + profileField("Sous-vêtements", "size-underwear", sizes.underwear) + '</div></section>' +
    '<section class="panel section-panel"><h2 class="section-title">Mes préférences</h2><div class="preference-columns">' +
    preferenceField("Marques appréciées", "favoriteBrands", profile.favoriteBrands) + preferenceField("Marques à éviter", "excludedBrands", profile.excludedBrands) +
    preferenceField("Couleurs préférées", "preferredColors", profile.preferredColors) + preferenceField("Couleurs à éviter", "excludedColors", profile.excludedColors) +
    preferenceField("Matières appréciées", "preferredMaterials", profile.preferredMaterials) + preferenceField("Matières à éviter", "excludedMaterials", profile.excludedMaterials) +
    preferenceField("Coupes préférées", "preferredCuts", profile.preferredCuts) + preferenceField("Coupes à éviter", "excludedCuts", profile.excludedCuts) +
    preferenceField("Styles favoris", "preferredStyles", profile.preferredStyles) + '</div></section>' +
    '<section class="panel section-panel"><h2 class="section-title">Confort & silhouette</h2><div class="form-grid">' +
    '<div class="field"><label for="profile-comfort">Confort souhaité</label><select id="profile-comfort" name="comfort">' + ["Sans préférence","Confort prioritaire","Équilibré","Structure et maintien"].map(function(item) { return selectOption(item, profile.comfort); }).join("") + '</select></div>' +
    '<div class="field"><label for="profile-fit">Coupe préférée</label><select id="profile-fit" name="fit">' + ["Sans préférence","Ample","Ajustée","Classique","Oversized","Variable selon la pièce"].map(function(item) { return selectOption(item, profile.fit); }).join("") + '</select></div></div>' +
    '<div class="field" style="margin-top:15px"><label for="profile-notes">Notes personnelles</label><textarea id="profile-notes" name="notes" placeholder="Ce que tu recherches, ce que tu souhaites éviter…">' + esc(profile.notes) + '</textarea></div>' +
    '<div class="form-actions"><button class="button-primary" type="submit">Enregistrer mon profil</button><button class="button-quiet" type="button" data-action="reset-profile">Réinitialiser mes goûts appris</button></div></section></form>';
}
function profileField(label, name, value) {
  return '<div class="field"><label for="' + name + '">' + esc(label) + '</label><input id="' + name + '" name="' + name + '" value="' + esc(value) + '" placeholder="Non renseigné"></div>';
}
function preferenceField(label, name, values) {
  const fieldId = "pref-" + String(name).replace(/[^a-z0-9_-]/gi, "");
  return '<div class="preference-block"><h3><label for="' + esc(fieldId) + '">' + esc(label) + '</label></h3><div class="field"><input id="' + esc(fieldId) + '" name="' + esc(name) + '" value="' + esc((values || []).join(", ")) + '" placeholder="Sépare les valeurs par des virgules" autocomplete="off"></div></div>';
}
function renderDiscoveryInsights() {
  const yesCount = state.interactions.likes.length;
  const rejectedCount = state.interactions.dislikes.length;
  const savedCount = state.likedProducts.length;
  const level = state.settings.discoveryLevel;
  return '<section class="discovery-insights-settings"><div class="discovery-insights-heading"><span class="eyebrow">Coulisses de Découvrir</span><h2>Ton expérience de découverte</h2><p>Retrouve ici tes statistiques, le fonctionnement du personal shopper, l’état du catalogue et les boutiques disponibles.</p></div>' +
    '<div class="discovery-insights-grid"><section class="panel aside-card"><h2 class="aside-title">Ton évolution <span>en direct</span></h2>' +
    '<p>Chaque décision affine ton profil. Une consultation reste un signal léger ; tes réponses Oui et Non comptent davantage.</p>' +
    '<div class="aside-stat"><div class="stat-box"><strong>' + yesCount + '</strong><small>Oui</small></div><div class="stat-box"><strong>' + rejectedCount + '</strong><small>Non</small></div><div class="stat-box"><strong>' + savedCount + '</strong><small>Dans ma liste</small></div></div></section>' +
    '<section class="panel aside-card"><h2 class="aside-title">Équilibre du moment <span>' + esc(level) + '% découverte</span></h2>' +
    '<p>Le curseur mélange tes goûts identifiés et des propositions plus inattendues. Ajuste-le depuis les filtres de Découvrir.</p></section></div>' +
    '<div class="source-note">Le classement combine ton profil, tes votes, les caractéristiques des Pins Pinterest analysés, la fraîcheur du catalogue et les avis d’article vérifiables. Les notes d’article ne représentent pas la fiabilité globale du marchand.</div>' +
    renderAiAgentPanel() + renderCatalogStatus() + renderRetailerDirectory() +
    '</section>';
}
function renderSettings() {
  const updated = state.updatedAt ? new Date(state.updatedAt).toLocaleString("fr-FR") : "Pas encore enregistrée";
  const lastPinterestSync = pinterestFeed.lastSync ? new Date(pinterestFeed.lastSync).toLocaleString("fr-FR") : "Aucune synchronisation réussie";
  const pinterestStatus = pinterestFeed.privacy === "PUBLIC" ? "Tableau public détecté" : "Connexion à configurer";
  const publicCount = Number(catalogMeta.liveProductCount) ||
    state.products.filter(product => product.sourceType === "public-web" && product.catalogStatus === "active").length;
  const storeCount = Number(catalogMeta.sourceCount) || 0;
  const syncText = catalogMeta.syncedAt ? new Date(catalogMeta.syncedAt).toLocaleString("fr-FR") : "Pas encore lancée";
  const communityConfigured = communityConfig.enabled && communityConfig.apiKey && communityConfig.projectId;
  const communityLabel = state.settings.communitySharing ? communityStatus : "Partage désactivé";
  return renderPageHeading("Contrôle & confidentialité", "Réglages", "Gère tes inspirations, le catalogue multi-boutiques et les données utilisées pour personnaliser tes propositions.", "") +
    '<section class="panel section-panel"><h2 class="section-title">Pinterest · mon tableau mode</h2><div class="connector-item pinterest-connector"><div><strong>Pinterest</strong><small>' + esc(pinterestStatus) + '</small></div><p>Ton tableau Pinterest sopppx24/mode est ta référence de style principale. Ses nouvelles épingles sont récupérées automatiquement une fois par jour.</p><a class="button-secondary button-small" href="' + esc(PINTEREST_BOARD_URL) + '" target="_blank" rel="noopener noreferrer">Ouvrir le tableau ↗</a></div>' +
    '<p class="field-hint">Dernière synchronisation : ' + esc(lastPinterestSync) + '</p><div class="form-actions"><a class="button-secondary button-small" href="https://github.com/sopp24/SLEEK/actions/workflows/pinterest-daily.yml" target="_blank" rel="noopener noreferrer">Suivi des synchronisations ↗</a><a class="button-quiet button-small" href="https://github.com/sopp24/SLEEK/blob/main/docs/PINTEREST.md" target="_blank" rel="noopener noreferrer">Guide Pinterest ↗</a></div></section>' +
    '<section class="panel section-panel"><h2 class="section-title">Catalogue gratuit multi-boutiques</h2><div class="connector-item"><div><strong>' + (catalogMeta.status === "connected" ? "Exploration terminée" : catalogMeta.status === "partial" ? "Certaines boutiques accessibles" : "Prêt à explorer les sources publiques") + '</strong><small>' + publicCount + ' fiche(s) produit publique(s) · ' + storeCount + ' boutique(s) productive(s)</small></div><p>SLEEK explore un répertoire de boutiques françaises et internationales, sans compte éditeur, affiliation, abonnement ni clé API payante. Le robot respecte robots.txt et importe uniquement les pages publiques qui exposent un prix en euros, une photo HTTPS et un lien produit exploitable. Les boutiques qui bloquent l’accès restent consultables par leurs liens officiels.</p><p class="field-hint">Dernière exploration : ' + esc(syncText) + '</p><p class="field-hint">Boutiques ayant fourni des produits : ' + esc((catalogMeta.sources || []).join(" · ") || "En attente du premier passage") + '</p><div class="form-actions"><a class="button-secondary button-small" href="https://github.com/sopp24/SLEEK/actions/workflows/refresh-public-catalog.yml" target="_blank" rel="noopener noreferrer">Suivi de l’exploration ↗</a><a class="button-quiet button-small" href="https://github.com/sopp24/SLEEK/blob/main/docs/SOURCES.md" target="_blank" rel="noopener noreferrer">Liste des sources & limites ↗</a></div></section>' +
    '<section class="panel section-panel"><h2 class="section-title">Recommandations communautaires</h2><div class="connector-item"><div><strong>' + (communityConfigured ? "Firebase gratuit configuré" : "Configuration gratuite facultative") + '</strong><small>' + esc(communityLabel) + '</small></div><p>Avec ton accord, SLEEK compare des étiquettes générales de goûts et des identifiants hachés de fiches publiques aimées ou refusées par d’autres membres. Cela aide à recommander les mêmes articles aux profils proches. Aucun nom, e-mail, taille, budget, historique brut, URL de produit ou lien Pinterest n’est envoyé. Attention : ces identifiants ne sont pas chiffrés ; un membre qui connaît le code peut les rapprocher du catalogue public et déduire certains articles évalués. Sans Firebase, ton apprentissage individuel reste local.</p><label class="field-hint settings-checkbox" style="display:flex;align-items:center;gap:10px;margin-top:12px"><input id="community-sharing" type="checkbox" ' + (state.settings.communitySharing ? "checked" : "") + '> J’accepte de partager mes goûts et des identifiants d’articles évalués</label><div class="form-actions"><a class="button-quiet button-small" href="https://github.com/sopp24/SLEEK/blob/main/docs/COMMUNITY.md" target="_blank" rel="noopener noreferrer">Guide Firebase gratuit & confidentialité ↗</a></div></div></section>' +
    '<section class="panel section-panel"><h2 class="section-title">Fiabilité et avis</h2><p class="field-hint">SLEEK conserve séparément les notes d’un produit et les avis concernant une boutique. Les notes sont affichées uniquement lorsqu’elles sont publiées dans une source produit autorisée. Les scores Trustpilot, Google, Avis Vérifiés, Trusted Shops et Custplace ne sont jamais inventés ni extraits par contournement.</p></section>' +
    '<section class="panel section-panel"><h2 class="section-title">Publicités Instagram</h2><p class="field-hint">L’application ne peut pas lire ton fil publicitaire personnalisé. La Meta Ad Library permet uniquement de consulter des campagnes publiques. Les produits repérés manuellement peuvent être ajoutés à tes inspirations ou à ton catalogue.</p><div class="form-actions"><a class="button-secondary button-small" href="https://www.facebook.com/ads/library/?active_status=active&ad_type=ALL&country=FR" target="_blank" rel="noopener noreferrer">Ouvrir Meta Ad Library ↗</a></div></section>' +
    '<section class="panel section-panel"><h2 class="section-title">Sauvegarde des données</h2><div class="source-note">' + esc(getPersistenceNotice()) + '</div>' +
    '<div class="form-grid" style="margin-top:16px"><div class="preference-block"><h3>État local</h3><p class="field-hint">Dernière modification : ' + esc(updated) + '</p><p class="field-hint">Produits : ' + state.products.length + ' · Articles dans ma liste : ' + state.likedProducts.length + ' · Décisions Oui : ' + state.interactions.likes.length + ' · Décisions Non : ' + state.interactions.dislikes.length + '</p></div>' +
    '<div class="preference-block"><h3>Copie de sécurité</h3><p class="field-hint">Exporte régulièrement ton fichier JSON. Il contient tes articles, préférences, votes, avis sur les tenues et Pins ajoutés manuellement.</p><div class="form-actions"><button class="button-primary button-small" type="button" data-action="export">Exporter mes données</button><button class="button-secondary button-small" type="button" data-action="import-backup">Importer une sauvegarde</button></div></div></div>' +
    '<input id="backup-file" type="file" accept=".json,application/json" hidden></section>' +
    '<section class="panel section-panel"><h2 class="section-title">Catalogue personnel</h2><p class="field-hint">Les compléments de tenues proviennent uniquement de fiches produit vérifiables ou de tes importations manuelles.</p><div class="form-actions"><button class="button-secondary" type="button" data-action="import-catalog">Importer un catalogue JSON</button></div><input id="catalog-file" type="file" accept=".json,application/json" hidden></section>' +
    '<section class="panel section-panel"><h2 class="section-title">Zone sensible</h2><p class="field-hint">La réinitialisation supprime les données enregistrées sur cet appareil. Exporte d’abord une copie de sécurité.</p><div class="form-actions"><button class="button-danger button-small" type="button" data-action="delete-data">Supprimer toutes mes données locales</button></div></section>' + renderDiscoveryInsights();
}
// render() reconstruit tout le contenu : on rend le focus à l'élément qui l'avait (carte, bouton d'action, filtre)
// pour que la navigation au clavier ne reparte pas du début de la page après chaque décision.
function attrSelector(name, value) { return "[" + name + '="' + String(value).replace(/["\\]/g, "\\$&") + '"]'; }
function captureFocus() {
  const element = document.activeElement;
  if (!element || element === main || !main.contains(element)) return null;
  if (element.id) return "#" + (window.CSS && CSS.escape ? CSS.escape(element.id) : element.id);
  const data = element.dataset || {};
  if (data.filter) return attrSelector("data-filter", data.filter);
  if (data.action) {
    // Les boutons du paquet gardent leur rôle d'une carte à l'autre ; ailleurs (grille, listes) l'identifiant distingue les boutons.
    const inDeck = Boolean(element.closest(".deck-actions"));
    return attrSelector("data-action", data.action) + (data.vote ? attrSelector("data-vote", data.vote) : "") + (data.id && !inDeck ? attrSelector("data-id", data.id) : "");
  }
  return null;
}
function restoreFocus(selector) {
  if (!selector) return;
  let target = null;
  try { target = main.querySelector(selector); } catch (error) { target = null; }
  if (target && !target.disabled && typeof target.focus === "function") target.focus({ preventScroll: true });
}
// Un dialogue ouvert reçoit le focus (premier champ ou bouton), faute de quoi le clavier reste derrière la fenêtre.
function focusModal() {
  const dialog = modalRoot.querySelector('[role="dialog"]');
  if (!dialog) return;
  dialog.setAttribute("tabindex", "-1");
  const first = dialog.querySelector('input:not([type="hidden"]):not([disabled]),select:not([disabled]),textarea:not([disabled]),a[href],button:not([disabled])');
  window.requestAnimationFrame(function() { (first || dialog).focus({ preventScroll: true }); });
}
// Précharge les photos des trois prochaines cartes pour qu'elles s'affichent sans attente après chaque décision.
function preloadDeckImages() {
  if (currentView !== "discover" && currentView !== "training") return;
  deckPreviewProducts.forEach(function(product) {
    const url = productImageCandidates(product).urls[0];
    if (!url || preloadedDeckImages.has(url) || /^data:/i.test(url)) return;
    const image = new Image();
    image.referrerPolicy = "strict-origin-when-cross-origin";
    image.decoding = "async";
    image.src = url;
    preloadedDeckImages.set(url, image);
    if (preloadedDeckImages.size > 24) preloadedDeckImages.delete(preloadedDeckImages.keys().next().value);
  });
}
// render() est protégé contre la réentrance : retirer un champ modifié du DOM déclenche parfois un dernier « change »
// qui rappellerait render() au beau milieu du remplacement du contenu (erreur « node to be removed »).
let rendering = false, renderQueued = false, renderTimer = 0, panelPressUntil = 0;
function render() {
  clearTimeout(renderTimer);
  if (rendering) { renderQueued = true; return; }
  rendering = true;
  try { renderNow(); } finally { rendering = false; }
  if (renderQueued) { renderQueued = false; render(); }
}
function deferRender(delay) {
  clearTimeout(renderTimer);
  renderTimer = setTimeout(render, delay);
}
function renderNow() {
  const focusedSelector = captureFocus();
  document.body.classList.toggle("is-discovery-app", currentView === "discover");
  document.querySelectorAll("[data-view]").forEach(function(button) {
    const isActive = button.dataset.view === currentView;
    button.classList.toggle("is-active", isActive);
    if (isActive) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  });
  const count = document.querySelector("#wardrobe-count");
  if (count) count.textContent = String(state.likedProducts.length);
  const wardrobeCountMobile = document.querySelector("#wardrobe-count-mobile");
  if (wardrobeCountMobile) { wardrobeCountMobile.textContent = String(state.likedProducts.length); wardrobeCountMobile.hidden = !state.likedProducts.length; }
  const outfitCount = document.querySelector("#outfit-count");
  if (outfitCount) { outfitCount.textContent = String((state.savedOutfits || []).length); outfitCount.hidden = !(state.savedOutfits || []).length; }
  const outfitCountMobile = document.querySelector("#outfit-count-mobile");
  if (outfitCountMobile) { outfitCountMobile.textContent = String((state.savedOutfits || []).length); outfitCountMobile.hidden = !(state.savedOutfits || []).length; }
  if (currentView === "wardrobe") main.innerHTML = renderWardrobe();
  else if (currentView === "training") main.innerHTML = renderDiscover(true);
  else if (currentView === "outfits") main.innerHTML = renderOutfits();
  else if (currentView === "profile") main.innerHTML = renderProfile();
  else if (currentView === "settings") main.innerHTML = renderSettings();
  else main.innerHTML = renderDiscover(false);
  attachImageFallbacks(main);
  attachSwipe();
  restoreFocus(focusedSelector);
  preloadDeckImages();
  maybePrefetchCatalog();
  main.querySelectorAll("[data-mark-seen-on-open]").forEach(function(link) {
    link.addEventListener("click", function() {
      const pinId = String(link.dataset.markSeenOnOpen || "");
      state.seenPinterestPins = Array.isArray(state.seenPinterestPins) ? state.seenPinterestPins : [];
      if (pinId && !state.seenPinterestPins.includes(pinId)) {
        state.seenPinterestPins.push(pinId);
        persist();
      }
    });
  });
  if (!showcaseView && state && state.settings.aiAgentAutoRefresh && !aiAgentPending &&
      (currentView === "discover" || currentView === "training")) {
    const actionCount = aiAgentActionCount();
    if (actionCount - aiAgentLastActionCount >= 3) {
      aiAgentLastActionCount = actionCount;
      runAiAgent(false);
    }
  }
}
function showToast(message, undoAvailable) {
  toastRoot.innerHTML = '<div class="toast"><span>' + esc(message) + '</span>' +
    (undoAvailable ? '<button type="button" data-action="undo">Annuler</button>' : "") + '</div>';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(function() { toastRoot.innerHTML = ""; }, 5000);
}
function animateDeckDecision(productId, action) {
  if (deckActionPending) return;
  const card = document.querySelector("#active-product-card");
  if (!card || card.dataset.productId !== String(productId)) {
    if (action === "save") saveToList(productId);
    else vote(productId, action);
    return;
  }
  deckActionPending = true;
  const directionClass = action === "yes" ? "is-like" : action === "no" ? "is-nope" : "is-save";
  card.classList.remove("is-dragging", "swipe-preview-like", "swipe-preview-nope", "swipe-preview-save");
  card.classList.add("is-committing", directionClass);
  card.style.removeProperty("transform");
  card.style.removeProperty("border-color");
  card.style.removeProperty("--swipe-tint-opacity");
  window.setTimeout(function() {
    deckActionPending = false;
    if (action === "save") saveToList(productId);
    else vote(productId, action);
  }, 340);
}
function vote(productId, value) {
  const product = productById(productId);
  if (!product || hasRated(productId)) return;
  invalidateAiAgentResults();
  undoPinnedId = null; undoChain = 0;
  const event = { productId: productId, createdAt: new Date().toISOString(), view: currentView };
  if (value === "yes" || value === "like") {
    state.interactions.likes.push(event);
  } else {
    state.interactions.dislikes.push(event);
  }
  state.interactions.lastAction = { productId: productId, action: value, createdAt: event.createdAt };
  state.learnedPreferences = deriveLearnedPreferences(state);
  persist();
  render();
}
function saveToList(productId) {
  const product = productById(productId);
  if (!product || isLiked(productId)) return;
  invalidateAiAgentResults();
  undoPinnedId = null; undoChain = 0;
  const createdAt = new Date().toISOString();
  state.likedProducts.push({ productId: productId, addedAt: createdAt });
  state.interactions.saves = Array.isArray(state.interactions.saves) ? state.interactions.saves : [];
  state.interactions.saves.push({ productId: productId, createdAt: createdAt, view: currentView });
  state.interactions.lastAction = { productId: productId, action: "save", createdAt: createdAt };
  persist();
  render();
}
async function shareProduct(productId) {
  const product = productById(productId);
  if (!product) return;
  const url = safeExternalUrl(product.url);
  const description = [product.brand || product.merchant, formatPrice(product.price)].filter(Boolean).join(" · ");
  const shareData = {
    title: product.name,
    text: [product.name, description].filter(Boolean).join(" — "),
    url: url || window.location.href
  };
  if (navigator.share) {
    try {
      await navigator.share(shareData);
      showToast("Article partagé", false);
      return;
    } catch (error) {
      if (error && error.name === "AbortError") return;
    }
  }
  try {
    const copyValue = url || shareData.text;
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(copyValue);
    } else {
      const field = document.createElement("textarea");
      field.value = copyValue;
      field.setAttribute("readonly", "");
      field.style.position = "fixed";
      field.style.opacity = "0";
      document.body.appendChild(field);
      field.select();
      const copied = document.execCommand("copy");
      field.remove();
      if (!copied) throw new Error("Copie indisponible");
    }
    showToast(url ? "Lien de l’article copié" : "Informations de l’article copiées", false);
  } catch (error) {
    showToast("Le partage n’est pas disponible sur ce navigateur.", false);
  }
}
function rateOutfit(pinId, vote) {
  const id = String(pinId || "");
  if (!id || (vote !== "yes" && vote !== "no")) return;
  state.outfitFeedback = state.outfitFeedback && typeof state.outfitFeedback === "object" ? state.outfitFeedback : {};
  const current = state.outfitFeedback[id] && state.outfitFeedback[id].vote;
  if (current === vote) {
    delete state.outfitFeedback[id];
    showToast("Ton avis sur cette tenue a été retiré", false);
  } else {
    state.outfitFeedback[id] = { vote: vote, createdAt: new Date().toISOString() };
    showToast(vote === "yes" ? "Tenue validée : ce style sera davantage privilégié" : "Tenue refusée : ce style sera moins proposé", false);
  }
  state.learnedPreferences = deriveLearnedPreferences(state);
  persist();
  render();
}
function previousDecision() {
  const events = [];
  [["yes", state.interactions.likes], ["no", state.interactions.dislikes], ["save", state.interactions.saves]].forEach(function(entry) {
    (Array.isArray(entry[1]) ? entry[1] : []).forEach(function(item, order) {
      if (item && item.productId && item.createdAt) events.push({ productId: item.productId, action: entry[0], createdAt: item.createdAt, at: Date.parse(item.createdAt) || 0, order: order });
    });
  });
  events.sort(function(a, b) { return a.at - b.at || a.order - b.order; });
  const last = events[events.length - 1];
  return last ? { productId: last.productId, action: last.action, createdAt: last.createdAt } : null;
}
function undoLast() {
  const action = state.interactions.lastAction;
  if (!action) return;
  if (action.action === "save" || action.action === "save-list") {
    state.interactions.saves = (state.interactions.saves || []).filter(function(item) { return item.productId !== action.productId || item.createdAt !== action.createdAt; });
    state.likedProducts = state.likedProducts.filter(function(item) { return item.productId !== action.productId || item.addedAt !== action.createdAt; });
  } else if (action.action === "yes" || action.action === "like") {
    state.interactions.likes = state.interactions.likes.filter(function(item) { return item.productId !== action.productId || item.createdAt !== action.createdAt; });
    if (action.action === "like") state.likedProducts = state.likedProducts.filter(function(item) { return item.productId !== action.productId || item.addedAt !== action.createdAt; });
  } else {
    state.interactions.dislikes = state.interactions.dislikes.filter(function(item) { return item.productId !== action.productId || item.createdAt !== action.createdAt; });
  }
  state.interactions.undoEvents.push({ productId: action.productId, action: action.action, undoneAt: new Date().toISOString() });
  // Annulations successives : la décision précédente devient la prochaine à pouvoir être annulée (10 d'affilée au plus).
  undoChain += 1;
  state.interactions.lastAction = undoChain < 10 ? previousDecision() : null;
  undoPinnedId = action.productId;
  state.learnedPreferences = deriveLearnedPreferences(state);
  persist();
  render();
  showToast("Dernière action annulée", false);
}
function removeFavorite(productId) {
  state.likedProducts = state.likedProducts.filter(function(item) { return item.productId !== productId; });
  state.interactions.saves = (state.interactions.saves || []).filter(function(item) { return item.productId !== productId; });
  if (state.interactions.lastAction && state.interactions.lastAction.productId === productId &&
      ["save", "save-list"].includes(state.interactions.lastAction.action)) {
    state.interactions.lastAction = null;
  }
  state.removedFavorites = Array.isArray(state.removedFavorites) ? state.removedFavorites : [];
  state.removedFavorites.push({ productId: productId, removedAt: new Date().toISOString() });
  persist();
  render();
  showToast("Article retiré de ta garde-robe", false);
}
function openProductDetails(productId) {
  const product = productById(productId);
  if (!product) return;
  state.interactions.views.push({ productId: productId, viewedAt: new Date().toISOString() });
  persist();
  const details = [
    ["Catégorie", product.objective || product.category],
    ["Style", (product.styleTags || []).join(", ") || "Information non disponible"],
    ["Couleur", (product.colors || []).join(", ") || "Information non disponible"],
    ["Matière", Array.from(new Set((product.materials || []).map(readableMaterial))).join(", ") || "Information non disponible"],
    ["Coupe", (product.cuts || []).join(", ") || "Information non disponible"],
    ["Saison", (product.seasonTags || []).join(", ") || "Information non disponible"],
    ["Tailles", (product.sizes || []).join(", ") || "Information non disponible"],
    ["Disponibilité", product.availability || "Information non disponible"],
    ["Marchand", product.merchant || "Information non disponible"],
    ["Source", product.source || "Information non disponible"],
    ["Dernière vérification", product.verifiedAt ? new Date(product.verifiedAt).toLocaleDateString("fr-FR") : "Information non disponible"]
  ];
  const sourceLink = safeExternalUrl(product.url);
  modalRoot.innerHTML = '<div class="modal-backdrop"><section class="modal modal-wide" role="dialog" aria-modal="true" aria-labelledby="product-modal-title" data-modal-content>' +
    '<div class="modal-head"><div><span class="eyebrow">Fiche produit</span><h2 id="product-modal-title">Détails de la pièce</h2><p>Informations issues de la fiche enregistrée. Les données manquantes sont indiquées explicitement.</p></div><button class="close-button" type="button" data-action="close-modal" aria-label="Fermer">×</button></div>' +
    '<div class="details-layout"><div class="details-image">' + productImageMarkup(product, product.name) + '</div><div class="details-copy">' +
    '<span class="detail-brand">' + esc(product.brand || "Marque non renseignée") + '</span><h3>' + esc(product.name) + '</h3><div class="details-price">' + esc(formatPrice(product.price)) + '</div>' +
    '<p class="field-hint">' + esc(product.description || "Aucune description enregistrée.") + '</p><div class="product-review-block">' + renderProductReview(product) + '</div><div class="details-list">' +
    details.map(function(row) { return '<div class="detail-row"><span>' + esc(row[0]) + '</span><span>' + esc(row[1]) + '</span></div>'; }).join("") +
    '</div>' + (sourceLink ? '<a class="button-primary" href="' + esc(sourceLink) + '" target="_blank" rel="noopener noreferrer">Voir chez le marchand ↗</a>' : '<span class="status-pill pending">Lien marchand non renseigné</span>') +
    '<p class="modal-note">Les prix, les tailles et la disponibilité ne sont pas actualisés automatiquement. Vérifie les informations sur le site d’origine avant achat.</p></div></div></section></div>';
  modalRoot.querySelector(".modal-backdrop").addEventListener("click", function(event) {
    if (event.target.classList.contains("modal-backdrop")) closeModal();
  });
  attachImageFallbacks(modalRoot);
  focusModal();
}
function closeModal() {
  modalRoot.innerHTML = "";
  const returnTarget = modalReturnFocus;
  modalReturnFocus = null;
  if (returnTarget && returnTarget.isConnected && typeof returnTarget.focus === "function") {
    window.requestAnimationFrame(function() { returnTarget.focus({ preventScroll: true }); });
  }
}
function attachImageFallbacks(scope) {
  scope.querySelectorAll("img.product-photo").forEach(function(image) {
    let fallbacks = [];
    try { fallbacks = JSON.parse(image.getAttribute("data-fallback-srcs") || "[]"); } catch (error) {}
    let fallbackIndex = 0;
    function replaceWithFallback() {
      if (!image.isConnected || image.dataset.fallbackApplied === "true") return;
      const next = fallbacks[fallbackIndex++];
      if (next && next !== image.src) {
        image.src = next;
        return;
      }
      image.dataset.fallbackApplied = "true";
      const fallback = document.createElement("div");
      fallback.className = "image-fallback";
      fallback.dataset.imageUrl = image.currentSrc || image.src || "";
      fallback.innerHTML = '<span class="hanger" aria-hidden="true">⌁</span><small>Photo momentanément indisponible</small>';
      image.replaceWith(fallback);
    }
    image.addEventListener("error", replaceWithFallback);
    if (image.complete && image.naturalWidth === 0) replaceWithFallback();
  });
}
function openProductForm() {
  modalRoot.innerHTML = '<div class="modal-backdrop"><section class="modal" role="dialog" aria-modal="true" aria-labelledby="add-product-title" data-modal-content>' +
    '<div class="modal-head"><div><span class="eyebrow">Catalogue masculin</span><h2 id="add-product-title">Ajouter un article homme</h2><p>Ajoute uniquement une pièce du vestiaire masculin. Les produits mixtes ou sans public masculin confirmé ne seront pas proposés.</p></div><button class="close-button" type="button" data-action="close-modal" aria-label="Fermer">×</button></div>' +
    '<form id="product-form"><div class="form-grid"><div class="field"><label for="product-name">Nom du produit *</label><input id="product-name" name="name" required placeholder="Ex. Chemise en popeline"></div>' +
    '<div class="field"><label for="product-brand">Marque</label><input id="product-brand" name="brand" placeholder="Marque"></div>' +
    '<div class="field"><label for="product-merchant">Marchand *</label><input id="product-merchant" name="merchant" required placeholder="Boutique ou enseigne"></div>' +
    '<div class="field"><label for="product-price">Prix actuel (€)</label><input id="product-price" name="price" type="number" min="0" step="0.01" placeholder="Non renseigné"></div>' +
    '<div class="field"><label for="product-category">Objectif *</label><select id="product-category" name="objective">' + OBJECTIVES.map(function(item) { return selectOption(item, "Vêtements"); }).join("") + '</select></div>' +
    '<div class="field"><label for="product-styles">Style(s)</label><input id="product-styles" name="styleTags" placeholder="Classique, Classe…"></div>' +
    '<div class="field"><label for="product-season">Saison</label><input id="product-season" name="seasonTags" placeholder="Toute saison, Hiver…"></div>' +
    '<div class="field"><label for="product-colors">Couleur(s)</label><input id="product-colors" name="colors" placeholder="Noir, écru…"></div>' +
    '<div class="field"><label for="product-materials">Matière(s)</label><input id="product-materials" name="materials" placeholder="Coton, laine…"></div>' +
    '<div class="field"><label for="product-cuts">Coupe / silhouette</label><input id="product-cuts" name="cuts" placeholder="Ample, droite…"></div>' +
    '<div class="field" style="grid-column:1/-1"><label for="product-url">Lien marchand *</label><input id="product-url" name="url" type="url" required placeholder="https://…"></div>' +
    '<div class="field"><label for="product-image">URL de l’image</label><input id="product-image" name="imageUrl" type="url" placeholder="https://…"></div>' +
    '<div class="field"><label for="product-file">Ou importer une image</label><input id="product-file" name="imageFile" type="file" accept="image/*"><span class="field-hint">L’image importée reste sur cet appareil.</span></div>' +
    '<div class="field" style="grid-column:1/-1"><label for="product-description">Description / composition</label><textarea id="product-description" name="description" placeholder="Informations relevées sur le site marchand…"></textarea></div>' +
    '<div class="field" style="grid-column:1/-1"><label><input type="checkbox" name="menswear" required> Je confirme que la fiche source classe explicitement cet article dans la collection homme.</label></div></div>' +
    '<div class="form-actions"><button class="button-primary" type="submit">Enregistrer l’article</button><button class="button-quiet" type="button" data-action="close-modal">Annuler</button></div></form></section></div>';
  modalRoot.querySelector(".modal-backdrop").addEventListener("click", function(event) {
    if (event.target.classList.contains("modal-backdrop")) closeModal();
  });
  focusModal();
}
function openInspirationForm() {
  modalRoot.innerHTML = '<div class="modal-backdrop"><section class="modal" role="dialog" aria-modal="true" aria-labelledby="add-inspiration-title" data-modal-content>' +
    '<div class="modal-head"><div><span class="eyebrow">Pinterest · Mode masculine</span><h2 id="add-inspiration-title">Ajouter un Pin</h2><p>Ajoute uniquement une inspiration dédiée au vestiaire masculin. Les épingles mixtes ou ambiguës sont exclues.</p></div><button class="close-button" type="button" data-action="close-modal" aria-label="Fermer">×</button></div>' +
    '<form id="inspiration-form"><div class="form-grid"><div class="field" style="grid-column:1/-1"><label for="inspiration-url">Lien du Pin Pinterest *</label><input id="inspiration-url" name="sourceUrl" type="url" required placeholder="https://www.pinterest.com/pin/…"></div>' +
    '<div class="field" style="grid-column:1/-1"><label for="inspiration-title">Titre (facultatif)</label><input id="inspiration-title" name="title" placeholder="Une silhouette, une ambiance…"></div>' +
    '<div class="field" style="grid-column:1/-1"><label for="inspiration-tags">Tags esthétiques (facultatif)</label><input id="inspiration-tags" name="tags" placeholder="Oversized, tons neutres, tailoring…"></div>' +
    '<div class="field" style="grid-column:1/-1"><label><input type="checkbox" name="menswear" required> Je confirme que cette épingle présente uniquement de la mode masculine.</label></div></div>' +
    '<div class="form-actions"><button class="button-primary" type="submit">Enregistrer le Pin</button><button class="button-quiet" type="button" data-action="close-modal">Annuler</button></div></form></section></div>';
  modalRoot.querySelector(".modal-backdrop").addEventListener("click", function(event) {
    if (event.target.classList.contains("modal-backdrop")) closeModal();
  });
  focusModal();
}
function fileToDataUrl(file) {
  return new Promise(function(resolve, reject) {
    if (!file) { resolve(""); return; }
    if (!file.type.startsWith("image/")) { reject(new Error("Le fichier doit être une image.")); return; }
    if (file.size > 5 * 1024 * 1024) { reject(new Error("Image trop volumineuse : 5 Mo maximum.")); return; }
    const reader = new FileReader();
    reader.onload = function() { resolve(String(reader.result)); };
    reader.onerror = function() { reject(new Error("Lecture de l’image impossible.")); };
    reader.readAsDataURL(file);
  });
}
function readJsonFile(file) {
  return new Promise(function(resolve, reject) {
    const reader = new FileReader();
    reader.onload = function() {
      try { resolve(JSON.parse(String(reader.result))); }
      catch (error) { reject(new Error("Le fichier JSON est invalide.")); }
    };
    reader.onerror = function() { reject(new Error("Lecture du fichier impossible.")); };
    reader.readAsText(file);
  });
}
async function submitProduct(form) {
  const data = new FormData(form);
  const imageFile = data.get("imageFile");
  if (data.get("menswear") !== "on") throw new Error("Confirme que la fiche source classe explicitement cet article dans la collection homme.");
  const uploadedImage = imageFile && imageFile.size ? await fileToDataUrl(imageFile) : "";
  const product = normalizeProduct({
    name: data.get("name"), brand: data.get("brand"), merchant: data.get("merchant"),
    price: data.get("price"), objective: data.get("objective"), category: data.get("objective"),
    styleTags: normalizeWords(data.get("styleTags")), seasonTags: normalizeWords(data.get("seasonTags")),
    colors: normalizeWords(data.get("colors")), materials: normalizeWords(data.get("materials")),
    cuts: normalizeWords(data.get("cuts")), url: data.get("url"),
    imageUrl: uploadedImage || data.get("imageUrl"), description: data.get("description"),
    source: data.get("merchant"), gender: "men", genderVerified: true
  });
  if (!isMenFit(product)) throw new Error("Cet article ne présente pas de preuve suffisante de son public masculin.");
  if (!product.name || !product.merchant || !safeExternalUrl(product.url)) throw new Error("Le nom, le marchand et un lien HTTP(S) valide sont obligatoires.");
  const identity = productIdentity(product);
  if (state.products.some(function(item) { return productIdentity(item) === identity; })) {
    showToast("Cet article est déjà présent dans ton catalogue.", false);
    closeModal();
    return;
  }
  state.products.unshift(product);
  persist();
  closeModal();
  if (currentView === "wardrobe") {
    // Ajouté depuis « Ma garde-robe » : l'article rejoint directement la garde-robe, bien visible.
    state.settings.wardrobeFilters = { objective: "Tout", style: "Tous", season: "Toute saison", maxPrice: null };
    saveToList(product.id);
    showToast("Article ajouté à ta garde-robe", false);
    return;
  }
  currentView = "discover";
  render();
  showToast("Article ajouté au catalogue", false);
}
async function submitInspiration(form) {
  const data = new FormData(form);
  const sourceUrl = safeExternalUrl(data.get("sourceUrl"));
  if (data.get("menswear") !== "on") throw new Error("Confirme que cette épingle concerne exclusivement la mode masculine.");
  let host = "";
  try { host = new URL(sourceUrl).hostname.toLowerCase(); } catch (error) {}
  if (!sourceUrl || !(host === "pinterest.com" || host.endsWith(".pinterest.com") || host === "pin.it")) {
    throw new Error("Seuls les liens Pinterest sont acceptés comme inspirations.");
  }
  if (!sourceUrl.includes("/pin/") && host !== "pin.it") {
    throw new Error("Ajoute le lien d’une épingle précise (Pinterest.com/pin/…), pas seulement celui du tableau.");
  }
  if ((state.inspirations || []).some(function(item) { return item.sourceUrl === sourceUrl; })) {
    showToast("Cette épingle est déjà dans tes inspirations.", false);
    closeModal();
    return;
  }
  const item = {
    id: "pinterest-" + Date.now().toString(36),
    title: String(data.get("title") || "Épingle Pinterest").trim(),
    source: "Pinterest",
    sourceUrl: sourceUrl,
    imageUrl: "",
    tags: normalizeWords(data.get("tags")),
    visualAnalysis: { version: 3, audience: "men", isFashion: true, summary: "", styleTags: [], colors: [], materials: [], cuts: [], patterns: [], pieces: [], details: [], silhouetteTags: [], seasonTags: [], occasionTags: [], paletteTags: [], layering: "", outfitFormula: "", confidence: null },
    importedAt: new Date().toISOString()
  };
  state.inspirations.unshift(item);
  state.learnedPreferences = deriveLearnedPreferences(state);
  persist();
  closeModal();
  currentView = "training";
  render();
  showToast("Pin Pinterest enregistré", false);
}
function saveProfile(form) {
  const data = new FormData(form);
  state.profile.sizes = {
    tops: data.get("size-tops") || "", bottoms: data.get("size-bottoms") || "",
    outerwear: data.get("size-outerwear") || "", shoes: data.get("size-shoes") || "",
    underwear: data.get("size-underwear") || ""
  };
  ["favoriteBrands","excludedBrands","preferredColors","excludedColors","preferredMaterials","excludedMaterials","preferredCuts","excludedCuts","preferredStyles"].forEach(function(key) {
    state.profile[key] = normalizeWords(data.get(key));
  });
  state.profile.comfort = data.get("comfort") || "Sans préférence";
  state.profile.fit = data.get("fit") || "Sans préférence";
  state.profile.notes = data.get("notes") || "";
  state.learnedPreferences = deriveLearnedPreferences(state);
  persist();
  render();
  showToast("Profil enregistré", false);
}
function saveFilters() {
  const name = window.prompt("Nom de cette combinaison de filtres :", "Ma sélection");
  if (!name || !name.trim()) return;
  state.settings.savedFilters = state.settings.savedFilters || [];
  state.settings.savedFilters.push({
    name: name.trim(),
    objective: state.settings.objective,
    style: state.settings.style,
    season: state.settings.season,
    maxPrice: state.settings.maxPrice
  });
  persist();
  render();
  showToast("Combinaison de filtres enregistrée", false);
}
function exportData() {
  const payload = JSON.stringify(state, null, 2);
  const blob = new Blob([payload], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "dressopp-sauvegarde-" + new Date().toISOString().slice(0, 10) + ".json";
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(function() { URL.revokeObjectURL(url); }, 1000);
  showToast("Export JSON préparé", false);
}
async function importCatalogFile(file) {
  const raw = await readJsonFile(file);
  const input = Array.isArray(raw) ? raw : (Array.isArray(raw.products) ? raw.products : []);
  if (!input.length) throw new Error("Aucun produit trouvé dans ce fichier.");
  let added = 0;
  input.forEach(function(item) {
    const product = normalizeProduct(item);
    if (!product.name || !safeExternalUrl(product.url) || !isMenFit(product)) return;
    const identity = productIdentity(product);
    if (state.products.some(function(existing) { return productIdentity(existing) === identity; })) return;
    state.products.push(product);
    added += 1;
  });
  if (!added) throw new Error("Aucun nouvel article valide. Chaque produit doit avoir un nom et un lien marchand.");
  persist();
  currentView = "discover";
  render();
  showToast(added + " article(s) importé(s)", false);
}
async function importBackupFile(file) {
  const imported = await readJsonFile(file);
  if (!imported || !Array.isArray(imported.products) || !imported.profile || !imported.settings) throw new Error("Cette sauvegarde ne correspond pas au format SLEEK.");
  if (!window.confirm("Remplacer les données actuelles par cette sauvegarde ? Exporte d’abord une copie de sécurité si nécessaire.")) return;
  const base = createInitialState([]);
  state = Object.assign(base, imported);
  state.profile = Object.assign(base.profile, imported.profile || {});
  state.settings = Object.assign(base.settings, imported.settings || {});
  state.interactions = Object.assign(base.interactions, imported.interactions || {});
  state.likedProducts = Array.isArray(imported.likedProducts) ? imported.likedProducts : [];
  state.savedOutfits = Array.isArray(imported.savedOutfits) ? imported.savedOutfits : [];
  state.settings.outfitFilters = Object.assign(base.settings.outfitFilters,state.settings.outfitFilters || {});
  state.inspirations = Array.isArray(imported.inspirations) ? imported.inspirations : [];
  state.outfitFeedback = imported.outfitFeedback && typeof imported.outfitFeedback === "object" && !Array.isArray(imported.outfitFeedback) ? imported.outfitFeedback : {};
  state.products = imported.products.map(normalizeProduct).filter(function(product) { return isMenFit(product); });
  state.learnedPreferences = deriveLearnedPreferences(state);
  await persist();
  currentView = "discover";
  render();
  showToast("Sauvegarde restaurée", false);
}
function resetProfile() {
  if (!window.confirm("Réinitialiser les préférences apprises, le profil et les avis sur les tenues ? Les favoris et le catalogue seront conservés.")) return;
  const base = createInitialState(state.products);
  state.profile = base.profile;
  const previousInteractions = state.interactions || {};
  state.interactions = {
    likes: [],
    dislikes: [],
    views: Array.isArray(previousInteractions.views) ? previousInteractions.views : [],
    saves: Array.isArray(previousInteractions.saves) ? previousInteractions.saves : [],
    undoEvents: [],
    lastAction: null
  };
  state.outfitFeedback = {};
  state.learnedPreferences = {};
  persist();
  render();
  showToast("Goûts appris réinitialisés", false);
}
async function deleteAllData() {
  if (showcaseView) {
    showToast("Cette action n'est pas disponible depuis cet écran.", false);
    return;
  }
  if (!window.confirm("Supprimer définitivement toutes les données SLEEK enregistrées sur cet appareil ? Exporte une sauvegarde avant de continuer.")) return;
  await persistPromise.catch(function() {});
  if (aiAgentController) aiAgentController.abort();
  let communityRemovalFailed = false;
  if (communityConfig.enabled) {
    try { await deleteCommunityProfile(communityConfig); }
    catch (error) { communityRemovalFailed = true; }
  }
  await clearState();
  state = createInitialState([]);
  communitySignals = { positive:{}, negative:{}, neighbors:0 };
  communityStatus = "Partage désactivé";
  currentView = "discover";
  render();
  updateSaveStatus("Données locales supprimées", "ok");
  showToast(communityRemovalFailed
    ? "Données locales supprimées. Le profil communautaire distant n’a pas pu être supprimé."
    : "Les données locales ont été supprimées", false);
}
function setView(nextView) {
  // Les modifications du profil non enregistrées ne sont pas perdues en changeant d'écran.
  const profileForm = currentView === "profile" && nextView !== "profile" ? main.querySelector("#profile-form") : null;
  if (profileForm && profileForm.dataset.dirty === "1") saveProfile(profileForm);
  if (nextView !== currentView) discoveryFiltersOpen = false;
  currentView = nextView;
  closeModal();
  render();
  main.focus({ preventScroll: true });
  window.scrollTo({ top: 0, behavior: "smooth" });
}
function toggleDiscoveryView() {
  state.settings.discoveryView = state.settings.discoveryView === "grid" ? "cards" : "grid";
  persist();
  render();
}
function handleClick(event) {
  const viewButton = event.target.closest("[data-view]");
  if (viewButton) {
    event.preventDefault();
    setView(viewButton.dataset.view);
    return;
  }
  const actionButton = event.target.closest("[data-action]");
  if (!actionButton) return;
  const action = actionButton.dataset.action;
  if (["add-product","add-inspiration","details","show-outfit","open-saved-outfit"].includes(action)) {
    modalReturnFocus = document.activeElement;
  }
  if (action === "restart-demo" && showcaseView) window.location.reload();
  else if (action === "reset-demo-filters" && showcaseView) {
    state.settings.objective = "Tout";
    state.settings.style = "Tous";
    state.settings.season = "Toute saison";
    state.settings.maxPrice = null;
    persist(); render();
  }
  else if ((action === "add-product" || action === "import-catalog") && showcaseView) return;
  else if (action === "run-ai-agent") runAiAgent(true);
  else if (action === "add-product") openProductForm();
  else if (action === "add-inspiration") openInspirationForm();
  else if (action === "close-modal") closeModal(); else if (action === "details") openProductDetails(actionButton.dataset.id);
  else if (action === "vote") animateDeckDecision(actionButton.dataset.id, actionButton.dataset.vote || "no");
  else if (action === "save-list") animateDeckDecision(actionButton.dataset.id, "save");
  else if (action === "share-product") shareProduct(actionButton.dataset.id);
  else if (action === "undo") undoLast();
  else if (action === "rate-outfit") rateOutfit(actionButton.dataset.id, actionButton.dataset.vote);
  else if (action === "show-outfit") {
    const idea = currentOutfitIdeas.find(function(item) { return outfitPinKey(item.pin) === String(actionButton.dataset.id); });
    if (idea) openOutfitDetail(idea);
  }
  else if (action === "open-saved-outfit") openSavedOutfit(actionButton.dataset.id);
  else if (action === "save-full-outfit") saveFullOutfit(actionButton.dataset.id);
  else if (action === "save-outfit-piece") saveOutfitPiece(actionButton.dataset.id,actionButton.dataset.pinId);
  else if (action === "remove-saved-outfit") removeSavedOutfit(actionButton.dataset.id);
  else if (action === "toggle-outfit-library") {
    state.settings.outfitLibraryView = actionButton.dataset.viewMode === "saved" ? "saved" : "discover";
    persist(); render();
  }
  else if (action === "reset-outfit-filters") {
    state.settings.outfitFilters = {styles:[],season:"Toute saison",maxPrice:null};
    outfitsVisibleCount = OUTFITS_PAGE_SIZE;
    persist(); render();
  }
  else if (action === "outfit-carousel-prev") scrollOutfitCarousel(-1);
  else if (action === "outfit-carousel-next") scrollOutfitCarousel(1);
  else if (action === "remove-favorite") removeFavorite(actionButton.dataset.id);
  else if (action === "reset-wardrobe-filters") {
    state.settings.wardrobeFilters = { objective: "Tout", style: "Tous", season: "Toute saison", maxPrice: null };
    persist(); render();
  }
  else if (action === "toggle-discovery-view") toggleDiscoveryView();
  else if (action === "toggle-filters") { discoveryFiltersOpen = !discoveryFiltersOpen; render(); }
  else if (action === "toggle-training-pins") {
    trainingPinsExpanded = !trainingPinsExpanded;
    render();
    if (!trainingPinsExpanded) { const panel = main.querySelector("#training-pins"); if (panel) panel.scrollIntoView({ block: "start" }); }
  }
  else if (action === "show-more-outfits") {
    outfitsVisibleCount += OUTFITS_PAGE_SIZE;
    const scrollY = window.scrollY;
    render();
    window.scrollTo(0,scrollY);
  }
  else if (action === "save-filters") saveFilters();
  else if (action === "reset-discovery-filters") {
    Object.assign(state.settings, DEFAULT_DISCOVERY_FILTERS(), { seasonAuto: true });
    invalidateAiAgentResults();
    persist(); render(); showToast("Filtres réinitialisés", false);
  }
  else if (action === "export") exportData();
  else if (action === "import-backup") document.querySelector("#backup-file").click();
  else if (action === "import-catalog") {
    // Le champ fichier n'existe que dans Réglages : on le crée à la demande depuis les autres écrans (état vide de Découvrir).
    let input = document.querySelector("#catalog-file");
    if (!input) {
      input = document.createElement("input");
      input.type = "file"; input.id = "catalog-file"; input.accept = ".json,application/json"; input.hidden = true;
      document.body.appendChild(input);
    }
    input.click();
  }
  else if (action === "reset-profile") resetProfile();
  else if (action === "delete-data") deleteAllData();
  else if (action === "mark-pin-seen") {
    state.seenPinterestPins = Array.isArray(state.seenPinterestPins) ? state.seenPinterestPins : [];
    if (!state.seenPinterestPins.includes(String(actionButton.dataset.id))) state.seenPinterestPins.push(String(actionButton.dataset.id));
    persist(); render(); showToast("Épingle marquée comme parcourue", false);
  } else if (action === "use-pin-outfit") {
    const pinKey = String(actionButton.dataset.id);
    state.selectedPinterestPin = pinKey;
    state.settings.outfitLibraryView = "discover";
    modalReturnFocus = null;
    persist(); setView("outfits");
    // Retour immédiat : la tenue composée depuis ce Pin s'ouvre directement, ou un message explique pourquoi elle manque.
    const idea = currentOutfitIdeas.find(function(item) { return outfitPinKey(item.pin) === pinKey; });
    if (idea) openOutfitDetail(idea);
    else showToast("Pas assez d’articles pour composer une tenue depuis ce Pin avec tes critères actuels. Élargis le style, la saison ou le budget.", false);
  } else if (action === "remove-inspiration") {
    state.inspirations = state.inspirations.filter(function(item) { return item.id !== actionButton.dataset.id; });
    persist(); render(); showToast("Inspiration supprimée", false);
  }
}
function handleChange(event) {
  const target = event.target;
  if (target.matches("[data-outfit-style]")) {
    const filters = getOutfitFilters();
    const selected = new Set(filters.styles);
    if (target.checked) selected.add(target.value);
    else selected.delete(target.value);
    state.settings.outfitFilters = Object.assign({},filters,{styles:Array.from(selected)});
    outfitsVisibleCount = OUTFITS_PAGE_SIZE;
    persist();
    render();
    return;
  }
  if (target.matches("[data-outfit-filter]")) {
    const filters = getOutfitFilters();
    const key = target.dataset.outfitFilter;
    if (key === "maxPrice") filters.maxPrice = target.value.trim() === "" ? null : Math.max(0,Number(target.value));
    else filters[key] = target.value;
    state.settings.outfitFilters = filters;
    outfitsVisibleCount = OUTFITS_PAGE_SIZE;
    persist();
    render();
    return;
  }
  if (target.id === "ai-agent-consent") {
    state.settings.aiAgentConsent = Boolean(target.checked);
    if (!target.checked) {
      if (aiAgentController) aiAgentController.abort();
      state.settings.aiAgentAutoRefresh = false;
      aiAgentState = { status:"unconfigured", recommendations:[], message:"Partage IA désactivé. Le classement local continue de fonctionner.", searchHints:[], candidateCount:0 };
    }
    persist();
    render();
    return;
  }
  if (target.id === "ai-agent-auto") {
    state.settings.aiAgentAutoRefresh = Boolean(target.checked);
    persist();
    render();
    return;
  }
  if (target.id === "community-sharing") {
    state.settings.communitySharing = Boolean(target.checked);
    persist();
    if (target.checked) {
      communityStatus = "Activation en cours";
      refreshCommunity(true);
    } else {
      communitySignals = { positive:{}, negative:{}, neighbors:0 };
      communityStatus = "Partage désactivé";
      if (communityConfig.enabled) deleteCommunityProfile(communityConfig)
        .then(() => { communityStatus = "Profil communautaire supprimé"; })
        .catch(error => { communityStatus = "Suppression impossible · " + error.message; });
    }
    render();
    return;
  }
  if (target.matches("[data-filter]")) {
    const key = target.dataset.filter;
    if (key === "preset") {
      const presets = Array.isArray(state.settings.savedFilters) ? state.settings.savedFilters : [];
      const preset = presets[Number(target.value)];
      if (preset) {
        // Un filtre enregistré incomplet ne doit pas laisser de champ vide : les valeurs manquantes reviennent au réglage par défaut.
        const defaults = DEFAULT_DISCOVERY_FILTERS();
        ["objective","style","season","maxPrice"].forEach(function(field) { state.settings[field] = preset[field] == null || preset[field] === "" ? defaults[field] : preset[field]; });
        state.settings.seasonAuto = state.settings.season === seasonFor(new Date());
      }
    } else if (key === "maxPrice") {
      const price = Number(target.value);
      state.settings.maxPrice = target.value.trim() === "" || !Number.isFinite(price) ? null : Math.max(0, price);
      // Le « change » du budget part au moment où le champ perd le focus, parfois parce qu'on appuie sur « Appliquer » :
      // reconstruire le panneau tout de suite ferait disparaître le bouton avant le clic. On laisse donc le clic se terminer.
      if (aiAgentState.status === "ready") {
        aiAgentState.status = "stale";
        aiAgentState.message = "Tes filtres ont changé. Relance l’agent pour actualiser la sélection.";
        aiAgentState.recommendations = [];
      }
      persist();
      deferRender(Date.now() < panelPressUntil ? 900 : 0);
      return;
    } else {
      state.settings[key] = key.toLowerCase().includes("level") ? Number(target.value) : target.value;
      if (key === "season") state.settings.seasonAuto = target.value === seasonFor(new Date());
    }
    if (aiAgentState.status === "ready") {
      aiAgentState.status = "stale";
      aiAgentState.message = "Tes filtres ont changé. Relance l’agent pour actualiser la sélection.";
      aiAgentState.recommendations = [];
    }
    persist();
    render();
  }
  if (target.matches("[data-wardrobe-filter]")) {
    const key = target.dataset.wardrobeFilter;
    state.settings.wardrobeFilters = state.settings.wardrobeFilters || { objective: "Tout", style: "Tous", season: "Toute saison", maxPrice: null };
    state.settings.wardrobeFilters[key] = key === "maxPrice" ? (target.value.trim() === "" ? null : Math.max(0, Number(target.value))) : target.value;
    persist();
    render();
  }
  if (target.matches("[data-sort='wardrobe']")) {
    state.settings.wardrobeSort = target.value;
    persist();
    render();
  }
  if (target.id === "catalog-file" && target.files && target.files[0]) {
    importCatalogFile(target.files[0]).catch(function(error) { showToast(error.message, false); });
    target.value = "";
    if (target.parentNode === document.body) target.remove();
  }
  if (target.id === "backup-file" && target.files && target.files[0]) {
    importBackupFile(target.files[0]).catch(function(error) { showToast(error.message, false); });
    target.value = "";
  }
}
function handleInput(event) {
  const target = event.target;
  if (target.matches("[data-filter='discoveryLevel'],[data-filter='trainingDiscoveryLevel']")) {
    const output = document.querySelector("#discovery-output");
    if (output) output.textContent = target.value + "%";
  }
  if (target.matches("[data-search='wardrobe'],[data-search='discover']")) {
    const query = target.value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
    const selector = target.dataset.search === "discover" ? ".deck-column .grid-card" : "#wardrobe-grid .grid-card";
    let visibleCount = 0;
    document.querySelectorAll(selector).forEach(function(card) {
      const haystack = card.textContent.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
      card.hidden = !haystack.includes(query);
      if (!card.hidden) visibleCount += 1;
    });
    if (target.dataset.search === "wardrobe") {
      const resultCount = document.querySelector(".toolbar .result-count");
      if (resultCount) resultCount.textContent = visibleCount + " pi\u00e8ce" + (visibleCount > 1 ? "s" : "");
      const grid = document.querySelector("#wardrobe-grid");
      let empty = document.querySelector("#wardrobe-search-empty");
      const hasCards = Boolean(grid && grid.querySelector(".grid-card"));
      if (hasCards && query && !visibleCount) {
        if (!empty && grid) {
          empty = document.createElement("div");
          empty.id = "wardrobe-search-empty";
          empty.className = "empty-state empty-state--compact";
          empty.setAttribute("role", "status");
          grid.appendChild(empty);
        }
        if (empty) empty.innerHTML = '<div class="empty-mark" aria-hidden="true">\u2315</div><h2>Aucune pi\u00e8ce trouv\u00e9e</h2><p>Aucun article de ta garde-robe ne correspond \u00e0 \u00ab ' + esc(target.value.trim()) + ' \u00bb. Essaie un autre mot : nom, marque, mati\u00e8re ou couleur.</p>';
      } else if (empty) {
        empty.remove();
      }
    }
  }
  if (target.closest && target.closest("#profile-form")) target.closest("#profile-form").dataset.dirty = "1";
}
function handleSubmit(event) {
  const form = event.target;
  if (form.id === "product-form") {
    event.preventDefault();
    submitProduct(form).catch(function(error) { showToast(error.message, false); });
  } else if (form.id === "inspiration-form") {
    event.preventDefault();
    submitInspiration(form).catch(function(error) { showToast(error.message, false); });
  } else if (form.id === "profile-form") {
    event.preventDefault();
    saveProfile(form);
  }
}
function attachSwipe() {
  if (activeSwipeCleanup) {
    activeSwipeCleanup();
    activeSwipeCleanup = null;
  }
  const card = document.querySelector("#active-product-card");
  if (!card) return;
  const surface = card.closest(".deck-card-wrap") || card;
  if (card.dataset.swipeBound === "true") return;
  card.dataset.swipeBound = "true";

  const controller = new AbortController();
  const signal = controller.signal;
  activeSwipeCleanup = function() { controller.abort(); };

  let dragging = false, inputMode = "", activeTouchId = null, pointerId = null;
  let startX = 0, startY = 0, startTime = 0, deltaX = 0, deltaY = 0;
  let horizontalIntent = false, verticalSaveIntent = false;
  // Dimensions de la carte lues une seule fois au début du geste : pas de lecture de mise en page à chaque mouvement du doigt.
  let cardWidth = 1, cardHeight = 1;

  function begin(x,y,mode,id) {
    if (deckActionPending) return;
    const rect = card.getBoundingClientRect();
    cardWidth = Math.max(1,rect.width); cardHeight = Math.max(1,rect.height);
    startX=x; startY=y; startTime=performance.now(); deltaX=0; deltaY=0;
    inputMode=mode; activeTouchId=mode==="touch"?id:null; pointerId=mode==="pointer"?id:null;
    horizontalIntent=false; verticalSaveIntent=false; dragging=true;
    card.classList.remove("is-returning");
    card.classList.add("is-dragging");
  }
  function clear(animateBack) {
    dragging=false; inputMode=""; activeTouchId=null; pointerId=null;
    horizontalIntent=false; verticalSaveIntent=false;
    card.classList.remove("is-dragging","swipe-preview-like","swipe-preview-nope","swipe-preview-save");
    card.style.removeProperty("--swipe-tint-opacity");
    card.style.removeProperty("border-color");
    if (animateBack) card.classList.add("is-returning");
    card.style.removeProperty("transform");
    if (animateBack) window.setTimeout(function(){card.classList.remove("is-returning");},360);
  }
  function move(x,y,event) {
    if (!dragging) return;
    deltaX=x-startX; deltaY=y-startY;
    if (!horizontalIntent && !verticalSaveIntent) {
      if (deltaY>14 && deltaY>Math.abs(deltaX)*1.08) verticalSaveIntent=true;
      else if (deltaY < -14 && Math.abs(deltaY)>Math.abs(deltaX)*1.08) { clear(false); return; }
      else if (Math.abs(deltaX)>8 && Math.abs(deltaX)>Math.abs(deltaY)*1.12) horizontalIntent=true;
      else return;
    }
    if (event && event.cancelable) event.preventDefault();
    const width=cardWidth, height=cardHeight;
    const progress=Math.min(1,Math.abs(deltaX)/(width*.42));
    const rotation=Math.max(-15,Math.min(15,deltaX/width*19));
    const lift=Math.min(9,Math.abs(deltaX)/width*10);
    card.style.transform="translate3d("+deltaX.toFixed(1)+"px,"+(-lift).toFixed(1)+"px,0) rotate("+rotation.toFixed(2)+"deg)";
    card.style.setProperty("--swipe-tint-opacity",(progress*.58).toFixed(3));
    card.classList.toggle("swipe-preview-like",horizontalIntent && deltaX>0);
    card.classList.toggle("swipe-preview-nope",horizontalIntent && deltaX<0);
    card.classList.toggle("swipe-preview-save",verticalSaveIntent);
    if (verticalSaveIntent) {
      const saveProgress=Math.min(1,Math.max(0,deltaY)/Math.max(1,height*.35));
      card.style.setProperty("--swipe-tint-opacity",(saveProgress*.72).toFixed(3));
      card.style.borderColor="rgba(255,203,37,"+(saveProgress*.9).toFixed(2)+")";
      card.style.transform="translate3d(0,"+Math.min(70,deltaY*.35).toFixed(1)+"px,0)";
    } else {
      card.style.borderColor=deltaX>0?"rgba(255,55,75,"+(progress*.92).toFixed(2)+")":"rgba(255,255,255,"+(progress*.8).toFixed(2)+")";
    }
  }
  function finish(x,y,mode,id,event) {
    if (!dragging || mode!==inputMode || (mode==="touch" && id!==activeTouchId) || (mode==="pointer" && id!==pointerId)) return;
    if (Number.isFinite(x) && Number.isFinite(y)) move(x,y,null);
    if (!dragging) return;
    const width=cardWidth, height=cardHeight;
    const elapsed=Math.max(1,performance.now()-startTime);
    const hVelocity=deltaX/elapsed, vVelocity=deltaY/elapsed;
    const hThreshold=Math.max(78,Math.min(132,width*.22));
    const acceptedHorizontal=horizontalIntent && (Math.abs(deltaX)>=hThreshold || (Math.abs(deltaX)>46 && Math.abs(hVelocity)>.58));
    const saveThreshold=Math.max(76,Math.min(150,height*.17));
    const acceptedSave=!horizontalIntent && deltaY>=saveThreshold && deltaY>Math.abs(deltaX)*1.08 && (verticalSaveIntent || vVelocity>.25);
    const productId=card.dataset.productId;
    if (acceptedHorizontal || acceptedSave) {
      dragging=false; inputMode=""; activeTouchId=null; pointerId=null;
      card.classList.remove("is-dragging","swipe-preview-like","swipe-preview-nope","swipe-preview-save");
      card.style.removeProperty("--swipe-tint-opacity"); card.style.removeProperty("border-color");
      animateDeckDecision(productId,acceptedSave?"save":(deltaX>0?"yes":"no"));
      return;
    }
    const wasTap=Math.abs(deltaX)<10 && Math.abs(deltaY)<10 && !horizontalIntent && !verticalSaveIntent;
    clear(true);
    if (wasTap) { modalReturnFocus=document.activeElement; openProductDetails(productId); }
  }
  function isGestureTarget(event) { return card.contains(event.target) && !event.target.closest("button, a"); }

  // Touch contacts use the touch event stream only; no pointer capture for fingers.
  surface.addEventListener("touchstart",function(event){
    if (!event.changedTouches || !event.changedTouches.length || !isGestureTarget(event)) return;
    const t=event.changedTouches[0]; begin(t.clientX,t.clientY,"touch",t.identifier);
  },{passive:true,signal});
  document.addEventListener("touchmove",function(event){
    if (!dragging || inputMode!=="touch" || !event.changedTouches) return;
    const t=Array.from(event.changedTouches).find(item=>item.identifier===activeTouchId);
    if(t) move(t.clientX,t.clientY,event);
  },{capture:true,passive:false,signal});
  document.addEventListener("touchend",function(event){
    if (!dragging || inputMode!=="touch" || !event.changedTouches) return;
    const t=Array.from(event.changedTouches).find(item=>item.identifier===activeTouchId);
    if(t) finish(t.clientX,t.clientY,"touch",t.identifier,event);
  },{capture:true,passive:true,signal});
  document.addEventListener("touchcancel",function(){ if(dragging && inputMode==="touch") clear(true); },{capture:true,passive:true,signal});

  // Mouse and stylus only; ignore pointer events generated by touch input.
  surface.addEventListener("pointerdown",function(event){
    if(event.pointerType==="touch" || !isGestureTarget(event) || event.button!==0 || event.isPrimary===false) return;
    begin(event.clientX,event.clientY,"pointer",event.pointerId);
    try { surface.setPointerCapture(event.pointerId); } catch(error) {}
  },{signal});
  document.addEventListener("pointermove",function(event){
    if(dragging && inputMode==="pointer" && event.pointerId===pointerId) move(event.clientX,event.clientY,event);
  },{capture:true,signal});
  document.addEventListener("pointerup",function(event){
    if(dragging && inputMode==="pointer" && event.pointerId===pointerId) finish(event.clientX,event.clientY,"pointer",event.pointerId,event);
  },{capture:true,signal});
  document.addEventListener("pointercancel",function(event){
    if(dragging && inputMode==="pointer" && event.pointerId===pointerId) clear(true);
  },{capture:true,signal});
}
document.addEventListener("pointerdown", function(event) {
  if (event.target && event.target.closest && event.target.closest("#discovery-filter-panel button")) panelPressUntil = Date.now() + 1500;
}, true);
document.addEventListener("click", handleClick);
document.addEventListener("change", handleChange);
document.addEventListener("input", handleInput);
document.addEventListener("submit", handleSubmit);
window.setInterval(async function() {
  if (!state || (currentView !== "discover" && currentView !== "training") || catalogPagePending ||
      !catalogManifest || catalogLoadedPages.size < catalogManifest.pages.length) return;
  const previousGeneratedAt = catalogManifest.generatedAt;
  await refreshCatalogManifest(true);
  if (catalogManifest && catalogManifest.generatedAt !== previousGeneratedAt) loadNextCatalogPage();
}, 90000);
window.addEventListener("scroll", function() {
  if (currentView === "discover" && state && state.settings.discoveryView === "grid" &&
      window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 900) {
    loadNextCatalogPage();
  }
}, { passive:true });
document.addEventListener("keydown", function(event) {
  if (modalRoot.innerHTML) {
    if (event.key === "Escape") {
      event.preventDefault();
      closeModal();
      return;
    }
    if (event.key === "Tab") {
      const dialog = modalRoot.querySelector('[role="dialog"]');
      if (!dialog) return;
      const focusable = Array.from(dialog.querySelectorAll('a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])'))
        .filter(function(element) { return element.getClientRects().length > 0; });
      if (!focusable.length) {
        event.preventDefault();
        dialog.focus();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && (document.activeElement === first || !dialog.contains(document.activeElement))) {
        event.preventDefault(); last.focus();
      } else if (!event.shiftKey && (document.activeElement === last || !dialog.contains(document.activeElement))) {
        event.preventDefault(); first.focus();
      }
    }
    return;
  }
  if (event.key === "Escape" && discoveryFiltersOpen) {
    event.preventDefault();
    discoveryFiltersOpen = false;
    render();
    const trigger = main.querySelector(".filter-menu-trigger");
    if (trigger) trigger.focus({ preventScroll: true });
    return;
  }
  if (["INPUT","TEXTAREA","SELECT"].includes(document.activeElement.tagName)) return;
  if (currentView === "discover" || currentView === "training") {
    const card = document.querySelector("#active-product-card");
    if (!card) return;
    // Les flèches ne votent que lorsque le clavier est sur la carte (ou nulle part ailleurs sur Découvrir) :
    // sur la page Entraînement, plus longue, ↓ doit continuer à faire défiler la page et non ajouter l'article à la liste.
    const active = document.activeElement;
    const focusOnDeck = Boolean(active && active.closest && active.closest(".deck-card-wrap"));
    const focusNowhere = !active || active === document.body || active === main;
    if (!focusOnDeck && !(currentView === "discover" && focusNowhere)) return;
    if (event.key === "ArrowRight") { event.preventDefault(); animateDeckDecision(card.dataset.productId, "yes"); }
    else if (event.key === "ArrowLeft") { event.preventDefault(); animateDeckDecision(card.dataset.productId, "no"); }
    else if (event.key === "ArrowDown") { event.preventDefault(); animateDeckDecision(card.dataset.productId, "save"); }
    else if (event.key === "Enter" && event.target === card) { event.preventDefault(); modalReturnFocus = card; openProductDetails(card.dataset.productId); }
    else if (event.key.toLowerCase() === "z" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); undoLast(); }
  }
});
async function boot() {
  catalogProducts = [];
  let catalogLoaded = false;
  if (showcaseView) {
    // La démo ne charge que deux fichiers figés : 10 articles et 6 inspirations.
    // Aucun manifeste, flux marchand, répertoire ou catalogue réel n'est consulté.
    const responses = await Promise.all([
      fetch("./data/demo-catalog.json", { cache:"no-store" }),
      fetch("./data/demo-pinterest-pins.json", { cache:"no-store" })
    ]);
    if (!responses[0].ok) throw new Error("Base de démonstration indisponible.");
    if (!responses[1].ok) throw new Error("Inspirations de démonstration indisponibles.");
    const demoCatalog = await responses[0].json();
    const demoProducts = (Array.isArray(demoCatalog.products) ? demoCatalog.products : [])
      .map(normalizeProduct).filter(function(product) { return isMenFit(product); });
    if (demoProducts.length !== 10 || new Set(demoProducts.map(function(product) { return product.id; })).size !== 10) {
      throw new Error("La base de démonstration doit contenir exactement 10 articles distincts.");
    }
    const demoPins = await responses[1].json();
    if (demoPins.privacy !== "PUBLIC" || !Array.isArray(demoPins.pins) || demoPins.pins.length !== 6) {
      throw new Error("La base d'inspirations de démonstration doit contenir exactement 6 épingles publiques.");
    }
    catalogProducts = demoProducts;
    catalogLoaded = true;
    catalogManifest = null;
    catalogDirectory = [];
    pinterestFeed = demoPins;
    catalogMeta = {
      status:"demo", productCount:10, liveProductCount:10, curatedProductCount:0,
      staleProductCount:0, sourceCount:demoCatalog.brandCount || 0, sources:[],
      syncedAt:demoCatalog.snapshotDate || null,
      message:"Base de démonstration fixe · 10 articles."
    };
  } else {
  try {
    const pinResponse = await fetch("./data/pinterest-pins.json", { cache: "no-store" });
    if (pinResponse.ok) {
      const payload = await pinResponse.json();
      if (payload.privacy === "PUBLIC" && Array.isArray(payload.pins)) pinterestFeed = payload;
    }
  } catch (error) { console.warn("Flux Pinterest non chargé.", error); }
  try {
    const visualResponse = await fetch("./data/pinterest-visual.json", { cache: "no-store" });
    if (visualResponse.ok) {
      pinterestVisual = await visualResponse.json();
      attachPinterestVisual(pinterestFeed.pins);
    }
  } catch (error) { console.warn("Analyse visuelle des Pins non chargée.", error); }
  try {
  try {
    const directoryResponse = await fetch("./data/merchant-directory.json", { cache:"no-store" });
    if (directoryResponse.ok) {
      const directoryPayload = await directoryResponse.json();
      catalogDirectory = Array.isArray(directoryPayload.entries) ? directoryPayload.entries : [];
      registerMenMerchants(catalogDirectory);
    }
  } catch (error) { console.warn("Répertoire des enseignes non chargé.", error); }
    await refreshCatalogManifest(true);
    if (catalogManifest && Array.isArray(catalogManifest.pages) && catalogManifest.pages.length) {
      const first = catalogManifest.pages.findIndex(page => !catalogLoadedPages.has(page.file));
      if (first >= 0) {
        const response = await fetch("./data/" + catalogManifest.pages[first].file.replace(/^data\//, ""), { cache:"no-store" });
        if (response.ok) {
          const payload = await response.json();
          catalogProducts = (payload.products || []).map(normalizeProduct).filter(function(product) { return isMenFit(product); });
          catalogLoadedPages.add(catalogManifest.pages[first].file);
          catalogLoaded = true;
        }
      }
    }
    if (!catalogLoaded) {
      const response = await fetch("./data/catalog.json", { cache:"no-store" });
      if (response.ok) {
        const payload = await response.json();
        catalogProducts = (payload.products || []).map(normalizeProduct).filter(function(product) { return isMenFit(product); });
        catalogLoaded = true;
      }
    }
  } catch (error) { console.warn("Catalogue distant non chargé.", error); }
  try {
    const response = await fetch("./data/catalog-meta.json", { cache: "no-store" });
    if (response.ok) catalogMeta = await response.json();
  } catch (error) { console.warn("État du catalogue marchand non chargé.", error); }
  }
  // Les configurations personnelles/externes ne sont pas chargées dans la démonstration.
  if (!showcaseView) {
    try {
      const response = await fetch("./data/community-config.json", { cache: "no-store" });
      if (response.ok) communityConfig = await response.json();
    } catch (error) { console.warn("Configuration communautaire non chargée.", error); }
    try {
      const response = await fetch("./data/ai-agent-config.json", { cache: "no-store" });
      if (response.ok) aiAgentConfig = await response.json();
    } catch (error) { console.warn("Configuration du personal shopper IA non chargée.", error); }
  }
  // Les vues embarquées du board utilisent un état de démonstration éphémère.
  // Elles ne lisent ni n'écrivent jamais les favoris, tailles ou interactions personnels.
  const stored = showcaseView ? null : await loadState();
  const base = createInitialState(catalogProducts);
  state = stored ? Object.assign(base, stored) : base;
  // Keep only products with explicit men's evidence or a confirmed men's-only manual entry.
  state.products = (Array.isArray(state.products) ? state.products : []).map(normalizeProduct).filter(function(product) { return isMenFit(product); });
  state.profile = Object.assign(base.profile, state.profile || {});
  state.profile.sizes = Object.assign(base.profile.sizes, state.profile.sizes || {});
  state.settings = Object.assign(base.settings, state.settings || {});
  // La saison « par défaut » suit la saison réelle : un réglage hérité d'une saison passée ne filtre plus en silence.
  const todaySeason = seasonFor(new Date());
  if (typeof state.settings.seasonAuto !== "boolean") {
    state.settings.seasonAuto = state.settings.season === seasonFor(new Date(state.updatedAt || Date.now()));
  }
  if (state.settings.seasonAuto && state.settings.season !== todaySeason) state.settings.season = todaySeason;
  state.settings.outfitFilters = Object.assign(base.settings.outfitFilters || {},state.settings.outfitFilters || {});
  state.settings.outfitFilters.styles = Array.isArray(state.settings.outfitFilters.styles) ? state.settings.outfitFilters.styles : (state.profile.preferredStyles || []);
  state.settings.outfitFilters.season = state.settings.outfitFilters.season || "Toute saison";
  state.savedOutfits = Array.isArray(state.savedOutfits) ? state.savedOutfits : [];
  const migrateLegacyPriceCeiling = state.settings.catalogBudgetMigration !== "multi-shop-v1";
  if (migrateLegacyPriceCeiling && state.settings.maxPrice === 20) state.settings.maxPrice = null;
  state.settings.catalogBudgetMigration = "multi-shop-v1";
  state.interactions = Object.assign(base.interactions, state.interactions || {});
  state.interactions.likes = Array.isArray(state.interactions.likes) ? state.interactions.likes : [];
  state.interactions.dislikes = Array.isArray(state.interactions.dislikes) ? state.interactions.dislikes : [];
  state.interactions.views = Array.isArray(state.interactions.views) ? state.interactions.views : [];
  state.interactions.saves = Array.isArray(state.interactions.saves) ? state.interactions.saves : [];
  state.interactions.undoEvents = Array.isArray(state.interactions.undoEvents) ? state.interactions.undoEvents : [];
  state.likedProducts = Array.isArray(state.likedProducts) ? state.likedProducts : [];
  state.outfitFeedback = state.outfitFeedback && typeof state.outfitFeedback === "object" && !Array.isArray(state.outfitFeedback) ? state.outfitFeedback : {};
  const localProducts = Array.isArray(state.products) ? state.products.map(normalizeProduct) : [];
  if (!catalogLoaded) {
    state.products = localProducts.length ? localProducts : catalogProducts;
  } else {
    const currentIds = new Set(catalogProducts.map(function(product) { return product.id; }));
    const currentIdentities = new Set(catalogProducts.map(productIdentity));
    const savedIds = new Set((state.likedProducts || []).map(function(item) { return item.productId; }));
    (state.interactions.likes || []).concat(state.interactions.dislikes || [], state.interactions.saves || []).forEach(function(item) { savedIds.add(item.productId); });
    const localManual = localProducts.filter(function(product) {
      const isFeedProduct = product.sourceType === "public-web" || product.sourceType === "awin" || product.feedId || product.advertiserId;
      return !isFeedProduct && !currentIdentities.has(productIdentity(product));
    });
    const cachedFeed = localProducts.filter(function(product) {
      const isFeedProduct = product.sourceType === "public-web" || product.sourceType === "awin" || product.feedId || product.advertiserId;
      const expiry = Date.parse(product.expiresAt || "");
      return isFeedProduct && !currentIds.has(product.id) && product.catalogStatus !== "stale" &&
        (!Number.isFinite(expiry) || expiry > Date.now());
    });
    const savedWithdrawn = localProducts.filter(function(product) {
      const isFeedProduct = product.sourceType === "public-web" || product.sourceType === "awin" || product.feedId || product.advertiserId;
      return isFeedProduct && !currentIds.has(product.id) && savedIds.has(product.id) &&
        !cachedFeed.some(cached => cached.id === product.id);
    }).map(function(product) {
      return Object.assign({}, product, {
        catalogStatus: "stale",
        availabilityStatus: "out_of_stock",
        availability: "Fiche absente du dernier flux marchand · à revérifier"
      });
    });
    const merged = new Map();
    catalogProducts.forEach(function(product) { merged.set(productIdentity(product), product); });
    cachedFeed.forEach(function(product) { if (!merged.has(productIdentity(product))) merged.set(productIdentity(product), product); });
    localManual.forEach(function(product) { if (!merged.has(productIdentity(product))) merged.set(productIdentity(product), product); });
    savedWithdrawn.forEach(function(product) { if (!merged.has(productIdentity(product))) merged.set(productIdentity(product), product); });
    state.products = Array.from(merged.values());
  }
  state.inspirations = Array.isArray(state.inspirations) ? state.inspirations.filter(function(item) { return item.source === "Pinterest" && isMenswearPin(item); }) : [];
  state.seenPinterestPins = Array.isArray(state.seenPinterestPins) ? state.seenPinterestPins : [];
  state.pinterestPins = (pinterestFeed.pins || []).filter(isMenswearPin);
  state.learnedPreferences = deriveLearnedPreferences(state);
  // Charger aussi les pages suivantes avant la première recommandation :
  // sinon le premier lot peut masquer les autres boutiques et les pièces éditoriales.
  if (catalogManifest && Array.isArray(catalogManifest.pages)) {
    for (let pageIndex = 0; pageIndex < catalogManifest.pages.length; pageIndex += 1) {
      const page = catalogManifest.pages[pageIndex];
      if (page && !catalogLoadedPages.has(page.file)) await loadCatalogPage(pageIndex);
    }
  }
  if (showcaseView) {
    // Les dix références sont disponibles dès le départ ; les essais modifient seulement la RAM.
    state.products = state.products.slice(0, 10);
    state.likedProducts = [];
    state.interactions.likes = [];
    state.interactions.dislikes = [];
    state.interactions.views = [];
    state.interactions.saves = [];
    state.interactions.undoEvents = [];
    state.interactions.lastAction = null;
    state.removedFavorites = [];
    state.savedOutfits = [];
    state.outfitFeedback = {};
    state.inspirations = [];
    state.seenPinterestPins = [];
    state.settings.discoveryView = String("cards");
    state.settings.objective = "Tout";
    state.settings.style = "Tous";
    state.settings.season = "Toute saison";
    state.settings.maxPrice = null;
    state.settings.communitySharing = false;
    state.settings.aiAgentConsent = false;
    state.settings.aiAgentAutoRefresh = false;
    communityConfig = { enabled:false, apiKey:"", projectId:"" };
    aiAgentConfig = { enabled:false, endpoint:"" };
  }
  aiAgentLastActionCount = aiAgentActionCount();
  render();
  updateSaveStatus(showcaseView ? "Mode démo · rien n'est enregistré" : "Stockage local prêt", "ok");
  if (!showcaseView && state.settings.communitySharing) refreshCommunity(false);
  if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
    navigator.serviceWorker.register("./sw.js").catch(function(error) { console.warn("Service worker non activé.", error); });
  }
}
boot().catch(function(error) {
  console.error("Initialisation SLEEK impossible :", error);
  main.innerHTML = '<div class="empty-state"><h2>Impossible de charger SLEEK</h2><p>' + esc(error.message) + '</p><button class="button-primary" type="button" onclick="location.reload()">Réessayer</button></div>';
});
