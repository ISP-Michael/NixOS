#!/usr/bin/env python3
"""Regenerate Plymouth theme assets (watermark, entry, bullet, lock, throbber).

Run from this directory: python3 gen-assets.py
Requires Pillow. Renders at 4x and downsamples with Lanczos, so the PNGs stay
1:1 with the 1920x1080 splash instead of being resampled by Plymouth.
"""
import math
import subprocess

from PIL import Image, ImageDraw, ImageFilter, ImageFont

S = 4
COLOR_TEXT = (216, 225, 242, 255)
COLOR_DOT = (169, 193, 240, 255)
COLOR_TRACK = (42, 49, 64, 255)
COLOR_ACCENT = (173, 198, 255, 255)
COLOR_ENTRY_BG = (10, 14, 21, 255)
COLOR_ENTRY_BORDER = (44, 53, 71, 255)
COLOR_LOCK = (151, 166, 196, 255)


def font_path(pattern):
    return subprocess.check_output(
        ["fc-match", "-f", "%{file}", pattern], text=True
    ).strip()


def downscale(img, size):
    return img.resize(size, Image.LANCZOS)


def text_width(font, text, tracking):
    width = 0
    for ch in text:
        width += font.getlength(ch) + tracking
    return width - tracking


def watermark():
    font_file = font_path("DejaVu Sans:bold")
    size = 40 * S
    tracking = 1 * S
    font = ImageFont.truetype(font_file, size)
    width = int(math.ceil(text_width(font, "NixOS", tracking)))
    bbox = font.getbbox("NixOS")
    height = bbox[3] - bbox[1]
    pad = 8 * S
    img = Image.new("RGBA", (width + pad * 2, height + pad * 2), (0, 0, 0, 0))

    shadow = Image.new("RGBA", img.size, (0, 0, 0, 0))
    draw = ImageDraw.Draw(shadow)
    x = pad
    for ch in "NixOS":
        draw.text((x, pad - bbox[1] + 2 * S), ch, font=font, fill=(0, 0, 0, 110))
        x += font.getlength(ch) + tracking
    shadow = shadow.filter(ImageFilter.GaussianBlur(3 * S))
    img.alpha_composite(shadow)

    draw = ImageDraw.Draw(img)
    x = pad
    for ch in "NixOS":
        draw.text((x, pad - bbox[1]), ch, font=font, fill=COLOR_TEXT)
        x += font.getlength(ch) + tracking

    return downscale(img, (img.width // S, img.height // S))


def entry():
    size = (420 * S, 56 * S)
    img = Image.new("RGBA", size, (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    draw.rounded_rectangle(
        (S, S, size[0] - S, size[1] - S),
        radius=12 * S,
        fill=COLOR_ENTRY_BG,
        outline=COLOR_ENTRY_BORDER,
        width=2 * S,
    )
    return downscale(img, (420, 56))


def bullet():
    size = (26 * S, 18 * S)
    img = Image.new("RGBA", size, (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    cx, cy = size[0] // 2, size[1] // 2
    r = 4 * S
    draw.ellipse((cx - r, cy - r, cx + r, cy + r), fill=COLOR_DOT)
    return downscale(img, (26, 18))


def lock():
    size = (48 * S, 48 * S)
    img = Image.new("RGBA", size, (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    w = 4 * S
    draw.rounded_rectangle(
        (10 * S, 21 * S, 38 * S, 43 * S),
        radius=4 * S,
        outline=COLOR_LOCK,
        width=w,
    )
    draw.arc(
        (15 * S, 8 * S, 33 * S, 32 * S),
        start=180,
        end=360,
        fill=COLOR_LOCK,
        width=w,
    )
    draw.line((15 * S, 20 * S, 15 * S, 23 * S), fill=COLOR_LOCK, width=w)
    draw.line((33 * S, 20 * S, 33 * S, 23 * S), fill=COLOR_LOCK, width=w)
    return downscale(img, (48, 48))


def throbber(frame, total=36):
    size = 144 * S
    cx = cy = size // 2
    radius = 54 * S
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    draw.arc(
        (cx - radius, cy - radius, cx + radius, cy + radius),
        start=0,
        end=360,
        fill=COLOR_TRACK,
        width=3 * S,
    )

    glow = Image.new("RGBA", img.size, (0, 0, 0, 0))
    gdraw = ImageDraw.Draw(glow)
    start = frame * (360 / total) - 90
    end = start + 100
    bbox = (cx - radius, cy - radius, cx + radius, cy + radius)
    gdraw.arc(bbox, start=start, end=end, fill=COLOR_ACCENT, width=5 * S)
    for angle in (start, end):
        x = cx + radius * math.cos(math.radians(angle))
        y = cy + radius * math.sin(math.radians(angle))
        gdraw.ellipse(
            (x - 2.5 * S, y - 2.5 * S, x + 2.5 * S, y + 2.5 * S),
            fill=COLOR_ACCENT,
        )
    glow = glow.filter(ImageFilter.GaussianBlur(2 * S))
    img.alpha_composite(glow)
    img.alpha_composite(glow)

    draw = ImageDraw.Draw(img)
    draw.arc(bbox, start=start, end=end, fill=COLOR_ACCENT, width=5 * S)
    for angle in (start, end):
        x = cx + radius * math.cos(math.radians(angle))
        y = cy + radius * math.sin(math.radians(angle))
        draw.ellipse(
            (x - 2.5 * S, y - 2.5 * S, x + 2.5 * S, y + 2.5 * S),
            fill=COLOR_ACCENT,
        )
    return downscale(img, (144, 144))


def main():
    watermark().save("watermark.png")
    entry().save("entry.png")
    bullet().save("bullet.png")
    lock().save("lock.png")
    for i in range(1, 37):
        throbber(i - 1).save(f"throbber-{i:04d}.png")
    print("plymouth assets regenerated")


if __name__ == "__main__":
    main()
