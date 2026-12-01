/*!
 * SOPP Access Gate v2
 * Verrou d'accès : l'application n'est utilisable que lorsqu'elle est ouverte
 * depuis SOPP Agents (https://sopp24.github.io/SOPP-agents/) après
 * déverrouillage (code d'accès de l'appareil + Face ID / Touch ID).
 *
 * Fonctionnement
 *  - SOPP Agents ouvre l'application avec un jeton signé dans le fragment
 *    d'URL (#sopp-access=…). Le fragment n'est jamais envoyé au serveur ; ce
 *    script le lit, vérifie la signature ECDSA avec la clé publique du
 *    propriétaire (OWNER_PUBLIC_KEY), le range dans le stockage du navigateur
 *    puis l'efface de l'adresse avant que l'application ne démarre.
 *  - La clé privée correspondante n'existe qu'à l'état chiffré (access.json
 *    de SOPP Agents) : sans le code d'accès, personne ne peut fabriquer un
 *    jeton valide, même en lisant ce dépôt public.
 *  - Sans jeton valide, l'interface est masquée et remplacée par un écran
 *    « Ouvrir SOPP Agents ».
 *  - L'accès expire après 30 minutes d'inactivité (renouvelé à l'usage) et au
 *    plus tard à l'échéance du jeton.
 *  - AUTH_URL renseigné (Worker `sopp-agents-auth`) : le jeton serveur est en
 *    plus vérifié à chaque ouverture puis toutes les 5 minutes.
 *
 * Important : une page statique publique ne peut pas se protéger elle-même.
 * Ce verrou empêche l'usage de l'application en dehors de SOPP Agents (un
 * jeton ne peut pas être fabriqué) ; il n'empêche pas de lire ou de copier le
 * code, ni de le contourner dans sa propre copie. Voir SECURITY.md.
 */
