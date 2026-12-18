#!/bin/bash
# YiriDesign : interrupteur du modèle de détourage.  À lancer en root sur le serveur.
#   bash modele.sh etat       -> montre le modèle utilisé, la mémoire et les derniers temps de détourage
#   bash modele.sh complet    -> installe (si besoin) et active BiRefNet COMPLET (plus précis, plus lent, plus gourmand)
#   bash modele.sh lite       -> revient au modèle allégé (rapide, déjà installé)
#   bash modele.sh rapide     -> utilise les 2 cœurs du serveur (détourage Premium plus rapide)
#   bash modele.sh vite       -> traite la photo en 768 px au lieu de 1024 (environ 1,7 fois plus rapide, 1 cœur)
#   bash modele.sh portrait   -> installe le modèle portrait (photos d'identité en ~1 s) à côté du modèle actuel
#   bash modele.sh objet      -> installe le modèle objets / produits (U²-Net, ~176 Mo, quelques secondes) à côté des autres
#   bash modele.sh pdf        -> installe la conversion Word / Excel / PowerPoint vers PDF (LibreOffice)
#   bash modele.sh ameliorer  -> met à jour la lecture du texte, les contours fins des portraits et installe le correcteur (LanguageTool)
#   bash modele.sh scanner    -> installe le scanner HD (bords de la page, page propre, lecture du texte avec tesseract)
#   bash modele.sh voix       -> installe la voix off française gratuite (Kokoro, ≈ 100 Mo)
#   bash modele.sh normal     -> revient au réglage d'origine (1 cœur, 1024 px)
# Le modèle allégé n'est jamais supprimé : on peut basculer dans les deux sens.
set -e
D=/opt/yiri-detourage
DROP=/etc/systemd/system/yiri-detourage.service.d
FULL="$D/model-complet.onnx"
HF=https://huggingface.co/onnx-community/BiRefNet-ONNX/resolve/main
RAW=https://raw.githubusercontent.com/ouedraogomazou586-bot/yiridesign-admin/main/serveur

etat() {
  if [ -f "$DROP/modele.conf" ]; then echo "Modèle actif : COMPLET"; else echo "Modèle actif : ALLÉGÉ (lite)"; fi
  echo "--- mémoire ---"; free -h | sed -n 1,3p
  echo "--- derniers détourages ---"; journalctl -u yiri-detourage -n 40 --no-pager 2>/dev/null | grep -E "détourage ok|scanner ok|erreur|modèle" | tail -8 || true
  echo "--- santé ---"; curl -s http://127.0.0.1:8081/detourage/sante; echo
}

attendre() {
  echo "Chargement du modèle (jusqu'à 3 minutes)…"
  for i in $(seq 1 90); do
    if journalctl -u yiri-detourage --since "$T0" --no-pager 2>/dev/null | grep -q "modèle chargé"; then echo "Modèle chargé."; return 0; fi
    if journalctl -u yiri-detourage --since "$T0" --no-pager 2>/dev/null | grep -q "modèle non chargé"; then echo "ERREUR : le modèle n'a pas pu se charger (mémoire ?). Reviens à l'allégé : bash modele.sh lite"; return 1; fi
    sleep 2
  done
  echo "Pas de confirmation après 3 minutes : lance « bash modele.sh etat »."; return 1
}

