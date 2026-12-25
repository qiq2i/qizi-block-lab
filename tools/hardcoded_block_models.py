# -*- coding: utf-8 -*-
"""原版硬编码方块（资源包无模型 JSON）的几何烘焙。

Minecraft 中有一批方块由方块实体渲染器直接绘制，资源包里只有仅含粒子贴图的
blockstate 与实体贴图，没有模型 JSON。本模块按 26.2 原版渲染器/模型参数把它们重写为
四边形几何，接入与普通方块相同的 GBM1 几何数据（由 ``tools/build_web_data.py`` 调用）。

覆盖范围（共 76 个可见方块）：
- 箱子族 11：箱子/陷阱箱/末影箱 + 4 氧化铜箱 + 4 打蜡铜箱（箱型 UV 手写实现，原版
  ``ChestModel`` 数值）；
- 潜影盒 17：``ShulkerModel.createBoxLayer`` + ``ShulkerBoxRenderer.modelTransform``
  （6 个 facing 朝向）；
- 旗帜 32：``BannerModel``/``BannerFlagModel`` + ``BannerRenderer`` 变换，16 色布料
  按 ``DyeColor`` 染色；IR 不含方块实体图案 NBT，只显示底色；
- 头颅 14：骷髅/凋灵骷髅/苦力怕（64×32 生物头层）、僵尸/玩家（64×64 双层头）、龙首、
  猪灵头；地面 ``rotation`` 16 向 / 墙面 ``facing`` 4 向；
- 铜傀儡雕像 8：4 种姿态（standing/sitting/running/star，``copper_golem_pose``）
  × 4 朝向，打蜡复用对应氧化贴图；
- 装饰陶罐：底座 + 四侧默认侧面贴图（IR 不含陶片 NBT），4 个 ``facing``；
- 潮涌核心：未激活壳体（6×6×6，``entity/conduit/base``）；
- 末地传送门 / 末地折跃门：原版 ``AbstractEndPortalRenderer`` 星空间方块（传送门带
  y 0.375/0.75 缩放变换），使用 ``end_portal.png`` 首帧 16×16 平铺；
- 水 / 岩浆：按 ``level`` 0..7 的流体高度 ``(8-level)/9`` 绘制流体方块，水用默认水体
  蓝色染色（0x3F76E4），侧面用流动贴图首帧。

数据来源（本机 ``../26.2`` 为解包后的 Java 26.2 客户端，含 Mojang 映射类文件）：
- 模型几何：用外部反射导出器调用原版模型层 ``create*Layer()`` 并在应用默认姿态后烘焙出
  全部多边形（位置/UV/法线），结果存为 ``tools/data/hardcoded_models.json``；
- 渲染变换与贴图路径：反编译 26.2 的 ``ShulkerBoxRenderer`` / ``BannerRenderer`` /
  ``SkullBlockRenderer`` / ``CopperGolemStatueBlockRenderer`` / ``DecoratedPotRenderer`` /
  ``ConduitRenderer`` / ``TheEndPortalRenderer`` / ``FluidRenderer`` 等确认；
- 箱型 UV 展开另与 MCP 1.8.9 ``ModelBox`` 及实体贴图透明区域核对。

图集 tile 约定：每个四边形面裁片（≤16×16 像素）原样放入 16×16 图集格左上方，其余边缘
像素补齐；顶点 UV 按 ``(原始像素 - 裁片原点) / 16`` 映射并内缩半像素，避免采样串色。
超过 16 像素的贴图面（如旗帜 20×40）自动按网格切分为多个 ≤16 像素的补丁。
"""

from __future__ import annotations

import itertools
import json
import math
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable

import numpy as np

from block_models_baker import BlockModelBaker, shade_index_for_vector

# ---------------------------------------------------------------------------
# 常量与数据
# ---------------------------------------------------------------------------

#: 原版模型层烘焙数据（由反射导出器从 26.2 类文件生成；坐标为模型像素，y 向下）。
_MODEL_DATA_PATH = Path(__file__).resolve().parent / "data" / "hardcoded_models.json"
_MODEL_DATA: dict[str, dict[str, Any]] = json.loads(_MODEL_DATA_PATH.read_text(encoding="utf8"))

#: 各模型层引用的贴图尺寸（像素；UV 归一化值 × 尺寸 = 贴图像素坐标）。
_LAYER_TEXTURE_SIZE: dict[str, tuple[int, int]] = {
    "shulker_box": (64, 64),
    "banner_standing": (64, 64),
    "banner_wall": (64, 64),
    "banner_flag_standing": (64, 64),
    "banner_flag_wall": (64, 64),
    "skull_mob": (64, 32),
    "skull_humanoid": (64, 64),
    "dragon_head": (256, 256),
    "piglin_head": (64, 64),
    "pot_base": (32, 32),
    "pot_sides": (16, 16),
    "conduit_shell": (32, 16),
    "golem_standing": (64, 64),
    "golem_sitting": (64, 64),
    "golem_running": (64, 64),
    "golem_star": (64, 64),
}

#: 图集单格边长（像素，与 build_web_data.ATLAS_TILE_SIZE 一致）。
_TILE_SIZE = 16
_HALF_TEXEL = 0.5 / _TILE_SIZE

#: 染料 16 色的贴图漫反射颜色（原版 ``DyeColor.getTextureDiffuseColor``）。
DYE_COLORS: dict[str, tuple[int, int, int]] = {
    "white": (0xF9, 0xFF, 0xFE),
    "orange": (0xF9, 0x80, 0x1D),
    "magenta": (0xC7, 0x4E, 0xBD),
    "light_blue": (0x3A, 0xB3, 0xDA),
    "yellow": (0xFE, 0xD8, 0x3D),
    "lime": (0x80, 0xC7, 0x1F),
    "pink": (0xF3, 0x8B, 0xAA),
    "gray": (0x47, 0x4F, 0x52),
    "light_gray": (0x9D, 0x9D, 0x97),
    "cyan": (0x16, 0x9C, 0x9C),
    "purple": (0x89, 0x32, 0xB8),
    "blue": (0x3C, 0x44, 0xAA),
    "brown": (0x83, 0x54, 0x32),
    "green": (0x5E, 0x7C, 0x16),
    "red": (0xB0, 0x2E, 0x26),
    "black": (0x1D, 0x1D, 0x21),
}