(function () {
  "use strict";

  var HUB_URL = "https://sopp24.github.io/SOPP-agents/";
  var AUTH_URL = ""; // ex. "https://sopp-agents-auth.<compte>.workers.dev"
  // Clé publique ECDSA P-256 (JWK) du propriétaire ; générée par scripts/access-key.mjs.
  var OWNER_PUBLIC_KEY = {"kty":"EC","crv":"P-256","x":"1Zv6zzJ3HHhMoxX9s-xGGJM9uZH3CFZZVWWIXqZujvY","y":"btz8AMhUOqW4sCaK5e5ZZtgnKkGA658xgmoqKKKDJL0"};
  var KEY = "soppAgentsAccess.v1";
  var IDLE_MS = 30 * 60 * 1000;
  var RECHECK_MS = 5 * 60 * 1000;
  var root = document.documentElement;

  // Développement local et tests : pas de verrou, sauf demande explicite.
  var host = location.hostname;
  var isLocal = location.protocol === "file:" || host === "localhost" || host === "127.0.0.1" || host === "[::1]";
  if (isLocal && !/[?&]soppgate=force\b/.test(location.search)) return;

  function now() { return Date.now(); }

  function b64urlToBytes(value) {
    var s = value.replace(/-/g, "+").replace(/_/g, "/");
    while (s.length % 4) s += "=";
    var bin = atob(s), bytes = new Uint8Array(bin.length), i;
    for (i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }

  function validRecord(r) {
    return !!r && r.v === 1 && typeof r.t === "string" && r.t.length >= 16 && r.t.length <= 2048 &&
      typeof r.e === "number" && r.e > now() && typeof r.a === "number" && now() - r.a < IDLE_MS;
  }

  function load() {
    var raw = null, r = null, k, stores = [];
    try { stores.push(window.sessionStorage); } catch (e) {}
    try { stores.push(window.localStorage); } catch (e) {}
    for (k = 0; k < stores.length && !raw; k += 1) {
      try { raw = stores[k].getItem(KEY); } catch (e) {}
    }
    try { r = raw ? JSON.parse(raw) : null; } catch (e) { r = null; }
    return validRecord(r) ? r : null;
  }

  function save(r) {
    var text = JSON.stringify(r);
    try { window.sessionStorage.setItem(KEY, text); } catch (e) {}
    try { window.localStorage.setItem(KEY, text); } catch (e) {}
  }

  function clear() {
    try { window.sessionStorage.removeItem(KEY); } catch (e) {}
    try { window.localStorage.removeItem(KEY); } catch (e) {}
  }

  // Vérifie un jeton « k1.<charge utile>.<signature> » signé par le hub.
  // Résout avec la date d'expiration (ms) ou 0 si le jeton est invalide.
  function verifyOwnerToken(token) {
    var parts = token.split(".");
    if (parts.length !== 3 || parts[0] !== "k1" || !window.crypto || !window.crypto.subtle) return Promise.resolve(0);
    var payloadBytes, signature;
    try { payloadBytes = b64urlToBytes(parts[1]); signature = b64urlToBytes(parts[2]); } catch (e) { return Promise.resolve(0); }
    return window.crypto.subtle.importKey("jwk", OWNER_PUBLIC_KEY, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"])
      .then(function (key) {
        return window.crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, signature, payloadBytes);
      })
      .then(function (ok) {
        if (!ok) return 0;
        var payload = JSON.parse(new TextDecoder().decode(payloadBytes));
        return payload && payload.v === 1 && typeof payload.exp === "number" && payload.exp > now() ? payload.exp : 0;
      })
      .catch(function () { return 0; });
  }

  // 1. Jeton transmis par SOPP Agents dans le fragment d'URL.
  var incoming = null;
  var match = /(?:^#|&)sopp-access=([A-Za-z0-9_-]{16,4096})/.exec(location.hash);
  if (match) {
    try {
      var text = new TextDecoder().decode(b64urlToBytes(match[1]));
      var payload = JSON.parse(text);
      if (payload && payload.v === 1 && typeof payload.t === "string" && typeof payload.e === "number") {
        incoming = { v: 1, t: payload.t, e: payload.e, a: now() };
      }
    } catch (e) { incoming = null; }
    try {
      var rest = location.hash.replace(/(^#|&)sopp-access=[A-Za-z0-9_-]+/, "$1").replace(/^#&/, "#").replace(/^#$/, "");
      history.replaceState(history.state, "", location.pathname + location.search + rest);
    } catch (e) {}
    if (!(incoming && validRecord(incoming))) incoming = null;
  }

  var candidate = incoming || load();
  var serverMode = !!AUTH_URL;
  var ownerMode = !!OWNER_PUBLIC_KEY;
  // Le préfixe du jeton décide de sa vérification : « k1. » = signé par le propriétaire,
  // « local. » = ancien jeton non signé, accepté uniquement si aucune clé publique n'est configurée.
  if (candidate) {
    if (ownerMode && candidate.t.indexOf("k1.") !== 0) candidate = null;
    else if (!ownerMode && candidate.t.indexOf("k1.") === 0) candidate = null;
    else if (serverMode && /^local\./.test(candidate.t)) candidate = null;
  }

  var style = document.createElement("style");
  style.id = "sopp-gate-style";
  style.textContent =
    "html.sopp-pending body>*{visibility:hidden!important}" +
    "html.sopp-locked,html.sopp-locked body{overflow:hidden!important;background:#08090b!important}" +
    "html.sopp-locked body>*:not(#sopp-gate){display:none!important}" +
    "#sopp-gate{position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;padding:24px;" +
    "background:#08090b;color:#f4f5f7;font:16px/1.5 -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;text-align:center}" +
    "#sopp-gate .sg-card{max-width:360px}" +
    "#sopp-gate .sg-eyebrow{margin:0 0 10px;font-size:12px;letter-spacing:.18em;color:#8b909a}" +
    "#sopp-gate h1{margin:0 0 10px;font-size:24px;font-weight:650;letter-spacing:-.01em}" +
    "#sopp-gate p.sg-msg{margin:0 0 22px;color:#b7bbc4}" +
    "#sopp-gate a.sg-btn{display:inline-block;padding:13px 22px;border-radius:999px;background:#f4f5f7;color:#08090b;font-weight:600;text-decoration:none}" +
    "#sopp-gate a.sg-btn:focus-visible{outline:2px solid #fff;outline-offset:3px}";
  (document.head || root).appendChild(style);

  function mountLock() {
    if (document.getElementById("sopp-gate")) return;
    var box = document.createElement("div");
    box.id = "sopp-gate";
    box.setAttribute("role", "dialog");
    box.setAttribute("aria-modal", "true");
    box.setAttribute("aria-labelledby", "sopp-gate-title");
    box.innerHTML =
      '<div class="sg-card"><p class="sg-eyebrow">ACCÈS VERROUILLÉ</p>' +
      '<h1 id="sopp-gate-title">Application protégée</h1>' +
      '<p class="sg-msg">Cette application s’ouvre uniquement depuis SOPP Agents, après déverrouillage.</p>' +
      '<a class="sg-btn" href="' + HUB_URL + '">Ouvrir SOPP Agents</a></div>';
    (document.body || root).appendChild(box);
  }

  function lock() {
    root.classList.remove("sopp-pending");
    root.classList.add("sopp-locked");
    window.SoppGate = { locked: true };
    if (document.body) mountLock();
    else document.addEventListener("DOMContentLoaded", mountLock, { once: true });
  }

  if (!candidate) { clear(); lock(); return; }

  // 2. Accès accordé : maintien tant que l'application est utilisée.
  var lastTouch = 0;
  function touch() {
    var t = now();
    if (t - lastTouch < 30000) return;
    lastTouch = t;
    var r = load();
    if (!r) { lock(); return; }
    r.a = t; save(r);
  }

  function grant(record) {
    save(record);
    root.classList.remove("sopp-pending");
    window.SoppGate = { locked: false };
    ["pointerdown", "keydown", "touchstart", "scroll"].forEach(function (name) {
      window.addEventListener(name, touch, { passive: true, capture: true });
    });
    document.addEventListener("visibilitychange", function () {
      if (document.visibilityState === "visible") {
        if (!load()) lock(); else touch();
      }
    });
    // 3. Vérification côté serveur (mode Worker).
    if (serverMode) {
      var verify = function () {
        var r = load();
        if (!r || !window.fetch) return;
        fetch(AUTH_URL.replace(/\/+$/, "") + "/session", {
          method: "GET",
          headers: { Authorization: "Bearer " + r.t },
          cache: "no-store"
        }).then(function (res) {
          if (res.status === 401 || res.status === 403) { clear(); lock(); }
        }).catch(function () { /* hors ligne : on conserve l'accès déjà accordé */ });
      };
      verify();
      setInterval(verify, RECHECK_MS);
    }
  }

  if (ownerMode) {
    // La signature se vérifie de façon asynchrone : l'interface reste masquée le temps du contrôle.
    root.classList.add("sopp-pending");
    window.SoppGate = { locked: true };
    verifyOwnerToken(candidate.t).then(function (exp) {
      if (!exp) { clear(); lock(); return; }
      candidate.e = Math.min(candidate.e, exp);
      grant(candidate);
    });
  } else {
    grant(candidate);
  }
})();
