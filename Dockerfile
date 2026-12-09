# CRM · Vérification & envoi — image Docker
# Construire : docker build -t crm-verif-envoi .
# Lancer     : docker compose up -d   (voir docker-compose.yml et la section Docker du README)
# Aucun secret n'est copié dans l'image : TAVILY_API_KEY, SMTP_*, CRM_PASSWORD… sont passés au lancement (fichier .env).
FROM node:22-alpine

ENV NODE_ENV=production \
    PORT=3000 \
    HOSTED=true \
    DATA_DIR=/data

WORKDIR /app

# Dépendances d'abord (couche mise en cache tant que package-lock.json ne change pas)
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

# Code de l'application
COPY server.js prospection.js pipeline.js users.js metiers.js antispam.js journal.js ./
COPY public ./public
COPY private ./private

# Données conservées (comptes, pipeline, désinscrits, formats d'email) : volume /data
RUN mkdir -p /data && chown -R node:node /data
USER node
VOLUME ["/data"]

EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/healthz >/dev/null || exit 1

CMD ["node", "server.js"]