#: 方块状态 facing → 原版 ``Direction.toYRot()`` 角度（度；南=0、西=90、北=180、东=270）。
FACING_TO_YROT: dict[str, float] = {
    "south": 0.0,
    "west": 90.0,
    "north": 180.0,
    "east": 270.0,
}

_FACING_OPPOSITE = {"north": "south", "south": "north", "east": "west", "west": "east"}
_FACING_STEP: dict[str, tuple[int, int]] = {
    "north": (0, -1),
    "south": (0, 1),
    "east": (1, 0),
    "west": (-1, 0),
}

#: 箱子族方块 → 实体贴图基础名（位于 textures/entity/chest/<skin>.png）。
CHEST_SKINS: dict[str, str] = {
    "chest": "normal",
    "trapped_chest": "trapped",
    "ender_chest": "ender",
    "copper_chest": "copper",
    "exposed_copper_chest": "copper_exposed",
    "weathered_copper_chest": "copper_weathered",
    "oxidized_copper_chest": "copper_oxidized",
    "waxed_copper_chest": "copper",
    "waxed_exposed_copper_chest": "copper_exposed",
    "waxed_weathered_copper_chest": "copper_weathered",
    "waxed_oxidized_copper_chest": "copper_oxidized",
}

CHEST_FACINGS: tuple[str, ...] = ("south", "north", "east", "west")
CHEST_TYPES: tuple[str, ...] = ("single", "left", "right")
_SINGLE_ONLY_CHESTS: frozenset[str] = frozenset({"ender_chest"})

CHEST_FACING_YAW: dict[str, float] = {
    "north": 180.0,
    "south": 0.0,
    "west": 270.0,
    "east": 90.0,
}
CHEST_TEXTURE_SIZE = 64

#: 潜影盒方块 → 贴图基础名（textures/entity/shulker/<skin>.png）。
SHULKER_SKINS: dict[str, str] = {"shulker_box": "shulker"}
SHULKER_SKINS.update({f"{color}_shulker_box": f"shulker_{color}" for color in DYE_COLORS})
SHULKER_FACINGS: tuple[str, ...] = ("up", "down", "north", "south", "east", "west")

#: 头颅方块 → (模型层, 贴图, 贴图尺寸)。
HEAD_BLOCKS: dict[str, tuple[str, str, tuple[int, int]]] = {
    "skeleton_skull": ("skull_mob", "entity/skeleton/skeleton", (64, 32)),
    "wither_skeleton_skull": ("skull_mob", "entity/skeleton/wither_skeleton", (64, 32)),
    "creeper_head": ("skull_mob", "entity/creeper/creeper", (64, 32)),
    "zombie_head": ("skull_humanoid", "entity/zombie/zombie", (64, 64)),
    "player_head": ("skull_humanoid", "entity/player/wide/steve", (64, 64)),
    "dragon_head": ("dragon_head", "entity/enderdragon/dragon", (256, 256)),
    "piglin_head": ("piglin_head", "entity/piglin/piglin", (64, 64)),
}

#: 地面头颅 → 墙面头颅方块 id。
WALL_HEADS: dict[str, str] = {
    "skeleton_skull": "skeleton_wall_skull",
    "wither_skeleton_skull": "wither_skeleton_wall_skull",
    "creeper_head": "creeper_wall_head",
    "zombie_head": "zombie_wall_head",
    "player_head": "player_wall_head",
    "dragon_head": "dragon_wall_head",
    "piglin_head": "piglin_wall_head",
}

#: 铜傀儡雕像方块 → 铜傀儡实体贴图基础名（打蜡复用对应氧化贴图）。
GOLEM_SKINS: dict[str, str] = {
    "copper_golem_statue": "copper_golem",
    "exposed_copper_golem_statue": "copper_golem_exposed",
    "weathered_copper_golem_statue": "copper_golem_weathered",
    "oxidized_copper_golem_statue": "copper_golem_oxidized",
    "waxed_copper_golem_statue": "copper_golem",
    "waxed_exposed_copper_golem_statue": "copper_golem_exposed",
    "waxed_weathered_copper_golem_statue": "copper_golem_weathered",
    "waxed_oxidized_copper_golem_statue": "copper_golem_oxidized",
}

GOLEM_POSES: tuple[str, ...] = ("standing", "sitting", "running", "star")
GOLEM_POSE_LAYERS: dict[str, str] = {
    "standing": "golem_standing",
    "sitting": "golem_sitting",
    "running": "golem_running",
    "star": "golem_star",
}

HORIZONTAL_FACINGS: tuple[str, ...] = ("north", "south", "east", "west")

#: 水默认水体染色（Minecraft 默认群系水色 0x3F76E4）。
WATER_TINT: tuple[float, float, float] = (
    0x3F / 255.0,
    0x76 / 255.0,
    0xE4 / 255.0,
)

#: 流体 level 0..7 的像素高度：ownHeight = (8 - level) / 9 格（FlowingFluid/FluidRenderer）。
FLUID_LEVEL_HEIGHTS_PX: tuple[float, ...] = tuple(
    16.0 * (8 - level) / 9.0 for level in range(8)
)

# ---------------------------------------------------------------------------
# 基础数据结构
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class RawQuad:
    """待写入 GBM1 的一个四边形。"""

    tile: int
    shade: int
    #: 4 个顶点：(x, y, z 像素坐标, tile 内 uv 0..1)
    vertices: tuple[tuple[float, float, float, float, float], ...]


#: 面贴图提供器：给定贴图相对路径（相对 textures/，不含 .png）、原贴图像素矩形
#: (u1, v1, u2, v2) 与可选 RGB 染色倍率，返回 (tile 索引, 裁剪原点 x, y, 裁剪宽, 高)；
#: 贴图缺失返回 None。裁剪尺寸不超过 16×16 像素。
FaceTileProvider = Callable[
    [str, float, float, float, float, "tuple[float, float, float] | None"],
    tuple[int, int, int, int, int] | None,
]


@dataclass(frozen=True)
class BoxSpec:
    """箱子长方体的一个部件（像素坐标，模型内 y 向上）。"""

    name: str
    tex_offs: tuple[int, int]
    origin: tuple[float, float, float]
    size: tuple[float, float, float]
    cull_faces: frozenset[str] = frozenset()


