# Re-encode an 8-bit RGBA PNG as opaque RGB: drops alpha and metadata chunks, best filter per row, zlib 9.
import struct, sys, zlib
def chunk(t, d): return struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d))
def paeth(a, b, c):
    p = a + b - c; pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
    return a if pa <= pb and pa <= pc else b if pb <= pc else c
for path in sys.argv[1:]:
    d = open(path, 'rb').read(); i = 8; idat = b''
    while i < len(d):
        n, t = struct.unpack('>I4s', d[i:i + 8]); body = d[i + 8:i + 8 + n]; i += 12 + n
        if t == b'IHDR': w, h, depth, ctype, _, _, lace = struct.unpack('>IIBBBBB', body)
        if t == b'IDAT': idat += body
    assert (depth, ctype, lace) == (8, 6, 0), 'expects 8-bit RGBA, not interlaced'
    raw = zlib.decompress(idat); bpp, row = 4, w * 4; prev = bytearray(row); rows = []
    for y in range(h):
        f = raw[y * (row + 1)]; cur = bytearray(raw[y * (row + 1) + 1:(y + 1) * (row + 1)])
        for x in range(row):
            a = cur[x - bpp] if x >= bpp else 0; b = prev[x]; c = prev[x - bpp] if x >= bpp else 0
            cur[x] = (cur[x] + (0, a, b, (a + b) >> 1, paeth(a, b, c))[f]) & 255
        rows.append(cur); prev = cur
    assert all(r[3::4] == b'\xff' * w for r in rows), 'icon must be fully opaque'
    out = bytearray(); prev = bytes(w * 3)
    for r in rows:
        cur = bytes(v for k, v in enumerate(r) if k % 4 != 3); best = None
        for f in range(5):
            line = bytes((cur[x] - (0, cur[x - 3] if x >= 3 else 0, prev[x], ((cur[x - 3] if x >= 3 else 0) + prev[x]) >> 1,
                         paeth(cur[x - 3] if x >= 3 else 0, prev[x], prev[x - 3] if x >= 3 else 0))[f]) & 255 for x in range(w * 3))
            score = sum(min(v, 256 - v) for v in line)
            if best is None or score < best[0]: best = (score, bytes([f]) + line)
        out += best[1]; prev = cur
    png = b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 2, 0, 0, 0)) + chunk(b'sRGB', b'\0') + chunk(b'IDAT', zlib.compress(bytes(out), 9)) + chunk(b'IEND', b'')
    print(path, len(d), '->', len(png))
    if len(png) < len(d): open(path, 'wb').write(png)
