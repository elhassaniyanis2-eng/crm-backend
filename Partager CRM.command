#!/bin/bash
# Double-clique sur ce fichier pour créer un lien Internet vers le CRM (tunnel Cloudflare).
# Le lien reste valable tant que cette fenêtre est ouverte. Ferme-la (ou Ctrl+C) pour couper le partage.
# Le lien change à chaque lancement.

cd "$(dirname "$0")" || exit 1

pause_and_exit() {
  echo
  read -r -p "Appuie sur Entrée pour fermer…" _
  exit "${1:-1}"
}

echo "=== CRM — partage par lien Internet ==="

if [ ! -x bin/cloudflared ]; then
  echo "L'outil de tunnel (bin/cloudflared) est introuvable."
  pause_and_exit 1
fi

# Sécurité : pas de partage sans mot de passe.
if ! grep -qE '^CRM_PASSWORD=.+' .env 2>/dev/null; then
  echo "Partage refusé : aucun mot de passe n'est défini."
  echo "Ajoute une ligne CRM_PASSWORD=ton_mot_de_passe dans le fichier .env, relance le CRM, puis réessaie."
  pause_and_exit 1
fi

PORT="$(grep -E '^PORT=' .env | tail -1 | cut -d= -f2 | tr -d '[:space:]')"
PORT="${PORT:-3000}"

# Le CRM doit tourner, et avec la protection active (une page ouverte sans connexion = on arrête tout).
CODE="$(curl -s -o /dev/null --max-time 2 -w '%{http_code}' "http://localhost:$PORT/api/config")"
if [ "$CODE" = "000" ]; then
  echo "Le CRM n'est pas lancé : démarrage…"
  open "Lancer CRM.command"
  for _ in $(seq 1 40); do
    CODE="$(curl -s -o /dev/null --max-time 2 -w '%{http_code}' "http://localhost:$PORT/api/config")"
    [ "$CODE" != "000" ] && break
    sleep 0.5
  done
  if [ "$CODE" = "000" ]; then
    echo "Le CRM n'a pas démarré. Double-clique sur « Lancer CRM.command », regarde le message affiché, puis réessaie."
    pause_and_exit 1
  fi
fi
if [ "$CODE" != "401" ]; then
  echo "Partage refusé : le CRM tourne sans mot de passe. Ferme-le, relance « Lancer CRM.command », puis réessaie."
  pause_and_exit 1
fi

# Tant que le partage est ouvert, le Mac ne se met pas en veille tout seul (sinon le lien cesse de répondre).
# Attention : rabattre l'écran d'un portable le met quand même en veille.
caffeinate -i -s -w $$ &

echo "→ Donne le lien ET le mot de passe (ligne CRM_PASSWORD du fichier .env) uniquement à des personnes de confiance."
echo

rm -f .tunnel.log

# Voie 0 : ngrok, si un compte est renseigné dans .env → ADRESSE FIXE, toujours la même.
NGROK_AUTHTOKEN="$(grep -E '^NGROK_AUTHTOKEN=' .env | tail -1 | cut -d= -f2- | tr -d '[:space:]')"
NGROK_DOMAIN="$(grep -E '^NGROK_DOMAIN=' .env | tail -1 | cut -d= -f2- | tr -d '[:space:]')"
NGROK_DOMAIN="${NGROK_DOMAIN#https://}"
if [ -n "$NGROK_AUTHTOKEN" ] && [ -x bin/ngrok ]; then
  export NGROK_AUTHTOKEN
  DEBUT=$(date +%s)
  if [ -n "$NGROK_DOMAIN" ]; then
    echo "  LIEN À PARTAGER (fixe) :  https://$NGROK_DOMAIN"
    printf 'https://%s\n' "$NGROK_DOMAIN" > lien-partage.txt
    set -- --url "https://$NGROK_DOMAIN"
  else
    echo "→ Création du lien ngrok…"
    set --
  fi
  echo "  Garde cette fenêtre ouverte. Ferme-la ou fais Ctrl+C pour couper le partage."
  echo
  bin/ngrok http "$PORT" "$@" --log=stdout --log-format=logfmt 2>&1 | tee .tunnel.log | while IFS= read -r line; do
    case "$line" in
      *"started tunnel"*) echo "  $(date +%H:%M)  Partage actif." ;;
      *ERR_NGROK_*) echo "  ngrok : $(printf '%s' "$line" | grep -oE 'ERR_NGROK_[0-9]+' | head -1) — voir https://ngrok.com/docs/errors" ;;
    esac
  done
  rm -f lien-partage.txt
  if grep -q 'started tunnel' .tunnel.log 2>/dev/null; then
    echo
    echo "Le partage est coupé."
    pause_and_exit 0
  fi
  echo "ngrok n'a pas pu se connecter sur ce réseau (filtrage). Essai des autres voies, avec un lien temporaire…"
  echo
