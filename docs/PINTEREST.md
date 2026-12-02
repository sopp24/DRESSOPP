# Pinterest dans DRESSOPP

## Priorité stylistique

Le tableau de référence est :

https://fr.pinterest.com/sopppx24/mode/

Pinterest est une source d’inspiration prioritaire, pas un catalogue commercial. DRESSOPP ne conserve dans les recommandations que les références de mode masculine confirmées. Les Pins féminins, mixtes/unisexes, ambigus ou non vestimentaires sont exclus des inspirations et des compositions de tenues. Les signaux retenus (styles, couleurs, matières, coupes, motifs et détails) construisent les préférences ; les Pins ne sont jamais convertis automatiquement en fiches marchandes, prix ou liens produit inventés.

Le moteur accorde davantage de poids aux signaux stylistiques Pinterest. Les réponses Oui/Non sur les produits et le feedback sur les tenues peuvent ensuite corriger ou confirmer ces inspirations.

## Synchronisation

Le workflow `.github/workflows/pinterest-daily.yml` est prévu chaque jour à 12 h (Europe/Paris) et peut être lancé depuis GitHub Actions.

Il utilise Pinterest API v5 :
- `GET /boards` pour retrouver le tableau `mode` ;
- `GET /boards/{board_id}/pins` pour lire les Pins ;
- comparaison des identifiants pour repérer les nouvelles épingles.

Le script actuel n’écrit dans `data/pinterest-pins.json` que si l’API confirme que le tableau est **PUBLIC**. Le dépôt DRESSOPP est public ; le fichier publié est donc public également. Aucun tableau secret ou contenu privé ne doit y être publié.

## Activation avec l’application Pinterest

1. Créer une application dans le portail développeur : https://developers.pinterest.com/
2. Utiliser le compte Pinterest qui possède le tableau `sopppx24/mode`.
3. Configurer les autorisations minimales `boards:read` et `pins:read`.
4. Dans GitHub, ouvrir **Settings → Secrets and variables → Actions → New repository secret** et ajouter :
   - `PINTEREST_APP_ID` : identifiant de l’application ;
   - `PINTEREST_APP_SECRET` : secret de l’application.
5. Générer un jeton privé avec `openssl rand -hex 32`. Dans un terminal, depuis le dossier `workers/dressopp-agent`, le configurer côté Cloudflare puis redéployer le Worker :
   ```bash
   npx wrangler secret put PINTEREST_SYNC_TOKEN
   npx wrangler deploy
   ```
   Lorsque Cloudflare demande une valeur, coller le jeton généré.