case "$1" in
  etat) etat ;;
  lite)
    rm -f "$DROP/modele.conf"; systemctl daemon-reload; T0=$(date "+%Y-%m-%d %H:%M:%S"); systemctl restart yiri-detourage
    attendre || true; etat ;;
  complet)
    [ "$(id -u)" = 0 ] || { echo "À lancer en root."; exit 1; }
    # 1) place sur le disque (modèle ≈ 1 Go)
    AV=$(df -BG --output=avail "$D" | tail -1 | tr -dc 0-9); [ "${AV:-0}" -ge 4 ] || { echo "Pas assez de place disque."; exit 1; }
    # 2) mémoire de secours supplémentaire (le modèle complet est gros) : 4 Go de plus, une seule fois
    if [ ! -f /swapfile2 ]; then
      fallocate -l 4G /swapfile2 && chmod 600 /swapfile2 && mkswap /swapfile2 >/dev/null && swapon /swapfile2 && echo '/swapfile2 none swap sw 0 0' >> /etc/fstab
    fi
    # 3) code à jour (réglage du nombre de threads) puis téléchargement du modèle complet
    curl -fsSL "$RAW/detourage.js" -o "$D/detourage.js.new" && mv "$D/detourage.js.new" "$D/detourage.js"
    if [ ! -s "$FULL" ] || [ "$(stat -c%s "$FULL")" -lt 900000000 ]; then
      echo "Téléchargement du modèle complet (≈ 1 Go, quelques minutes)…"
      curl -fL --retry 3 -o "$FULL.part" "$HF/onnx/model.onnx" && mv "$FULL.part" "$FULL"
    fi
    if [ "$(stat -c%s "$FULL")" -lt 900000000 ]; then echo "ERREUR : modèle incomplet, relance la commande."; rm -f "$FULL"; exit 1; fi
    chown yirirelais "$FULL"; chown yirirelais "$D/detourage.js"
    # 4) interrupteur : un petit fichier de réglage, supprimé par « lite »
    mkdir -p "$DROP"
    printf '[Service]\nEnvironment=DET_MODEL=%s\nEnvironment=DET_THREADS=2\n' "$FULL" > "$DROP/modele.conf"
    systemctl daemon-reload; T0=$(date "+%Y-%m-%d %H:%M:%S"); systemctl restart yiri-detourage
    attendre || true; etat ;;
  rapide)
    [ "$(id -u)" = 0 ] || { echo "À lancer en root."; exit 1; }
    curl -fsSL "$RAW/detourage.js" -o "$D/detourage.js.new" && mv "$D/detourage.js.new" "$D/detourage.js"; chown yirirelais "$D/detourage.js" 2>/dev/null || true
    mkdir -p "$DROP"; printf '[Service]\nEnvironment=DET_THREADS=2\n' > "$DROP/vitesse.conf"
    systemctl daemon-reload; T0=$(date "+%Y-%m-%d %H:%M:%S"); systemctl restart yiri-detourage
    attendre || true; etat; echo "Fais maintenant 2 détourages Premium, puis : bash modele.sh etat  (regarde les temps)." ;;
  vite)
    [ "$(id -u)" = 0 ] || { echo "À lancer en root."; exit 1; }
    curl -fsSL "$RAW/detourage.js" -o "$D/detourage.js.new" && mv "$D/detourage.js.new" "$D/detourage.js"; chown yirirelais "$D/detourage.js" 2>/dev/null || true
    mkdir -p "$DROP"; printf '[Service]\nEnvironment=DET_THREADS=1\nEnvironment=DET_SIZE=768\n' > "$DROP/vitesse.conf"
    systemctl daemon-reload; T0=$(date "+%Y-%m-%d %H:%M:%S"); systemctl restart yiri-detourage
    attendre || true; etat; echo "Fais maintenant 2 détourages Premium (un à la fois), puis : bash modele.sh etat  (regarde les temps)." ;;
  objet)
    [ "$(id -u)" = 0 ] || { echo "À lancer en root."; exit 1; }
    AV=$(df -BM --output=avail "$D" | tail -1 | tr -dc 0-9); [ "${AV:-0}" -ge 600 ] || { echo "Pas assez de place disque (600 Mo nécessaires)."; exit 1; }
    curl -fsSL "$RAW/detourage.js" -o "$D/detourage.js.new" && mv "$D/detourage.js.new" "$D/detourage.js"; chown yirirelais "$D/detourage.js" 2>/dev/null || true
    if [ ! -s "$D/u2net.onnx" ] || [ "$(stat -c%s "$D/u2net.onnx")" -lt 170000000 ]; then
      echo "Téléchargement du modèle objets (≈ 176 Mo)…"
      curl -fL --retry 3 -o "$D/u2net.onnx.part" "https://github.com/danielgatis/rembg/releases/download/v0.0.0/u2net.onnx" && mv "$D/u2net.onnx.part" "$D/u2net.onnx"
    fi
    [ "$(stat -c%s "$D/u2net.onnx")" -gt 170000000 ] || { echo "ERREUR : modèle objets incomplet, relance la commande."; rm -f "$D/u2net.onnx"; exit 1; }
    chown yirirelais "$D/u2net.onnx" 2>/dev/null || true
    systemctl daemon-reload; T0=$(date "+%Y-%m-%d %H:%M:%S"); systemctl restart yiri-detourage
    attendre || true; etat; curl -s http://127.0.0.1:8081/detourage/sante; echo; echo "Le mode objet est actif si tu vois  \"objet\":true  ci-dessus." ;;
  portrait)
    [ "$(id -u)" = 0 ] || { echo "À lancer en root."; exit 1; }
    curl -fsSL "$RAW/detourage.js" -o "$D/detourage.js.new" && mv "$D/detourage.js.new" "$D/detourage.js"; chown yirirelais "$D/detourage.js" 2>/dev/null || true
    curl -fL --retry 3 -o "$D/modnet.onnx.part" "https://yiridesign.com/models/modnet/onnx/model_fp16.onnx" && mv "$D/modnet.onnx.part" "$D/modnet.onnx"
    [ "$(stat -c%s "$D/modnet.onnx")" -gt 1000000 ] || { echo "ERREUR : modèle portrait incomplet, relance la commande."; rm -f "$D/modnet.onnx"; exit 1; }
    chown yirirelais "$D/modnet.onnx" 2>/dev/null || true
    systemctl daemon-reload; T0=$(date "+%Y-%m-%d %H:%M:%S"); systemctl restart yiri-detourage
    attendre || true; etat; curl -s http://127.0.0.1:8081/detourage/sante; echo; echo "Le mode portrait est actif si tu vois  \"portrait\":true  ci-dessus." ;;
  scanner)
    [ "$(id -u)" = 0 ] || { echo "À lancer en root."; exit 1; }
    echo "Installation de la lecture du texte (tesseract, français + anglais + autres langues de l'application)…"
    apt-get update -y >/dev/null 2>&1 || true
    apt-get install -y tesseract-ocr tesseract-ocr-fra tesseract-ocr-eng tesseract-ocr-ara tesseract-ocr-spa tesseract-ocr-por tesseract-ocr-deu tesseract-ocr-chi-sim || { echo "ERREUR : tesseract n'a pas pu s'installer."; exit 1; }
    curl -fsSL "$RAW/detourage.js" -o "$D/detourage.js.new" && mv "$D/detourage.js.new" "$D/detourage.js"
    curl -fsSL "$RAW/scanner.js" -o "$D/scanner.js.new" && mv "$D/scanner.js.new" "$D/scanner.js"
    chown yirirelais "$D/detourage.js" "$D/scanner.js" 2>/dev/null || true
    # le scanner utilise le modèle objets pour trouver les bords : on l'installe aussi s'il manque
    if [ ! -s "$D/u2net.onnx" ] || [ "$(stat -c%s "$D/u2net.onnx")" -lt 170000000 ]; then echo "Le modèle objets manque : lance d'abord « bash modele.sh objet »."; fi
    systemctl daemon-reload; T0=$(date "+%Y-%m-%d %H:%M:%S"); systemctl restart yiri-detourage
    attendre || true; etat; curl -s http://127.0.0.1:8081/detourage/sante; echo
    echo "Le scanner HD est actif si tu vois  \"scanner\":true  et  \"ocr\":true  ci-dessus." ;;
  ameliorer)
    [ "$(id -u)" = 0 ] || { echo "À lancer en root."; exit 1; }
    echo "1/3 Mise à jour des programmes (lecture du texte, contours fins, correcteur)…"
    for f in detourage.js scanner.js grammaire.js matting.js convertir.js; do curl -fsSL "$RAW/$f" -o "$D/$f.new" && mv "$D/$f.new" "$D/$f" || { echo "ERREUR : $f non téléchargé."; exit 1; }; done
    chown yirirelais "$D"/*.js 2>/dev/null || true
    echo "2/3 Installation du correcteur LanguageTool (Java + environ 250 Mo, quelques minutes)…"
    apt-get update -y >/dev/null 2>&1 || true
    apt-get install -y default-jre-headless unzip curl || { echo "ERREUR : Java n'a pas pu s'installer."; exit 1; }
    if ! ls /opt/LanguageTool-*/languagetool-server.jar >/dev/null 2>&1; then
      curl -fL "https://languagetool.org/download/LanguageTool-stable.zip" -o /tmp/lt.zip || { echo "ERREUR : LanguageTool n'a pas pu être téléchargé."; exit 1; }
      unzip -q -o /tmp/lt.zip -d /opt && rm -f /tmp/lt.zip
    fi
    LT=$(ls -d /opt/LanguageTool-*/ | head -1); LT=${LT%/}
    U=yirirelais; id "$U" >/dev/null 2>&1 || U=root
    cat > /etc/systemd/system/yiri-grammaire.service <<EOF