# ---------------------------------------------------------------------------
# 仿射变换（4×4 矩阵，作用在模型像素坐标上）
# ---------------------------------------------------------------------------


def _translate(x: float, y: float, z: float) -> np.ndarray:
    m = np.eye(4)
    m[:3, 3] = (x, y, z)
    return m


def _scale(x: float, y: float, z: float) -> np.ndarray:
    m = np.eye(4)
    m[0, 0], m[1, 1], m[2, 2] = x, y, z
    return m


def _rot_x(deg: float) -> np.ndarray:
    rad = math.radians(deg)
    c, s = math.cos(rad), math.sin(rad)
    m = np.eye(4)
    m[1, 1], m[1, 2], m[2, 1], m[2, 2] = c, -s, s, c
    return m


def _rot_y(deg: float) -> np.ndarray:
    rad = math.radians(deg)
    c, s = math.cos(rad), math.sin(rad)
    m = np.eye(4)
    m[0, 0], m[0, 2], m[2, 0], m[2, 2] = c, s, -s, c
    return m


def _rot_z(deg: float) -> np.ndarray:
    rad = math.radians(deg)
    c, s = math.cos(rad), math.sin(rad)
    m = np.eye(4)
    m[0, 0], m[0, 1], m[1, 0], m[1, 1] = c, -s, s, c
    return m


def _apply_point(matrix: np.ndarray, point: Any) -> np.ndarray:
    p = np.asarray(point, dtype=float)
    return matrix[:3, :3] @ p + matrix[:3, 3]


def _apply_normal(matrix: np.ndarray, normal: Any) -> np.ndarray:
    n = matrix[:3, :3] @ np.asarray(normal, dtype=float)
    length = float(np.linalg.norm(n))
    if length < 1e-9:
        return n
    return n / length


# ---------------------------------------------------------------------------
# 图集 UV 映射与四边形切分
# ---------------------------------------------------------------------------


def _tile_uv(pixel_u: float, pixel_v: float, info: tuple[int, int, int, int, int]) -> tuple[float, float]:
    """把原贴图像素坐标映射到裁片 tile 内 UV（内缩半像素防串色）。"""
    _tile, ox, oy, cw, ch = info
    u = min(max((pixel_u - ox) / _TILE_SIZE, _HALF_TEXEL), (cw - 0.5) / _TILE_SIZE)
    v = min(max((pixel_v - oy) / _TILE_SIZE, _HALF_TEXEL), (ch - 0.5) / _TILE_SIZE)
    return u, v


def _emit_quad(
    positions: list[np.ndarray],
    uvs_px: list[tuple[float, float]],
    shade: int,
    texture_rel: str,
    tint: tuple[float, float, float] | None,
    face_tile: FaceTileProvider,
    out: list[RawQuad],
) -> bool:
    """把一个任意四边形按 UV 尺寸切分为 ≤16 像素补丁并写入 ``out``；贴图缺失返回 False。"""
    p0, p1, p2, p3 = positions
    uv = [np.asarray(uv_px, dtype=float) for uv_px in uvs_px]
    # UV 沿 s（p0→p1）与 t（p0→p3）方向的像素跨度（取对边最大值）
    len_s = max(float(np.linalg.norm(uv[1] - uv[0])), float(np.linalg.norm(uv[2] - uv[3])))
    len_t = max(float(np.linalg.norm(uv[3] - uv[0])), float(np.linalg.norm(uv[2] - uv[1])))
    ns = max(1, int(math.ceil(len_s / _TILE_SIZE - 1e-6)))
    nt = max(1, int(math.ceil(len_t / _TILE_SIZE - 1e-6)))

    pos_arr = [p0, p1, p2, p3]

    def bilinear(arr: list[Any], s: float, t: float) -> Any:
        return (1 - s) * (1 - t) * arr[0] + s * (1 - t) * arr[1] + s * t * arr[2] + (1 - s) * t * arr[3]

    for i in range(ns):
        s0, s1 = i / ns, (i + 1) / ns
        for j in range(nt):
            t0, t1 = j / nt, (j + 1) / nt
            patch_pos = [
                bilinear(pos_arr, s0, t0),
                bilinear(pos_arr, s1, t0),
                bilinear(pos_arr, s1, t1),
                bilinear(pos_arr, s0, t1),
            ]
            patch_uv = [
                bilinear(uv, s0, t0),
                bilinear(uv, s1, t0),
                bilinear(uv, s1, t1),
                bilinear(uv, s0, t1),
            ]
            umin = min(float(u[0]) for u in patch_uv)
            umax = max(float(u[0]) for u in patch_uv)
            vmin = min(float(u[1]) for u in patch_uv)
            vmax = max(float(u[1]) for u in patch_uv)
            info = face_tile(texture_rel, umin, vmin, umax, vmax, tint)
            if info is None:
                return False
            vertices: list[tuple[float, float, float, float, float]] = []
            for pos, (pu, pv) in zip(patch_pos, patch_uv):
                tu, tv = _tile_uv(float(pu), float(pv), info)
                vertices.append((float(pos[0]), float(pos[1]), float(pos[2]), tu, tv))
            out.append(RawQuad(tile=info[0], shade=shade, vertices=tuple(vertices)))
    return True


#: 导出数据中 UV 保留 5 位小数，换算到像素后与整数像素的误差上限（像素）。
#: 实体模型 UV 均落在整数像素网格上，先吸附回整数避免裁片向多/向少取整 1 像素。
_UV_SNAP_PX = 0.01


def _snap_pixel(value: float) -> float:
    """把接近整数的 UV 像素坐标吸附为整数（消除 5 位小数的舍入误差）。"""
    rounded = round(value)
    return float(rounded) if abs(value - rounded) <= _UV_SNAP_PX else value


