# DRESSOPP

**Mode diligente.**

DRESSOPP — « Mode diligente. » — est un personal shopper visuel pour la mode masculine uniquement (homme, ou unisexe lorsque la pièce se porte aussi côté homme ; femme et pièces typiquement féminines exclues) : une expérience de découverte façon Tinder, construite autour d’un catalogue multi-boutiques et d’un moteur qui apprend de chaque réponse Oui, Non et de chaque article sauvegardé. Les Pins Pinterest synchronisés ou ajoutés comme inspirations alimentent le profil stylistique et les propositions de tenues ; leurs images sont analysées côté serveur par un modèle de vision, sans ajouter d’information technique à l’interface.

Site : https://sopp24.github.io/DRESSOPP/

## État vérifié du dépôt — 25 novembre 2026

Les éléments ci-dessous ont été comparés aux fichiers réellement présents sur la branche `main` (données du 24 novembre 2026). Les compteurs de catalogue sont un instantané daté, pas une promesse de volume permanent.

| Élément | État constaté |
|---|---|
| Répertoire des boutiques | **255 enseignes** ; les neuf catégories et leurs sous-totaux correspondent à `data/merchant-directory.json`. |
| Dernier catalogue publié | Généré le **24 novembre 2026 à 18:56:28 UTC** ; statut `partial`. |
| Fiches du catalogue | **487 au total** : 212 fiches publiques actives, 16 références éditoriales et 259 fiches publiques périmées. Parmi les 228 fiches actives, **131 sont proposables** (homme confirmé, boutique masculine ou unisexe adapté aux hommes) ; les références femme, les pièces typiquement féminines et les fiches dont le public est inconnu restent exclues de la découverte. |
| Sources actives du dernier instantané | 23 sources ont fourni des fiches exploitables ; 36 enseignes ont été examinées et 305 pages contrôlées lors de la dernière exécution. |
| Pinterest | Tableau `mode` confirmé **PUBLIC** ; **60 Pins synchronisés**, dont 55 reconnus comme mode masculine ; 3 unisexes, 1 d’audience indéterminée et 1 encore en attente d’analyse sont exclus des inspirations. Dernière synchronisation vérifiée : **24 novembre 2026 à 20:55:53 UTC**. |
| Analyse visuelle Pinterest | **59/60 images analysées (schéma v5)** par Gemma 4 via Cloudflare Workers AI ; public, pièces, styles, couleurs, matières, coupes, motifs, détails, palette et silhouette sont enregistrés dans `visualAnalysis`. Les signaux alimentent le moteur sans être affichés dans l’interface. |
| Personal shopper IA | Le mode local est disponible. Le Worker Cloudflare `dressopp-agent` est décrit dans `workers/dressopp-agent/` ; son état se contrôle avec son endpoint de santé (non vérifié lors de cet audit, sans accès réseau externe). Les recommandations distantes nécessitent toujours un consentement explicite dans l’application. |
| Partage communautaire | Désactivé et non configuré dans les fichiers publiés (`enabled: false`, sans identifiants de projet). |
| Avis | 93 fiches sur 487 comportent une note de **produit** ; aucune ne comporte actuellement de note de **marchand**. |

Le statut `partial` signifie que la collecte ne produit pas encore des fiches exploitables auprès de toutes les enseignes visées. Le répertoire de 255 boutiques est une liste de cibles, pas 255 flux marchands déjà connectés.

## Brief utilisateur — priorités permanentes

Cette section conserve la demande de référence pour faire évoluer les sources et les recommandations. Elle ne doit pas être remplacée par une simple liste de boutiques crawlables.

