"""Frame raw simulator captures with a headline, as App Store PNGs at exact sizes.

usage: python3 -I compose.py <raw_dir> <out_dir> <fonts_dir> <work_dir> [slug ...]
raw_dir holds iphone-01-library.png ... ipad-06-discover.png (native simulator captures).
"""

import os
import pathlib
import subprocess
import sys
import tempfile

raw_dir, out_dir, fonts_dir, work_dir = sys.argv[1:5]
only = set(sys.argv[5:])

CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"

SHOTS = [
    ("01-library", "Every saved recipe<br>in one place", "dark"),
    ("02-share", "Share a cooking link.<br>Get a recipe.", "cream"),
    ("03-recipe", "Ingredients and servings,<br>ready to cook", "cream"),
    ("04-plan", "Plan your week.<br>Shop from your plan.", "latte"),
    ("05-grocery", "One grocery list for<br>the whole household", "cream"),
    ("06-discover", "Find your next<br>favorite recipe", "dark"),
]

THEMES = {
    # Coffee & Cinnamon tokens from mobile/constants/Colors.ts
    "dark": dict(bg="linear-gradient(180deg, #5B3827 0%, #4A2C1F 100%)", ink="#FFFBF7"),
    "cream": dict(bg="linear-gradient(180deg, #F6F0EA 0%, #EFE4DA 100%)", ink="#281D18"),
    "latte": dict(bg="linear-gradient(180deg, #F5E2D2 0%, #EBE0D5 100%)", ink="#8E3F18"),
}

DEVICES = {
    # canvas, headline font px, headline top, device top, bottom margin, bezel, screen radius, raw aspect
    "iphone": dict(w=1320, h=2868, font=104, top=150, dev_top=470, bottom=90, bezel=22, radius=140),
    "ipad": dict(w=2048, h=2732, font=112, top=120, dev_top=470, bottom=110, bezel=30, radius=44),
}

TEMPLATE = """<!doctype html><html><head><meta charset="utf-8"><style>
@font-face {{ font-family: Fraunces; font-weight: 600; src: url('{fonts}/Fraunces_600SemiBold.ttf'); }}
html, body {{ margin: 0; padding: 0; }}
body {{ width: {w}px; height: {h}px; overflow: hidden; background: {bg}; position: relative; }}
h1 {{ position: absolute; left: 0; right: 0; top: {top}px; margin: 0; text-align: center;
  font-family: Fraunces; font-weight: 600; font-size: {font}px; line-height: 1.08; letter-spacing: -0.015em;
  color: {ink}; font-variation-settings: 'SOFT' 50, 'WONK' 0; }}
.device {{ position: absolute; left: {dev_left}px; top: {dev_top}px; width: {dev_w}px; height: {dev_h}px;
  box-sizing: border-box; padding: {bezel}px; border-radius: {outer_r}px; background: #1E1714;
  box-shadow: 0 0 0 3px #3A2E28 inset, 0 40px 90px rgba(40,29,24,0.28), 0 10px 24px rgba(40,29,24,0.18); }}
.device img {{ display: block; width: {scr_w}px; height: {scr_h}px; border-radius: {radius}px; }}
</style></head><body><h1>{headline}</h1><div class="device"><img src="{raw}"></div></body></html>"""


def raw_size(path):
    out = subprocess.check_output(["magick", "identify", "-format", "%w %h", path], text=True)
    w, h = out.split()
    return int(w), int(h)


# Every requested capture must exist before anything renders, so a missing one can't leave a stale image in its slot.
wanted = [os.path.join(raw_dir, f"{device}-{slug}.png") for device in DEVICES for slug, _, _ in SHOTS if not only or slug in only]
missing = [raw for raw in wanted if not os.path.exists(raw)]
if missing:
    sys.exit("missing captures:\n" + "\n".join(missing))
os.makedirs(out_dir, exist_ok=True)
os.makedirs(work_dir, exist_ok=True)
for device, d in DEVICES.items():
    for slug, headline, theme in SHOTS:
        if only and slug not in only:
            continue
        raw = os.path.join(raw_dir, f"{device}-{slug}.png")
        rw, rh = raw_size(raw)
        dev_h = d["h"] - d["dev_top"] - d["bottom"]
        scr_h = dev_h - 2 * d["bezel"]
        scr_w = round(scr_h * rw / rh)
        dev_w = scr_w + 2 * d["bezel"]
        html = TEMPLATE.format(
            fonts=pathlib.Path(fonts_dir).resolve().as_uri(), w=d["w"], h=d["h"], bg=THEMES[theme]["bg"], ink=THEMES[theme]["ink"],
            top=d["top"], font=d["font"], dev_left=(d["w"] - dev_w) // 2, dev_top=d["dev_top"],
            dev_w=dev_w, dev_h=dev_h, bezel=d["bezel"], outer_r=d["radius"] + d["bezel"],
            scr_w=scr_w, scr_h=scr_h, radius=d["radius"], headline=headline, raw=pathlib.Path(raw).resolve().as_uri(),
        )
        page = os.path.join(work_dir, f"{device}-{slug}.html")
        open(page, "w").write(html)
        shot = os.path.join(work_dir, f"{device}-{slug}.chrome.png")
        profile = tempfile.mkdtemp(dir=work_dir)
        subprocess.run([CHROME, "--headless=new", "--disable-gpu", f"--user-data-dir={profile}", "--no-first-run", "--hide-scrollbars", "--allow-file-access-from-files",
                        f"--window-size={d['w']},{d['h']}", "--force-device-scale-factor=1",
                        f"--screenshot={shot}", pathlib.Path(page).resolve().as_uri()], check=True, capture_output=True, timeout=120)
        sub = "iphone-6.9" if device == "iphone" else "ipad-13"
        final = os.path.join(out_dir, sub, f"{slug}.png")
        os.makedirs(os.path.dirname(final), exist_ok=True)
        # App Store: RGB, no alpha, sRGB.
        subprocess.run(["magick", shot, "-background", "white", "-alpha", "remove", "-alpha", "off",
                        "-colorspace", "sRGB", "-type", "TrueColor", "-strip", f"PNG24:{final}"], check=True)
        print(final, raw_size(final))