def _layer_quads(
    layer: str,
    texture_rel: str,
    transform: np.ndarray,
    tint: tuple[float, float, float] | None,
    face_tile: FaceTileProvider,
    out: list[RawQuad],
) -> bool:
    """把烘焙出的一个模型层多边形集合经世界变换写入 ``out``。"""
    tex_w, tex_h = _LAYER_TEXTURE_SIZE[layer]
    for poly in _MODEL_DATA[layer]["polys"]:
        pts = [np.asarray(v[:3], dtype=float) for v in poly["v"]]
        cross = np.cross(pts[1] - pts[0], pts[3] - pts[0])
        if float(np.linalg.norm(cross)) < 1e-4:
            continue  # 退化的零面积面（如陶罐 0 厚度平面的侧面）
        normal = _apply_normal(transform, poly["n"])
        shade = shade_index_for_vector((float(normal[0]), float(normal[1]), float(normal[2])))
        world_pos = [_apply_point(transform, p) for p in pts]
        uv_px = [
            (_snap_pixel(float(v[3]) * tex_w), _snap_pixel(float(v[4]) * tex_h))
            for v in poly["v"]
        ]
        if not _emit_quad(world_pos, uv_px, shade, texture_rel, tint, face_tile, out):
            return False
    return True


def _metadata_entry(ids: list[int], keys: list[str], values: dict[str, list[str]]) -> dict[str, Any]:
    """通用硬编码状态选择条目：``h.k`` 为状态键，``h.v`` 为各键取值，``h.ids`` 按混合进制对齐。"""
    return {"h": {"k": list(keys), "v": {k: list(values[k]) for k in keys}, "ids": list(ids)}}


def _bake_state_lists(
    baker: BlockModelBaker,
    keys: list[str],
    values: dict[str, list[str]],
    make_quads: Callable[[dict[str, str]], list[RawQuad] | None],
    cache_key: tuple[Any, ...],
) -> list[int] | None:
    """遍历状态取值笛卡尔积（第一个键为高位）生成 list id 列表；贴图缺失返回 None。"""
    ids: list[int] = []
    for combo in itertools.product(*(values[k] for k in keys)):
        states = dict(zip(keys, combo))
        quads = make_quads(states)
        if quads is None:
            return None
        if not quads:
            ids.append(baker.list_id(()))
            continue
        part_id = baker.add_quad_part(cache_key + (tuple(combo),), quads)
        ids.append(baker.list_id((part_id,)))
    return ids


# ---------------------------------------------------------------------------
# 箱子族（手写箱型 UV，原版 ChestModel 参数）
# ---------------------------------------------------------------------------

_FACE_NORMALS: dict[str, tuple[float, float, float]] = {
    "east": (1.0, 0.0, 0.0),
    "west": (-1.0, 0.0, 0.0),
    "up": (0.0, 1.0, 0.0),
    "down": (0.0, -1.0, 0.0),
    "south": (0.0, 0.0, 1.0),
    "north": (0.0, 0.0, -1.0),
}


def chest_boxes(chest_type: str) -> list[BoxSpec]:
    """返回指定箱型的原版箱体/箱盖/锁扣长方体（数值来自 ``ChestModel``）。"""
    if chest_type == "single":
        return [
            BoxSpec("body", (0, 19), (1.0, 0.0, 1.0), (14.0, 10.0, 14.0)),
            BoxSpec("lid", (0, 0), (1.0, 9.0, 1.0), (14.0, 5.0, 14.0)),
            BoxSpec("lock", (0, 0), (7.0, 7.0, 15.0), (2.0, 4.0, 1.0)),
        ]
    if chest_type == "left":
        cull = frozenset({"west"})
        return [
            BoxSpec("body", (0, 19), (0.0, 0.0, 1.0), (15.0, 10.0, 14.0), cull),
            BoxSpec("lid", (0, 0), (0.0, 9.0, 1.0), (15.0, 5.0, 14.0), cull),
            BoxSpec("lock", (0, 0), (0.0, 7.0, 15.0), (1.0, 4.0, 1.0), cull),
        ]
    if chest_type == "right":
        cull = frozenset({"east"})
        return [
            BoxSpec("body", (0, 19), (1.0, 0.0, 1.0), (15.0, 10.0, 14.0), cull),
            BoxSpec("lid", (0, 0), (1.0, 9.0, 1.0), (15.0, 5.0, 14.0), cull),
            BoxSpec("lock", (0, 0), (15.0, 7.0, 15.0), (1.0, 4.0, 1.0), cull),
        ]
    raise ValueError(f"unknown chest type: {chest_type}")


def _box_faces(
    box: BoxSpec,
) -> list[tuple[str, tuple[tuple[float, float, float], ...], tuple[int, int, int, int], tuple[tuple[int, int], ...]]]:
    """按原版箱型 UV 展开生成一个长方体的六个面（布局同 MCP 1.8.9 ``ModelBox``）。

    返回 (面名, 4 顶点模型像素坐标, 贴图矩形 (u1,v1,u2,v2), 4 顶点贴图像素坐标)。
    前五个面为 a→(u2,v1)、b→(u1,v1)、c→(u1,v2)、d→(u2,v2)，顶面按原版实现 v 方向对调。
    """
    u, v = box.tex_offs
    x1, y1, z1 = box.origin
    raw_w, raw_h, raw_d = box.size
    w = int(round(raw_w))
    h = int(round(raw_h))
    d = int(round(raw_d))
    x2, y2, z2 = x1 + raw_w, y1 + raw_h, z1 + raw_d

    def p(x: float, y: float, z: float) -> tuple[float, float, float]:
        return (x, y, z)

    specs = [
        ("east", (p(x2, y1, z2), p(x2, y1, z1), p(x2, y2, z1), p(x2, y2, z2)),
         (u + d + w, v + d, u + d + w + d, v + d + h)),
        ("west", (p(x1, y1, z1), p(x1, y1, z2), p(x1, y2, z2), p(x1, y2, z1)),
         (u, v + d, u + d, v + d + h)),
        ("down", (p(x2, y1, z2), p(x1, y1, z2), p(x1, y1, z1), p(x2, y1, z1)),
         (u + d, v, u + d + w, v + d)),
        ("up", (p(x2, y2, z1), p(x1, y2, z1), p(x1, y2, z2), p(x2, y2, z2)),
         (u + d + w, v, u + d + w + w, v + d)),
        ("north", (p(x2, y1, z1), p(x1, y1, z1), p(x1, y2, z1), p(x2, y2, z1)),
         (u + d, v + d, u + d + w, v + d + h)),
        ("south", (p(x1, y1, z2), p(x2, y1, z2), p(x2, y2, z2), p(x1, y2, z2)),
         (u + d + w + d, v + d, u + d + w + d + w, v + d + h)),
    ]

    faces = []
    for face_name, corners, (u1, v1, u2, v2) in specs:
        if face_name == "up":
            uv_pixels = ((u2, v2), (u1, v2), (u1, v1), (u2, v1))
        else:
            uv_pixels = ((u2, v1), (u1, v1), (u1, v2), (u2, v2))
        faces.append((face_name, corners, (u1, v1, u2, v2), uv_pixels))
    return faces