1. **Pinterest en priorité stylistique.** Tableau principal : https://fr.pinterest.com/sopppx24/mode/. Le tableau peut contenir des Pins non vestimentaires, féminins ou mixtes ; seules les références dont le public masculin est confirmé par l’analyse visuelle sont conservées pour les inspirations et les tenues. L’algorithme doit en extraire les styles, couleurs, matières, coupes et associations sans considérer chaque Pin comme une fiche produit.
2. **Zalando en priorité commerciale.** Zalando est bien présent dans le répertoire avec une priorité de collecte élevée. En revanche, aucune API catalogue partenaire ni connexion à un compte client Zalando n’est configurée dans ce dépôt. Lors de la dernière collecte enregistrée (23 novembre 2026), le domaine Zalando a été signalé comme bloqué/inaccessible au robot (`robots.txt` inaccessible ou accès refusé) ; cela n’empêche pas la présence de références éditoriales liées à Zalando dans le catalogue. Aucune wishlist personnelle n’est actuellement lue et aucun mot de passe ne doit être demandé ou stocké. Un import de wishlist n’est pas encore automatisé : il faudrait d’abord définir et valider un format d’export compatible.
3. **Adapter les propositions au style, à la catégorie et au budget.** Les univers prioritaires comprennent les multimarques (Zalando, ASOS, UNIQLO…), l’accessible/casual (BZB, Pull & Bear…), le premium et le luxe (Louis Vuitton, Dior, Lothaire…), les sneakers et le sport (Nike, adidas, Courir…) et les sous-vêtements (Calvin Klein, Undiz…).
4. **Fiabilité des marchands.** Trustpilot, Google Avis clients, Avis Vérifiés, Trusted Shops et Custplace sont des sources envisagées, pas des connecteurs actuellement intégrés. Le collecteur public ne renseigne pas les notes de marchands ; il peut récupérer une note de produit publiée dans les données structurées Schema.org. Une note produit ne doit jamais être assimilée à la fiabilité du vendeur.
5. **Publicités mode.** Meta Ad Library est une piste de veille, mais aucun collecteur Meta Ad Library n’est actuellement présent dans le dépôt. Si cette source est ajoutée, elle devra se limiter aux données publiques accessibles par un moyen autorisé. Elle ne donne pas accès au fil Instagram personnalisé de l’utilisateur et ne prouve pas qu’un produit est apprécié personnellement.
6. **Couverture internationale.** Le répertoire comprend 255 enseignes couvrant plusieurs univers de mode masculine, dans les mêmes univers que les références fournies. Les pays, devises, livraison et accès techniques varient selon les enseignes.

## Expérience de découverte en flux continu

- Une pièce à la fois en mode swipe, ou une grille.
- Glisser à gauche / **Non** : préférence négative ; glisser à droite / **Oui** : intérêt ; **Ajouter à ma liste** : sauvegarde.
- Les articles déjà évalués ou sauvegardés ne reviennent pas dans le flux normal.
- **Un paquet varié, pertinent d’abord.** Par-dessus le score de pertinence, le paquet est diversifié (`modules/diversify.js`) : à chaque carte, on ne choisit que parmi les pièces proches du meilleur score, puis on pénalise ce qui ressemble à ce qui vient d’être montré ou décidé (marque, boutique, type de pièce, style, couleur, tranche de prix). Une même marque ne revient presque jamais deux fois de suite ; les plafonds (deux cartes par marque, trois par boutique et trois par type de pièce sur les huit dernières) ne sont levés que si aucune autre pièce n’est assez pertinente, et la part de la journée est aussi surveillée. Environ 18 % des cartes sont une exploration hors du profil courant (jamais une marque ou un type de pièce refusés). L’ordre dépend d’une graine propre à chaque session, jamais du jour de la semaine.
- Le moteur local classe les produits selon les préférences apprises, le profil, les tailles, les marques, les couleurs, matières, coupes, le style, le budget, la saison et la fraîcheur des fiches.
- Le catalogue est découpé en pages de 120 produits. Le site charge la première page, puis précharge la suivante quand il reste environ huit propositions à découvrir. En mode grille, le prochain lot se charge aussi au défilement.
- **Filtres.** Catégorie, style, saison et budget se combinent en ET ; une pièce sans étiquette de style ou de saison reste proposée, mais passe après celles qui portent explicitement le style ou la saison choisis. La diversification s’applique à l’intérieur de la sélection filtrée. Si la sélection est vide, l’écran dit si tout a déjà été parcouru ou si les filtres sont trop étroits (avec le nombre d’articles qui reviendraient en assouplissant un filtre) et propose de les réinitialiser. La saison « par défaut » suit la saison réelle. Les filtres sont conservés entre les sessions.
- **Annuler.** Les annulations se succèdent (dix au plus) et la carte restaurée revient en tête du paquet.
- Quand toutes les pages publiées ont été parcourues, le site vérifie périodiquement si un nouveau manifeste est disponible. Une nouvelle collecte peut donc être consommée sans recharger manuellement l’application.
- Le workflow catalogue explore **36 enseignes par jour** parmi les 255, dont 12 priorités hautes et 24 sources en rotation. Les curseurs de rotation sont conservés dans `data/catalog-meta.json`.
- Ce fonctionnement supprime la limite artificielle de swipes. Il ne promet pas une infinité mathématique de vêtements : le volume réel dépend des produits que les sources publient, de leurs accès autorisés et de la disponibilité des articles. L’instantané publié le 24 novembre 2026 contient 212 fiches publiques actives et 16 références éditoriales, dont 131 proposables à un public masculin ; le statut général de la collecte reste `partial`.

