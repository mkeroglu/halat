#!/usr/bin/env bash
# Gerçek uygulamayı sanal ekranda fare ve klavyeyle kullanır (Linux).
#   scripts/e2e-gui.sh <halat ikilisi> [ekran görüntüsü klasörü]
# Gerekenler: xvfb, openbox, xdotool, xclip, x11-utils, imagemagick, dbus-x11
# Sonuçlar pikselle değil, panonun içeriği ve oluşan dosyalarla denetlenir.
set -euo pipefail
app=$(realpath "$1")
shots=${2:-}
work=$(mktemp -d)
export DISPLAY=:97 HALAT_DATA_DIR="$work/data" LIBGL_ALWAYS_SOFTWARE=1 LANG=C.UTF-8 SHELL=/bin/bash HOME="$work"
printf 'PS1="$ "\n' > "$work/.bashrc"

pids=()
cleanup() {
  code=$?
  if [[ $code -ne 0 ]]; then
    echo "BAŞARISIZ (çıkış kodu $code)" >&2
    tail -n 20 "$work/app.log" >&2 || true
    [[ -n $shots ]] && import -window root "$shots/hata.png" || true
  fi
  for p in "${pids[@]}"; do kill "$p" 2>/dev/null || true; done
  [[ -n ${box:-} ]] && docker rm -f "$box" >/dev/null 2>&1 || true
  wait 2>/dev/null || true
  # Uygulamanın alt süreçleri kapanırken dosya yazabilir; temizlik test sonucunu değiştirmesin.
  for _ in 1 2 3 4 5; do rm -rf "$work" 2>/dev/null && break; sleep 1; done
  exit "$code"
}
trap cleanup EXIT

Xvfb $DISPLAY -screen 0 1280x800x24 >/dev/null 2>&1 & pids+=($!)
# Yük altında sanal ekranın açılması bir saniyeden uzun sürebilir.
for _ in $(seq 50); do xdpyinfo >/dev/null 2>&1 && break; sleep 0.2; done
xdpyinfo >/dev/null 2>&1 || { echo "sanal ekran açılmadı" >&2; exit 1; }
openbox >/dev/null 2>&1 & pids+=($!)
dbus-run-session -- "$app" >"$work/app.log" 2>&1 & pids+=($!)

for _ in $(seq 60); do
  win=$(xdotool search --onlyvisible --name '^Halat$' 2>/dev/null | head -n1 || true)
  [[ -n $win ]] && break
  sleep 0.5
done
[[ -n ${win:-} ]] || { echo "pencere açılmadı" >&2; exit 1; }
sleep 3
xdotool windowactivate --sync "$win" windowsize --sync "$win" 1200 740 windowmove "$win" 10 30
sleep 1
# xdotool pencere çerçevesini konuma iki kez ekleyebiliyor; xwininfo doğru konumu verir.
X=$(xwininfo -id "$win" | awk '/Absolute upper-left X/ {print $NF}')
Y=$(xwininfo -id "$win" | awk '/Absolute upper-left Y/ {print $NF}')

key() { xdotool key --clearmodifiers "$@"; sleep 0.5; }
type_() { xdotool type --delay 20 -- "$1"; sleep 0.3; }
run() { type_ "$1"; key Return; sleep 0.7; }
shot() { [[ -n $shots ]] && import -window root "$shots/$1.png" || true; }
clip() { timeout 3 xclip -selection clipboard -o 2>/dev/null || true; }
set_clip() { printf '%b' "$1" | xclip -selection clipboard >/dev/null 2>&1; sleep 0.3; }
check() {
  if [[ $2 == "$3" ]]; then echo "ok   $1"; else
    echo "HATA $1: beklenen [$3], gelen [$2]" >&2
    exit 1
  fi
}
# Terminalin ilk satırını (Y + üst çubuk + panel başlığı) soldan sağa seçer.
line_y=$((Y + 44 + 30 + 18))
drag_line() {
  xdotool mousemove $((X + 264 + 14)) $line_y mousedown 1
  xdotool mousemove $((X + 264 + 120)) $line_y
  xdotool mousemove $((X + 264 + 500)) $line_y
  sleep 0.3
  xdotool mouseup 1
  sleep 0.7
}

# Kasa ve yerel terminal
type_ "uctan-uca-parola"; key Tab; type_ "uctan-uca-parola"; key Return
sleep 4
[[ -f $HALAT_DATA_DIR/vault.json ]] || { echo "kasa oluşmadı" >&2; exit 1; }
key ctrl+shift+t
sleep 2

run "clear; echo KOPYA-\$((40+2))"
set_clip "eski"
drag_line
key ctrl+c
check "seçili metin Ctrl+C ile kopyalanır" "$(clip)" "KOPYA-42"

run "cd '$work'; sleep 60 || touch durdu; touch bitti"
key ctrl+c
sleep 1
key ctrl+c
check "seçim yokken Ctrl+C komutu durdurur" "$([[ ! -f $work/bitti ]] && pgrep -x -f 'sleep 60' >/dev/null && echo calisiyor || echo durdu)" "durdu"

