# -*- coding: utf-8 -*-
"""Convert a resolved Minecraft model into renderable face data for HTML export.

Each face becomes: vertex positions + UVs + base64 texture, as raw data
for the JS side to construct a BufferGeometry.
"""

from __future__ import annotations

import base64
import io
import math
from typing import Any

from PIL import Image

from .geometry import (
    element_face_to_quad, Vec3, Vec2,
    rotate_element,
)
from .model_loader import resolve_texture
from .texture_manager import TextureManager


def _crop_texture(image: Image.Image, uv: list[float]) -> Image.Image:
    """Crop a region from a texture based on UV coordinates [u0, v0, u1, v1]."""
    w, h = image.size
    u0, v0, u1, v1 = uv
    px0 = int(u0 / 16.0 * w)
    py0 = int(v0 / 16.0 * h)
    px1 = int(u1 / 16.0 * w)
    py1 = int(v1 / 16.0 * h)
    px0 = max(0, min(px0, w - 1))
    py0 = max(0, min(py0, h - 1))
    px1 = max(px0 + 1, min(px1, w))
    py1 = max(py0 + 1, min(py1, h))
    return image.crop((px0, py0, px1, py1))


def _image_to_base64(img: Image.Image) -> str:
    """Convert a PIL Image to a base64-encoded PNG data URL."""
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    buf.seek(0)
    b64 = base64.b64encode(buf.getvalue()).decode("ascii")
    return f"data:image/png;base64,{b64}"


def build_model_faces(
    model: dict[str, Any],
    tex_manager: TextureManager,
) -> list[dict]:
    """Build renderable face data from a resolved model.

    Returns a list, one per face:
      {{
          "vertices": [[x,y,z, u,v], ...],  # 4 vertices each with UV
          "texture_data": "data:image/png;base64,...",
      }}

    Positions are in model-local space [0, 16].
    """
    faces_data: list[dict] = []
    textures = model.get("textures", {})

    def _maybe_rotate_point(
        p: Vec3,
        rotation: dict | None,
    ) -> Vec3:
        """Apply rotation (with rescale) to a single point, or return unchanged."""
        if not rotation:
            return p
        origin_list = rotation.get("origin", [8, 8, 8])
        origin = Vec3(origin_list[0], origin_list[1], origin_list[2])
        angle = rotation.get("angle", 0)
        axis = rotation.get("axis", "y")
        rescale = rotation.get("rescale", False)
        return rotate_element(p, origin, axis, angle, rescale)

    for element in model.get("elements", []):
        element_from = tuple(element["from"])
        element_to = tuple(element["to"])
        rotation = element.get("rotation")
        element_faces = element.get("faces", {})

        for face_name, face_data in element_faces.items():
            # Build quad from ORIGINAL element geometry (not rotated)
            quad = element_face_to_quad(element_from, element_to, face_name, face_data)

            # Apply rotation per-vertex (same approach as rasterizer)
            if rotation:
                new_vertices = []
                for v in quad.vertices:
                    rotated_pos = _maybe_rotate_point(v.position, rotation)
                    new_vertices.append(type(v)(rotated_pos, v.uv))
                # Recreate quad with rotated vertices
                quad = type(quad)(new_vertices)

            # Resolve texture
            try:
                raw_texture = face_data.get("texture", "")
                resolved_texture = resolve_texture(raw_texture, textures)
                image = tex_manager.get(resolved_texture)
            except (KeyError, FileNotFoundError):
                continue

            # Crop texture
            uv_raw = face_data.get("uv", [0, 0, 16, 16])
            cropped = _crop_texture(image, uv_raw)
            texture_data = _image_to_base64(cropped)

            # Build vertex list: [x, y, z, u, v] for each of 4 vertices
            vertices_list = []
            for v in quad.vertices:
                x = v.position.x - 8.0
                y = v.position.y - 8.0
                z = v.position.z - 8.0
                # UV in [0, 1] for the cropped texture
                u = (v.uv.u - uv_raw[0]) / (uv_raw[2] - uv_raw[0]) if uv_raw[2] != uv_raw[0] else 0
                # Flip v: PNG has y-down, UV has y-up
                v_uv = 1.0 - (v.uv.v - uv_raw[1]) / (uv_raw[3] - uv_raw[1]) if uv_raw[3] != uv_raw[1] else 0
                vertices_list.append([x, y, z, u, v_uv])

            faces_data.append({
                "vertices": vertices_list,
                "texture_data": texture_data,
                "face_name": face_name,
            })

    return faces_data