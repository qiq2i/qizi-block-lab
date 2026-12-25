# -*- coding: utf-8 -*-
"""Pure geometric rasterizer: Quad → voxel coverage (i, j, k, alpha, beta).

No texture sampling, no signed distance filtering, no direction-dependent logic.
Only projection onto quad edge vectors.
"""

from __future__ import annotations

import math
from typing import Iterator

from .geometry import (
    Vec3, Vec2, Vertex, Quad, dot, cross, quad_uv_at, element_face_to_quad,
    rotate_element,
)
from .voxel_buffer import VoxelBuffer, Sample
from .sampler import sample_nearest, DEBUG_UV
from .model_loader import resolve_texture
from .texture_manager import TextureManager

#: 贴图透明阈值（与 Web 预览着色器 / 原版 cutout 一致：alpha < 0.1 视为镂空）。
ALPHA_CUTOFF = 0.1

# ---- Tint Color Map ----
# Minecraft hardcoded tint indices for biomes/biomes are ignored.
# We apply a fixed color multiplier for known textures.

def _hex_to_rgb(hex_str: str) -> tuple[float, float, float]:
    """Convert '#RRGGBB' to (R, G, B) in [0, 1] range."""
    h = hex_str.lstrip("#")
    return (int(h[0:2], 16) / 255.0, int(h[2:4], 16) / 255.0, int(h[4:6], 16) / 255.0)


TINT_MAP: dict[str, tuple[float, float, float]] = {
    "block/short_grass": _hex_to_rgb("#007C00"),
    "block/tall_grass_top": _hex_to_rgb("#007C00"),
    "block/tall_grass_bottom": _hex_to_rgb("#007C00"),
    "block/large_fern_top": _hex_to_rgb("#007C00"),
    "block/large_fern_bottom": _hex_to_rgb("#007C00"),
    "block/fern": _hex_to_rgb("#007C00"),
    "block/bush": _hex_to_rgb("#007C00"),
    "block/vine": _hex_to_rgb("#007C00"),
    "block/grass_block_top": _hex_to_rgb("#7FB238"),
    "block/grass_block_side_overlay": _hex_to_rgb("#7FB238"),
    "block/oak_leaves": _hex_to_rgb("#48b518"),
    "block/dark_oak_leaves": _hex_to_rgb("#48b518"),
    "block/jungle_leaves": _hex_to_rgb("#48b518"),
    "block/acacia_leaves": _hex_to_rgb("#48b518"),
    "block/mangrove_leaves": _hex_to_rgb("#92c648"),
    "block/birch_leaves": _hex_to_rgb("#80a755"),
    "block/spruce_leaves": _hex_to_rgb("#619961"),
    "block/leaf_litter": _hex_to_rgb("#664C33"),
    "block/redstone_dust_dot": _hex_to_rgb("#4C0000"),
    "block/redstone_dust_line0": _hex_to_rgb("#4C0000"),
    "block/redstone_dust_line1": _hex_to_rgb("#4C0000"),
    "block/redstone_dust_overlay": _hex_to_rgb("#4C0000"),
    "block/pumpkin_stem": _hex_to_rgb("#E0C71C"),
    "block/melon_stem": _hex_to_rgb("#E0C71C"),
    "block/attached_melon_stem": _hex_to_rgb("#E0C71C"),
    "block/attached_pumpkin_stem": _hex_to_rgb("#E0C71C"),
    "block/lily_pad": _hex_to_rgb("#007C00"),
}


def _quad_bounds(quad: Quad) -> tuple[int, int, int, int, int, int]:
    """Compute the bounding box of a quad in voxel index space.

    Returns (i_min, i_max, j_min, j_max, k_min, k_max) where max is exclusive.
    """
    min_x = min(v.position.x for v in quad.vertices)
    max_x = max(v.position.x for v in quad.vertices)
    min_y = min(v.position.y for v in quad.vertices)
    max_y = max(v.position.y for v in quad.vertices)
    min_z = min(v.position.z for v in quad.vertices)
    max_z = max(v.position.z for v in quad.vertices)

    i_min = int(math.floor(min_x - 0.5))
    i_max = int(math.ceil(max_x + 0.5))
    j_min = int(math.floor(min_y - 0.5))
    j_max = int(math.ceil(max_y + 0.5))
    k_min = int(math.floor(min_z - 0.5))
    k_max = int(math.ceil(max_z + 0.5))
    return (i_min, i_max, j_min, j_max, k_min, k_max)