def _yaw_trig(yaw_deg: float) -> tuple[int, int]:
    radians = yaw_deg * math.pi / 180.0
    return int(round(math.cos(radians))), int(round(math.sin(radians)))


def _rotate_point_yaw(point: tuple[float, float, float], yaw_deg: float) -> tuple[float, float, float]:
    """绕方块中心 (8, *, 8) 按 yaw 旋转（y 向上右手系）。"""
    if yaw_deg == 0.0:
        return point
    cos, sin = _yaw_trig(yaw_deg)
    x, y, z = point
    dx = x - 8.0
    dz = z - 8.0
    return (8.0 + dx * cos + dz * sin, y, 8.0 - dx * sin + dz * cos)


def _rotate_vector_yaw(vector: tuple[float, float, float], yaw_deg: float) -> tuple[float, float, float]:
    if yaw_deg == 0.0:
        return vector
    cos, sin = _yaw_trig(yaw_deg)
    x, y, z = vector
    return (x * cos + z * sin, y, -x * sin + z * cos)


def chest_quads(
    texture_rel: str,
    chest_type: str,
    facing: str,
    face_tile: FaceTileProvider,
) -> list[RawQuad] | None:
    """生成一个箱子（指定箱型/朝向）的四边形；贴图缺失返回 None。"""
    yaw = CHEST_FACING_YAW[facing]
    quads: list[RawQuad] = []
    for box in chest_boxes(chest_type):
        for face_name, corners, rect, uv_pixels in _box_faces(box):
            if face_name in box.cull_faces:
                continue
            info = face_tile(
                texture_rel, float(rect[0]), float(rect[1]), float(rect[2]), float(rect[3]), None
            )
            if info is None:
                return None
            rotated_normal = _rotate_vector_yaw(_FACE_NORMALS[face_name], yaw)
            shade = shade_index_for_vector(rotated_normal)
            vertices = []
            for corner, (uv_x, uv_y) in zip(corners, uv_pixels):
                rx, ry, rz = _rotate_point_yaw(corner, yaw)
                tu, tv = _tile_uv(float(uv_x), float(uv_y), info)
                vertices.append((rx, ry, rz, tu, tv))
            quads.append(RawQuad(tile=info[0], shade=shade, vertices=tuple(vertices)))
    return quads


def bake_chest_family(baker: BlockModelBaker, face_tile: FaceTileProvider) -> dict[str, dict[str, Any]]:
    """烘焙箱子族 11 个方块（状态键：type、facing）。"""
    entries: dict[str, dict[str, Any]] = {}
    keys = ["type", "facing"]
    values = {"type": list(CHEST_TYPES), "facing": list(CHEST_FACINGS)}
    for short_id, skin in CHEST_SKINS.items():
        types = ("single",) if short_id in _SINGLE_ONLY_CHESTS else CHEST_TYPES
        ids: list[int] = []
        for combo in itertools.product(*(values[k] for k in keys)):
            states = dict(zip(keys, combo))
            chest_type = states["type"] if states["type"] in types else "single"
            suffix = "" if chest_type == "single" else f"_{chest_type}"
            quads = chest_quads(
                f"entity/chest/{skin}{suffix}", chest_type, states["facing"], face_tile
            )
            if quads is None:
                ids = []
                break
            part_id = baker.add_quad_part(
                ("hardcoded_chest", short_id, states["type"], states["facing"]), quads
            )
            ids.append(baker.list_id((part_id,)))
        if ids:
            entries[short_id] = _metadata_entry(ids, keys, values)
    return entries


# ---------------------------------------------------------------------------
# 潜影盒
# ---------------------------------------------------------------------------


def _shulker_direction_matrix(facing: str) -> np.ndarray:
    """原版 ``Direction.getRotation()``（rotationXYZ(x,y,z) = Rx·Ry·Rz）。"""
    if facing == "up":
        return np.eye(4)
    if facing == "down":
        return _rot_x(180.0)
    rx = _rot_x(90.0)
    if facing == "north":
        return rx @ _rot_z(180.0)
    if facing == "south":
        return rx
    if facing == "west":
        return rx @ _rot_z(90.0)
    if facing == "east":
        return rx @ _rot_z(-90.0)
    raise ValueError(f"unknown shulker facing: {facing}")


def shulker_transform(facing: str) -> np.ndarray:
    """``ShulkerBoxRenderer.createModelTransform``：平移 0.5/缩放 0.9995/朝向旋转/翻转。"""
    return (
        _translate(8.0, 8.0, 8.0)
        @ _scale(0.9995, 0.9995, 0.9995)
        @ _shulker_direction_matrix(facing)
        @ _scale(1.0, -1.0, -1.0)
        @ _translate(0.0, -16.0, 0.0)
    )


def bake_shulker_blocks(baker: BlockModelBaker, face_tile: FaceTileProvider) -> dict[str, dict[str, Any]]:
    """烘焙 17 个潜影盒（状态键：facing 6 朝向）。"""
    keys = ["facing"]
    values = {"facing": list(SHULKER_FACINGS)}
    entries: dict[str, dict[str, Any]] = {}
    for short_id, skin in SHULKER_SKINS.items():
        texture_rel = f"entity/shulker/{skin}"

        def make_quads(states: dict[str, str], _tex: str = texture_rel) -> list[RawQuad] | None:
            quads: list[RawQuad] = []
            ok = _layer_quads(
                "shulker_box", _tex, shulker_transform(states["facing"]), None, face_tile, quads
            )
            return quads if ok else None

        ids = _bake_state_lists(baker, keys, values, make_quads, ("hardcoded_shulker", short_id))
        if ids:
            entries[short_id] = _metadata_entry(ids, keys, values)
    return entries


# ---------------------------------------------------------------------------
# 旗帜（IR 无方块实体图案 NBT，只渲染底色）
# ---------------------------------------------------------------------------


