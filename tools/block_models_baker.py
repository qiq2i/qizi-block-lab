# -*- coding: utf-8 -*-
"""把 Java 方块模型（blockstates + models JSON）烘焙为 Web 端可渲染的几何数据。

参考官方格式（Minecraft Wiki「模型」/ Fabric 文档）：
- blockstate ``variants``：每个属性组合映射一个模型配置（含 x/y/z 旋转与 ``uvlock``）；
  若映射值是数组（随机模型），取第一个配置（与贴图图集一致）。
- blockstate ``multipart``：多个模型部件按条件叠加，全部部件组合成一个变体几何。
- 模型 ``elements``：长方体 + 可选元素旋转（origin/axis/angle/rescale）+ 每个面的贴图引用、
  显式或默认 UV（默认值按 Minecraft ``BlockElement`` 规则由 from/to 生成）、面 UV 旋转（0/90/180/270）、
  ``shade``（false 表示不参与方向明暗）。

烘焙结果（几何 + 调色板索引）按部件（config = model + x/y/z + uvlock）去重保存：
- ``part``：一个配置（模型 + 旋转）的全部四边形；
- ``list``：一个 blockstate 变体对应的部件列表（multipart 组合 / 单模型）；
- block 映射：默认 list + 各变体 list（与 ``java_variants.json`` 的变体键顺序对齐）。

二进制格式 ``block-models.bin``（小端）::

    magic  'GBM1'              4 bytes
    quadCount / partCount / listCount / listPartCount   u32 ×4
    parts     : partCount × (quadStart u32, quadCount u32)       // 指向 quads
    lists     : listCount × (partStart u32, partCount u32)       // 指向 listParts
    listParts : listPartCount × partId u32
    quads     : quadCount × 4 顶点 × 12 bytes
                顶点 = x i16, y i16, z i16 (像素 ×256，块内坐标 0..16),
                       u u16, v u16 (贴图局部 0..1 ×65535),
                       tileShade u16 (低 14 位 tile 索引，高 2 位明暗档位)

明暗档位（与 Minecraft 面方向光照一致）：0=0.55(下)、1=0.68(东西)、2=0.82(南北)、3=1.0(上)。
"""

from __future__ import annotations

import json
import math
import struct
from pathlib import Path
from typing import Any, Callable

from giant_block.java.geometry import (
    Quad,
    Vec2,
    Vec3,
    Vertex,
    cross,
    element_face_to_quad,
    rotate_element,
)
from giant_block.java.model_loader import resolve_model, resolve_texture

#: 六个面方向（默认 UV 公式与法线）。
FACE_NAMES = ("down", "up", "north", "south", "west", "east")

#: 原始模型面法线（+x 东，+y 上，+z 南）。
FACE_NORMALS: dict[str, tuple[float, float, float]] = {
    "east": (1.0, 0.0, 0.0),
    "west": (-1.0, 0.0, 0.0),
    "up": (0.0, 1.0, 0.0),
    "down": (0.0, -1.0, 0.0),
    "south": (0.0, 0.0, 1.0),
    "north": (0.0, 0.0, -1.0),
}

#: 位置编码：像素 × POSITION_SCALE（int16）。
POSITION_SCALE = 256.0
#: UV 编码：贴图局部 0..1 → uint16。
UV_SCALE = 65535.0
#: tile 索引占低 14 位，高 2 位为明暗档位。
TILE_MASK = 0x3FFF
SHADE_SHIFT = 14
SHADE_VALUES: tuple[float, ...] = (0.55, 0.68, 0.82, 1.0)

MAGIC = b"GBM1"


def default_uv(
    element_from: list[float],
    element_to: list[float],
    face_name: str,
) -> list[float]:
    """Minecraft 默认面 UV（模型未写 ``uv`` 时由 from/to 推导）。"""
    x1, y1, z1 = element_from
    x2, y2, z2 = element_to
    if face_name == "down":
        return [x1, 16.0 - z2, x2, 16.0 - z1]
    if face_name == "up":
        return [x1, z1, x2, z2]
    if face_name == "north":
        return [16.0 - x2, 16.0 - y2, 16.0 - x1, 16.0 - y1]
    if face_name == "south":
        return [x1, 16.0 - y2, x2, 16.0 - y1]
    if face_name == "west":
        return [z1, 16.0 - y2, z2, 16.0 - y1]
    if face_name == "east":
        return [16.0 - z2, 16.0 - y2, 16.0 - z1, 16.0 - y1]
    raise ValueError(f"unknown face: {face_name}")


