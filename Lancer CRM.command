#!/bin/bash
# Double-clique sur ce fichier pour lancer l'outil (vérification + envoi SMTP).
# Ferme la fenêtre du Terminal (ou Ctrl+C) pour l'arrêter.

cd "$(dirname "$0")" || exit 1
export PATH="/usr/local/bin:/opt/homebrew/bin:$PATH"

pause_and_exit() {
  echo
  read -r -p "Appuie sur Entrée pour fermer…" _
  exit "${1:-1}"
}

echo "=== CRM — vérification + envoi ==="

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js est introuvable. Installe-le depuis https://nodejs.org puis relance."
  pause_and_exit 1
fi

# Premier lancement : création du .env à partir du modèle
if [ ! -f .env ]; then
  cp .env.example .env
  echo "→ Fichier .env créé à partir de .env.example (pense à y mettre tes paramètres SMTP)."
fi

# Premier lancement : installation des dépendances
if [ ! -d node_modules ]; then
  echo "→ Installation des dépendances (une seule fois)…"
  npm install --no-fund --no-audit || { echo "L'installation a échoué."; pause_and_exit 1; }
fi

PORT="$(grep -E '^PORT=' .env | tail -1 | cut -d= -f2 | tr -d '[:space:]')"
PORT="${PORT:-3000}"
URL="http://localhost:$PORT"

# Déjà lancé ? On ouvre simplement la page.
if curl -s -o /dev/null --max-time 1 "$URL"; then
  echo "→ L'outil tourne déjà : ouverture de $URL"
  open "$URL"
  pause_and_exit 0
fi

# Ouvre le navigateur dès que le serveur répond
(
  for _ in $(seq 1 40); do
    if curl -s -o /dev/null --max-time 1 "$URL"; then open "$URL"; exit 0; fi
    sleep 0.25
  done
) &

node server.js
echo
echo "Le serveur s'est arrêté."
pause_and_exit $?
