# Vérification réseau + envoi SMTP — prospection B2B

Outil local, complémentaire à l'interface web. Il tourne sur **ta** machine (sa page n'est pas dans un bac à sable), donc il peut faire de vrais appels réseau que l'artefact ne peut pas faire : vérifier les emails (MX/SMTP) et les téléphones, et envoyer via ton SMTP.

## Installation

Pré-requis : [Node.js](https://nodejs.org) 18+.

```bash
cd crm-backend
npm install
cp .env.example .env      # puis édite .env avec tes paramètres
npm start
```

Ouvre ensuite http://localhost:3000

## Configuration (`.env`)

- **Vérification email** : `SMTP_PROBE=false` fait la validation syntaxe + MX (le domaine a-t-il un serveur mail). Passe à `true` pour une sonde SMTP réelle (plus poussée, mais souvent bloquée par Gmail/Outlook et peut ressembler à du probing — à utiliser avec parcimonie).
- **Envoi** : renseigne `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` (ton compte d'envoi ou un service type Brevo/Mailjet).
- **Conformité** : `SENDER_IDENTITY` et `UNSUBSCRIBE` sont **ajoutés automatiquement** au bas de chaque email — ne les laisse pas vides, c'est une obligation en prospection.
- **Garde-fou** : `SEND_MAX_PER_MIN` limite le débit d'envoi.
- **Pappers (facultatif)** : `PAPPERS_API_KEY` active le contrôle automatique sur Pappers (dirigeants, procédure collective, effectif — 1 crédit par société). Sans clé, l'outil utilise l'annuaire public de l'État et donne un lien Pappers à ouvrir.

## Société, poste et lien email ↔ société

Pour chaque contact vérifié, la fiche affiche :

- **Société** : dirigeants déclarés et effectif, plus des liens directs **Pappers** et **societe.com** (societe.com n'a pas d'accès automatique gratuit : c'est un lien à ouvrir).
- **Contact et poste** : ajoute des colonnes `contact` (ou `prénom` + `nom`) et `poste` dans ton fichier. Si la personne est un dirigeant déclaré, son poste officiel est affiché et comparé au poste indiqué. Sinon (salarié), des liens **LinkedIn** et **Google** permettent de vérifier le poste à la main — LinkedIn interdit la lecture automatique des profils.
- **Email** : l'outil compare le domaine de l'adresse au nom de la société (« email de la société ✓ », « email ≠ société » ou messagerie grand public), et repère si `prenom.nom@…` correspond à un dirigeant.

## Contrôle des lignes importées

Chaque ligne vérifiée reçoit un verdict, avec ses motifs (bloc « Contrôle » de la fiche et colonnes `motifs_refus` et `points_a_controler` de l'export) :

- **Refusée** (jamais envoyée) : société fermée ou introuvable dans l'annuaire ; email ou téléphone invalide ; aucun email ni téléphone (contact vide, ou LinkedIn seul) ; email d'une messagerie grand public (gmail, hotmail…) ; email dont le domaine n'est pas celui de la société.
- **À contrôler** (envoyée seulement si la case « inclure les lignes à contrôler » est cochée) : société à confirmer ; statut indiqué dans le fichier (colonne `statut` ou `état`) contraire à l'annuaire ; nom différent du nom officiel ; adresse générique (contact@…) ; plusieurs contacts dans la même case (seul le premier email est utilisé) ; poste hors cible (ni sécurité, ni DSI/IT, ni direction).
- **OK** : aucun des points ci-dessus.

Une ligne refusée faute d'email repasse en OK si la recherche du RSSI trouve une adresse professionnelle.

## Anti-spam (ne pas tomber dans les spams des destinataires)

Chaque envoi (premier message et relances) passe par `antispam.js` :

- **Quotas** : 100 messages par jour au maximum (`SEND_MAX_PER_DAY`), avec une montée en charge pour une adresse neuve (20 le premier jour, +20 par jour, `SEND_WARMUP=off` pour la couper) ; 5 messages par jour au plus vers un même domaine (`SEND_MAX_PER_DOMAIN`) ; 20 secondes minimum entre deux envois (`SEND_MIN_GAP_SEC`). Rythme conseillé de l'envoi automatique : 1 message par minute.
- **Contenu** : un message est bloqué s'il contient une variable non remplacée ou un passage entre crochets, un objet en majuscules, avec plusieurs « ! » ou un faux « RE: », un lien raccourci (bit.ly…), plus de 3 liens, du texte en majuscules, du code HTML ou du vocabulaire publicitaire (gratuit, garanti, cliquez ici…).
- **Anti-doublon** : le même message n'est jamais renvoyé à la même adresse dans les 7 jours.
- **Rebonds** : une adresse refusée par son serveur (boîte inexistante) n'est plus jamais contactée.
- **Coupe-circuit** : si le serveur d'envoi refuse un message pour spam ou quota, tous les envois s'arrêtent 24 h (`SEND_PAUSE_HOURS`) ; reprise possible depuis l'étape d'envoi.
- **Désinscription en un clic** (exigée par Gmail et Yahoo) : en-têtes `List-Unsubscribe` et `List-Unsubscribe-Post` et lien en bas du message vers la page publique `/u/…`, quand le CRM a une adresse https (Render, ou `PUBLIC_URL`). La réponse « STOP » reste valable.
- **Format** : chaque email part en texte et en HTML.
- **Diagnostic** : l'étape d'envoi affiche la délivrabilité de l'adresse d'envoi (SPF, DKIM, DMARC, MX, alignement). Avec un domaine à toi, ces trois enregistrements DNS sont indispensables.
- **DKIM et DMARC** : si ton fournisseur d'envoi signe déjà avec ton domaine (Google Workspace, Microsoft 365 : c'est le cas des domaines HETIC), il n'y a rien à faire. Sinon, `node scripts/dkim.mjs tondomaine.fr` crée la clé (`dkim-private.pem`, jamais publiée sur Git) et affiche les enregistrements DNS DKIM et DMARC à ajouter ; renseigne ensuite `DKIM_DOMAIN` et `DKIM_SELECTOR` (sur Render, colle la clé dans `DKIM_PRIVATE_KEY`). Le CRM signe alors chaque message, et le panneau de délivrabilité vérifie que la clé publiée correspond.

L'état (compteurs, rebonds, pause) est gardé dans `envois.json`, la clé des liens de désinscription dans `cle-desinscription.txt` (dans `DATA_DIR` s'il est défini, jamais publiés sur Git).

## Journal des actions des comptes

La page **Réglages** (administrateurs) affiche le **journal des actions** : pour chaque compte, la date, l'action, le détail, le résultat (réussi ou échec, avec le message d'erreur) et l'adresse IP.

- Actions notées : connexions (réussies, refusées, bloquées), déconnexions, changements de mot de passe, recherches de sociétés et de RSSI, projets et certifications, scans d'offres, vérifications (sociétés, emails, téléphones), envois d'emails (destinataire et objet), relances (manuelles et automatiques, ces dernières au nom de « système »), désinscriptions, pipeline (statut, note, retrait, réglages), reprise des envois après une pause anti-spam, gestion des comptes (création, mot de passe, désactivation, rôle, suppression), et les tentatives refusées d'un utilisateur sur une fonction réservée aux administrateurs.
- Jamais de mot de passe ni de contenu de message. Les simples consultations ne sont pas notées.
- Filtres par compte, type d'action, période (24 h à 12 mois), texte (adresse, société, IP) et « échecs et refus seulement » ; export CSV. Le tableau des utilisateurs montre la dernière action de chacun et son nombre d'actions sur 30 jours, avec un bouton « Voir ses actions ».
- Fichier `journal.jsonl` (dans `DATA_DIR`), conservé `JOURNAL_DAYS` jours (180 par défaut), jamais publié sur Git.

## Sécurité

- **Connexion** : 5 échecs pour un même compte depuis une même adresse bloquent ce couple (1 min, puis 2, 4… jusqu'à 60 min) ; 20 échecs depuis une adresse bloquent cette adresse 15 min ; chaque échec récent sur un compte ralentit les réponses (jusqu'à 5 s). Aucun blocage global : un attaquant ne peut pas fermer le CRM aux autres. L'adresse du visiteur n'est lue dans un en-tête que derrière un relais de confiance (Cloudflare sur Render, ou la dernière adresse ajoutée par un tunnel local).
- **Sessions** : cookie `HttpOnly`, `SameSite=Strict`, `Secure` en https ; 12 h au maximum et déconnexion après 2 h d'inactivité (`SESSION_IDLE_MIN`). Un lien « déconnexion » venu d'un autre site demande confirmation.
- **Rôles** : un simple utilisateur n'a accès qu'à la recherche de sociétés et de RSSI, avec un quota de 300 recherches par jour (`USER_DAILY_SEARCHES`).
- **En-têtes** : politique de sécurité du contenu stricte (aucun script en ligne ni externe : le code est dans `public/app.js` et `private/admin.js`, ce dernier réservé aux administrateurs), HSTS en https, `Permissions-Policy`, `X-Frame-Options`, `nosniff`.
- **Données affichées** : tout est échappé ; les liens vers l'extérieur sont limités à http(s) ; les exports CSV neutralisent les formules (=, +, -, @).
- **Dépendances** : `npm audit` sans vulnérabilité connue (nodemailer 10).

## Partage et mot de passe

- **Comptes et rôles** : l'outil demande un identifiant et un mot de passe avant d'afficher quoi que ce soit.
  - **Administrateur** : tout le CRM (modifiable), y compris la recherche d'alternance (mode LinkedIn, métiers, scan des offres), l'import, l'envoi, le pipeline et la page **Réglages**.
  - **Utilisateur** : uniquement la recherche des RSSI (recherche de sociétés, fiches, projets et certifications, « Trouver les RSSI », export). Pas de recherche d'alternance, d'import, de pipeline ni de réglages : ces fonctions sont masquées et refusées par le serveur. Le SMTP lui est entièrement coupé : aucun envoi (premier message, relance), aucune vérification ni sonde SMTP des adresses, et le compte d'envoi ne lui est pas affiché. Seul l'administrateur peut envoyer.
  - **Créer le compte administrateur** : sur Render, connecte-toi une première fois avec l'identifiant vide et `CRM_PASSWORD` : la page de création de l'administrateur s'ouvre (et rien d'autre). En local sans accès protégé, le lien « Créer le compte administrateur » est dans la barre du haut. On peut aussi définir `ADMIN_USER` et `ADMIN_PASSWORD` dans les variables d'environnement.
  - **Plus de mot de passe d'équipe** : `CRM_PASSWORD` n'ouvre jamais le CRM, et il est refusé dès qu'un administrateur existe. Seuls les comptes (administrateur ou utilisateurs créés) donnent accès.
