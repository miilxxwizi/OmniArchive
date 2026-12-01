#!/usr/bin/env bash
# Сборка OmniArchive на Linux (Ubuntu 22.04+ / Debian 12+): bash scripts/build-linux.sh
# Ставит системные библиотеки для сборки, Rust и зависимости Node (если их нет) и собирает
# пакеты .deb, .rpm и AppImage в dist/. Для других дистрибутивов поставьте аналоги пакетов вручную.
set -euo pipefail
cd "$(dirname "$0")/.."

if command -v apt-get >/dev/null; then
  sudo apt-get update
  sudo apt-get install -y build-essential curl wget file cmake perl \
    libwebkit2gtk-4.1-dev libgtk-3-dev librsvg2-dev libxdo-dev libayatana-appindicator3-dev \
    libgomp1 gstreamer1.0-plugins-base gstreamer1.0-plugins-good gstreamer1.0-plugins-bad \
    gstreamer1.0-pulseaudio gstreamer1.0-libav libgstreamer1.0-dev libgstreamer-plugins-base1.0-dev
elif command -v dnf >/dev/null; then
  sudo dnf install -y gcc gcc-c++ make cmake perl curl wget file webkit2gtk4.1-devel gtk3-devel \
    librsvg2-devel libxdo-devel libappindicator-gtk3-devel libgomp gstreamer1-plugins-base \
    gstreamer1-plugins-good gstreamer1-devel gstreamer1-plugins-base-devel
fi

if ! command -v cargo >/dev/null; then
  curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y
  source "$HOME/.cargo/env"
fi
command -v node >/dev/null || { echo "Нужен Node.js 18+ (https://nodejs.org)"; exit 1; }

export APPIMAGE_EXTRACT_AND_RUN=1 NO_STRIP=true
npm ci
npm run dist
