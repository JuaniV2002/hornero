#!/bin/sh
# Regenerates the icons from the two Gemini masters (kept out of git):
#   scripts/make-icons.sh <app-icon 1024 square jpg/png> <header oven png, transparent>
# Writes public/icon-{180,192,512}.png (opaque RGB, Pillow-optimized) and public/oven-{96,288}.png (header 30pt, gate 92pt, @3x).
set -e
[ $# -eq 2 ] || { echo "usage: $0 app-icon.jpg oven.png" >&2; exit 1; }
cd "$(dirname "$0")/../public"
uv run -q --with pillow python3 - "$1" "$2" <<'PY'
import sys
from PIL import Image
app = Image.open(sys.argv[1]).convert("RGB")
for n in (180, 192, 512):
    app.resize((n, n), Image.LANCZOS).save(f"icon-{n}.png", optimize=True)
src = Image.open(sys.argv[2]).convert("RGBA")
src.putalpha(src.split()[3].point(lambda v: 0 if v <= 8 else v))  # generator leaves faint alpha noise at the edges
x0, y0, x1, y1 = src.split()[3].point(lambda v: 255 if v > 24 else 0).getbbox()  # trim to the oven
s = max(x1 - x0, y1 - y0); cx, cy = (x0 + x1) // 2, (y0 + y1) // 2
sq = Image.new("RGBA", (s, s)); sq.paste(src.crop((cx - s // 2, cy - s // 2, cx - s // 2 + s, cy - s // 2 + s)))
for n in (96, 288):
    sq.resize((n, n), Image.LANCZOS).save(f"oven-{n}.png", optimize=True)
PY
echo "icons ok"
