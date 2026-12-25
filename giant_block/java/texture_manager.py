# -*- coding: utf-8 -*-
"""Texture loading and management.

Supports animated (mcmeta) textures: extracts only the first frame.
"""

from __future__ import annotations

import json
from pathlib import Path

from PIL import Image


def texture_to_png(texture: str, texture_dir: Path) -> Path:
    """Convert a texture reference string to a PNG file path."""
    if ":" in texture:
        _, texture = texture.split(":", 1)
    return texture_dir / (texture + ".png")


def _get_mcmeta_path(png_path: Path) -> Path:
    """Get the .mcmeta file path for a PNG texture."""
    return png_path.with_suffix(".png.mcmeta")


class TextureManager:
    """Loads and caches textures for the voxelizer.

    For animated textures (.png.mcmeta with 'animation' field),
    extracts only the first frame and caches it.
    """

    def __init__(self, texture_dir: Path) -> None:
        self._texture_dir = texture_dir
        self._cache: dict[Path, Image.Image] = {}

    def get(self, texture: str) -> Image.Image:
        """Load a texture by its reference name, return RGBA Image.

        If the corresponding .png.mcmeta file exists and contains
        an 'animation' field, the image is cropped to the first frame.
        """
        png = texture_to_png(texture, self._texture_dir)
        if png not in self._cache:
            img = Image.open(png).convert("RGBA")
            img = self._maybe_extract_first_frame(img, png)
            self._cache[png] = img
        return self._cache[png]

    @staticmethod
    def _maybe_extract_first_frame(img: Image.Image, png_path: Path) -> Image.Image:
        """Check for .mcmeta animation and crop to first frame if needed."""
        mcmeta_path = _get_mcmeta_path(png_path)
        if not mcmeta_path.exists():
            return img

        try:
            mcmeta = json.loads(mcmeta_path.read_text(encoding="utf8"))
        except (json.JSONDecodeError, OSError):
            return img

        anim = mcmeta.get("animation")
        if anim is None:
            return img

        w, h = img.size

        # Determine frame size from mcmeta spec
        frame_w = anim.get("width", -1)
        frame_h = anim.get("height", -1)

        if frame_w <= 0 and frame_h <= 0:
            # Neither specified: square, side = min(w, h)
            frame_size = min(w, h)
            frame_w = frame_size
            frame_h = frame_size
        elif frame_w <= 0:
            # Only height specified: frame width = full texture width
            frame_w = w
        elif frame_h <= 0:
            # Only width specified: frame height = full texture height
            frame_h = h

        # First frame is at top-left (0, 0)
        return img.crop((0, 0, frame_w, frame_h))