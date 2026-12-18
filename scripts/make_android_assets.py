"""Generate the Android TV banner and adaptive icon foreground as PNGs."""
from PIL import Image, ImageDraw, ImageFont
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1] / "android" / "app" / "src" / "main" / "res"
(ROOT / "drawable-xhdpi").mkdir(parents=True, exist_ok=True)
(ROOT / "drawable").mkdir(parents=True, exist_ok=True)

INK = (22, 26, 31, 255)
PAPER = (246, 242, 233, 255)
EMBER = (224, 98, 44, 255)
MUTED = (169, 163, 152, 255)

def font(size, bold=True):
    for name in (["segoeuib.ttf", "arialbd.ttf"] if bold else ["segoeui.ttf", "arial.ttf"]):
        p = Path("C:/Windows/Fonts") / name
        if p.exists():
            return ImageFont.truetype(str(p), size)
    return ImageFont.load_default()

def rounded(draw, box, radius, fill=None, outline=None, width=1):
    draw.rounded_rectangle(box, radius=radius, fill=fill, outline=outline, width=width)

def tv_geometry(draw, cx, cy, scale, paper, ember, ink):
    w, h = 38 * scale, 25 * scale
    x0, y0 = cx - w / 2, cy - h / 2
    rounded(draw, (x0, y0, x0 + w, y0 + h), 6 * scale, fill=paper)
    # pulse line inside the screen
    pts = [(x0 + 8 * scale, y0 + h * 0.55), (x0 + 14 * scale, y0 + h * 0.55),
           (x0 + 17 * scale, y0 + h * 0.28), (x0 + 21.5 * scale, y0 + h * 0.74),
           (x0 + 24.5 * scale, y0 + h * 0.55), (x0 + 30 * scale, y0 + h * 0.55)]
    draw.line(pts, fill=ember, width=max(2, int(2.6 * scale)), joint="curve")
    # feet
    lw = max(2, int(2.5 * scale))
    draw.line([(cx - 7 * scale, y0 + h + 1 * scale), (cx - 7 * scale, y0 + h + 5 * scale)], fill=paper, width=lw)
    draw.line([(cx + 7 * scale, y0 + h + 1 * scale), (cx + 7 * scale, y0 + h + 5 * scale)], fill=paper, width=lw)
    draw.line([(cx - 11 * scale, y0 + h + 5 * scale), (cx + 11 * scale, y0 + h + 5 * scale)], fill=paper, width=lw)

# --- TV banner: 320x180 dp at xhdpi => 640x360 px -------------------------
W, H = 640, 360
banner = Image.new("RGBA", (W, H), INK)
d = ImageDraw.Draw(banner)
# ember corner wedge / bar for recognition from the launcher
d.rectangle((0, 0, 14, H), fill=EMBER)
tv_geometry(d, 132, 158, 2.25, PAPER, EMBER, INK)
d.text((252, 118), "LOUNGE TV", font=font(56), fill=PAPER)
d.text((256, 190), "Live TV · Movies · Series", font=font(23, bold=False), fill=MUTED)
banner.convert("RGB").save(ROOT / "drawable-xhdpi" / "tv_banner.png")

# --- Adaptive icon foreground: 432x432, keep the mark in the safe zone -----
FG = 432
fg = Image.new("RGBA", (FG, FG), (0, 0, 0, 0))
d = ImageDraw.Draw(fg)
tv_geometry(d, FG / 2, 216, 4.35, PAPER, EMBER, INK)
fg.save(ROOT / "drawable" / "ic_launcher_foreground.png")

# Legacy fallback icon (square with rounded corners) used if an older launcher ignores adaptive icons.
legacy = Image.new("RGBA", (192, 192), (0, 0, 0, 0))
d = ImageDraw.Draw(legacy)
rounded(d, (0, 0, 191, 191), 40, fill=INK)
tv_geometry(d, 96, 96, 2.05, PAPER, EMBER, INK)
legacy.save(ROOT / "drawable" / "ic_launcher_legacy.png")
print("assets written")