def _rotate_uv_point(uv: Vec2, angle_deg: float) -> Vec2:
    """围绕贴图中心 (8,8) 旋转 UV（与 geometry.rotate_model_quad 的 uvlock 一致）。"""
    rad = math.radians(angle_deg)
    c, s = math.cos(rad), math.sin(rad)
    du = uv.u - 8.0
    dv = uv.v - 8.0
    return Vec2(8.0 + du * c - dv * s, 8.0 + du * s + dv * c)


def rotate_variant_quad(
    quad: Quad,
    x_rot: float,
    y_rot: float,
    z_rot: float,
    uvlock: bool,
) -> Quad:
    """应用 blockstate 变体的模型旋转（x/y/z，顺时针；先 x 再 y，z 先做）。"""
    origin = Vec3(8.0, 8.0, 8.0)
    vertices: list[Vertex] = []
    for vertex in quad.vertices:
        pos = vertex.position
        uv = vertex.uv
        if z_rot:
            pos = rotate_element(pos, origin, "z", -z_rot)
        if x_rot:
            pos = rotate_element(pos, origin, "x", -x_rot)
        if y_rot:
            pos = rotate_element(pos, origin, "y", -y_rot)
        if uvlock and (x_rot or y_rot):
            # 与既有 rotate_model_quad 一致：UV 反向旋转以保持贴图方向
            uv = _rotate_uv_point(uv, y_rot + x_rot)
        vertices.append(Vertex(pos, uv))
    return Quad(vertices)


def _rotate_vector(
    vec: tuple[float, float, float],
    x_rot: float,
    y_rot: float,
    z_rot: float,
    element_rotation: dict[str, Any] | None,
) -> tuple[float, float, float]:
    """按元素旋转 + 变体旋转得到最终法线方向。"""
    point = Vec3(vec[0], vec[1], vec[2])
    zero = Vec3(0.0, 0.0, 0.0)
    if isinstance(element_rotation, dict):
        axis = str(element_rotation.get("axis", "y"))
        angle = float(element_rotation.get("angle", 0) or 0)
        if angle:
            point = rotate_element(point, zero, axis, angle)
    if z_rot:
        point = rotate_element(point, zero, "z", -z_rot)
    if x_rot:
        point = rotate_element(point, zero, "x", -x_rot)
    if y_rot:
        point = rotate_element(point, zero, "y", -y_rot)
    return (point.x, point.y, point.z)


def shade_index_for_vector(vec: tuple[float, float, float]) -> int:
    """把法线归到六面方向并返回明暗档位（0=下 1=东西 2=南北 3=上）。"""
    x, y, z = vec
    ax, ay, az = abs(x), abs(y), abs(z)
    if ay >= ax and ay >= az:
        return 3 if y >= 0 else 0
    if ax >= az:
        return 1
    return 2