## Apprentissage par les swipes

- **Ce qui est appris.** Chaque Oui, Non ou ajout à la liste met à jour des signaux sur le type de pièce (pull, pantalon, t-shirt, baskets…), la matière, la couleur, la coupe, le style, la marque et les mots-clés du titre. Un ajout à la liste compte plus qu’un Oui ; les décisions récentes pèsent plus que les anciennes. Une marque refusée au moins deux fois sans aucun Oui (ou un type de pièce refusé quatre fois) est rétrogradée.
- **Point de départ.** Les Pins Pinterest analysés (pièces visibles, mots-clés, requêtes de boutique) donnent un profil initial léger que quelques swipes suffisent à corriger : le classement est recalculé après chaque décision, et l’influence du profil appris augmente avec le nombre de décisions.
- **Agent IA.** Toutes les trois décisions, l’agent est relancé ; la charge utile contient un résumé `learned` (à privilégier / à éviter) que le Worker traite en priorité. L’agent local utilise les mêmes préférences apprises.
- **Analyse des Pins (version 5).** Pour chaque pièce, le Worker renvoie en plus des mots-clés de boutique et son importance (`hero` ou `supporting`), et pour chaque Pin des requêtes de boutique (`searchQueries`). Le classement s’en sert pour rapprocher les articles du tableau. Redéployer le Worker, puis relancer la synchronisation Pinterest pour réanalyser les Pins.
- **Lecture des Pins par le moteur.** Les Pins quasi identiques (même image, mêmes pièces) ne comptent qu’une fois ; un Pin récent et une analyse à forte confiance pèsent un peu plus ; les pièces `hero` comptent plus que les pièces d’appoint ; une marque nommée dans le texte du Pin laisse un petit signal de marque. Une analyse manquante, partielle ou abîmée retombe sur le texte du Pin sans bloquer l’affichage. Ces améliorations sont déterministes et n’appellent aucun modèle : les formats de données (`visualAnalysis`, `pinterest-pins.json`) restent inchangés.

## Pertinence Pinterest et public masculin

- **Public.** Une fiche est proposée si elle est confirmée homme (texte, déclaration vérifiée ou boutique marquée `audience: "men"` dans le répertoire) ou unisexe avec une pièce qui se porte côté homme. Les fiches femme, les pièces typiquement féminines (robe, jupe, lingerie…) et celles dont le public est inconnu ne sont jamais proposées. Le prédicat unique est `isMenFit` (`modules/audience.js`).
- **Classement.** Chaque pièce est comparée aux Pins masculins analysés (pièces, couleurs, matières, coupes, détails) ; les trois meilleures correspondances forment un score de proximité qui s’ajoute au profil appris.
- **Tenues.** Chaque tenue part d’un Pin et choisit une pièce par emplacement (haut, bas, chaussures, puis veste et accessoire seulement si le Pin d’origine en montre). Le choix tient compte des pièces déjà retenues : une seule couleur vive sauf look « color block », pas de mélange habillé et sportif quand le look n’en mélange pas, pas de short ni de sandales pour un look d’hiver, pas de manteau ni de gros pull pour un look d’été. Les couleurs, matières et coupes absentes d’une fiche sont lues dans son titre et sa description.
- **Collecte.** Le collecteur visite en priorité les pages produit au rayon homme et proches des pièces du tableau, et relègue les rayons femme/enfant.