[Unit]
Description=Yiri correcteur LanguageTool (127.0.0.1:8010)
After=network.target
[Service]
User=$U
ExecStart=/usr/bin/java -Xmx900m -cp $LT/languagetool-server.jar org.languagetool.server.HTTPServer --port 8010
Restart=always
RestartSec=5
[Install]
WantedBy=multi-user.target
EOF
    systemctl daemon-reload; systemctl enable --now yiri-grammaire; systemctl restart yiri-grammaire
    echo "3/3 Redémarrage du détourage…"
    for i in 1 2 3 4 5 6 7 8 9 10 11 12; do curl -s -m 5 -d "language=fr&text=Les enfants mange." http://127.0.0.1:8010/v2/check | grep -q matches && break; sleep 5; done
    T0=$(date "+%Y-%m-%d %H:%M:%S"); systemctl restart yiri-detourage
    attendre || true; etat; curl -s http://127.0.0.1:8081/detourage/sante; echo
    echo "C'est bon si tu vois  \"contours\":true  et  \"grammaire\":true  ci-dessus." ;;
  pdf)
    [ "$(id -u)" = 0 ] || { echo "À lancer en root."; exit 1; }
    echo "Installation de la conversion Word / Excel / PowerPoint → PDF (LibreOffice, environ 400 Mo)…"
    apt-get update -y >/dev/null 2>&1 || true
    apt-get install -y --no-install-recommends libreoffice-writer libreoffice-calc libreoffice-impress fonts-liberation fonts-dejavu-core fonts-crosextra-carlito fonts-crosextra-caladea fonts-noto-core fonts-noto-cjk || { echo "ERREUR : LibreOffice n'a pas pu s'installer."; exit 1; }
    for f in detourage.js scanner.js grammaire.js matting.js convertir.js; do curl -fsSL "$RAW/$f" -o "$D/$f.new" && mv "$D/$f.new" "$D/$f" || { echo "ERREUR : $f non téléchargé."; exit 1; }; done
    chown yirirelais "$D"/*.js 2>/dev/null || true
    systemctl daemon-reload; T0=$(date "+%Y-%m-%d %H:%M:%S"); systemctl restart yiri-detourage
    attendre || true; etat; curl -s http://127.0.0.1:8081/detourage/sante; echo
    echo "C'est bon si tu vois  \"pdf\":true  ci-dessus." ;;
  scanner-precis)
    [ "$(id -u)" = 0 ] || { echo "À lancer en root."; exit 1; }
    echo "Scanner HD : bords trouvés par le grand modèle (plus précis, plus lent)…"
    for f in detourage.js scanner.js; do curl -fsSL "$RAW/$f" -o "$D/$f.new" && mv "$D/$f.new" "$D/$f" || { echo "ERREUR : $f non téléchargé."; exit 1; }; done
    chown yirirelais "$D"/*.js 2>/dev/null || true
    mkdir -p "$DROP"; MS=45000; [ -f "$DROP/modele.conf" ] && MS=100000   # grand modèle (complet) : plus lent, on lui laisse plus de temps
    printf '[Service]\nEnvironment=SCAN_MASK=precis\nEnvironment=SCAN_MASK_MS=%s\nEnvironment=SCAN_TIMEOUT=140000\n' "$MS" > "$DROP/scanner.conf"
    systemctl daemon-reload; T0=$(date "+%Y-%m-%d %H:%M:%S"); systemctl restart yiri-detourage
    attendre || true; etat
    echo "Fais un Scanner HD, puis « bash modele.sh etat » : le temps total s'affiche (scanner ok … ms). Trop lent (plus de 40 s) ? Reviens avec :  bash modele.sh scanner-rapide" ;;
  voix)
    [ "$(id -u)" = 0 ] || { echo "À lancer en root."; exit 1; }
    AV=$(df -BM --output=avail "$D" | tail -1 | tr -dc 0-9); [ "${AV:-0}" -ge 400 ] || { echo "Pas assez de place disque (400 Mo nécessaires)."; exit 1; }
    echo "1/3 Programmes de la voix off…"
    for f in detourage.js voix.js; do curl -fsSL "$RAW/$f" -o "$D/$f.new" && mv "$D/$f.new" "$D/$f" || { echo "ERREUR : $f non téléchargé."; exit 1; }; done
    echo "2/3 Lecteur de sons (eSpeak NG)…"
    command -v espeak-ng >/dev/null || { DEBIAN_FRONTEND=noninteractive apt-get install -y -qq espeak-ng >/dev/null 2>&1 || { apt-get update -qq >/dev/null 2>&1; DEBIAN_FRONTEND=noninteractive apt-get install -y -qq espeak-ng >/dev/null; }; }
    command -v espeak-ng >/dev/null || { echo "ERREUR : espeak-ng non installé."; exit 1; }
    echo "3/3 Modèle Kokoro et voix française (≈ 95 Mo)…"
    KH=https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main
    mkdir -p "$D/kokoro"
    [ -s "$D/kokoro/model.onnx" ] && [ "$(stat -c%s "$D/kokoro/model.onnx")" -gt 80000000 ] || curl -fL --retry 3 -o "$D/kokoro/model.onnx" "$KH/onnx/model_quantized.onnx" || { echo "ERREUR : modèle non téléchargé."; exit 1; }
    curl -fsSL --retry 3 -o "$D/kokoro/tokenizer.json" "$KH/tokenizer.json" || { echo "ERREUR : tokenizer non téléchargé."; exit 1; }
    curl -fsSL --retry 3 -o "$D/kokoro/ff_siwis.bin" "$KH/voices/ff_siwis.bin" || { echo "ERREUR : voix française non téléchargée."; exit 1; }
    if [ "$(stat -c%s "$D/kokoro/model.onnx")" -lt 80000000 ]; then echo "ERREUR : modèle incomplet, relance la commande."; rm -f "$D/kokoro/model.onnx"; exit 1; fi
    chown -R yirirelais "$D" 2>/dev/null || true
    systemctl daemon-reload; T0=$(date "+%Y-%m-%d %H:%M:%S"); systemctl restart yiri-detourage
    attendre || true
    echo "--- essai de la voix ---"
    K=$(grep '^RELAY_KEY=' /etc/yiri-relais.env | cut -d= -f2)
    curl -s -m 120 -X POST http://127.0.0.1:8081/detourage/voix -H "x-relay-key: $K" -H "content-type: application/json" \
      -d '{"texte":"Bienvenue chez Yiri Design. Découvrez nos nouveaux pagnes à partir de cinq mille francs."}' | head -c 120; echo
    journalctl -u yiri-detourage -n 20 --no-pager | grep -E "voix" | tail -3
    echo "La voix off est prête si tu vois  {\"ok\":true,\"audio\":…  et  « voix ok »  ci-dessus." ;;
  scanner-rapide)
    [ "$(id -u)" = 0 ] || { echo "À lancer en root."; exit 1; }
    rm -f "$DROP/scanner.conf"; systemctl daemon-reload; T0=$(date "+%Y-%m-%d %H:%M:%S"); systemctl restart yiri-detourage
    attendre || true; etat; echo "Scanner HD : mode rapide (modèle objets)." ;;
  normal)
    rm -f "$DROP/vitesse.conf"; systemctl daemon-reload; T0=$(date "+%Y-%m-%d %H:%M:%S"); systemctl restart yiri-detourage
    attendre || true; etat ;;
  *) echo "Usage : bash modele.sh etat | complet | lite | rapide | vite | portrait | objet | scanner | ameliorer | pdf | voix | normal"; exit 1 ;;
esac