def _get_component(v: Vec3, axis: int) -> float:
    if axis == 0:
        return v.x
    elif axis == 1:
        return v.y
    else:
        return v.z


def _apply_rotation_to_quad(
    quad: Quad,
    rotation: dict | None,
    element_from: tuple[float, float, float],
    element_to: tuple[float, float, float],
) -> Quad:
    """Apply element rotation to a quad's vertices.

    Supports rescale flag. Returns a new Quad with rotated positions
    (UVs unchanged).
    """
    if not rotation:
        return quad

    origin_list = rotation.get("origin", [8, 8, 8])
    origin = Vec3(origin_list[0], origin_list[1], origin_list[2])
    angle = rotation.get("angle", 0)
    axis = rotation.get("axis", "y")
    rescale = rotation.get("rescale", False)

    new_vertices = []
    for v in quad.vertices:
        p2 = rotate_element(v.position, origin, axis, angle, rescale)
        new_vertices.append(Vertex(p2, v.uv))

    return Quad(new_vertices)


def rasterize_quad(
    quad: Quad,
    element_from: tuple[float, float, float],
    element_to: tuple[float, float, float],
) -> Iterator[tuple[int, int, int, float, float]]:
    """Rasterize a Quad to voxel coverage.

    Projects each voxel center onto the quad's parametric space using
    the quad's edge vectors and normal.

    For non-axis-aligned quads (e.g., rotated by 45 deg like cross model),
    uses plane intersection with barycentric containment test.

    Yields:
        (i, j, k, alpha, beta) for each covered voxel.
    """
    v0 = quad.vertices[0]
    v1 = quad.vertices[1]
    v3 = quad.vertices[3]

    e_u = Vec3(v1.position.x - v0.position.x,
               v1.position.y - v0.position.y,
               v1.position.z - v0.position.z)
    e_v = Vec3(v3.position.x - v0.position.x,
               v3.position.y - v0.position.y,
               v3.position.z - v0.position.z)
    n = cross(e_u, e_v)
    len_n = math.sqrt(dot(n, n))
    len_u2 = dot(e_u, e_u)
    len_v2 = dot(e_v, e_v)

    if len_u2 == 0.0 or len_v2 == 0.0 or len_n == 0.0:
        return  # degenerate quad

    i_min, i_max, j_min, j_max, k_min, k_max = _quad_bounds(quad)

    # Cache vertex positions for faster access
    v0p = v0.position
    v1p = v1.position
    v3p = v3.position

    # For plane intersection, compute normal components for distance check
    nx = n.x / len_n
    ny = n.y / len_n
    nz = n.z / len_n
    plane_d = -(nx * v0p.x + ny * v0p.y + nz * v0p.z)

    fx, fy, fz = element_from
    tx, ty, tz = element_to
    has_thickness = (tx - fx > 1e-6) and (ty - fy > 1e-6) and (tz - fz > 1e-6)

    zs = [v.position.z for v in quad.vertices]
    ys = [v.position.y for v in quad.vertices]
    xs = [v.position.x for v in quad.vertices]
    is_axis_aligned = (
        all(abs(z - zs[0]) < 1e-6 for z in zs) or
        all(abs(y - ys[0]) < 1e-6 for y in ys) or
        all(abs(x - xs[0]) < 1e-6 for x in xs)
    )
    if is_axis_aligned and has_thickness:
        ec_x = (fx + tx) / 2.0; ec_y = (fy + ty) / 2.0; ec_z = (fz + tz) / 2.0
        fc_x = v0p.x + 0.5*(v1p.x-v0p.x) + 0.5*(v3p.x-v0p.x)
        fc_y = v0p.y + 0.5*(v1p.y-v0p.y) + 0.5*(v3p.y-v0p.y)
        fc_z = v0p.z + 0.5*(v1p.z-v0p.z) + 0.5*(v3p.z-v0p.z)
        to_center = (ec_x-fc_x)*nx + (ec_y-fc_y)*ny + (ec_z-fc_z)*nz
        interior_sign = 1.0 if to_center > 0 else -1.0
    else:
        interior_sign = 0.0

    for i in range(i_min, i_max):
        for j in range(j_min, j_max):
            for k in range(k_min, k_max):
                cx = i + 0.5
                cy = j + 0.5
                cz = k + 0.5

                # Signed distance from plane
                dist = nx * cx + ny * cy + nz * cz + plane_d

                if abs(dist) > 0.6:
                    continue

                if interior_sign != 0.0 and dist * interior_sign < 0:
                    continue

                dx = cx - v0p.x
                dy = cy - v0p.y
                dz = cz - v0p.z

                # Project onto edge vectors
                alpha = (dx * e_u.x + dy * e_u.y + dz * e_u.z) / len_u2
                beta = (dx * e_v.x + dy * e_v.y + dz * e_v.z) / len_v2

                if not (0.0 <= alpha <= 1.0 and 0.0 <= beta <= 1.0):
                    continue

                yield (i, j, k, alpha, beta)


