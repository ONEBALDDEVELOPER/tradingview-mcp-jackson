#!/usr/bin/env bash
# Copy the bot from this Mac to the server and (re)start it.
#   ./deploy/deploy.sh ubuntu@SERVER_IP          Oracle Cloud / most clouds (sudo user)
#   ./deploy/deploy.sh root@SERVER_IP            root login (DigitalOcean, Hetzner)
#   ./deploy/deploy.sh ubuntu@SERVER_IP --logs   deploy, then follow the bot's log
# First run also runs server-setup.sh. Your .env is copied over SSH (never through git).
# data/ on the server is kept between deploys.
set -euo pipefail

HOST="${1:?usage: deploy.sh user@server [--logs]}"
APP_DIR=/opt/icc-bot
HERE="$(cd "$(dirname "$0")/.." && pwd)"
SUDO="sudo"; [ "${HOST%%@*}" = "root" ] && SUDO=""

[ -f "$HERE/.env" ] || { echo "Missing $HERE/.env"; exit 1; }
if ! grep -q '^ANTHROPIC_API_KEY=.\+' "$HERE/.env"; then
  echo "Note: no ANTHROPIC_API_KEY in .env, so the server will send alerts without the Claude commentary."
fi

if ! ssh "$HOST" "test -f /etc/systemd/system/icc-bot.service"; then
  echo "==> First deploy: setting up the server"
  scp "$HERE/deploy/server-setup.sh" "$HOST:/tmp/server-setup.sh"
  ssh "$HOST" "$SUDO bash /tmp/server-setup.sh"
fi

echo "==> Copying code"
rsync -az --delete --rsync-path="$SUDO rsync" \
  --exclude node_modules --exclude data --exclude .env --exclude '.git' \
  "$HERE/" "$HOST:$APP_DIR/"
scp "$HERE/.env" "$HOST:/tmp/icc-bot.env"

echo "==> Installing and restarting"
ssh "$HOST" "$SUDO mv /tmp/icc-bot.env $APP_DIR/.env && $SUDO chmod 600 $APP_DIR/.env && cd $APP_DIR && $SUDO npm ci --omit=dev --no-audit --no-fund && $SUDO chown -R iccbot:iccbot $APP_DIR && $SUDO systemctl restart icc-bot && sleep 5 && $SUDO systemctl --no-pager --lines=15 status icc-bot"

if [ "${2:-}" = "--logs" ]; then ssh "$HOST" "$SUDO journalctl -u icc-bot -f"; fi
echo "Done. Logs: ssh $HOST $SUDO journalctl -u icc-bot -f"
