#!/bin/sh
# Regenerates the icons from the two Gemini masters (kept out of git):
#   scripts/make-icons.sh <app-icon 1024 square jpg/png> <header oven png, transparent>
# Writes public/icon-{180,192,512}.png (opaque RGB, Pillow-optimized) and public/oven-{96,312}.png (header 30pt, gate 104pt, @3x).
set -e
[ $# -eq 2 ] || { echo "usage: $0 app-icon.jpg oven.png" >&2; exit 1; }
cd "$(dirname "$0")/../public"
uv run -q --with pillow python3 - "$1" "$2" <<'PY'
import sys
from PIL import Image
app = Image.open(sys.argv[1]).convert("RGB")
# Shrink the artwork to 86% on its own background so the oven keeps clear of iOS's rounded corners.
# Background: bilinear blend of the four corner colors, artwork pasted with feathered edges, so no seam shows.
W = app.width; k = 0.86; inner = round(W * k); off = (W - inner) // 2
c = [app.getpixel(p) for p in ((4, 4), (W - 5, 4), (4, W - 5), (W - 5, W - 5))]
bg = Image.new("RGB", (W, W))
bg.putdata([tuple(round((c[0][i] * (1 - x / W) + c[1][i] * x / W) * (1 - y / W) + (c[2][i] * (1 - x / W) + c[3][i] * x / W) * y / W) for i in range(3))
            for y in range(W) for x in range(W)])
f = 40; mask = Image.new("L", (inner, inner), 0)
mask.putdata([min(255, round(255 * min(x, y, inner - 1 - x, inner - 1 - y) / f)) for y in range(inner) for x in range(inner)])
bg.paste(app.resize((inner, inner), Image.LANCZOS), (off, off), mask); app = bg
for n in (180, 192, 512):
    app.resize((n, n), Image.LANCZOS).save(f"icon-{n}.png", optimize=True)
src = Image.open(sys.argv[2]).convert("RGBA")
src.putalpha(src.split()[3].point(lambda v: 0 if v <= 8 else v))  # generator leaves faint alpha noise at the edges
x0, y0, x1, y1 = src.split()[3].point(lambda v: 255 if v > 24 else 0).getbbox()  # trim to the oven
s = max(x1 - x0, y1 - y0); cx, cy = (x0 + x1) // 2, (y0 + y1) // 2
sq = Image.new("RGBA", (s, s)); sq.paste(src.crop((cx - s // 2, cy - s // 2, cx - s // 2 + s, cy - s // 2 + s)))
for n in (96, 312):
    sq.resize((n, n), Image.LANCZOS).save(f"oven-{n}.png", optimize=True)
PY
echo "icons ok"