fi

# Voie 1 : tunnel Cloudflare (port 7844). Lien sans limite de durée.
if nc -z -G 5 region1.v2.argotunnel.com 7844 >/dev/null 2>&1 || nc -z -G 5 region2.v2.argotunnel.com 7844 >/dev/null 2>&1; then
  echo "→ Création du lien… (il s'affiche ci-dessous sous la forme https://….trycloudflare.com)"
  echo
  bin/cloudflared tunnel --no-autoupdate --url "http://localhost:$PORT" 2>&1 | tee .tunnel.log
  echo
  echo "Le partage est coupé."
  pause_and_exit 0
fi

# Voie 2 : ce réseau bloque le port 7844 → tunnel SSH par le port 443 (service Pinggy, gratuit, sans compte).
# Pinggy coupe chaque lien gratuit au bout de 60 minutes : le partage est alors relancé tout seul,
# mais avec un NOUVEAU lien (affiché ici et écrit dans le fichier lien-partage.txt).
echo "Ce réseau bloque le tunnel Cloudflare : passage par le port 443 (Pinggy)."
echo "Le lien change toutes les 60 minutes ; le lien en cours est aussi écrit dans lien-partage.txt."
echo "Garde cette fenêtre ouverte. Ferme-la ou fais Ctrl+C pour couper le partage."
echo

trap 'rm -f lien-partage.txt; echo; echo "Le partage est coupé."; exit 0' INT TERM HUP
ECHECS=0
while true; do
  DEBUT=$(date +%s)
  ssh -p 443 -T \
    -o ConnectTimeout=10 -o ServerAliveInterval=30 -o ExitOnForwardFailure=yes \
    -o PubkeyAuthentication=no -o PasswordAuthentication=no -o KbdInteractiveAuthentication=no \
    -o StrictHostKeyChecking=accept-new -o UserKnownHostsFile=.tunnel_known_hosts \
    -l guest -R0:localhost:"$PORT" free.pinggy.io 2>&1 | tee .tunnel.log | while IFS= read -r line; do
      case "$line" in
        https://*.free.pinggy.net*)
          printf '%s\n' "$line" > lien-partage.txt
          echo "  $(date +%H:%M)  LIEN À PARTAGER :  $line"
          ;;
      esac
    done
  rm -f lien-partage.txt
  if [ $(( $(date +%s) - DEBUT )) -lt 30 ]; then
    ECHECS=$((ECHECS + 1))
    if [ "$ECHECS" -ge 3 ]; then
      echo "Le lien n'a pas pu être créé : ce réseau bloque aussi cette voie, ou Internet est coupé."
      echo "Réessaie plus tard ou depuis un autre réseau (partage de connexion du téléphone)."
      pause_and_exit 1
    fi
    sleep 5
  else
    ECHECS=0
    echo "  $(date +%H:%M)  Lien expiré, création d'un nouveau lien…"
    sleep 2
  fi
done