- **Page Réglages** (`/admin`, à part du CRM, administrateurs seulement) :
  - créer un utilisateur (identifiant, nom, email facultatif, rôle) avec un mot de passe **que tu choisis toi-même**, sans email ; ou un mot de passe provisoire généré, affiché une seule fois (bouton « Copier »), et envoyé par email si tu le souhaites ;
  - option « changer le mot de passe à la première connexion » ;
  - liste des comptes (statut, création, dernière connexion), export, « Définir le mot de passe », « Générer un provisoire », désactiver, supprimer (le dernier administrateur est protégé).

  Les mots de passe sont hachés (scrypt) dans `users.json` (dans `DATA_DIR`, jamais publié sur Git) : personne ne peut les relire. Chacun peut changer le sien avec le lien « Mot de passe ». Une connexion dure 12 heures ; relancer l'outil déconnecte tout le monde. Après 8 essais faux, les tentatives sont bloquées un quart d'heure.
- **Même réseau** : les personnes sur le même Wi-Fi ouvrent `http://<adresse-du-Mac>:3000`.
- **Internet** : double-clique sur `Partager CRM.command`. Le lien ne fonctionne que tant que sa fenêtre reste ouverte et que le Mac est allumé. Il essaie dans l'ordre :
  1. **ngrok** (si `NGROK_AUTHTOKEN` et `NGROK_DOMAIN` sont remplis dans `.env`) : adresse fixe, toujours la même.
  2. **Cloudflare** : lien `https://….trycloudflare.com`, qui change à chaque lancement.
  3. **Pinggy** (port 443) : lien `https://….free.pinggy.net`, recréé toutes les 60 minutes avec une nouvelle adresse.

  Tant que le partage est ouvert, le Mac ne se met pas en veille tout seul ; rabattre l'écran d'un portable ou changer de réseau coupe le lien quelques instants, puis il revient à la même adresse. Si le CRM n'est pas lancé, `Partager CRM.command` le démarre lui-même.

  Le lien en cours est écrit dans `lien-partage.txt`. Certains réseaux filtrés bloquent ngrok et Cloudflare : passe alors par le partage de connexion du téléphone. Ne partage jamais un lien sans mot de passe : n'importe qui pourrait envoyer des messages depuis ton compte.

