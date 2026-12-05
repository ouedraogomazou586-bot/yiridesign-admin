#!/bin/bash
# Installation du relais YiriDesign + serveur de détourage, sur un serveur Ubuntu 22.04 / 24.04 / 26.04 (à lancer en root).
# Mets relais.js, detourage.js et installer.sh dans le même dossier, puis : bash installer.sh relais.mondomaine.com
set -e
DOMAINE="$1"
if [ -z "$DOMAINE" ]; then echo "Usage : bash installer.sh relais.mondomaine.com"; exit 1; fi

apt-get update -y
apt-get install -y curl debian-keyring debian-archive-keyring apt-transport-https ufw
# Node.js 20
curl -fsSL https://deb.nodesource.com/setup_20.x | bash -
apt-get install -y nodejs
# Caddy (HTTPS automatique)
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
apt-get update -y && apt-get install -y caddy

# Programme
useradd --system --no-create-home --shell /usr/sbin/nologin yirirelais 2>/dev/null || true
mkdir -p /opt/yiri-relais && cp relais.js /opt/yiri-relais/relais.js && chown -R yirirelais /opt/yiri-relais

# Secrets (à remplir par toi, jamais envoyés à personne)
if [ ! -f /etc/yiri-relais.env ]; then
  KEY=$(head -c 48 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c 48)
  printf 'RELAY_KEY=%s\nMONEYFUSION_API_URL=COLLE_ICI_LE_LIEN_SECRET\nPORT=8080\n' "$KEY" > /etc/yiri-relais.env
  chmod 600 /etc/yiri-relais.env
fi

cat > /etc/systemd/system/yiri-relais.service <<EOF
[Unit]
Description=Relais YiriDesign (IP fixe)
After=network.target
[Service]
EnvironmentFile=/etc/yiri-relais.env
ExecStart=/usr/bin/node /opt/yiri-relais/relais.js
User=yirirelais
Restart=always
[Install]
WantedBy=multi-user.target
EOF

# ===== Détourage (BiRefNet lite, licence MIT) =====
# mémoire de secours de 2 Go sur le disque (le serveur n'a que 1 Go de mémoire)
if [ ! -f /swapfile ]; then fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile && echo '/swapfile none swap sw 0 0' >> /etc/fstab; fi
sysctl -w vm.swappiness=30 >/dev/null; grep -q swappiness /etc/sysctl.conf || echo 'vm.swappiness=30' >> /etc/sysctl.conf
mkdir -p /opt/yiri-detourage && cp detourage.js /opt/yiri-detourage/detourage.js && { for f in scanner.js grammaire.js matting.js convertir.js; do [ -f $f ] && cp $f /opt/yiri-detourage/$f; done; true; }
# lecture du texte pour le scanner HD (facultative : sans elle, le scanner garde les bords et la page propre)
apt-get install -y tesseract-ocr tesseract-ocr-fra tesseract-ocr-eng tesseract-ocr-ara tesseract-ocr-spa tesseract-ocr-por tesseract-ocr-deu tesseract-ocr-chi-sim || echo "tesseract non installé : lance plus tard  bash modele.sh scanner"
cd /opt/yiri-detourage
[ -f package.json ] || echo '{"name":"yiri-detourage","private":true}' > package.json
npm install --omit=dev --no-audit --no-fund --onnxruntime-node-install-cuda=skip onnxruntime-node@1.20.1 sharp@0.33.5
HF=https://huggingface.co/onnx-community/BiRefNet_lite-ONNX/resolve/main
[ -s model.onnx ] || curl -fL --retry 3 -o model.onnx "$HF/onnx/model.onnx"
[ -s preprocessor_config.json ] || curl -fL --retry 3 -o preprocessor_config.json "$HF/preprocessor_config.json" || true
if [ "$(stat -c%s model.onnx)" -lt 100000000 ]; then echo "ERREUR : modèle de détourage incomplet, relance l'installation."; exit 1; fi
chown -R yirirelais /opt/yiri-detourage
cd - >/dev/null
cat > /etc/systemd/system/yiri-detourage.service <<EOF
[Unit]
Description=Detourage YiriDesign (BiRefNet lite)
After=network.target
[Service]
EnvironmentFile=/etc/yiri-relais.env
Environment=DET_PORT=8081
WorkingDirectory=/opt/yiri-detourage
ExecStart=/usr/bin/node /opt/yiri-detourage/detourage.js
User=yirirelais
Restart=always
RestartSec=5
[Install]
WantedBy=multi-user.target
EOF

cat > /etc/caddy/Caddyfile <<EOF
$DOMAINE {
  request_body {
    max_size 9MB
  }
  handle /detourage* {
    reverse_proxy 127.0.0.1:8081
  }
  handle {
    reverse_proxy 127.0.0.1:8080
  }
}
EOF

# Mises à jour de sécurité automatiques (chaque nuit, redémarrage à 4h si nécessaire)
apt-get install -y unattended-upgrades
cat > /etc/apt/apt.conf.d/20auto-upgrades <<'EOF2'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
APT::Periodic::AutocleanInterval "7";
EOF2
cat > /etc/apt/apt.conf.d/52yiri-reboot <<'EOF2'
Unattended-Upgrade::Automatic-Reboot "true";
Unattended-Upgrade::Automatic-Reboot-Time "04:00";
Unattended-Upgrade::Remove-Unused-Dependencies "true";
EOF2
systemctl enable --now unattended-upgrades

ufw allow OpenSSH && ufw allow 80 && ufw allow 443 && ufw --force enable
systemctl daemon-reload && systemctl enable yiri-relais && systemctl enable --now yiri-detourage && systemctl restart caddy
echo ""
echo "Installation terminée."
echo "1) Ouvre /etc/yiri-relais.env (nano /etc/yiri-relais.env) et remplace COLLE_ICI_LE_LIEN_SECRET par le lien de l'API de paiement."
echo "2) Puis lance : systemctl restart yiri-relais"
echo "   Le détourage est déjà en marche. Vérifie-le : curl -s https://$DOMAINE/detourage/sante"
echo "   Dans Supabase, crée 2 secrets : DETOURAGE_URL = https://$DOMAINE/detourage  et  RELAY_KEY = la valeur RELAY_KEY de /etc/yiri-relais.env (ne l'envoie à personne)."
echo "3) Ton IP fixe à donner au service de paiement :"
curl -s https://api.ipify.org; echo
