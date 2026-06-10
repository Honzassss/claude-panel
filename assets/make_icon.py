#!/usr/bin/env python3
"""Generate assets/icon.icns — a warm-gradient squircle with a sparkle,
matching the in-app brand mark. No external deps beyond Pillow."""
import os, math, subprocess
from PIL import Image, ImageDraw

HERE = os.path.dirname(os.path.abspath(__file__))
S = 1024

def lerp(a, b, t): return tuple(round(a[i] + (b[i] - a[i]) * t) for i in range(3))

# diagonal gradient #ff9f0a -> #ff375f, rendered small then upscaled for smoothness
C0, C1 = (255, 159, 10), (255, 55, 95)
g = Image.new("RGB", (64, 64))
for y in range(64):
    for x in range(64):
        g.putpixel((x, y), lerp(C0, C1, (x + y) / 126))
grad = g.resize((S, S), Image.BICUBIC)

# rounded-square mask (squircle-ish), ~10% padding like modern macOS icons
mask = Image.new("L", (S, S), 0)
md = ImageDraw.Draw(mask)
pad, rad = 96, 230
md.rounded_rectangle([pad, pad, S - pad, S - pad], radius=rad, fill=255)

icon = Image.new("RGBA", (S, S), (0, 0, 0, 0))
icon.paste(grad, (0, 0), mask)

# subtle top highlight for depth
hi = Image.new("RGBA", (S, S), (0, 0, 0, 0))
hd = ImageDraw.Draw(hi)
hd.rounded_rectangle([pad, pad, S - pad, S - pad], radius=rad, fill=(255, 255, 255, 26))
hd.rounded_rectangle([pad, pad + 150, S - pad, S - pad], radius=rad, fill=(0, 0, 0, 0))
icon = Image.alpha_composite(icon, Image.composite(hi, Image.new("RGBA", (S, S), (0,0,0,0)), mask))

# 4-point sparkle in the center (8-vertex concave star)
cx = cy = S / 2
R, r = 250, 70
pts = []
for k in range(8):
    ang = math.pi / 2 + k * math.pi / 4  # start pointing up
    rad_k = R if k % 2 == 0 else r
    pts.append((cx + rad_k * math.cos(ang), cy - rad_k * math.sin(ang)))
d = ImageDraw.Draw(icon)
d.polygon(pts, fill=(255, 255, 255, 235))
# small accent sparkle, upper-right
def spark(scale, ox, oy, alpha):
    p = []
    for k in range(8):
        ang = math.pi / 2 + k * math.pi / 4
        rk = (R if k % 2 == 0 else r) * scale
        p.append((cx + ox + rk * math.cos(ang), cy + oy - rk * math.sin(ang)))
    d.polygon(p, fill=(255, 255, 255, alpha))
spark(0.34, 235, -235, 200)

# build .iconset and convert
iset = os.path.join(HERE, "icon.iconset")
os.makedirs(iset, exist_ok=True)
for sz in (16, 32, 64, 128, 256, 512, 1024):
    icon.resize((sz, sz), Image.LANCZOS).save(os.path.join(iset, f"icon_{sz}x{sz}.png"))
# @2x aliases the iconset spec expects
pairs = [(16,32),(32,64),(128,256),(256,512),(512,1024)]
for base, dbl in pairs:
    icon.resize((dbl, dbl), Image.LANCZOS).save(os.path.join(iset, f"icon_{base}x{base}@2x.png"))
icon.resize((512, 512), Image.LANCZOS).save(os.path.join(iset, "icon_512x512.png"))

subprocess.run(["iconutil", "-c", "icns", iset, "-o", os.path.join(HERE, "icon.icns")], check=True)
print("wrote", os.path.join(HERE, "icon.icns"))
