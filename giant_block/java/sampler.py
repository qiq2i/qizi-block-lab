# -*- coding: utf-8 -*-
"""Texture sampling from UV coordinates."""

from __future__ import annotations

from PIL import Image

# Debug flag: set to True to enable UV→pixel mapping debug output
# in rasterizer.py. Use set_uv_debug() to toggle at runtime.
DEBUG_UV = False


def set_uv_debug(enabled: bool) -> None:
    """Enable or disable UV debug output."""
    global DEBUG_UV
    DEBUG_UV = enabled


def sample_nearest(image: Image.Image, u: float, v: float) -> tuple[float, float, float, float]:
    """Sample a texture at UV coordinates using nearest-neighbor.

    Maps UV [0, 16) to pixel coordinates [0, width-1] using floor-based
    truncation. For a 16x16 texture at UV=0.5 → px=0, at UV=15.5 → px=15.

    Args:
        image: RGBA PIL Image.
        u, v: Texture coordinates in model space [0, 16).

    Returns:
        (R, G, B, A) tuple with values in [0, 255].
    """
    width, height = image.size

    # Map UV from model space [0, 16) to pixel index space [0, width)
    # Voxel center at (i+0.5) → u ranges from 0.5 to 15.5 across the face.
    # For a 16-wide texture, UV=0.5 maps to pixel 0, UV=15.5 maps to pixel 15.
    px = u / 16.0 * width
    py = v / 16.0 * height

    # Floor-based truncation: UV=0.5→px=0.5, int(0.5)=0. UV=15.5→px=15.5, int(15.5)=15.
    # This prevents Banker's Rounding from causing paired pixels.
    ix = int(px)
    iy = int(py)

    # Clamp to valid range (safety for floating point near 16.0)
    ix = max(0, min(ix, width - 1))
    iy = max(0, min(iy, height - 1))

    pixel = image.getpixel((ix, iy))
    return (float(pixel[0]), float(pixel[1]), float(pixel[2]), float(pixel[3]))


def sample_bilinear(image: Image.Image, u: float, v: float) -> tuple[float, float, float, float]:
    """Sample a texture at UV coordinates using bilinear interpolation.

    Args:
        image: RGBA PIL Image.
        u, v: Texture coordinates in model space [0, 16).

    Returns:
        (R, G, B, A) tuple with values in [0, 255].
    """
    width, height = image.size

    # Map UV to pixel space (center-based)
    px = u / 16.0 * width - 0.5
    py = v / 16.0 * height - 0.5

    # Integer pixel coordinates
    x0 = int(px)
    y0 = int(py)
    x1 = x0 + 1
    y1 = y0 + 1

    # Fractional parts
    fx = px - x0
    fy = py - y0

    # Clamp
    x0 = max(0, min(x0, width - 1))
    x1 = max(0, min(x1, width - 1))
    y0 = max(0, min(y0, height - 1))
    y1 = max(0, min(y1, height - 1))

    # Sample 4 corners
    c00 = image.getpixel((x0, y0))
    c10 = image.getpixel((x1, y0))
    c01 = image.getpixel((x0, y1))
    c11 = image.getpixel((x1, y1))

    def lerp_c(a, b, t):
        return a + (b - a) * t

    r = lerp_c(lerp_c(c00[0], c10[0], fx), lerp_c(c01[0], c11[0], fx), fy)
    g = lerp_c(lerp_c(c00[1], c10[1], fx), lerp_c(c01[1], c11[1], fx), fy)
    b = lerp_c(lerp_c(c00[2], c10[2], fx), lerp_c(c01[2], c11[2], fx), fy)
    a = lerp_c(lerp_c(c00[3], c10[3], fx), lerp_c(c01[3], c11[3], fx), fy)

    return (r, g, b, a)