## Hébergement en ligne (lien disponible Mac éteint)

Le dépôt contient `render.yaml` pour un hébergement sur [Render](https://render.com) :

1. Publie ce dossier dans un dépôt GitHub **privé** (`.gitignore` exclut déjà `.env`, les fichiers de contacts et les outils de tunnel).
2. Sur Render : **New + → Blueprint**, choisis le dépôt, puis saisis les valeurs demandées (`CRM_PASSWORD`, réglages SMTP, identité). Elles restent chez Render, jamais dans le dépôt.
3. Render donne une adresse fixe `https://….onrender.com`.

À savoir : sans `CRM_PASSWORD` (ou un compte administrateur), l'outil hébergé refuse de démarrer. `render.yaml` est réglé sur l'offre payante « Starter » : pas de mise en veille, envoi d'emails possible (ports 465 et 587), et un disque de 1 Go qui conserve `desinscrits.txt`. Fais un envoi test vers ta propre adresse après la mise en ligne. Pour l'offre gratuite, remplace `plan: starter` par `plan: free` et supprime le bloc `disk` : le service se met alors en veille après 15 minutes, l'envoi d'emails est bloqué et la liste des désinscrits est effacée à chaque redémarrage.

## Docker (avec l'API Tavily)

Le dépôt contient un `Dockerfile` et un `docker-compose.yml`. Aucun secret n'est copié dans l'image : les clés sont lues dans `.env` au lancement.

1. Installe [Docker Desktop](https://www.docker.com/products/docker-desktop/).
2. Dans `.env`, renseigne au minimum :
   - `FIRECRAWL_API_KEY` (firecrawl.dev, prioritaire si renseignée) ou `TAVILY_API_KEY` (app.tavily.com, 1 000 recherches gratuites par mois). Dans le conteneur, la connexion « tvly login » n'existe pas : une de ces clés est obligatoire pour la recherche des RSSI, le scan des offres, les offres LinkedIn et les projets.
   - `CRM_PASSWORD` (pour créer le premier administrateur depuis la page), ou `ADMIN_USER` et `ADMIN_PASSWORD`. Sans l'un des deux, le conteneur refuse de démarrer.
   - les réglages `SMTP_*`, `SENDER_IDENTITY` et `UNSUBSCRIBE` pour l'envoi.
3. Lance :

   ```bash
   docker compose up -d --build
   ```

   Le CRM est sur http://localhost:3000. Les comptes, le pipeline, les désinscrits et les formats d'email sont gardés dans le volume `crm-data`.

Commandes utiles : `docker compose logs -f` (journal), `docker compose down` (arrêt), `docker compose up -d --build` (mise à jour après une modification).

**Exporter l'image** dans un fichier, pour l'installer sur une autre machine sans le code source :

```bash
docker build -t crm-verif-envoi:latest . && docker save crm-verif-envoi:latest | gzip > crm-verif-envoi.tar.gz
```

Sur l'autre machine : `docker load < crm-verif-envoi.tar.gz`, puis lance-la avec ton fichier `.env` :

```bash
docker run -d --name crm -p 3000:3000 --env-file .env -e DATA_DIR=/data -v crm-data:/data --restart unless-stopped crm-verif-envoi:latest
```

## Ce que l'outil fait / ne fait pas

- ✅ Vérifie le format + l'existence du serveur mail (MX), option sonde SMTP.
- ✅ Valide les téléphones (format, mobile/fixe) via libphonenumber.
- ✅ Envoie un message **à la fois**, relu, avec identité + désinscription forcées.
- ❌ Pas d'envoi de masse automatique à une liste : pour des séquences, utilise un outil d'emailing dédié (domaine séparé, SPF/DKIM/DMARC, warmup).

## Aller plus loin

- **Activité réelle d'un email** : brancher une API (NeverBounce, ZeroBounce) dans `verifyEmail()`.
- **Activité réelle d'un téléphone** : brancher une API HLR (Twilio Lookup, HLR Lookups) à l'endroit indiqué dans `verifyPhone()`.

## Conformité

Prospection B2B uniquement, sur données licites, avec base légale (intérêt légitime), message pertinent au regard de la fonction du destinataire, et droit d'opposition respecté immédiatement. Garde une trace de la source de chaque contact.

## Prospection RSSI (étape 0 de la page)

Trouve des entreprises qualifiées puis le contact de leur RSSI, et les ajoute au CRM pour la vérification et l'envoi.

- **Recherche par secteur et chiffre d'affaires** : annuaire officiel des entreprises (sans clé) — secteur, départements, effectif minimum, CA minimum. Chaque société affiche CA, résultat, dirigeants, et les procédures collectives publiées au BODACC (les sociétés en redressement ou liquidation récents sont marquées « à écarter »).
- **Catégories d'industrie** : 40 catégories regroupées (numérique et cybersécurité, banque-assurance, infrastructures critiques NIS2, santé, industrie, services, secteur public, commerce et médias), basées sur les codes NAF. L'option « Toutes les industries où l'on trouve de la cybersécurité » (🛡) lance une recherche par industrie concernée (20 au total) et mélange quelques sociétés de chacune ; « Charger plus de résultats » passe aux suivantes. Chaque fiche porte son industrie, et la liste des résultats se filtre par industrie.
- **Localisation** : filtres par région, départements ou « autour d'une ville » avec un rayon de 5 à 50 km (sociétés ayant un établissement dans la zone). Chaque fiche affiche le siège, l'établissement le plus proche avec la distance, et une carte (OpenStreetMap, sans clé).
- **Chiffres clés et croissance** : comptes annuels sur 5 ans (ratios BCE / INPI, data.economie.gouv.fr, sans clé) — CA, résultat, EBE, marge, autonomie financière — et un indicateur de croissance (forte croissance, en croissance, stable, en recul). Informations clés : forme juridique, OPCO, Qualiopi, convention collective, index égalité.
- **Projets : fusions, rachats, agrandissements** : annonces légales du BODACC sur 5 ans (sans clé) — fusions et absorptions (avec la société absorbée), rachats de fonds, nouveaux établissements, augmentations de capital, transferts de siège. Le bouton « Projets et certifications » ajoute l'actualité web (rachats, nouveaux sites, investissements, plans de recrutement ; 2 recherches par société, moteur configuré). Un projet de moins de 2 ans ajoute 5 points au score.
- **Conformité et certifications** : réglementations et certifications cyber de la société (obligatoire, concernée, sous conditions, indirect), déduites de son activité, de son effectif et de son CA — NIS2 (entité essentielle ou importante), DORA (secteur financier, ou indirect pour les prestataires informatiques), Cyber Resilience Act, HDS, PCI DSS, RGS, SecNumCloud, OIV. C'est indicatif : seule la société peut confirmer son statut. Certifications citées sur le web (ISO 27001, ISO 27701, ISO 22301, HDS, SecNumCloud, PASSI, PCI DSS, SOC 2, TISAX…), avec la source, et liens vers les listes officielles HDS, ANSSI et MonEspaceNIS2.
- **Scan des offres sur les sites d'emploi** : bouton « Scanner les offres » (par société ou pour la sélection). Cherche les offres d'alternance de la société sur LinkedIn, Indeed, Welcome to the Jungle, Hellowork, La Bonne Alternance, Apec, JobTeaser, Meteojob, Cadremploi, Glassdoor… via le moteur de recherche configuré (`FIRECRAWL_API_KEY`, `TAVILY_API_KEY`, ou `SERPER_API_KEY` / `BRAVE_API_KEY` / `SEARXNG_URL`). Seuls les titres et extraits du moteur sont lus ; 2 recherches par société.
- **Métier recherché** : référentiel de 31 métiers (cybersécurité, informatique, data, fonctions support, commerce, industrie et logistique, santé, hôtellerie, formation), dans `metiers.js`. Pour chacun : le top 10 des KPI et le top 10 des mots-clés des fiches de poste, ainsi que le code ROME. Choisir un métier remplit les mots-clés de recherche et affiche sa fiche ; les offres trouvées sont étiquetées par métier, et une offre du métier choisi ajoute 5 points au score. Le référentiel est établi à partir des référentiels publics (ROME, ANSSI, Cigref) : indicatif.
- **Entreprises qui recrutent en alternance (LinkedIn)** : offres d'alternance publiées sur LinkedIn pour tes mots-clés et ta zone (ville ou région), trouvées par le moteur de recherche configuré (`TAVILY_API_KEY`…), puis contrôle de chaque employeur dans l'annuaire. LinkedIn n'ouvre pas ses offres par API ni par « Se connecter avec LinkedIn » : seuls les titres et extraits du moteur sont lus, aucune page LinkedIn n'est ouverte. Les offres France Travail s'ajoutent si `FT_CLIENT_ID` et `FT_CLIENT_SECRET` sont renseignés (facultatif).
- **Contact RSSI** : avec `HUNTER_API_KEY` (hunter.io, 25 sociétés par mois en gratuit), l'outil liste les personnes publiées pour le domaine de la société et retient en priorité RSSI / CISO, sinon DSI. Sans clé : cherche le nom sur LinkedIn (liens fournis), saisis-le, l'outil construit l'email au format de la société (confirmé par le serveur mail si `SMTP_PROBE=true`).
- **Épuration des RSSI trouvés sur le web** : un profil n'est gardé que si c'est le RSSI / CISO en poste de cette société, en France. Sont écartés : les profils basés hors de France (ou sans aucun indice de France), les entités étrangères du groupe, les adjoints, assistants, chefs de cabinet, consultants, CISO « fractional » ou virtuels, anciens titulaires et personnes en recherche de poste, les profils dont l'employeur actuel est une autre société (titre périmé, homonyme comme CNRS pour CNR), les noms de société trouvés seulement dans un autre mot (« Saur » dans « Saurabh ») et les sigles courts qui ne sont pas cités comme employeur (« NIST CSF »). Mesure sur un lot indépendant de 100 sociétés : 4 contacts justes sur 5 proposés, aucun faux, 11 rejets sur 11 justifiés (échantillon petit, à confirmer).
- **Score de qualification /100** : CA, effectif, offres d'alternance, secteur NIS2, croissance, rentabilité, contact identifié.
- **Conformité** : la source de chaque contact est conservée (colonne `source` de l'export). Prospection B2B uniquement, message en rapport avec la fonction du destinataire, désinscription respectée.

## Invitation Hack & Hook (mai 2027)

À l'étape 3, le bouton **Modèle : invitation Hack & Hook** charge une invitation construite pour chaque contact
(fichier `public/invitation.js`, sans service externe) :

- **Poste** : 10 familles reconnues (RSSI/CISO, SOC et experts techniques, DSI/CTO, infrastructures, conformité/DPO,
  développement, RH/recrutement, finance, direction, autre). Chaque famille a son objet, son accroche, son programme et sa conclusion.
- **Entreprise** : nom, secteur (enjeu cyber propre au secteur), NIS2 et DORA quand elle y est soumise (niveau « obligatoire » seulement, cité sans « probablement »),
  rapprochement récent repéré au BODACC. Ces informations viennent de la prospection, ou de la vérification de la société pour un import CSV.
- **Variantes** : objet, présentation de l'événement, introduction, ordre du programme, conclusion et formule finale sont tirés indépendamment pour chaque contact. Sur 50 RSSI du même secteur, les 50 formulations sont toutes différentes ; en envoi automatique, le CRM affiche le nombre de formulations distinctes du lot.
- **Au nom de l'école** : organisateur HETIC, message rédigé à la première personne du pluriel, signé « L'équipe HETIC » (modifiable).

Renseigne les détails de l'événement dans « Invitation Hack & Hook : détails de l'événement » (organisateur, date, lieu,
lien d'inscription, présentation, signature). L'aperçu montre le message exact de chaque contact, et l'envoi demande
confirmation tant qu'un détail reste entre crochets.

## Bannière HETIC

Chaque email envoyé (premier contact, relances, identifiants) part en version HTML avec, après la signature, la bannière
`public/hetic-banner.png` (logo HETIC et « Hack & Hook · Mai 2027 »), jointe à l'email : elle s'affiche sans charger
d'image externe. C'est une seule image, pour que les messageries en mode sombre (Apple Mail, Outlook, Gmail) ne la
recolorent pas. Les mentions légales suivent en petit, et la version texte reste jointe. L'aperçu du CRM montre la bannière.

- Changer le texte : `scripts/banniere.sh "Nouveau texte"` (nécessite Google Chrome), puis redémarrer le CRM.
- Réglages facultatifs dans `.env` : `BANNER_URL` (lien sur la bannière), `BANNER=off` (la retirer).

## Pipeline et relances (étape 5 de la page)

Chaque premier message envoyé crée une fiche dans `pipeline.json` (dans `DATA_DIR` s'il est défini, jamais publié sur Git) : statut, historique, note.

- **Statuts** : contacté, relancé 1 fois, relancé 2 fois, a répondu, rendez-vous, alternant recruté, pas intéressé, désinscrit. Tu changes le statut depuis la liste ; un contact désinscrit (bouton « Désinscrire » du suivi) passe automatiquement en « Désinscrit ».
- **Relances** : relance 1 après 4 jours sans réponse, relance 2 six jours plus tard, puis plus rien (délais et textes modifiables dans « Réglages des relances »). Elles partent en réponse au premier message, dans le même fil, avec le message initial cité. Elles s'arrêtent dès que le statut n'est plus « contacté » ou « relancé 1 fois ».
- **Envoi** : bouton « Envoyer les relances dues » (1 message toutes les 30 secondes), ou relances automatiques à activer dans les réglages — vérifiées toutes les 15 minutes, du lundi au vendredi de 9 h à 18 h (heure de Paris), tant que l'outil est lancé.
- **Garde-fous** : aucune relance si un modèle contient encore un passage `[entre crochets]` ou si `SENDER_IDENTITY` est celle d'exemple ; l'envoi automatique de campagne ignore les adresses déjà présentes dans le pipeline.

## Mémoire des formats d'email (gratuit, sans limite)

Chaque adresse nominative connue apprend le format de son domaine (`prenom.nom`, `pnom`, `p.nom`…) : contacts du fichier importé (colonnes contact + email), adresses saisies, emails envoyés, résultats Hunter. Quand l'outil construit l'email d'un RSSI dont tu as saisi le nom, il utilise le format appris pour cette société. Les formats sont gardés dans `formats-email.json` (dans `DATA_DIR` s'il est défini, jamais publié sur Git).

Il n'existe pas de service gratuit et illimité qui donne le nom d'un RSSI : pour le nom, utilise Hunter (25 recherches par mois), ou LinkedIn via les liens de la fiche.