def _banner_transform(angle_deg: float) -> np.ndarray:
    # 原版 Transformation：translation(0.5,0,0.5) · rotateY(-angle) · scale(2/3,-2/3,-2/3)
    return _translate(8.0, 0.0, 8.0) @ _rot_y(-angle_deg) @ _scale(2.0 / 3.0, -2.0 / 3.0, -2.0 / 3.0)


def bake_banner_blocks(baker: BlockModelBaker, face_tile: FaceTileProvider) -> dict[str, dict[str, Any]]:
    """烘焙 16 色站立旗帜（rotation 0..15）与 16 色墙旗（facing 4 向）。"""
    entries: dict[str, dict[str, Any]] = {}
    wood_tex = "entity/banner/banner_base"
    cloth_tex = "entity/banner/base"
    for color, rgb in DYE_COLORS.items():
        tint = (rgb[0] / 255.0, rgb[1] / 255.0, rgb[2] / 255.0)

        # ---- 站立旗帜：rotation 0..15 ----
        keys_standing = ["rotation"]
        values_standing = {"rotation": [str(i) for i in range(16)]}

        def make_standing(
            states: dict[str, str],
            _tint: tuple[float, float, float] = tint,
        ) -> list[RawQuad] | None:
            angle = float(int(states["rotation"])) * 22.5
            transform = _banner_transform(angle)
            quads: list[RawQuad] = []
            if not _layer_quads("banner_standing", wood_tex, transform, None, face_tile, quads):
                return None
            if not _layer_quads("banner_flag_standing", cloth_tex, transform, _tint, face_tile, quads):
                return None
            return quads

        standing_id = f"{color}_banner"
        ids = _bake_state_lists(
            baker, keys_standing, values_standing, make_standing, ("hardcoded_banner", standing_id)
        )
        if ids:
            entries[standing_id] = _metadata_entry(ids, keys_standing, values_standing)

        # ---- 墙旗：facing 4 向 ----
        keys_wall = ["facing"]
        values_wall = {"facing": list(HORIZONTAL_FACINGS)}

        def make_wall(
            states: dict[str, str],
            _tint: tuple[float, float, float] = tint,
        ) -> list[RawQuad] | None:
            angle = FACING_TO_YROT[states["facing"]]
            transform = _banner_transform(angle)
            quads: list[RawQuad] = []
            if not _layer_quads("banner_wall", wood_tex, transform, None, face_tile, quads):
                return None
            if not _layer_quads("banner_flag_wall", cloth_tex, transform, _tint, face_tile, quads):
                return None
            return quads

        wall_id = f"{color}_wall_banner"
        ids = _bake_state_lists(
            baker, keys_wall, values_wall, make_wall, ("hardcoded_banner", wall_id)
        )
        if ids:
            entries[wall_id] = _metadata_entry(ids, keys_wall, values_wall)
    return entries


# ---------------------------------------------------------------------------
# 头颅 / 骷髅
# ---------------------------------------------------------------------------


def _head_ground_transform(rotation: int) -> np.ndarray:
    # 原版 createGroundTransformation：T(0.5,0,0.5) · rotateY(-segment*22.5°) · scale(-1,-1,1)
    return _translate(8.0, 0.0, 8.0) @ _rot_y(-rotation * 22.5) @ _scale(-1.0, -1.0, 1.0)


def _head_wall_transform(facing: str) -> np.ndarray:
    # 原版 createWallTransformation：T(0.5-step*0.25, 0.25, 0.5-step*0.25)
    #   · rotateY(-opposite.toYRot()) · scale(-1,-1,1)
    dx, dz = _FACING_STEP[facing]
    opposite = _FACING_OPPOSITE[facing]
    return (
        _translate(8.0 - 4.0 * dx, 4.0, 8.0 - 4.0 * dz)
        @ _rot_y(-FACING_TO_YROT[opposite])
        @ _scale(-1.0, -1.0, 1.0)
    )


def bake_head_blocks(baker: BlockModelBaker, face_tile: FaceTileProvider) -> dict[str, dict[str, Any]]:
    """烘焙 7 种地面头颅（rotation 16 向）与 7 种墙面头颅（facing 4 向）。"""
    entries: dict[str, dict[str, Any]] = {}
    for base_id, (layer, texture_rel, _size) in HEAD_BLOCKS.items():

        def make_ground(
            states: dict[str, str],
            _layer: str = layer,
            _tex: str = texture_rel,
        ) -> list[RawQuad] | None:
            transform = _head_ground_transform(int(states["rotation"]))
            quads: list[RawQuad] = []
            return quads if _layer_quads(_layer, _tex, transform, None, face_tile, quads) else None

        keys_g = ["rotation"]
        values_g = {"rotation": [str(i) for i in range(16)]}
        ids = _bake_state_lists(baker, keys_g, values_g, make_ground, ("hardcoded_head", base_id))
        if ids:
            entries[base_id] = _metadata_entry(ids, keys_g, values_g)

        wall_id = WALL_HEADS[base_id]

        def make_wall(
            states: dict[str, str],
            _layer: str = layer,
            _tex: str = texture_rel,
        ) -> list[RawQuad] | None:
            transform = _head_wall_transform(states["facing"])
            quads: list[RawQuad] = []
            return quads if _layer_quads(_layer, _tex, transform, None, face_tile, quads) else None

        keys_w = ["facing"]
        values_w = {"facing": list(HORIZONTAL_FACINGS)}
        ids = _bake_state_lists(baker, keys_w, values_w, make_wall, ("hardcoded_head", wall_id))
        if ids:
            entries[wall_id] = _metadata_entry(ids, keys_w, values_w)
    return entries


# ---------------------------------------------------------------------------
# 铜傀儡雕像
# ---------------------------------------------------------------------------


def _golem_transform(facing: str) -> np.ndarray:
    # 原版 T(0.5,0,0.5) · rotateY(-facing.getOpposite().toYRot())
    opposite = _FACING_OPPOSITE[facing]
    return _translate(8.0, 0.0, 8.0) @ _rot_y(-FACING_TO_YROT[opposite])