## Le répertoire permanent des 255 enseignes

Le fichier de référence et ses métadonnées (domaine, URL, famille, gamme de prix indicative, région, priorité et statut de collecte) sont dans [`data/merchant-directory.json`](./data/merchant-directory.json). La liste est éditoriale, adaptée au brief, et n’est pas un classement mondial par chiffre d’affaires. Sa présence ne garantit ni que la boutique accepte le crawl, ni qu’elle livre dans tous les pays, ni qu’elle expose des fiches exploitables.

### Multi-marques & grands magasins (32)

Zalando · ASOS · ABOUT YOU · La Redoute · Galeries Lafayette · Printemps · 24S · Farfetch · SSENSE · END. · MR PORTER · Mytheresa · LUISAVIAROMA · YOOX · Browns · Selfridges · Harrods · Flannels · Nordstrom · Macy's · Urban Outfitters · NEXT · Marks & Spencer · Boozt · Care of Carl · L'Exception · Beige Habilleur · LYNDI · Goodhood · Slam Jam · Très Bien · Kolroy Studio

### Accessible, casual & essentiels (34)

UNIQLO · Zara · BZB · Pull & Bear · Bershka · H&M · Mango Man · C&A · Celio · Jules · Kiabi · Primark · GAP · J.Crew · Abercrombie & Fitch · Hollister · American Eagle · Cotton On · PacSun · Selected Homme · Only & Sons · Jack & Jones · GU · MUJI · River Island · Industrie · The Iconic · Asphalte · Octobre Éditions · FAGUO · Olow · LePantalon · Montlimart · Armor Lux

### Premium, heritage & créateurs (57)

COS · ARKET · Massimo Dutti · Levi's · Carhartt WIP · Weekday · Charles Tyrwhitt · Lacoste · Fred Perry · Tommy Hilfiger · Polo Ralph Lauren · GANT · Barbour · Paul Smith · Sandro · AMI Paris · A.P.C. · Maison Kitsuné · Acne Studios · Our Legacy · Norse Projects · Folk · Universal Works · Percival · Edwin · Nudie Jeans · G-Star RAW · Diesel · Wrangler · Lee · Dickies · Filson · Rains · K-Way · Lothaire · Asket · Hast · BonneGueule · A Day's March · Homecore · Hircus · Officine Générale · Le Mont Saint Michel · NN07 · Samsøe Samsøe · mfpen · Wax London · Kestin · John Smedley · Story MFG · Drôle de Monsieur · Études Studio · OAS · A Kind of Guise · Adsum · Corridor · Kardo

### Luxe & maisons de mode (33)

Louis Vuitton · Dior · Gucci · Prada · Saint Laurent · Balenciaga · Bottega Veneta · Celine · Loewe · Givenchy · Burberry · Moncler · Canada Goose · Stone Island · C.P. Company · Loro Piana · Zegna · Brunello Cucinelli · Hermès · Maison Margiela · Jacquemus · Off-White · Valentino · Alexander McQueen · Kenzo · Studio Nicholson · LEMAIRE · Drake's · Marni · Casablanca · JW Anderson · Martine Rose · BODE

### Sneakers, chaussures & sport (29)

Nike · adidas · New Balance · Puma · ASICS · Converse · Courir · JD Sports · Foot Locker · SNIPES · Decathlon · Footpatrol · Size? · BSTN · Asphaltgold · Vans · Reebok · On · HOKA · Salomon · Mizuno · Saucony · VEJA · Autry · Golden Goose · Aigle · Gramicci · Patagonia · nanamica

### Sous-vêtements & essentiels (17)

Calvin Klein · Undiz · Intimissimi Uomo · HOM · Sloggi · DIM · Hanes · Jockey · Björn Borg · SAXX · CDLP · Sunspel · Derek Rose · Zimmerli · Pump! · Falke · Skims

