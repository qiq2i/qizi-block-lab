# -*- coding: utf-8 -*-
"""方块模型 / blockstate → 16³ 体素（Java 26.2 资源包）。

从 main.py 抽出的核心体素化流程，供 CLI 与未来 Web 版复用。
"""

from __future__ import annotations

import math
import sys
from pathlib import Path
from typing import Any

from ..paths import JAVA_RESOURCE_PACK
from .blockstate_loader import (
    get_model_dir,
    get_texture_dir,
    variant_key_to_safe_name,
)
from .geometry import (
    Vec3,
    cross,
    dot,
    element_face_to_quad,
    quad_uv_at,
    rotate_element,
    rotate_model_quad,
)
from .model_loader import clear_cache, resolve_model, resolve_texture
from .rasterizer import (
    ALPHA_CUTOFF,
    TINT_MAP,
    _apply_rotation_to_quad,
    rasterize_quad,
)
from .sampler import sample_nearest
from .texture_manager import TextureManager
from .voxel_buffer import VoxelBuffer


def get_resource_paths() -> tuple[Path, Path]:
    """Get the model and texture directories from the Java resource pack."""
    model_dir = get_model_dir(JAVA_RESOURCE_PACK)
    texture_dir = get_texture_dir(JAVA_RESOURCE_PACK)
    return model_dir, texture_dir


def resolve_model_name(model_name: str) -> str:
    """Strip 'minecraft:' prefix from a model name."""
    if ":" in model_name:
        model_name = model_name.split(":", 1)[1]
    return model_name


def variant_safe_name(variant_key: str) -> str:
    """Convert a blockstate variant key to a filesystem-safe variant name."""
    return variant_key_to_safe_name(variant_key)


#: 标准采样：体素中心到面平面最大距离（与 rasterizer 一致）。
PLANE_TOLERANCE = 0.6


def voxelize_model(
    model_name: str,
    x_rot: int = 0,
    y_rot: int = 0,
    uvlock: bool = False,
) -> VoxelBuffer:
    """Voxelize a Minecraft block model with optional model rotation.

    标准流程在 16³ 体素中心采样；若模型全部采样点均为空（例如 0.5 像素宽的绊线、
    位于方块底边下方的幼苗），改用 1/4 像素细网格采样并把采样点映射回最近的体素
    （负坐标 / 超出 16 坐标的采样夹到边界体素），避免这些方块退化为均匀整块。
    """
    model_dir, texture_dir = get_resource_paths()
    clear_cache()

    model_name = resolve_model_name(model_name)
    model_path = model_dir / f"{model_name}.json"
    if not model_path.exists():
        print(f"Error: model not found: {model_path}")
        sys.exit(1)

    model = resolve_model(model_path)
    tex_manager = TextureManager(texture_dir)
    buffer = VoxelBuffer()

    def tint_rgba(resolved_texture: str, rgba):
        """按 TINT_MAP 对采样颜色染色。"""
        tint_key = (
            resolved_texture.split(":", 1)[1]
            if ":" in resolved_texture
            else resolved_texture
        )
        if tint_key in TINT_MAP:
            tr, tg, tb = TINT_MAP[tint_key]
            rgba = (rgba[0] * tr, rgba[1] * tg, rgba[2] * tb, rgba[3])
        return rgba

    def iter_faces():
        """遍历模型元素的面，返回 (quad, element_from, element_to, image, resolved_texture)。"""
        textures = model.get("textures", {})
        for element in model.get("elements", []):
            element_from = tuple(element["from"])
            element_to = tuple(element["to"])
            rotation = element.get("rotation")
            for face_name, face_data in element.get("faces", {}).items():
                quad = element_face_to_quad(element_from, element_to, face_name, face_data)
                if rotation:
                    quad = _apply_rotation_to_quad(quad, rotation, element_from, element_to)
                if x_rot != 0 or y_rot != 0:
                    quad = rotate_model_quad(quad, x_rot, y_rot, uvlock)
                try:
                    resolved_texture = resolve_texture(face_data.get("texture", ""), textures)
                    image = tex_manager.get(resolved_texture)
                except (KeyError, FileNotFoundError):
                    continue
                yield quad, element_from, element_to, image, resolved_texture

    # 1) 标准中心采样：只统计真正落入 0..15 体素的采样。
    written = 0
    for quad, element_from, element_to, image, resolved_texture in iter_faces():
        for (i, j, k, alpha, beta) in rasterize_quad(quad, element_from, element_to):
            if not (0 <= i < 16 and 0 <= j < 16 and 0 <= k < 16):
                continue
            uv = quad_uv_at(quad, alpha, beta)
            rgba = sample_nearest(image, uv.u, uv.v)
            if rgba[3] / 255.0 < ALPHA_CUTOFF:
                continue
            buffer.write(i, j, k, tint_rgba(resolved_texture, rgba))
            written += 1

    if written > 0:
        return buffer

    # 2) 贴图空间回退采样：标准中心采样为空时（细于 1 体素的模型，如 0.5 像素宽的绊线、
    #    位于方块底边的幼苗），遍历四边形覆盖的贴图像素，把不透明像素中心反映射回
    #    四边形坐标再落到最近体素（负坐标 / 超出 16 的坐标夹到边界体素）。
    for quad, _element_from, _element_to, image, resolved_texture in iter_faces():
        p0, p1, p3 = quad.vertices[0], quad.vertices[1], quad.vertices[3]
        uv0, uv1, uv3 = p0.uv, p1.uv, p3.uv
        du_u, du_v = uv1.u - uv0.u, uv1.v - uv0.v
        dv_u, dv_v = uv3.u - uv0.u, uv3.v - uv0.v
        det = du_u * dv_v - du_v * dv_u
        if abs(det) < 1e-12:
            continue
        eu = (p1.position.x - p0.position.x, p1.position.y - p0.position.y, p1.position.z - p0.position.z)
        ev = (p3.position.x - p0.position.x, p3.position.y - p0.position.y, p3.position.z - p0.position.z)
        w, h = image.size
        xs_uv = [v.uv.u for v in quad.vertices]
        ys_uv = [v.uv.v for v in quad.vertices]
        px0 = max(0, int(math.floor(min(xs_uv) / 16.0 * w - 0.5)))
        px1 = min(w - 1, int(math.ceil(max(xs_uv) / 16.0 * w - 0.5)))
        py0 = max(0, int(math.floor(min(ys_uv) / 16.0 * h - 0.5)))
        py1 = min(h - 1, int(math.ceil(max(ys_uv) / 16.0 * h - 0.5)))
        # 贴图过大时跳采，避免回退路径过慢（正常命中都是小贴图）
        stride = max(1, int(math.ceil(math.sqrt(((px1 - px0 + 1) * (py1 - py0 + 1)) / 65536.0))))
        for py in range(py0, py1 + 1, stride):
            tv = (py + 0.5) / h * 16.0
            for px in range(px0, px1 + 1, stride):
                rgba = image.getpixel((px, py))
                if rgba[3] / 255.0 < ALPHA_CUTOFF:
                    continue
                tu = (px + 0.5) / w * 16.0
                rx, ry = tu - uv0.u, tv - uv0.v
                alpha = (rx * dv_v - ry * dv_u) / det
                beta = (du_u * ry - du_v * rx) / det
                if alpha < -1e-4 or alpha > 1.0 + 1e-4 or beta < -1e-4 or beta > 1.0 + 1e-4:
                    continue
                x = p0.position.x + alpha * eu[0] + beta * ev[0]
                y = p0.position.y + alpha * eu[1] + beta * ev[1]
                z = p0.position.z + alpha * eu[2] + beta * ev[2]
                ci = min(15, max(0, int(math.floor(x))))
                cj = min(15, max(0, int(math.floor(y))))
                ck = min(15, max(0, int(math.floor(z))))
                rgba255 = (float(rgba[0]), float(rgba[1]), float(rgba[2]), float(rgba[3]))
                buffer.write(ci, cj, ck, tint_rgba(resolved_texture, rgba255))
    return buffer


