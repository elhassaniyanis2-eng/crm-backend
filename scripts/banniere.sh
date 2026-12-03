#!/bin/sh
# Régénère la bannière des emails (public/hetic-banner.png) avec un autre texte.
# Usage : scripts/banniere.sh "Hack & Hook · Mai 2027"      (nécessite Google Chrome)
set -e
cd "$(dirname "$0")/.."
TEXT=${1:-"Hack & Hook · Mai 2027"}
CHROME=${CHROME:-"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"}
TMP=$(mktemp -d)
ESC=$(printf '%s' "$TEXT" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g')
LOGO=$(base64 < public/hetic-logo.png | tr -d '\n')
cat > "$TMP/b.html" <<HTML
<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;background:transparent}
.b{width:600px;height:104px;box-sizing:border-box;background:#42424e;border-radius:8px;display:flex;align-items:center;padding:0 22px;gap:20px;font-family:"Helvetica Neue",Arial,sans-serif}
.b img{width:72px;height:70px;display:block}
.t{color:#3affb0;font-weight:700;font-size:20px;letter-spacing:.2px}
</style></head><body><div class="b"><img src="data:image/png;base64,$LOGO"><div class="t">$ESC</div></div></body></html>
HTML
"$CHROME" --headless=new --disable-gpu --hide-scrollbars --force-device-scale-factor=2 --default-background-color=00000000 --window-size=600,104 --screenshot="$TMP/b.png" "file://$TMP/b.html" >/dev/null 2>&1
mv "$TMP/b.png" public/hetic-banner.png && chmod 644 public/hetic-banner.png
rm -rf "$TMP"
echo "Bannière mise à jour : public/hetic-banner.png"