### Streetwear & labels asiatiques (26)

BAPE · Human Made · NEEDLES · COMME des GARÇONS · Yohji Yamamoto · ISSEY MIYAKE · Ader Error · thisisneverthat · MUSINSA · BEAMS · United Arrows · NANO universe · Urban Research · Stüssy · Supreme · Palace · Kith · Represent · Dover Street Market · Daily Paper · Patta · Arte Antwerp · Manastash · Brain Dead · Dime · Golf Wang

### Seconde main & marketplaces mode (8)

Vestiaire Collective · Vinted · Depop · Grailed · StockX · GOAT · The RealReal · eBay

### Amériques, Asie-Pacifique & autres marchés (19)

Myntra · AJIO · Tata CLiQ Fashion · Renner · Dafiti · Reserva · Hering · Osklen · Liverpool · El Palacio de Hierro · Falabella · Ripley · Netshoes · Centauro · Country Road · Assembly Label · Academy Brand · David Jones · Riachuelo

## Collecte et qualité des fiches

Le collecteur `scripts/refresh-public-catalog.mjs` :
- sélectionne un lot tournant dans le répertoire ; les boutiques prioritaires sont revisitées plus souvent ;
- lit les sitemaps et les pages publiques en respectant `robots.txt` ;
- limite les pages explorées et espace les requêtes par domaine ;
- extrait les produits structurés Schema.org et, en secours, certaines métadonnées Open Graph ;
- exige un nom, un prix en EUR, une URL produit HTTPS et une image HTTPS ;
- déduplique les fiches par URL, conserve les références éditoriales et marque les fiches périmées ;
- ne contourne ni authentification, ni CAPTCHA, ni blocage HTTP 401/403/429.

La synchronisation publie :
- [`data/catalog-manifest.json`](./data/catalog-manifest.json) : index des pages et compteurs ;
- `data/catalog-pages/page-XXXX.json` : pages de produits ;
- [`data/catalog-meta.json`](./data/catalog-meta.json) : état des sources, dates, résultats et curseurs ;
- [`data/catalog.json`](./data/catalog.json) : aperçu de compatibilité (première page).

Le prix et le stock correspondent au dernier contrôle. Le marchand reste la référence avant achat. Les descriptions, images et autres contenus restent soumis aux conditions des boutiques et aux droits applicables ; respecter `robots.txt` ne constitue pas une licence générale de réutilisation. Les pages inaccessibles ou dépourvues de données structurées sont signalées et non contournées.

## Personal shopper IA intégré

Le personal shopper local est **disponible sans configuration externe**. L’utilisateur le lance depuis le panneau dédié ; il croise les préférences, les votes Oui/Non, les favoris, les attributs des vêtements et les titres, tags et analyses visuelles des Pins Pinterest synchronisés ou ajoutés manuellement. Il diversifie les boutiques et les catégories, et explique ses recommandations à partir des informations présentes dans les fiches. Ce mode fonctionne dans le navigateur, sans clé API ni transfert de données. L’actualisation automatique est une option distincte, désactivée par défaut ; lorsqu'elle est activée, l’analyse peut être relancée après trois nouvelles décisions.