def voxelize(model_name: str) -> VoxelBuffer:
    """Voxelize a Minecraft block model (no variant rotation)."""
    return voxelize_model(model_name, x_rot=0, y_rot=0, uvlock=False)


def voxelize_with_rotation(
    model_name: str,
    x_rot: int = 0,
    y_rot: int = 0,
    uvlock: bool = False,
) -> VoxelBuffer:
    """Voxelize a model with blockstate variant rotation applied."""
    return voxelize_model(model_name, x_rot, y_rot, uvlock)


def voxelize_variant(configs: list[dict[str, Any]]) -> VoxelBuffer:
    """Voxelize all configs (multipart parts) of one blockstate variant."""
    buffer = VoxelBuffer()
    for config in configs:
        part_buffer = voxelize_model(
            config["model"], config["x"], config["y"], config["uvlock"]
        )
        for (i, j, k), voxel in part_buffer._data.items():
            for sample in voxel.samples:
                buffer.write(
                    i, j, k, (sample.r, sample.g, sample.b, sample.a), sample.weight
                )
    return buffer


def build_rotated_faces(
    model_name: str,
    x_rot: int = 0,
    y_rot: int = 0,
    uvlock: bool = False,
) -> list[dict] | None:
    """Build model reference faces, applying blockstate rotation."""
    from .model_renderer import build_model_faces

    try:
        texture_dir = get_texture_dir(JAVA_RESOURCE_PACK)
        model_path = get_model_dir(JAVA_RESOURCE_PACK) / f"{resolve_model_name(model_name)}.json"
        clear_cache()
        model = resolve_model(model_path)
        tex_manager = TextureManager(texture_dir)
        faces_data = build_model_faces(model, tex_manager)

        # Apply rotation to each face's vertices
        if (x_rot != 0 or y_rot != 0) and faces_data:
            for face in faces_data:
                verts = face["vertices"]
                for v in verts:
                    p = Vec3(v[0] + 8.0, v[1] + 8.0, v[2] + 8.0)
                    origin = Vec3(8.0, 8.0, 8.0)
                    if x_rot != 0:
                        p = rotate_element(p, origin, "x", -x_rot)
                    if y_rot != 0:
                        p = rotate_element(p, origin, "y", -y_rot)
                    v[0] = p.x - 8.0
                    v[1] = p.y - 8.0
                    v[2] = p.z - 8.0
        return faces_data
    except Exception:
        return None
