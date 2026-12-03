# Installation du CRM sur un serveur

Ce dossier contient le code du CRM. Il ne contient **aucun secret** ni aucune donnée de contact : les clés et
mots de passe se mettent dans un fichier `.env`, à créer sur le serveur.

## 1. Pré-requis

- Un serveur Linux (ou Windows / macOS) avec **Docker** et **Docker Compose** :
  https://docs.docker.com/engine/install/
- Le port 3000 ouvert (ou un reverse proxy HTTPS, recommandé : Nginx, Caddy, Traefik).
- L'envoi d'emails sortants autorisé (ports 465 ou 587) si le CRM doit envoyer.

## 2. Copier et configurer

```bash
unzip crm-verif-envoi.zip
cd crm-verif-envoi
cp .env.example .env
nano .env
```

Dans `.env`, renseigne au minimum :

| Réglage | Rôle |
| --- | --- |
| `TAVILY_API_KEY` | Recherche web (noms des RSSI, offres LinkedIn, scan des offres, projets). Clé gratuite sur app.tavily.com. |
| `CRM_PASSWORD` | Sert **uniquement** à créer le premier compte administrateur depuis la page (identifiant laissé vide). Refusé ensuite. |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` | Compte d'envoi des emails. |
| `SENDER_IDENTITY`, `UNSUBSCRIBE` | Identité de l'expéditeur et phrase de désinscription, ajoutées à chaque email (obligatoire en prospection). |

Facultatif : `HUNTER_API_KEY`, `PAPPERS_API_KEY`, `FT_CLIENT_ID` / `FT_CLIENT_SECRET`, ou `ADMIN_USER` / `ADMIN_PASSWORD`
pour définir l'administrateur sans passer par la page.

## 3. Lancer

```bash
docker compose up -d --build
```

Le CRM répond sur `http://<adresse-du-serveur>:3000`. Vérifier : `docker compose ps` (état « healthy ») et
`docker compose logs -f` (journal).

## 4. Créer les accès

1. Ouvre le CRM. Sur la page de connexion, laisse **Identifiant** vide et saisis le `CRM_PASSWORD`.
2. La page « Créer le compte administrateur » s'ouvre : choisis l'identifiant et le mot de passe de l'administrateur.
3. Dans **Réglages**, crée les comptes des utilisateurs (rôle « Utilisateur » : recherche des RSSI uniquement, sans envoi).
4. Tu peux ensuite retirer `CRM_PASSWORD` du fichier `.env` (puis `docker compose up -d`).

## 5. Entretien

- Mise à jour : remplace les fichiers par la nouvelle version, puis `docker compose up -d --build`.
- Arrêt : `docker compose down`. Les données (comptes, pipeline, désinscrits) restent dans le volume `crm-data`.
- Sauvegarde des données :
  `docker run --rm -v crm-verif-envoi_crm-data:/data -v "$PWD":/backup alpine tar czf /backup/crm-data.tar.gz -C /data .`

## Sans Docker

Node.js 18 ou plus : `npm ci --omit=dev`, puis `HOSTED=true DATA_DIR=./data node server.js` (avec le fichier `.env`
dans le dossier). Voir aussi le README pour le détail des fonctions.