Le mode génératif Cloudflare Workers AI est déployé dans `workers/dressopp-agent/` et utilise le modèle `@cf/google/gemma-4-26b-a4b-it` ([documentation Cloudflare](https://developers.cloudflare.com/workers-ai/models/gemma-4-26b-a4b-it/)). Son endpoint est `https://dressopp-agent.asoppelsa.workers.dev` ; son état peut être contrôlé avec [l’endpoint de santé](https://dressopp-agent.asoppelsa.workers.dev/health). Les recommandations personnalisées à partir du profil, des votes et des fiches candidates ne sont envoyées à ce Worker qu’après accord explicite dans DRESSOPP. En cas d’erreur ou d’indisponibilité, le personal shopper local prend le relais.

Le même Worker fournit une route privée d’analyse visuelle utilisée par le workflow Pinterest. Elle reçoit les images publiques du tableau, les analyse avec la capacité de vision de Gemma 4 et renvoie des caractéristiques normalisées. Cette tâche de synchronisation traite les références publiques du tableau ; elle ne transmet pas le profil personnel, les tailles ou les interactions de l’utilisateur.

L’agent classe au maximum 50 candidats déjà présents dans le catalogue. Il ne fabrique pas de produits et ne remplace pas le collecteur : les connecteurs et la collecte quotidienne trouvent les pièces réelles, l’agent choisit celles à afficher en premier. L’option d’actualisation automatique relance l’analyse locale après trois nouvelles décisions ; l’envoi à Cloudflare n’a lieu que si le consentement est actif.

## Pinterest — source stylistique prioritaire

Le tableau `sopppx24/mode` est la référence d’inspiration prioritaire. Le workflow `.github/workflows/pinterest-daily.yml` synchronise le tableau via Pinterest API v5, puis déclenche l’analyse visuelle des images nouvelles, modifiées ou encore dépourvues d’analyse valide. Le flux utilise les autorisations `boards:read` et `pins:read` et le mécanisme Client Credentials pour les ressources publiques ([documentation officielle Pinterest](https://dev.pinterest.com/docs/getting-started/set-up-authentication-and-authorization/)). Le tableau doit être public pour le mécanisme de publication dans ce dépôt public. Les tableaux secrets nécessitent une autorisation utilisateur adaptée et un stockage privé : aucun Pin privé ne doit être publié ici.

**État vérifié au 25 novembre 2026 :** le fichier `data/pinterest-pins.json` indique `privacy: PUBLIC` pour le tableau `mode` et contient **60 Pins**, dont 59 munis d’une analyse visuelle valide (version 5) ; un Pin reste à analyser lors du prochain passage. 55 Pins sont reconnus comme mode masculine ; 3 Pins unisexes, 1 Pin d’audience indéterminée et 1 Pin non analysé sont écartés. Dernière synchronisation : `2026-11-24T20:55:53.713Z` (UTC).

### Analyse visuelle automatique

Le workflow GitHub Actions envoie les images publiques au Worker Cloudflare `dressopp-agent`, route privée `/analyze-pins`. L’accès à cette route est protégé par le secret partagé `PINTEREST_SYNC_TOKEN`, stocké dans les secrets GitHub Actions et dans les secrets du Worker ; sa valeur ne doit jamais être ajoutée au dépôt. Le Worker n’accepte que les images HTTPS du domaine `i.pinimg.com`, contrôle les redirections et limite le type et la taille des images.

Le modèle Gemma 4 renvoie un résumé descriptif ainsi que des listes normalisées de styles, couleurs, matières, coupes et motifs, avec un indicateur de confiance. Les signaux sont enregistrés dans le champ technique `visualAnalysis` de chaque Pin. Ils alimentent les correspondances entre les tenues Pinterest, la garde-robe et les produits du catalogue, ainsi que les inspirations transmises au personal shopper distant lorsque l’utilisateur a donné son consentement.

Les caractéristiques issues de la vision ne sont pas ajoutées aux tags affichés sur les cartes Pinterest et ne créent pas de nouvelle rubrique ou de réglage dans l’application. Les analyses sont réutilisées tant que l’URL de l’image ne change pas ; seules les images nouvelles, modifiées ou en échec sont renvoyées au modèle lors des synchronisations suivantes. Une image non vestimentaire peut être classée comme telle et ne fournit alors aucun signal de mode.

Cette analyse porte sur les images du tableau public et ses métadonnées sont conservées dans le dépôt public. Elle ne transforme jamais un Pin en fiche commerciale et ne fabrique ni marque, ni prix, ni lien produit.

La configuration et les étapes d’activation sont détaillées dans [`docs/PINTEREST.md`](./docs/PINTEREST.md).

## Zalando et comptes personnels

Zalando est une source prioritaire du répertoire, mais le dépôt ne contient actuellement ni connecteur partenaire Zalando ni connexion à un compte client. La dernière collecte enregistrée a signalé le domaine comme bloqué/inaccessible au robot. DRESSOPP ne doit jamais demander le mot de passe Zalando, automatiser une connexion en contournant les protections ou prétendre avoir accès à une wishlist qui n’a pas été fournie. Un éventuel import manuel nécessitera un format compatible à définir ; aucun importateur de wishlist Zalando dédié n’est actuellement implémenté.

## Avis marchands, popularité et publicités

Les plateformes citées dans le brief (Trustpilot, Google Avis clients, Avis Vérifiés, Trusted Shops, Custplace) ne constituent pas un flux libre et universel. **Aucun connecteur direct vers ces plateformes n’est actuellement implémenté.** Le collecteur peut lire une note de produit lorsqu'elle apparaît dans les données structurées Schema.org de la fiche ; il renseigne séparément `productRating` et laisse `merchantRating` vide pour les fiches importées du Web public. Dans l’instantané du 12 novembre 2026, 43 fiches sur 211 ont une note de produit et aucune n’a une note de marchand. Une donnée de réputation future ne sera utilisable que si son origine, sa date, sa portée et les droits d’accès sont vérifiables.

Meta Ad Library peut aider à analyser certaines publicités publiques, mais **aucune intégration de cette source n’est actuellement implémentée**. Elle ne permet pas de reconstruire le fil publicitaire personnalisé d’un compte Instagram. Une publicité est un signal de visibilité, pas une preuve de qualité, de stock ou de préférence personnelle.

## Vie privée et données

Par défaut, le profil, les tailles, les votes, les préférences, la garde-robe et les interactions sont stockés dans IndexedDB, avec un repli localStorage. Le classement et le personal shopper local ne transmettent pas ces données. **Si l’utilisateur donne son consentement au mode Cloudflare**, un sous-ensemble de préférences générales, filtres, retours récents et résumés de 50 fiches candidates maximum est transmis au Worker ; les tailles exactes, notes privées, e-mail, URL et images ne font pas partie du payload décrit par les tests. Le consentement peut être retiré.

Le partage communautaire est actuellement désactivé et non configuré dans `data/community-config.json`. S’il est activé ultérieurement, DRESSOPP transmet des étiquettes de goûts et des identifiants hachés de fiches publiques à Firebase. Ces identifiants sont pseudonymisés, pas anonymes au sens strict ; les règles décrites dans `docs/COMMUNITY.md` permettent aux utilisateurs authentifiés de lire les profils communautaires. Lire cette documentation et configurer les règles Firestore avant toute activation.

Le dépôt est public : seules des données de sources publiques doivent y être publiées. Le flux Pinterest contient les Pins du tableau confirmé public `sopppx24/mode` ainsi que leurs métadonnées d’analyse visuelle (`visualAnalysis`) ; ces métadonnées sont donc elles aussi publiques. Les images sont analysées côté Worker à partir du CDN public Pinterest. Les interactions, tailles, notes privées et préférences personnelles restent dans IndexedDB ; elles ne sont pas incluses dans le flux Pinterest. Aucun jeton, identifiant ou mot de passe Pinterest/Zalando ne doit être committé.

## Automatisations GitHub

- Catalogue : [workflow catalogue](https://github.com/sopp24/DRESSOPP/actions/workflows/refresh-public-catalog.yml), planifié chaque jour à 08 h 17 (Europe/Paris).
- Pinterest : [workflow Pinterest](https://github.com/sopp24/DRESSOPP/actions/workflows/pinterest-daily.yml), planifié chaque jour à 12 h (Europe/Paris). Il synchronise les Pins publics, analyse uniquement les images à enrichir via Cloudflare Workers AI, puis commit le flux JSON actualisé.
- Chaque mise à jour du catalogue republie le site GitHub Pages après la génération des pages.
- Les horaires GitHub Actions sont des heures cibles et peuvent être retardés.

Le dépôt étant public et les workflows utilisant `ubuntu-latest`, les runners standard GitHub Actions pour dépôts publics sont gratuits selon la documentation GitHub ([référence des runners](https://docs.github.com/fr/actions/reference/runners/github-hosted-runners)). GitHub Pages n’est toutefois pas destiné ni autorisé comme hébergement gratuit d’une activité en ligne, d’un site e-commerce ou d’un SaaS ([limites officielles de GitHub Pages](https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits)). Si DRESSOPP devient principalement un service commercial, transactionnel ou SaaS, il faudra donc migrer vers un hébergement adapté avant cette évolution.

## Développement

- Site : https://sopp24.github.io/DRESSOPP/
- Prérequis pour les tests et le Worker : Node.js 22 (version utilisée dans les workflows GitHub Actions).
- Lancer localement : `python3 -m http.server 8000`, puis ouvrir http://localhost:8000.
- Tests : `npm test` (vérifications de syntaxe JavaScript puis suite de tests Node.js).

### Structure

- `app.js` : interface, swipe, vues et chargement progressif.
- `modules/engine.js` : filtres, apprentissage et classement local (le tableau Pinterest pèse dans le score).
- `modules/diversify.js` : diversification du paquet de cartes (fenêtre glissante, plafonds, exploration, graine de session).
- `modules/audience.js` : règle unique « homme ou unisexe adapté » (`isMenFit`), boutiques 100 % homme.
- `modules/agent.js` : préparation et validation des recommandations IA.
- `modules/outfits.js` : extraction de signaux stylistiques des Pins, proximité produit/Pin (`pinterestAffinity`) et associations de tenues.
- `modules/store.js` : stockage local.
- `scripts/refresh-public-catalog.mjs` : collecte et pagination des produits publics autorisés.
- `scripts/sync-pinterest.mjs` : synchronisation Pinterest officielle.
- `data/merchant-directory.json` : répertoire éditorial des 255 enseignes.
- `data/public-sources.json` : paramètres de rotation (36 enseignes par exécution, dont 12 emplacements prioritaires).
- `data/catalog-seeds.json` : références produits éditoriales conservées lors des collectes.
- `data/catalog-manifest.json` et `data/catalog-pages/` : manifeste et pages du catalogue.
- `data/pinterest-pins.json` : instantané du tableau Pinterest public, avec les Pins synchronisés et leurs analyses visuelles dans `visualAnalysis`.
- `workers/dressopp-agent/` : code du Worker Cloudflare du mode génératif.
- `docs/SOURCES.md`, `docs/AI-AGENT.md`, `docs/PINTEREST.md`, `docs/COMMUNITY.md` et `docs/DEPLOYMENT.md` : documentation technique détaillée.
- `.github/workflows/refresh-public-catalog.yml` : actualisation quotidienne du catalogue et déclenchement de Pages si les données changent.
- `.github/workflows/pinterest-daily.yml` : synchronisation Pinterest lorsque les secrets et autorisations sont configurés.
- `.github/workflows/deploy-pages.yml` : tests et déploiement GitHub Pages à chaque push sur `main` ou lancement manuel.
- `.github/workflows/responsive-qa.yml` : tests et contrôle visuel responsive avant fusion (`scripts/visual-qa.mjs`).
- `sopp-gate.js` : verrou d’accès SOPP Agents (voir ci-dessous).

## Verrouillage d’accès

DRESSOPP est conçu pour être ouvert depuis [SOPP Agents](https://sopp24.github.io/SOPP-agents/), qui se déverrouille par Face ID / Touch ID puis ouvre l’application avec un jeton signé dans le fragment d’URL (`#sopp-access=…`). Ouverte directement, l’application affiche un écran de verrouillage.

- Le module `sopp-gate.js` est chargé en premier script de `index.html` et de `privacy.html`, qui portent aussi `noindex, nofollow`. Il retire le fragment de l’adresse avant le démarrage de l’application.
- En développement local (`localhost`, `127.0.0.1`, `file:`), le verrou est ignoré ; `?soppgate=force` le force pour le tester.
- Une page statique publique ne peut pas cacher son propre code : ce verrou empêche l’usage normal hors de SOPP Agents, mais une vraie protection demande un dépôt privé derrière le Worker authentifié (voir `SOPP-agents/cloudflare-auth`).