class BlockModelBaker:
    """按 (model, x, y, z, uvlock) 烘焙部件几何并序列化。"""

    def __init__(
        self,
        model_dir: Path,
        texture_tile_index: Callable[[str], int | None],
    ) -> None:
        self.model_dir = model_dir
        self.texture_tile_index = texture_tile_index
        self.part_id_by_key: dict[tuple[Any, ...], int] = {}
        self.part_ranges: list[tuple[int, int]] = []
        self.list_id_by_parts: dict[tuple[int, ...], int] = {}
        self.lists: list[tuple[int, ...]] = []
        self.binary_quads = bytearray()
        self.quad_count = 0
        self.missing_textures = 0
        self.quad_cache: dict[tuple[str, int, int, int, bool], bytes | None] = {}

    def _bake_config(self, config: dict[str, Any]) -> bytes | None:
        """烘焙一个模型配置（model + x/y/z + uvlock）的四边形字节（无 elements 返回 None）。"""
        model_name = str(config.get("model", ""))
        x_rot = float(config.get("x", 0) or 0)
        y_rot = float(config.get("y", 0) or 0)
        z_rot = float(config.get("z", 0) or 0)
        uvlock = bool(config.get("uvlock", False))
        key = (model_name, int(x_rot), int(y_rot), int(z_rot), uvlock)
        if key in self.quad_cache:
            return self.quad_cache[key]

        short_model = model_name.split(":", 1)[-1]
        model_path = self.model_dir / f"{short_model}.json"
        if not short_model or not model_path.exists():
            self.quad_cache[key] = None
            return None
        try:
            model = resolve_model(model_path)
        except Exception:
            self.quad_cache[key] = None
            return None
        elements = model.get("elements") or []
        if not elements:
            self.quad_cache[key] = None
            return None
        textures: dict[str, Any] = model.get("textures", {})
        out = bytearray()
        for element in elements:
            raw_from = element.get("from") or [0, 0, 0]
            raw_to = element.get("to") or [16, 16, 16]
            fr = [float(v) for v in raw_from]
            to = [float(v) for v in raw_to]
            element_rotation = element.get("rotation")
            element_shade = element.get("shade", True) is not False
            origin_list = [8.0, 8.0, 8.0]
            el_axis = "y"
            el_angle = 0.0
            el_rescale = False
            if isinstance(element_rotation, dict):
                origin_list = [float(v) for v in element_rotation.get("origin", [8, 8, 8])]
                el_axis = str(element_rotation.get("axis", "y"))
                el_angle = float(element_rotation.get("angle", 0) or 0)
                el_rescale = bool(element_rotation.get("rescale", False))
            origin = Vec3(origin_list[0], origin_list[1], origin_list[2])

            for face_name, face_data in (element.get("faces") or {}).items():
                if face_name not in FACE_NORMALS or not isinstance(face_data, dict):
                    continue
                raw_ref = face_data.get("texture")
                if not raw_ref:
                    continue
                ref_text = str(raw_ref)
                # 兼容直接写贴图变量名（如 heavy_core 的 "texture": "all"，无 # 前缀）
                if not ref_text.startswith("#") and ref_text in textures:
                    ref_text = f"#{ref_text}"
                try:
                    resolved = resolve_texture(ref_text, textures)
                except (KeyError, TypeError):
                    continue
                if not isinstance(resolved, str):
                    continue
                tile = self.texture_tile_index(resolved)
                if tile is None:
                    self.missing_textures += 1
                    tile = 0
                tile = max(0, min(int(tile), TILE_MASK))

                face_info = dict(face_data)
                if face_info.get("uv") is None:
                    face_info["uv"] = default_uv(fr, to, face_name)
                try:
                    quad = element_face_to_quad(fr, to, face_name, face_info)
                except Exception:
                    continue
                if el_angle:
                    quad = Quad([
                        Vertex(rotate_element(v.position, origin, el_axis, el_angle, el_rescale), v.uv)
                        for v in quad.vertices
                    ])
                quad = rotate_variant_quad(quad, x_rot, y_rot, z_rot, uvlock)

                if element_shade:
                    normal = _rotate_vector(
                        FACE_NORMALS[face_name], x_rot, y_rot, z_rot, element_rotation
                    )
                    shade_idx = shade_index_for_vector(normal)
                else:
                    shade_idx = 3
                tile_shade = tile | (shade_idx << SHADE_SHIFT)

                for vertex in quad.vertices:
                    pos = vertex.position
                    px = int(round(pos.x * POSITION_SCALE))
                    py = int(round(pos.y * POSITION_SCALE))
                    pz = int(round(pos.z * POSITION_SCALE))
                    if not (-32768 <= px <= 32767 and -32768 <= py <= 32767 and -32768 <= pz <= 32767):
                        continue
                    un = vertex.uv.u / 16.0
                    vn = vertex.uv.v / 16.0
                    u16 = int(round(max(0.0, min(1.0, un)) * UV_SCALE))
                    v16 = int(round(max(0.0, min(1.0, vn)) * UV_SCALE))
                    out += struct.pack("<hhhHHH", px, py, pz, u16, v16, tile_shade)
        data = bytes(out) if out else None
        self.quad_cache[key] = data
        return data

    def bake_part(self, config: dict[str, Any]) -> int | None:
        """获取/创建部件 id；模型无 elements 时返回 None。"""
        model_name = str(config.get("model", ""))
        key = (
            model_name,
            int(config.get("x", 0) or 0),
            int(config.get("y", 0) or 0),
            int(config.get("z", 0) or 0),
            bool(config.get("uvlock", False)),
        )
        existing = self.part_id_by_key.get(key)
        if existing is not None:
            return existing if existing >= 0 else None
        data = self._bake_config(config)
        if data is None:
            self.part_id_by_key[key] = -1
            return None
        quad_start = self.quad_count
        quad_count = len(data) // 48
        self.binary_quads += data
        self.quad_count += quad_count
        part_id = len(self.part_ranges)
        self.part_ranges.append((quad_start, quad_count))
        self.part_id_by_key[key] = part_id
        return part_id

    def add_quad_part(self, key: tuple[Any, ...], quads: list[Any]) -> int:
        """写入一组预制四边形（硬编码实体模型，如箱子族）并返回 part id（按 key 去重）。

        ``quads`` 每项需有 ``tile``（贴图图集索引）、``shade``（明暗档位 0..3）与
        ``vertices``（4 个 ``(x, y, z 像素坐标, u, v tile 内 0..1)``）。
        """
        existing = self.part_id_by_key.get(key)
        if existing is not None and existing >= 0:
            return existing
        out = bytearray()
        for quad in quads:
            tile = max(0, min(int(quad.tile), TILE_MASK))
            shade = max(0, min(int(quad.shade), 3))
            tile_shade = tile | (shade << SHADE_SHIFT)
            for x, y, z, u, v in quad.vertices:
                px = int(round(float(x) * POSITION_SCALE))
                py = int(round(float(y) * POSITION_SCALE))
                pz = int(round(float(z) * POSITION_SCALE))
                if not (-32768 <= px <= 32767 and -32768 <= py <= 32767 and -32768 <= pz <= 32767):
                    raise ValueError(f"硬编码模型顶点越界: {(px, py, pz)}")
                u16 = int(round(max(0.0, min(1.0, float(u))) * UV_SCALE))
                v16 = int(round(max(0.0, min(1.0, float(v))) * UV_SCALE))
                out += struct.pack("<hhhHHH", px, py, pz, u16, v16, tile_shade)
        quad_start = self.quad_count
        quad_count = len(quads)
        self.binary_quads += bytes(out)
        self.quad_count += quad_count
        part_id = len(self.part_ranges)
        self.part_ranges.append((quad_start, quad_count))
        self.part_id_by_key[key] = part_id
        return part_id

    def bake_list(self, configs: list[dict[str, Any]]) -> int:
        """把一个变体的模型配置列表烘焙成 list id（去重）。"""
        part_ids: list[int] = []
        for config in configs:
            part_id = self.bake_part(config)
            if part_id is not None:
                part_ids.append(part_id)
        return self.list_id(tuple(part_ids))

    def list_id(self, parts: tuple[int, ...]) -> int:
        existing = self.list_id_by_parts.get(parts)
        if existing is not None:
            return existing
        idx = len(self.lists)
        self.lists.append(parts)
        self.list_id_by_parts[parts] = idx
        return idx

    def serialize_binary(self) -> bytes:
        """输出 GBM1 二进制。"""
        list_parts: list[int] = []
        list_ranges: list[tuple[int, int]] = []
        for parts in self.lists:
            list_ranges.append((len(list_parts), len(parts)))
            list_parts.extend(parts)
        header = struct.pack(
            "<4sIIII",
            MAGIC,
            self.quad_count,
            len(self.part_ranges),
            len(self.lists),
            len(list_parts),
        )
        buf = bytearray(header)
        for quad_start, quad_count in self.part_ranges:
            buf += struct.pack("<II", quad_start, quad_count)
        for part_start, part_count in list_ranges:
            buf += struct.pack("<II", part_start, part_count)
        for part_id in list_parts:
            buf += struct.pack("<I", part_id)
        buf += self.binary_quads
        return bytes(buf)

    def stats(self) -> dict[str, int]:
        return {
            "quads": self.quad_count,
            "parts": len(self.part_ranges),
            "lists": len(self.lists),
            "missing_textures": self.missing_textures,
        }


def blockstate_is_multipart(blockstate_path: Path) -> bool:
    """blockstate JSON 是否使用 multipart（决定变体配置是全叠加还是取首个随机模型）。"""
    try:
        data = json.loads(blockstate_path.read_text(encoding="utf8"))
    except (OSError, ValueError):
        return False
    return data.get("multipart") is not None