def rasterize_model(model: dict,
                    tex_manager: TextureManager,
                    buffer: VoxelBuffer) -> None:
    """Rasterize a resolved model into a VoxelBuffer.

    Supports element rotation (e.g., cross model).
    """
    textures = model.get("textures", {})

    for element in model.get("elements", []):
        element_from = tuple(element["from"])  # type: ignore
        element_to = tuple(element["to"])      # type: ignore
        rotation = element.get("rotation")
        faces = element.get("faces", {})

        for face_name, face_data in faces.items():
            # Build quad from element geometry
            quad = element_face_to_quad(element_from, element_to, face_name, face_data)

            # Apply element rotation if present
            if rotation:
                quad = _apply_rotation_to_quad(quad, rotation, element_from, element_to)

            # Resolve texture reference and get texture image
            try:
                raw_texture = face_data.get("texture", "")
                resolved_texture = resolve_texture(raw_texture, textures)
            except (KeyError, IndexError):
                continue  # skip faces with unresolvable textures

            try:
                image = tex_manager.get(resolved_texture)
            except FileNotFoundError:
                continue  # skip missing textures

            # Rasterize the quad to get voxel coverage
            for (i, j, k, alpha, beta) in rasterize_quad(quad, element_from, element_to):
                # Interpolate UV at this parametric point
                uv = quad_uv_at(quad, alpha, beta)

                # If debug mode is enabled, log UV→pixel mapping
                if DEBUG_UV:
                    w, h = image.size
                    px = uv.u / 16.0 * w
                    py = uv.v / 16.0 * h
                    ix = int(px)
                    iy = int(py)
                    ix = max(0, min(ix, w - 1))
                    iy = max(0, min(iy, h - 1))
                    print(f"  UV_DEBUG: face={face_name:6} "
                          f"vox=({i:2d},{j:2d},{k:2d}) "
                          f"α={alpha:.4f} β={beta:.4f} "
                          f"uv=({uv.u:.2f},{uv.v:.2f}) "
                          f"px=({px:.2f},{py:.2f}) "
                          f"pixel=({ix:2d},{iy:2d})")

                # Sample the texture
                rgba = sample_nearest(image, uv.u, uv.v)
                # Skip transparent pixels (alpha < 0.1，与预览 cutout 一致)
                if rgba[3] / 255.0 < ALPHA_CUTOFF:
                    continue
                # Apply tint color if this texture is in the tint map
                if resolved_texture in TINT_MAP:
                    tr, tg, tb = TINT_MAP[resolved_texture]
                    rgba = (rgba[0] * tr, rgba[1] * tg, rgba[2] * tb, rgba[3])
                # Write to buffer
                buffer.write(i, j, k, rgba)