def bake_golem_statue_blocks(baker: BlockModelBaker, face_tile: FaceTileProvider) -> dict[str, dict[str, Any]]:
    """烘焙 8 个铜傀儡雕像（facing 4 向 × copper_golem_pose 4 姿态）。"""
    keys = ["facing", "copper_golem_pose"]
    values = {
        "facing": list(HORIZONTAL_FACINGS),
        "copper_golem_pose": list(GOLEM_POSES),
    }
    entries: dict[str, dict[str, Any]] = {}
    for short_id, skin in GOLEM_SKINS.items():
        texture_rel = f"entity/copper_golem/{skin}"

        def make_quads(
            states: dict[str, str],
            _tex: str = texture_rel,
        ) -> list[RawQuad] | None:
            layer = GOLEM_POSE_LAYERS[states["copper_golem_pose"]]
            quads: list[RawQuad] = []
            ok = _layer_quads(layer, _tex, _golem_transform(states["facing"]), None, face_tile, quads)
            return quads if ok else None

        ids = _bake_state_lists(baker, keys, values, make_quads, ("hardcoded_golem", short_id))
        if ids:
            entries[short_id] = _metadata_entry(ids, keys, values)
    return entries


# ---------------------------------------------------------------------------
# 装饰陶罐 / 潮涌核心
# ---------------------------------------------------------------------------


def bake_decorated_pot(baker: BlockModelBaker, face_tile: FaceTileProvider) -> dict[str, dict[str, Any]]:
    """装饰陶罐：IR 不含陶片 NBT，四侧统一使用默认侧面贴图。"""
    keys = ["facing"]
    values = {"facing": list(HORIZONTAL_FACINGS)}

    def make_quads(states: dict[str, str]) -> list[RawQuad] | None:
        angle = 180.0 - FACING_TO_YROT[states["facing"]]
        transform = _translate(8.0, 8.0, 8.0) @ _rot_y(angle) @ _translate(-8.0, -8.0, -8.0)
        quads: list[RawQuad] = []
        if not _layer_quads(
            "pot_base", "entity/decorated_pot/decorated_pot_base", transform, None, face_tile, quads
        ):
            return None
        if not _layer_quads(
            "pot_sides", "entity/decorated_pot/decorated_pot_side", transform, None, face_tile, quads
        ):
            return None
        return quads

    ids = _bake_state_lists(baker, keys, values, make_quads, ("hardcoded_pot",))
    return {"decorated_pot": _metadata_entry(ids, keys, values)} if ids else {}


def bake_conduit(baker: BlockModelBaker, face_tile: FaceTileProvider) -> dict[str, dict[str, Any]]:
    """潮涌核心：未激活壳体（6×6×6）居中于方块中心。"""
    quads: list[RawQuad] = []
    ok = _layer_quads(
        "conduit_shell", "entity/conduit/base", _translate(8.0, 8.0, 8.0), None, face_tile, quads
    )
    if not ok:
        return {}
    part_id = baker.add_quad_part(("hardcoded_conduit",), quads)
    return {"conduit": _metadata_entry([baker.list_id((part_id,))], [], {})}


# ---------------------------------------------------------------------------
# 末地传送门 / 末地折跃门
# ---------------------------------------------------------------------------

_CUBE_FACE_CORNERS: dict[str, tuple[tuple[float, float, float], ...]] = {
    "north": ((1, 1, 0), (0, 1, 0), (0, 0, 0), (1, 0, 0)),
    "south": ((0, 1, 1), (1, 1, 1), (1, 0, 1), (0, 0, 1)),
    "east": ((1, 1, 1), (1, 1, 0), (1, 0, 0), (1, 0, 1)),
    "west": ((0, 1, 0), (0, 1, 1), (0, 0, 1), (0, 0, 0)),
    "up": ((0, 1, 0), (1, 1, 0), (1, 1, 1), (0, 1, 1)),
    "down": ((0, 0, 1), (1, 0, 1), (1, 0, 0), (0, 0, 0)),
}


def _starfield_cube_quads(
    bounds: tuple[float, float, float, float, float, float],
    face_tile: FaceTileProvider,
) -> list[RawQuad] | None:
    """末地星空调色方块：每个面用 16×16 个 16px 贴图补丁铺满 ``end_portal.png``（256×256），
    满亮（无方向明暗）。"""
    x0, y0, z0, x1, y1, z1 = bounds
    quads: list[RawQuad] = []
    grid = 16
    cell = 256 // grid  # 16px

    def bilinear(arr: list[np.ndarray], s: float, t: float) -> np.ndarray:
        return (1 - s) * (1 - t) * arr[0] + s * (1 - t) * arr[1] + s * t * arr[2] + (1 - s) * t * arr[3]

    # end_portal.png 整体极暗（平均亮度 3/255），略提蓝色增益以保留星点
    tint = (1.15, 0.95, 2.1)
    tiles: dict[tuple[int, int], tuple[int, int, int, int, int]] = {}
    for face_name, corners in _CUBE_FACE_CORNERS.items():
        base: list[np.ndarray] = []
        for cx, cy, cz in corners:
            base.append(np.array([
                x0 + (x1 - x0) * cx,
                y0 + (y1 - y0) * cy,
                z0 + (z1 - z0) * cz,
            ]))
        # 绕序与朝外法线一致（体素化器只取内侧一层体素）
        cross_v = np.cross(base[1] - base[0], base[3] - base[0])
        if float(np.dot(cross_v, np.asarray(_FACE_NORMALS[face_name], dtype=float))) < 0.0:
            base = [base[0], base[3], base[2], base[1]]
        for i in range(grid):
            s0, s1 = i / grid, (i + 1) / grid
            for j in range(grid):
                t0, t1 = j / grid, (j + 1) / grid
                key = (i, j)
                info = tiles.get(key)
                if info is None:
                    info = face_tile(
                        "entity/end_portal/end_portal",
                        i * cell,
                        j * cell,
                        (i + 1) * cell,
                        (j + 1) * cell,
                        tint,
                    )
                    if info is None:
                        return None
                    tiles[key] = info
                pos = [
                    bilinear(base, s0, t0),
                    bilinear(base, s1, t0),
                    bilinear(base, s1, t1),
                    bilinear(base, s0, t1),
                ]
                uv = [(0.0, 0.0), (16.0, 0.0), (16.0, 16.0), (0.0, 16.0)]
                vertices = []
                for p, (pu, pv) in zip(pos, uv):
                    tu, tv = _tile_uv(pu, pv, info)
                    vertices.append((float(p[0]), float(p[1]), float(p[2]), tu, tv))
                quads.append(RawQuad(tile=info[0], shade=3, vertices=tuple(vertices)))
    return quads


