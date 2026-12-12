"""Draw the extension icons (icons/16..128.png). Run: python scripts/icons.py"""
from pathlib import Path
from PIL import Image, ImageDraw

OUT = Path(__file__).resolve().parent.parent / "icons"
OUT.mkdir(exist_ok=True)
S = 512  # draw big, scale down

img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
d = ImageDraw.Draw(img)
d.rounded_rectangle((16, 16, S - 16, S - 16), radius=110, fill=(18, 22, 27, 255))
d.rounded_rectangle((16, 16, S - 16, S - 16), radius=110, outline=(47, 208, 143, 255), width=28)
# play triangle
d.polygon([(190, 140), (190, 372), (380, 256)], fill=(47, 208, 143, 255))

for size in (16, 32, 48, 128):
    img.resize((size, size), Image.LANCZOS).save(OUT / f"{size}.png")
print("icons written to", OUT)
