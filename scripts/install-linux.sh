#!/usr/bin/env bash
# Halat Linux kurulumu
#   scripts/install-linux.sh            GitHub Release'ten indirir (gh gerekir)
#   scripts/install-linux.sh <paket>    indirilmiş .deb, .rpm veya .AppImage dosyasını kurar
set -euo pipefail
repo=mkeroglu/halat

if [[ $# -gt 0 ]]; then
  pkg=$(realpath -- "$1")
else
  command -v gh >/dev/null || {
    echo "GitHub CLI (gh) bulunamadı. Paketi buradan indir: https://github.com/$repo/releases/latest" >&2
    exit 1
  }
  if command -v apt-get >/dev/null; then pattern='*.deb'
  elif command -v dnf >/dev/null; then pattern='*.rpm'
  else pattern='*.AppImage'; fi
  dir=$(mktemp -d)
  trap 'rm -rf "$dir"' EXIT
  chmod 755 "$dir" # apt, paketi _apt kullanıcısıyla okur
  gh release download --repo "$repo" --dir "$dir" --pattern "$pattern" --pattern SHA256SUMS
  (cd "$dir" && sha256sum --check --ignore-missing SHA256SUMS)
  pkg=$(find "$dir" -name "$pattern" | head -n1)
fi

case $pkg in
  *.deb) sudo apt-get install -y "$pkg" ;;
  *.rpm) sudo dnf install -y "$pkg" ;;
  *.AppImage)
    install -Dm755 "$pkg" "$HOME/.local/bin/halat"
    echo "Kuruldu: ~/.local/bin/halat" ;;
  *) echo "Bilinmeyen paket türü: $pkg" >&2; exit 1 ;;
esac