def bake_portal_blocks(baker: BlockModelBaker, face_tile: FaceTileProvider) -> dict[str, dict[str, Any]]:
    """末地传送门（y 0.375..0.75 薄层）与末地折跃门（整格）。"""
    entries: dict[str, dict[str, Any]] = {}
    portal_quads = _starfield_cube_quads((0.0, 6.0, 0.0, 16.0, 12.0, 16.0), face_tile)
    if portal_quads:
        part_id = baker.add_quad_part(("hardcoded_end_portal",), portal_quads)
        entries["end_portal"] = _metadata_entry([baker.list_id((part_id,))], [], {})
    gateway_quads = _starfield_cube_quads((0.0, 0.0, 0.0, 16.0, 16.0, 16.0), face_tile)
    if gateway_quads:
        part_id = baker.add_quad_part(("hardcoded_end_gateway",), gateway_quads)
        entries["end_gateway"] = _metadata_entry([baker.list_id((part_id,))], [], {})
    return entries


# ---------------------------------------------------------------------------
# 水 / 岩浆
# ---------------------------------------------------------------------------


def _fluid_quads(
    height_px: float,
    still_tex: str,
    flow_tex: str,
    tint: tuple[float, float, float] | None,
    face_tile: FaceTileProvider,
) -> list[RawQuad] | None:
    """流体方块：顶/底面用静止贴图，侧面用流动贴图，高度按 level 计算。"""
    still = face_tile(still_tex, 0, 0, 16, 16, tint)
    flow = face_tile(flow_tex, 0, 0, 16, 16, tint)
    if still is None or flow is None:
        return None
    x0, x1, z0, z1 = 0.0, 16.0, 0.0, 16.0
    y0, y1 = 0.0, height_px
    quads: list[RawQuad] = []

    def add_quad(
        positions: list[tuple[float, float, float]],
        info: tuple[int, int, int, int, int],
        shade: int,
        normal: tuple[float, float, float],
    ) -> None:
        uv_corners = [(0.0, 0.0), (16.0, 0.0), (16.0, 16.0), (0.0, 16.0)]
        # 保证四边形绕序与朝外法线一致（cross(p1-p0, p3-p0) ∥ normal），
        # 体素化器据此只取盒内一侧的一层体素。
        p0, p1, p2, p3 = (np.asarray(pos, dtype=float) for pos in positions)
        if float(np.dot(np.cross(p1 - p0, p3 - p0), np.asarray(normal, dtype=float))) < 0.0:
            positions = [positions[0], positions[3], positions[2], positions[1]]
            uv_corners = [uv_corners[0], uv_corners[3], uv_corners[2], uv_corners[1]]
        vertices = []
        for (px, py, pz), (pu, pv) in zip(positions, uv_corners):
            tu, tv = _tile_uv(pu, pv, info)
            vertices.append((px, py, pz, tu, tv))
        quads.append(RawQuad(tile=info[0], shade=shade, vertices=tuple(vertices)))

    # 顶面 / 底面
    add_quad([(x0, y1, z0), (x1, y1, z0), (x1, y1, z1), (x0, y1, z1)], still, 3, (0.0, 1.0, 0.0))
    add_quad([(x0, y0, z1), (x1, y0, z1), (x1, y0, z0), (x0, y0, z0)], still, 0, (0.0, -1.0, 0.0))
    # 四个侧面：east/west 明暗 1，north/south 明暗 2
    add_quad([(x1, y1, z1), (x1, y1, z0), (x1, y0, z0), (x1, y0, z1)], flow, 1, (1.0, 0.0, 0.0))  # east
    add_quad([(x0, y1, z0), (x0, y1, z1), (x0, y0, z1), (x0, y0, z0)], flow, 1, (-1.0, 0.0, 0.0))  # west
    add_quad([(x1, y1, z0), (x0, y1, z0), (x0, y0, z0), (x1, y0, z0)], flow, 2, (0.0, 0.0, -1.0))  # north
    add_quad([(x0, y1, z1), (x1, y1, z1), (x1, y0, z1), (x0, y0, z1)], flow, 2, (0.0, 0.0, 1.0))  # south
    return quads


def bake_fluid_blocks(baker: BlockModelBaker, face_tile: FaceTileProvider) -> dict[str, dict[str, Any]]:
    """水 / 岩浆：按 level 0..7 的流体高度渲染，8..15（下落）复用满高模型。"""
    fluids = {
        "water": ("block/water_still", "block/water_flow", WATER_TINT),
        "lava": ("block/lava_still", "block/lava_flow", None),
    }
    keys = ["level"]
    values = {"level": [str(i) for i in range(16)]}
    entries: dict[str, dict[str, Any]] = {}
    for short_id, (still_tex, flow_tex, tint) in fluids.items():
        level_list_ids: dict[int, int] = {}
        ok = True
        for level in range(8):
            quads = _fluid_quads(FLUID_LEVEL_HEIGHTS_PX[level], still_tex, flow_tex, tint, face_tile)
            if quads is None:
                ok = False
                break
            part_id = baker.add_quad_part(("hardcoded_fluid", short_id, level), quads)
            level_list_ids[level] = baker.list_id((part_id,))
        if not ok:
            continue
        ids = [level_list_ids[level if level < 8 else 0] for level in range(16)]
        entries[short_id] = _metadata_entry(ids, keys, values)
    return entries


# ---------------------------------------------------------------------------
# 总入口
# ---------------------------------------------------------------------------


def bake_all_hardcoded(baker: BlockModelBaker, face_tile: FaceTileProvider) -> dict[str, dict[str, Any]]:
    """烘焙全部原版硬编码方块，返回 ``block_models.json`` 的 blocks 条目。"""
    entries: dict[str, dict[str, Any]] = {}
    entries.update(bake_chest_family(baker, face_tile))
    entries.update(bake_shulker_blocks(baker, face_tile))
    entries.update(bake_banner_blocks(baker, face_tile))
    entries.update(bake_head_blocks(baker, face_tile))
    entries.update(bake_golem_statue_blocks(baker, face_tile))
    entries.update(bake_decorated_pot(baker, face_tile))
    entries.update(bake_conduit(baker, face_tile))
    entries.update(bake_portal_blocks(baker, face_tile))
    entries.update(bake_fluid_blocks(baker, face_tile))
    return entries
