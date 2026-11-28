#!/usr/bin/env python3
"""Renders the Nook icon (same geometry as assets/icon.svg) to public/icons/icon-{16,32,48,128}.png.

Pure Python (zlib only), so no image library is needed. Each pixel is supersampled for smooth edges.
Shapes are listed back to front: (rect x, y, w, h, radius, rotation deg, centre, paint).
"""
import math
import pathlib
import struct
import zlib

def hex_rgb(h):
    return tuple(int(h[i:i + 2], 16) / 255 for i in (1, 3, 5))

BACK = (hex_rgb('#c3a2ff'), hex_rgb('#7b55e0'))
MID = (hex_rgb('#8cc2ff'), hex_rgb('#3a6be6'))
FRONT = (hex_rgb('#ffc18f'), hex_rgb('#ff5c8a'))
WHITE = (1.0, 1.0, 1.0)
STROKE = 2.0  # half of the SVG stroke-width 4 (stroke is centred on the edge)

def card(x, y, w, h, r, deg, cx, cy, grad, stroke):
    shapes = []
    if stroke:
        shapes.append(((x - STROKE, y - STROKE, w + 2 * STROKE, h + 2 * STROKE, r + STROKE), deg, (cx, cy), ('solid', WHITE, 1.0)))
        shapes.append(((x + STROKE, y + STROKE, w - 2 * STROKE, h - 2 * STROKE, r - STROKE), deg, (cx, cy), ('grad', grad, (x, y, w, h))))
    else:
        shapes.append(((x, y, w, h, r), deg, (cx, cy), ('grad', grad, (x, y, w, h))))
    return shapes

SHAPES = (
    card(44, 12, 62, 82, 15, 16, 75, 53, BACK, False)
    + card(33, 21, 62, 82, 15, 5, 64, 62, MID, True)
    + card(21, 32, 62, 82, 15, -7, 52, 73, FRONT, True)
    + [((31, 44, 30, 7, 3.5), -7, (52, 73), ('solid', WHITE, 0.92)),
       ((31, 57, 20, 7, 3.5), -7, (52, 73), ('solid', WHITE, 0.92 * 0.7))]
)
# Precompute rotation for each shape (SVG rotate(deg cx cy); map canvas → local with the inverse).
PREPARED = [(rect, math.cos(math.radians(-deg)), math.sin(math.radians(-deg)), c, paint) for rect, deg, c, paint in SHAPES]

def inside(px, py, rect):
    x, y, w, h, r = rect
    dx = max(x + r - px, 0.0, px - (x + w - r))
    dy = max(y + r - py, 0.0, py - (y + h - r))
    return dx * dx + dy * dy <= r * r

def sample(px, py):
    """Composites all shapes at one point (128-unit coordinates); returns premultiplied RGBA."""
    r = g = b = a = 0.0
    for rect, cos, sin, (cx, cy), paint in PREPARED:
        lx = cx + (px - cx) * cos - (py - cy) * sin
        ly = cy + (px - cx) * sin + (py - cy) * cos
        if not inside(lx, ly, rect):
            continue
        if paint[0] == 'solid':
            colour, alpha = paint[1], paint[2]
        else:
            (c0, c1), (x, y, w, h) = paint[1], paint[2]
            t = min(1.0, max(0.0, ((lx - x) / w + (ly - y) / h) / 2))
            colour, alpha = tuple(c0[i] + (c1[i] - c0[i]) * t for i in range(3)), 1.0
        r = colour[0] * alpha + r * (1 - alpha)
        g = colour[1] * alpha + g * (1 - alpha)
        b = colour[2] * alpha + b * (1 - alpha)
        a = alpha + a * (1 - alpha)
    return r, g, b, a

def render(size, ss):
    scale = 128 / size
    rows = []
    for y in range(size):
        row = bytearray([0])  # PNG filter type: none
        for x in range(size):
            acc = [0.0, 0.0, 0.0, 0.0]
            for sy in range(ss):
                for sx in range(ss):
                    s = sample((x + (sx + 0.5) / ss) * scale, (y + (sy + 0.5) / ss) * scale)
                    for i in range(4):
                        acc[i] += s[i]
            n = ss * ss
            a = acc[3] / n
            rgb = [0, 0, 0] if a == 0 else [round(min(1.0, acc[i] / n / a) * 255) for i in range(3)]
            row += bytes(rgb + [round(a * 255)])
        rows.append(bytes(row))
    return b''.join(rows)

def png(size, raw):
    def chunk(kind, data):
        return struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data) & 0xffffffff)
    header = struct.pack('>IIBBBBB', size, size, 8, 6, 0, 0, 0)  # 8-bit RGBA
    return b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', header) + chunk(b'IDAT', zlib.compress(raw, 9)) + chunk(b'IEND', b'')

if __name__ == '__main__':
    out = pathlib.Path(__file__).resolve().parent.parent / 'public' / 'icons'
    out.mkdir(parents=True, exist_ok=True)
    for size in (16, 32, 48, 128):
        (out / f'icon-{size}.png').write_bytes(png(size, render(size, 8 if size < 64 else 4)))
    print('public/icons/icon-{16,32,48,128}.png を更新しました')
