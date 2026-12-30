#!/usr/bin/env bash
# One-time setup of a fresh Ubuntu 22.04/24.04 server for the ICC bot. Run as root on the server:
#   bash server-setup.sh
# (deploy.sh copies this file up and runs it for you the first time.)
set -euo pipefail

APP_USER=iccbot
APP_DIR=/opt/icc-bot

echo "==> Packages: Node.js 22, fonts for the chart images, rsync"
apt-get update -y
apt-get install -y ca-certificates curl gnupg rsync fonts-dejavu-core
if ! command -v node >/dev/null || ! node -v | grep -q '^v22'; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi
node -v

echo "==> Service user and folder"
id -u "$APP_USER" >/dev/null 2>&1 || useradd --system --create-home --shell /usr/sbin/nologin "$APP_USER"
mkdir -p "$APP_DIR/data"
chown -R "$APP_USER:$APP_USER" "$APP_DIR"

echo "==> Server clock in UTC (candle times are UTC)"
timedatectl set-timezone UTC || true

echo "==> systemd service"
cat >/etc/systemd/system/icc-bot.service <<EOF
[Unit]
Description=ICC signal bot (Telegram alerts)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=$APP_USER
WorkingDirectory=$APP_DIR
ExecStart=/usr/bin/node $APP_DIR/run.js
Restart=always
RestartSec=30
Environment=NODE_ENV=production

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable icc-bot
echo "Server ready. The service starts once the code is deployed."
