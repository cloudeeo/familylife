#!/usr/bin/env bash
# One-shot install on the home server (run as the normal user; sudo asked once for apt).
#   bash deploy/install-omen01.sh          # the family's archive (port 8101, https :8448)
#   bash deploy/install-omen01.sh --demo   # also the demo copy (port 8102, https :8449)
set -euo pipefail
DEMO=0
[ "${1:-}" = "--demo" ] && DEMO=1
cd "$HOME"
if ! command -v pdftoppm >/dev/null || ! command -v convert >/dev/null; then
  sudo apt-get install -y poppler-utils imagemagick libheif-examples
fi
if [ ! -d "$HOME/familylife/.git" ]; then
  git clone https://github.com/cloudeeo/familylife "$HOME/familylife"
else
  git -C "$HOME/familylife" pull --ff-only
fi
mkdir -p "$HOME/.config/systemd/user" "$HOME/.local/share/familylife"
chmod 700 "$HOME/.local/share/familylife"
# the calendar server (CalDAV) for the phones, in the user's own tools: no sudo
if [ ! -x "$HOME/.local/bin/radicale" ]; then
  command -v uv >/dev/null || { echo "uv not found: install it, or Radicale another way into ~/.local/bin"; exit 1; }
  uv tool install radicale
fi
cp "$HOME/familylife/deploy/familylife-radicale.service" "$HOME/.config/systemd/user/"
systemctl --user daemon-reload
systemctl --user enable --now familylife-radicale
# systemd user units do not load nvm's PATH: write the absolute path of node into the unit
NODE_BIN="$(command -v node)"
[ -n "$NODE_BIN" ] || { echo "node not found in PATH"; exit 1; }
sed "s|^ExecStart=.*|ExecStart=$NODE_BIN src/server.js|" "$HOME/familylife/deploy/familylife.service" > "$HOME/.config/systemd/user/familylife.service"
systemctl --user daemon-reload
systemctl --user enable familylife
systemctl --user restart familylife
sleep 3
systemctl --user --no-pager status familylife | head -5
curl -s http://127.0.0.1:8101/api/session | head -c 300 || echo "not answering yet: journalctl --user -u familylife -n 20"
echo
# publish on the tailnet, HTTPS on port 8448
tailscale serve --bg --https=8448 http://127.0.0.1:8101
echo "Open https://<this machine's tailnet name>:8448/ from any device on the tailnet."

if [ "$DEMO" = 1 ]; then
  mkdir -p "$HOME/.local/share/familylife-demo"
  chmod 700 "$HOME/.local/share/familylife-demo"
  cp "$HOME/familylife/deploy/familylife-radicale-demo.service" "$HOME/.config/systemd/user/"
  systemctl --user daemon-reload
  systemctl --user enable --now familylife-radicale-demo
  sed "s|^ExecStart=.*|ExecStart=$NODE_BIN src/server.js|" "$HOME/familylife/deploy/familylife-demo.service" > "$HOME/.config/systemd/user/familylife-demo.service"
  systemctl --user daemon-reload
  systemctl --user enable familylife-demo
  systemctl --user restart familylife-demo
  sleep 3
  curl -s http://127.0.0.1:8102/api/session | head -c 200 || echo "demo not answering yet: journalctl --user -u familylife-demo -n 20"
  echo
  tailscale serve --bg --https=8449 http://127.0.0.1:8102
  echo "Demo: https://<this machine's tailnet name>:8449/  (set up the admin on the page, then fill it: FL_PERSON=<name> FL_PIN=<pin> node scripts/reset-demo.mjs)"
fi