6. Dans GitHub, ouvrir **Settings → Secrets and variables → Actions → New repository secret**, nommer ce secret `PINTEREST_SYNC_TOKEN` et coller exactement le même jeton.
7. Le workflow génère un jeton Client Credentials pour les endpoints autorisés. Ce mode agit au nom de l’application et non d’un utilisateur tiers ; il ne donne pas accès à toutes les ressources d’un compte.
8. Un secret `PINTEREST_ACCESS_TOKEN` peut être utilisé à la place. Pour des ressources utilisateur qui nécessitent un consentement, il faut le flux OAuth Authorization Code et les scopes correspondants.
9. Lancer [Actions → Synchronisation Pinterest](https://github.com/sopp24/DRESSOPP/actions/workflows/pinterest-daily.yml) pour vérifier le premier passage.

Les scopes secrets `boards:read_secret` et `pins:read_secret` ne doivent être utilisés que dans un flux OAuth utilisateur qui a obtenu ce consentement. Le mécanisme public actuel refuse de publier les Pins secrets. Pour une utilisation future de tableaux privés, les données devront être stockées dans un backend privé et non dans ce dépôt public.

## Analyse visuelle automatique

Après la synchronisation Pinterest, le workflow transmet au Worker Cloudflare les images qui n’ont pas encore été analysées avec la version courante du schéma ou dont l’URL a changé. Le Worker utilise le modèle Gemma 4 avec sa capacité de vision. Les images sont récupérées uniquement depuis `i.pinimg.com`, puis analysées côté serveur.

La version 5 de `visualAnalysis` décrit les styles, couleurs, matières, coupes et motifs, mais aussi les pièces identifiables une par une (type, couleur, matière, coupe, motif et détails), les détails de construction, la silhouette générale, les associations de couleurs, les superpositions, les saisons et les contextes d’usage possibles. Les champs incertains sont laissés vides plutôt que déduits. Un résumé et une formule de tenue synthétisent les éléments visibles.

Ces informations techniques alimentent le moteur de correspondance des tenues : les types de pièces et les détails visibles servent à rapprocher les inspirations des fiches du catalogue, et les saisons explicites peuvent affiner les filtres. Elles ne sont pas affichées dans les cartes, les tags visibles ou les paramètres de l’application. Une hausse de version du schéma déclenche une nouvelle analyse des Pins existants, même lorsque leur image n’a pas changé.

L’analyse est facultative tant que `PINTEREST_SYNC_TOKEN` n’est pas configuré : la synchronisation classique continue et les images non analysées seront retentées lors d’un prochain passage. Une image inaccessible ou non vestimentaire n’interrompt pas le reste du flux.

## Analyse photo des pièces (recherche par image gratuite)

L'analyse Gemma décrit bien l'ambiance d'un Pin, mais un modèle de langage invente parfois des accessoires ou se trompe de couleur, et les fiches marchandes ont souvent des attributs texte pauvres ou faux. Rapprocher un Pin d'un produit uniquement par mots-clés donnait donc des tenues peu pertinentes (souvent le même pull, le même jean et les mêmes baskets).

Le workflow `.github/workflows/pinterest-visual-match.yml` ajoute une vraie **recherche par image**, sur le principe de Google Lens, entièrement gratuite et sans clé API :

1. **Segmentation des vêtements** : chaque image de Pin passe dans `Xenova/segformer_b2_clothes` (modèle open source exécuté en ONNX sur le CPU de GitHub Actions). On obtient une zone par pièce réellement visible : haut, bas, chaussures, couvre-chef, sac, ceinture, écharpe, lunettes.
2. **Recadrage sur fond blanc** de chaque zone, comme une photo produit.
3. **Embeddings mode** avec `Marqo/marqo-fashionSigLIP` (licence Apache 2.0, entraîné sur des fiches produits de mode) : chaque pièce devient un vecteur qui décrit sa forme, sa matière et sa texture.
4. **Couleur mesurée** sur les pixels de la pièce : la moyenne de luminance médiane écarte les ombres et les reflets, puis la teinte est nommée dans le vocabulaire de l'application.
5. **Type de pièce** (pull, veste, jean, mocassins…) par classement zéro-shot du même modèle.
6. **Index catalogue** : chaque photo produit est encodée de la même manière. Si la pièce est portée par un mannequin, la photo est d'abord recadrée sur le vêtement concerné. Les logos et les visuels texte sont écartés.
7. **Rapprochement** : pour chaque pièce du Pin, les fiches du même emplacement sont classées par similarité d'image. Le classement ajoute un bonus quand la couleur réelle est proche et quand le type de pièce est le même. Un accessoire n'est comparé qu'à un accessoire du même genre.

Le résultat est publié dans `data/pinterest-visual.json`, une ligne par Pin. L'application l'utilise de trois façons :

- **Tenues** : la ressemblance photo est le signal le plus fort du score (`VISUAL_MATCH_WEIGHT` dans `modules/outfits.js`). Une fiche comparée et jugée différente est légèrement pénalisée. Les emplacements à remplir suivent les zones réellement détectées, et non les accessoires devinés par le modèle de langage.
- **Entraînement** : chaque carte de Pin affiche des repères sur la photo. Elle liste aussi les pièces détectées, avec une pastille de couleur et les articles du catalogue qui leur ressemblent.
- **Découvrir** : la même affinité visuelle remonte les articles proches des Pins du tableau.

Le workflow se lance après chaque synchronisation Pinterest et chaque actualisation du catalogue. Il peut aussi être lancé à la main. Les modèles (~400 Mo) et les embeddings déjà calculés sont mis en cache entre deux passages : seules les nouvelles images sont encodées. Un passage complet prend environ 6 minutes, un passage incrémental moins de 2 minutes.

Pour l'exécuter en local :

```bash
npm install --no-save @huggingface/transformers@3.8.1 --onnxruntime-node-install-cuda=skip
npm run visual-match            # options : --limit-pins 5 --limit-products 40
```

Limites : le modèle de segmentation regroupe les couches du haut du corps (veste et pull) dans une même zone. Le type le plus visible est alors retenu, et la zone reste ouverte aux deux emplacements quand le modèle hésite. Une image produit bloquée par un marchand (HTTP 403) n'est pas indexée et garde le score texte habituel. La pertinence dépend enfin de la richesse du catalogue : si aucune fiche proche n'existe, la carte l'indique plutôt que de proposer un faux équivalent.

## Données et confidentialité

`data/pinterest-pins.json` contient les Pins publics synchronisés, leurs identifiants, liens, titres/descriptions, images et métadonnées d’analyse visuelle. Le dépôt étant public, ces métadonnées techniques le sont également ; seules les images du tableau explicitement public sont traitées. Les interactions et feedbacks personnels restent dans IndexedDB sur l’appareil. Les identifiants ou mots de passe Pinterest ne doivent jamais être committés dans le dépôt.

## Limites

- L’application Pinterest et les autorisations API doivent être valides.
- Les pages du tableau doivent être publiques pour le workflow actuel.
- Le client credentials ne remplace pas un consentement utilisateur pour des ressources privées.
- Les horaires cron GitHub Actions sont des heures cibles et peuvent être retardés.
- Le premier passage charge les Pins accessibles ; les suivants identifient les nouveaux Pins et analysent uniquement les images qui ne possèdent pas encore de résultat valide.
