#!/usr/bin/env bash
# Установка OmniArchive на Linux одной командой:
#   curl -fsSL https://raw.githubusercontent.com/miilxxwizi/OmniArchive/main/scripts/install.sh | bash
# Берёт выпуск с GitHub: .deb (apt), .rpm (dnf, zypper) или AppImage для остальных систем, сверяет
# файл с SHA256SUMS.txt выпуска и ставит. Настройки: OMNI_FORMAT=deb|rpm|appimage — формат,
# OMNI_VERSION=1.2.3 — версия (по умолчанию последняя).
set -euo pipefail

REPO="miilxxwizi/OmniArchive"
say() { printf '\033[1m%s\033[0m\n' "$*"; }
die() { printf 'Ошибка: %s\n' "$*" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }
as_root() { if [ "$(id -u)" -eq 0 ]; then "$@"; else sudo "$@"; fi; }

[ "$(uname -s)" = Linux ] || die "скрипт — для Linux; для Windows скачайте установщик со страницы выпуска"
[ "$(uname -m)" = x86_64 ] || die "OmniArchive собирается для x86_64, а у вас $(uname -m)"
have curl || die "нужен curl"
have sha256sum || die "нужен sha256sum (пакет coreutils)"

if [ -n "${OMNI_VERSION:-}" ]; then
  api="https://api.github.com/repos/$REPO/releases/tags/v${OMNI_VERSION#v}"
else
  api="https://api.github.com/repos/$REPO/releases/latest"
fi
json="$(curl -fsSL -H 'Accept: application/vnd.github+json' "$api")" || die "не удалось получить сведения о выпуске с GitHub"
tag="$(printf '%s' "$json" | grep -m1 '"tag_name"' | sed -E 's/.*"tag_name": *"([^"]+)".*/\1/')"
asset() { printf '%s' "$json" | grep -o '"browser_download_url": *"[^"]*"' | sed -E 's/.*"(https[^"]+)"/\1/' | grep -E "$1" | head -n1 || true; }

fmt="${OMNI_FORMAT:-}"
if [ -z "$fmt" ]; then
  if have apt-get && have dpkg; then fmt=deb
  elif have dnf || have zypper; then fmt=rpm
  else fmt=appimage
  fi
fi
case "$fmt" in
  deb) url="$(asset '_amd64\.deb$')" ;;
  rpm) url="$(asset '\.x86_64\.rpm$')" ;;
  appimage) url="$(asset '\.AppImage$')" ;;
  *) die "неизвестный формат «$fmt»: deb, rpm или appimage" ;;
esac
[ -n "$url" ] || die "в выпуске $tag нет файла формата $fmt"
file="${url##*/}"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

say "OmniArchive $tag — $file"
curl -fL --progress-bar -o "$tmp/$file" "$url"

sums="$(asset 'SHA256SUMS\.txt$')"
if [ -n "$sums" ]; then
  curl -fsSL -o "$tmp/SHA256SUMS.txt" "$sums"
  line="$(grep -F " $file" "$tmp/SHA256SUMS.txt" | head -n1 || true)"
  [ -n "$line" ] || die "файла нет в SHA256SUMS.txt"
  (cd "$tmp" && printf '%s\n' "$line" | sha256sum -c --quiet -) || die "контрольная сумма не совпала — файл повреждён, попробуйте ещё раз"
  say "Контрольная сумма совпала"
else
  say "В выпуске нет SHA256SUMS.txt — проверка пропущена"
fi

case "$fmt" in
  deb)
    as_root apt-get install -y "$tmp/$file"
    ;;
  rpm)
    if have dnf; then as_root dnf install -y "$tmp/$file"
    else as_root zypper --non-interactive install --allow-unsigned-rpm "$tmp/$file"
    fi
    ;;
  appimage)
    bin="$HOME/.local/bin"
    apps="$HOME/.local/share/applications"
    icons="$HOME/.local/share/icons/hicolor/128x128/apps"
    mkdir -p "$bin" "$apps" "$icons"
    install -m 755 "$tmp/$file" "$bin/OmniArchive.AppImage"
    curl -fsSL -o "$icons/omniarchive.png" "https://raw.githubusercontent.com/$REPO/main/src-tauri/icons/128x128.png" || true
    cat > "$apps/omniarchive.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=OmniArchive
Comment=Рабочее пространство с локальным ИИ
Exec=$bin/OmniArchive.AppImage
Icon=omniarchive
Categories=Office;Utility;
Terminal=false
EOF
    have update-desktop-database && update-desktop-database "$apps" >/dev/null 2>&1 || true
    if ! (ldconfig -p 2>/dev/null | grep -q 'libfuse\.so\.2'); then
      say "Для AppImage нужна библиотека FUSE 2: Arch — sudo pacman -S fuse2, другие — пакет libfuse2."
    fi
    say "Программа: $bin/OmniArchive.AppImage"
    ;;
esac

say "Готово: OmniArchive — в меню приложений."
