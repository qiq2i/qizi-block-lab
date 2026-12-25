# -*- coding: utf-8 -*-
"""Generate a 16x16 orientation test texture and export.
Also verifies voxel orientation by face.

TOP area (y=0~5):   RED    (255,0,0)
LEFT strip (x=0~4): GREEN  (0,255,0)  
RIGHT strip (x=11~15): YELLOW (255,255,0)
BOTTOM area (y=11~15): BLUE (0,0,255)
"""

import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from giant_block.paths import JAVA_RESOURCE_PACK
from PIL import Image

def make_test_texture() -> Image.Image:
    img = Image.new("RGB", (16, 16), (200, 200, 200))  # gray center
    pixels = img.load()
    for x in range(16):
        for y in range(16):
            # TOP: y=0..4  -> RED
            if y < 5:
                pixels[x, y] = (255, 0, 0)
            # BOTTOM: y=11..15 -> BLUE
            elif y >= 11:
                pixels[x, y] = (0, 0, 255)
            # LEFT edge: x=0..3 -> GREEN
            elif x < 4:
                pixels[x, y] = (0, 255, 0)
            # RIGHT edge: x=12..15 -> YELLOW
            elif x >= 12:
                pixels[x, y] = (255, 255, 0)
            else:
                pixels[x, y] = (200, 200, 200)
    return img

if __name__ == "__main__":
    output_dir = Path(__file__).resolve().parent / "test_textures"
    output_dir.mkdir(exist_ok=True)
    img = make_test_texture()
    img.save(output_dir / "orientation_test.png")
    print(f"Test texture saved to {output_dir / 'orientation_test.png'}")

    # Also check existing TNT textures
    tnt_side = JAVA_RESOURCE_PACK / "assets/minecraft/textures/block/tnt_side.png"
    tnt_top = JAVA_RESOURCE_PACK / "assets/minecraft/textures/block/tnt_top.png"
    tnt_bottom = JAVA_RESOURCE_PACK / "assets/minecraft/textures/block/tnt_bottom.png"
    for p in [tnt_side, tnt_top, tnt_bottom]:
        if p.exists():
            img2 = Image.open(p)
            print(f"{p.name}: {img2.size} mode={img2.mode}")
            # Check first/last pixel colors to determine orientation
            print(f"  pixel(0,0)= {img2.getpixel((0,0))}  pixel(0,15)= {img2.getpixel((0,15))}")