run "clear; echo KISAYOL-\$((1+1))"
set_clip "eski"
drag_line
key ctrl+shift+c
check "Ctrl+Shift+C kopyalar" "$(clip)" "KISAYOL-2"

set_clip "touch tek-satir"
key ctrl+shift+v
key Return
sleep 0.7
check "tek satır sorulmadan yapıştırılır" "$(ls "$work" | grep -c '^tek-satir$')" "1"

set_clip "touch cok-1\ntouch cok-2\n"
key ctrl+shift+v
sleep 0.7
shot yapistirma-onayi
key Escape
sleep 0.7
check "onaylanmayan çok satırlı metin yapıştırılmaz" "$(ls "$work" | grep -c '^cok-' || true)" "0"
key ctrl+shift+v
sleep 0.7
key Return
sleep 0.7
key Return
sleep 0.7
check "onaylanınca bütün satırlar çalışır" "$(ls "$work" | grep -c '^cok-')" "2"

# Fareyi kullanan programlar (tmux, tam ekran Claude Code): varsayılan olarak sürükleme metin seçer,
# Shift ile sürükleme programa gider. Programın aldığı fare olayları dosyaya yazılır.
mouse_app() {
  run "clear; printf 'FARE-MODU\\n\\033[?1002h\\033[?1006h'; stty raw -echo; timeout 5 dd bs=1 status=none of='$work/fare-$1'; stty sane; printf '\\033[?1002l\\033[?1006l'; clear"
}
mouse_app duz
set_clip "eski"
drag_line
key ctrl+c
check "fare modunda sürükleme metin seçer" "$(clip)" "FARE-MODU"
sleep 5
check "seçerken programa fare olayı gitmez" "$(grep -c '\[<' "$work/fare-duz" || true)" "0"

mouse_app shift
set_clip "eski"
xdotool keydown shift; drag_line; xdotool keyup shift
key ctrl+shift+c
check "Shift ile sürükleme metin seçmez" "$(clip)" "eski"
sleep 5
check "Shift ile sürükleme programa gider" "$(grep -c '\[<' "$work/fare-shift" || true)" "1"

# OSC 52: program panoya yazabilir
set_clip "eski"
run "clear; printf '\\033]52;c;%s\\a' \$(printf OSC-KOPYA | base64)"
sleep 0.5
check "OSC 52 ile program panoya yazar" "$(clip)" "OSC-KOPYA"
run "clear"

# Webview kısayolları uygulamayı yenilememeli
key F5; key ctrl+r
sleep 1
key ctrl+c
run "touch hala-acik"
check "F5 ve Ctrl+R terminali silmez" "$(ls "$work" | grep -c '^hala-acik$')" "1"

# Bölme ve iki panele yazma
key ctrl+shift+d
type_ "yerel"; key Return
sleep 2
key ctrl+shift+b
run "echo x >> '$work/yayin'"
sleep 1
check "yayın iki panele de yazar" "$(wc -l < "$work/yayin" | tr -d ' ')" "2"
shot yayin
key ctrl+shift+b
# Paneli kendi sekmesine taşı: oturum kesilmemeli, yayın yalnızca bir panele gitmeli.
key ctrl+shift+m
sleep 1
run "echo tasindi >> '$work/tasi'"
check "yeni sekmeye taşınan panel çalışmaya devam eder" "$(cat "$work/tasi" 2>/dev/null)" "tasindi"
shot sekmeye-tasi

# Docker: varsa gerçek container'da kabuk
if docker info >/dev/null 2>&1 && docker image inspect busybox >/dev/null 2>&1; then
  box=halat-e2e-$$
  docker run -d --rm --name "$box" busybox sleep 300 >/dev/null
  key ctrl+shift+p
  type_ "Docker"; key Return
  sleep 3
  type_ "$box"; key Return
  sleep 3
  run "echo \$((6*7)) > /tmp/sonuc"
  sleep 1
  check "Docker container'ında kabuk açılır" "$(docker exec "$box" cat /tmp/sonuc 2>/dev/null)" "42"
  docker rm -f "$box" >/dev/null
  box=
else
  echo "atla Docker testi (docker veya busybox imajı yok)"
fi

# Yeniden açılışta son sekmeler geri gelir (yerel terminaller).
sleep 2 # sekme düzeni kasaya gecikmeli yazılır
pkill -x halat || true; sleep 2
dbus-run-session -- "$app" >>"$work/app.log" 2>&1 & pids+=($!)
win=
for _ in $(seq 60); do
  win=$(xdotool search --onlyvisible --name '^Halat$' 2>/dev/null | head -n1 || true)
  [[ -n $win ]] && break
  sleep 0.5
done
[[ -n $win ]] || { echo "pencere yeniden açılmadı" >&2; exit 1; }
sleep 3
xdotool windowactivate --sync "$win"
type_ "uctan-uca-parola"; key Return
sleep 4
run "echo geri-geldi > '$work/geri'"
check "kapatıp açınca son sekmeler geri gelir" "$(cat "$work/geri" 2>/dev/null)" "geri-geldi"
shot geri-yukleme

echo "Arayüz testleri geçti."
