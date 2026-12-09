#!/bin/sh
# Regenerates public/icon-{180,192,512}.png from public/icon.svg (macOS only: qlmanage + sips, then python3 for png-opt.py).
set -e
cd "$(dirname "$0")/../public"
tmp=$(mktemp -d)
qlmanage -t -s 1024 -o "$tmp" icon.svg >/dev/null 2>&1
for s in 180 192 512; do
  sips -s format png -z $s $s "$tmp/icon.svg.png" --out "icon-$s.png" >/dev/null
  [ "$(sips -g pixelWidth "icon-$s.png" | awk '/pixelWidth/{print $2}')" = "$s" ] || { echo "icon-$s.png has the wrong size" >&2; exit 1; }
done
rm -rf "$tmp"
python3 ../scripts/png-opt.py icon-180.png icon-192.png icon-512.png # opaque RGB, no metadata, zlib 9: about half the bytes
echo "icons ok"
