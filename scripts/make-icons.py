#!/usr/bin/env python3
"""Generates the app icon: a plain yellow rounded square with a dark geometric "D".

Original artwork drawn from simple shapes (not the Dogecoin logo, no font). Writes SVG and PNG
sizes into assets/icons/. Run: python3 scripts/make-icons.py
To replace the icon with your own artwork: python3 /path/to/dogejs --app wallet SOURCE.png
(file list in /path/to/dogejs), then node build.mjs.
"""
import math
import os
from PIL import Image, ImageDraw

YELLOW = (0xFD, 0xC6, 0x06, 255)
INK = (0x2F, 0x22, 0x0C, 255)
OUT = os.path.join(os.path.dirname(__file__), '..', 'assets', 'icons')

# Geometry on a 512 grid. Outer D: bar from x=150, top y=116, bottom y=396, bowl centered (230,256) r=140.
# Inner counter: from x=206, bowl r=84 (stroke width 56).
def d_polygon(left, cx, cy, r, steps=96):
    pts = [(left, cy - r), (cx, cy - r)]
    for i in range(steps + 1):
        a = -math.pi / 2 + math.pi * i / steps
        pts.append((cx + r * math.cos(a), cy + r * math.sin(a)))
    pts.append((left, cy + r))
    return pts

def render(size, maskable=False):
    s = 8  # supersample
    W = 512 * s
    img = Image.new('RGBA', (W, W), (0, 0, 0, 0))
    dr = ImageDraw.Draw(img)
    if maskable:
        dr.rectangle([0, 0, W, W], fill=YELLOW)
        scale, off = 0.8, 512 * 0.1  # keep the D inside the 80% safe zone
    else:
        dr.rounded_rectangle([0, 0, W - 1, W - 1], radius=112 * s, fill=YELLOW)
        scale, off = 1.0, 0.0
    tr = lambda pts: [((x * scale + off) * s, (y * scale + off) * s) for x, y in pts]
    dr.polygon(tr(d_polygon(150, 230, 256, 140)), fill=INK)
    dr.polygon(tr(d_polygon(206, 230, 256, 84)), fill=YELLOW)
    return img.resize((size, size), Image.LANCZOS)

SVG = '''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
  <rect width="512" height="512" rx="112" fill="#FDC606"/>
  <path fill="#2F220C" fill-rule="evenodd" d="M150 116H230A140 140 0 0 1 230 396H150Z M206 172H230A84 84 0 0 1 230 340H206Z"/>
</svg>
'''

def main():
    os.makedirs(OUT, exist_ok=True)
    for n in (32, 192, 512):
        render(n).save(os.path.join(OUT, f'icon-{n}.png'), optimize=True)
    # 0.11.0: the Apple touch icon is full bleed and opaque (iOS rounds the corners itself and shows
    # transparent corners as black). For a custom icon use /path/to/dogejs --app wallet.
    sq = Image.new('RGBA', (180, 180), YELLOW)
    sq.alpha_composite(render(180))
    sq.convert('RGB').save(os.path.join(OUT, 'icon-180.png'), optimize=True)
    render(512, maskable=True).save(os.path.join(OUT, 'icon-maskable-512.png'), optimize=True)
    with open(os.path.join(OUT, 'icon.svg'), 'w') as f:
        f.write(SVG)
    print('icons written to', os.path.abspath(OUT))

if __name__ == '__main__':
    main()
