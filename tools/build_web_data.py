# -*- coding: utf-8 -*-
"""构建 Web 前端所需的精简静态资源（颜色表、变体键、箱子体素、方块贴图图集、存档模板）。

导出到 ``web/``：

- ``src/data/block_colors.json`` / ``full_blocks.json`` / ``ban_blocks.json``：颜色匹配三张表
- ``src/data/java_variants.json``：Java blockstate 变体键列表（基岩方块 → Java 状态反查、
  方块 ID → 体素变体匹配）
- ``src/data/block_textures.json`` + ``public/data/block-atlas.png``：匹配方块/三维预览用的
  Minecraft 方块贴图图集（全部 1194 方块 6 面贴图 + 201 方块状态变体映射）
- ``src/data/block_models.json`` + ``public/data/block-models.bin``：源结构三维预览用的真实方块模型几何
  （全部带 elements 的方块/状态变体的四边形，含门/活板门/十字植物/楼梯/栅栏等非立方体形状；
  另由 ``tools/hardcoded_block_models.py`` 烘焙资源包无 JSON 模型的箱子族：箱子/陷阱箱/末影箱/铜箱，
  含 64×64 实体贴图的箱型 UV 裁片、双箱 left/right 与四朝向）
- ``public/save-template/``：基岩版空存档模板文件（生成 .mcworld 的基础）
- ``src/data/save_template_files.json``：模板文件相对路径清单

体素 JSON（全量约 1.2GB）不再预生成/保留：Web 端由 ``tools/gen_web_voxels.py`` 按需
只生成输入结构/方块实际用到的变体到 ``web/.cache/voxels``（vite 中间件自动调用）。

用法::

    D:/Program/python/3.13.2/python tools/build_web_data.py
"""

from __future__ import annotations

import json
import math
import shutil
import sys
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image

PROJECT_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(PROJECT_DIR))

from giant_block.java.blockstate_loader import (  # noqa: E402
    get_blockstate_dir,
    get_model_dir,
    get_texture_dir,
    load_blockstate,
)
from giant_block.java.geometry import Vec3, rotate_element  # noqa: E402
from giant_block.java.model_loader import resolve_model, resolve_texture  # noqa: E402
from giant_block.java.rasterizer import TINT_MAP  # noqa: E402
from giant_block.hardcoded_spec import (  # noqa: E402
    all_hardcoded_ids,
    expected_state_metadata,
    is_hardcoded,
)
from block_models_baker import (  # noqa: E402
    SHADE_VALUES,
    BlockModelBaker,
    blockstate_is_multipart,
)
from hardcoded_block_models import bake_all_hardcoded  # noqa: E402
from giant_block.paths import (  # noqa: E402
    BAN_BLOCKS_JSON,
    BLOCK_COLORS_JSON,
    FULL_BLOCKS_JSON,
    JAVA_RESOURCE_PACK,
    TEMPLATE_SAVE_DIR,
)

WEB_DIR = PROJECT_DIR / "web"
DATA_DIR = WEB_DIR / "src" / "data"
PUBLIC_DIR = WEB_DIR / "public"
TEMPLATE_OUT_DIR = PUBLIC_DIR / "save-template"
ATLAS_PATH = PUBLIC_DIR / "data" / "block-atlas.png"
MODEL_BIN_PATH = PUBLIC_DIR / "data" / "block-models.bin"
EXAMPLES_DIR = PUBLIC_DIR / "examples"

#: 立方体六个面的顺序：与 Three.js BoxGeometry 面顺序（+X,-X,+Y,-Y,+Z,-Z）一致。
CUBE_FACE_ORDER: tuple[str, ...] = ("east", "west", "up", "down", "south", "north")

#: 图集参数：每格 16×16 像素（Minecraft 贴图原生分辨率），32 列、高度取 2 的幂。
ATLAS_TILE_SIZE = 16
ATLAS_COLS = 32
ATLAS_ROWS = 128


def write_compact_json(path: Path, data: object) -> int:
    """以紧凑 JSON 写出并返回字节数。"""
    text = json.dumps(data, ensure_ascii=False, separators=(",", ":"))
    path.write_text(text, encoding="utf8")
    return len(text.encode("utf8"))


def build_java_variants() -> dict[str, list[str]]:
    """加载全部 Java blockstate 变体键，保持 load_blockstate 的原始顺序。"""
    blockstate_dir = get_blockstate_dir(JAVA_RESOURCE_PACK)
    variants: dict[str, list[str]] = {}
    for path in sorted(blockstate_dir.glob("*.json")):
        try:
            loaded = load_blockstate(path.stem, blockstate_dir)
        except (OSError, ValueError, KeyError):
            continue
        variants[path.stem] = list(loaded.keys())
    return variants


def _example_grid(
    size: tuple[int, int, int],
    items: list[tuple[int, int, int, str, dict[str, str]]],
) -> Any:
    """按 (x, y, z) 位置列表生成 Java 结构 IR 网格。"""
    from giant_block.ir import CanonicalBlock, StructureGrid

    sx, sy, sz = size
    blocks: list[Any] = [None] * (sx * sy * sz)
    for x, y, z, block_id, states in items:
        blocks[(x * sy + y) * sz + z] = CanonicalBlock(block_id, states)
    return StructureGrid([sx, sy, sz], blocks)


def build_examples() -> list[tuple[str, int]]:
    """生成内置示例结构（Java .nbt）到 public/examples/，供网页一键试用。

    - 原版硬编码方块 6 组（箱子族 / 潜影盒 / 旗帜 / 头颅 / 铜傀儡雕像 / 其他）；
    - 全部可见方块（1189 种各取首个变体，大型示例）；
    - 同类方块不同状态（门 / 活板门 / 楼梯 / 栅栏与墙 / 轴向方块 / 床 / 作物与红石）。
    """
    from giant_block.hardcoded_spec import HARDCODED_STATE_SPECS, states_for_index
    from giant_block.structure.java_structure import write_java_structure

    EXAMPLES_DIR.mkdir(parents=True, exist_ok=True)
    examples: dict[str, tuple[tuple[int, int, int], list[tuple[int, int, int, str, dict[str, str]]]]] = {}

    def cell(x: int, z: int) -> tuple[int, int]:
        return x, z

    # 所有示例宽 ≤4 源格（巨型化后 X ≤64），避免触发结构方块尺寸警告
    chest_rows = [
        ["north", "south", "east", "west"],
    ]
    chests = [
        (i, 0, 0, "minecraft:chest", {"facing": facing, "type": "single", "waterlogged": "false"})
        for i, facing in enumerate(chest_rows[0])
    ] + [
        (0, 0, 1, "minecraft:chest", {"facing": "south", "type": "right", "waterlogged": "false"}),
        (1, 0, 1, "minecraft:chest", {"facing": "south", "type": "left", "waterlogged": "false"}),
        (2, 0, 1, "minecraft:ender_chest", {"facing": "south", "waterlogged": "false"}),
        (3, 0, 1, "minecraft:trapped_chest", {"facing": "east", "type": "single", "waterlogged": "false"}),
        (0, 0, 2, "minecraft:copper_chest", {"facing": "south", "type": "single", "waterlogged": "false"}),
        (1, 0, 2, "minecraft:exposed_copper_chest", {"facing": "south", "type": "single", "waterlogged": "false"}),
        (2, 0, 2, "minecraft:weathered_copper_chest", {"facing": "south", "type": "single", "waterlogged": "false"}),
        (3, 0, 2, "minecraft:oxidized_copper_chest", {"facing": "south", "type": "single", "waterlogged": "false"}),
        (0, 0, 3, "minecraft:waxed_copper_chest", {"facing": "east", "type": "single", "waterlogged": "false"}),
        (1, 0, 3, "minecraft:waxed_exposed_copper_chest", {"facing": "east", "type": "single", "waterlogged": "false"}),
        (2, 0, 3, "minecraft:waxed_weathered_copper_chest", {"facing": "east", "type": "single", "waterlogged": "false"}),
        (3, 0, 3, "minecraft:waxed_oxidized_copper_chest", {"facing": "east", "type": "single", "waterlogged": "false"}),
    ]
    examples["hardcoded_chests"] = ((4, 1, 4), chests)

    shulker_colors = ["shulker_box", "red_shulker_box", "orange_shulker_box", "lime_shulker_box",
                      "light_blue_shulker_box", "purple_shulker_box"]
    shulker = [
        (0, 0, 0, "minecraft:white_shulker_box", {"facing": "up"}),
        (1, 0, 0, "minecraft:white_shulker_box", {"facing": "down"}),
        (2, 0, 0, "minecraft:white_shulker_box", {"facing": "north"}),
        (3, 0, 0, "minecraft:white_shulker_box", {"facing": "south"}),
        (0, 0, 1, "minecraft:white_shulker_box", {"facing": "east"}),
        (1, 0, 1, "minecraft:white_shulker_box", {"facing": "west"}),
    ] + [
        ((i % 4), 0, 2 + i // 4, f"minecraft:{color}", {"facing": "up"})
        for i, color in enumerate(shulker_colors)
    ]
    examples["hardcoded_shulker_boxes"] = ((4, 1, 4), shulker)

    banner_colors = ["blue_banner", "lime_banner", "white_banner", "black_banner"]
    banners = [
        (i, 0, 0, "minecraft:red_banner", {"rotation": str(rot)})
        for i, rot in enumerate([0, 4, 8, 12])
    ] + [
        (i, 0, 1, f"minecraft:{color}", {"rotation": str(i * 4)})
        for i, color in enumerate(banner_colors)
    ] + [
        (i, 0, 2, "minecraft:red_wall_banner", {"facing": facing})
        for i, facing in enumerate(["north", "south", "east", "west"])
    ] + [
        (i, 0, 3, f"minecraft:{color}", {"facing": facing})
        for i, (color, facing) in enumerate(
            [("lime_wall_banner", "east"), ("blue_wall_banner", "south"),
             ("yellow_wall_banner", "west"), ("purple_wall_banner", "north")]
        )
    ]
    examples["hardcoded_banners"] = ((4, 1, 4), banners)

    heads = ["skeleton_skull", "wither_skeleton_skull", "zombie_head", "creeper_head",
             "player_head", "dragon_head", "piglin_head"]
    wall_heads = ["skeleton_wall_skull", "wither_skeleton_wall_skull", "zombie_wall_head",
                  "creeper_wall_head", "player_wall_head", "dragon_wall_head", "piglin_wall_head"]
    head_items = [
        ((i % 4), 0, i // 4, f"minecraft:{head}", {"rotation": "8"})
        for i, head in enumerate(heads)
    ] + [
        ((i % 4), 0, 2 + i // 4, f"minecraft:{wall_head}", {"facing": "south"})
        for i, wall_head in enumerate(wall_heads)
    ]
    examples["hardcoded_heads"] = ((4, 1, 4), head_items)

    golems = [
        (i, 0, 0, "minecraft:copper_golem_statue",
         {"facing": "south", "copper_golem_pose": pose, "waterlogged": "false"})
        for i, pose in enumerate(["standing", "sitting", "running", "star"])
    ] + [
        (i, 0, 1, f"minecraft:{block}",
         {"facing": "south", "copper_golem_pose": "standing", "waterlogged": "false"})
        for i, block in enumerate(
            ["exposed_copper_golem_statue", "weathered_copper_golem_statue",
             "oxidized_copper_golem_statue", "waxed_copper_golem_statue"]
        )
    ]
    examples["hardcoded_golem_statues"] = ((4, 1, 2), golems)

    misc = [
        (0, 0, 0, "minecraft:decorated_pot", {"facing": "north", "waterlogged": "false", "cracked": "false"}),
        (1, 0, 0, "minecraft:conduit", {"waterlogged": "true"}),
        (2, 0, 0, "minecraft:end_portal", {}),
        (3, 0, 0, "minecraft:end_gateway", {}),
        (0, 0, 1, "minecraft:water", {"level": "0"}),
        (1, 0, 1, "minecraft:water", {"level": "4"}),
        (2, 0, 1, "minecraft:lava", {"level": "0"}),
        (3, 0, 1, "minecraft:lava", {"level": "3"}),
    ]
    examples["hardcoded_misc"] = ((4, 1, 2), misc)

    # ---- 更多示例：全部方块与同类方块不同状态（基岩 aux / Java blockstate 属性） ----
    variant_keys: dict[str, list[str]] = json.loads(
        (DATA_DIR / "java_variants.json").read_text(encoding="utf8")
    )

    def parse_variant_key(key: str) -> dict[str, str]:
        if not key:
            return {}
        result: dict[str, str] = {}
        for part in key.split(","):
            if "=" in part:
                name, value = part.split("=", 1)
                result[name.strip()] = value.strip()
        return result

    def pick(short_id: str, **filters: str) -> dict[str, str] | None:
        """从 blockstate 变体键中选匹配属性组合的状态字典（保证与体素变体表一致）。"""
        for key in variant_keys.get(short_id, []):
            states = parse_variant_key(key)
            if all(states.get(name) == value for name, value in filters.items()):
                return states
        return None

    def require(short_id: str, **filters: str) -> dict[str, str]:
        states = pick(short_id, **filters)
        if states is None:
            raise KeyError(f"示例状态不存在: {short_id} {filters}")
        return states

    # 1) 全部可见方块：每种取一个合法变体（硬编码方块取 state_0，其余取变体表首项）
    hidden_blocks = {"barrier", "bubble_column", "light", "moving_piston", "structure_void"}
    visible_blocks = [
        short_id for short_id in sorted(json.loads(BLOCK_COLORS_JSON.read_text(encoding="utf8")))
        if short_id not in hidden_blocks
    ]
    all_grid_width, all_grid_height = 40, 20
    all_items: list[tuple[int, int, int, str, dict[str, str]]] = []
    for index, short_id in enumerate(visible_blocks):
        if short_id in HARDCODED_STATE_SPECS:
            states = states_for_index(short_id, 0)
        else:
            keys = variant_keys.get(short_id, [])
            states = parse_variant_key(keys[0]) if keys else {}
        layer = index // (all_grid_width * all_grid_height)
        cell = index % (all_grid_width * all_grid_height)
        row, col = divmod(cell, all_grid_width)
        all_items.append((col, row, layer, f"minecraft:{short_id}", states))
    layers = (len(visible_blocks) + all_grid_width * all_grid_height - 1) // (all_grid_width * all_grid_height)
    examples["all_visible_blocks"] = ((all_grid_width, all_grid_height, layers), all_items)

    # 2) 门：4 朝向 × 开/关 × 铰链左右（每扇含下半 + 上半，底部为空白地面）
    door_items: list[tuple[int, int, int, str, dict[str, str]]] = []
    for open_index, open_value in enumerate(("false", "true")):
        for hinge_index, hinge in enumerate(("left", "right")):
            for facing_index, facing in enumerate(("north", "south", "east", "west")):
                lower = require("oak_door", facing=facing, open=open_value, hinge=hinge, half="lower")
                upper = dict(lower, half="upper")
                x = (facing_index + open_index * 4) * 2
                z = hinge_index * 3
                door_items.append((x, 0, z, "minecraft:oak_door", lower))
                door_items.append((x, 1, z, "minecraft:oak_door", upper))
    examples["state_doors"] = ((15, 2, 5), door_items)

    # 3) 活板门：4 朝向 × 开/关 × 上下半（放在橡木板上便于观察开合后贴附位置）
    trapdoor_items: list[tuple[int, int, int, str, dict[str, str]]] = []
    for half_index, half in enumerate(("bottom", "top")):
        for open_index, open_value in enumerate(("false", "true")):
            for facing_index, facing in enumerate(("north", "south", "east", "west")):
                states = require("oak_trapdoor", facing=facing, half=half, open=open_value)
                x = (facing_index + open_index * 4) * 2
                z = half_index * 3
                trapdoor_items.append((x, 1, z, "minecraft:oak_trapdoor", states))
                trapdoor_items.append((x, 0, z, "minecraft:oak_planks", {}))
    examples["state_trapdoors"] = ((15, 2, 4), trapdoor_items)

    # 4) 楼梯：4 朝向 × 上下半 × 5 形状
    stair_shapes = ("straight", "inner_left", "inner_right", "outer_left", "outer_right")
    stair_items: list[tuple[int, int, int, str, dict[str, str]]] = []
    for half_index, half in enumerate(("bottom", "top")):
        for facing_index, facing in enumerate(("north", "south", "east", "west")):
            for shape_index, shape in enumerate(stair_shapes):
                states = require("oak_stairs", facing=facing, half=half, shape=shape)
                x = (facing_index * len(stair_shapes) + shape_index) * 2
                z = half_index * 2
                stair_items.append((x, 0, z, "minecraft:oak_stairs", states))
    examples["state_stairs"] = ((39, 1, 3), stair_items)

    # 5) 栅栏 / 墙连接状态：金合欢栅栏 16 种连接 + 圆石墙 8 种代表组合
    connection_items: list[tuple[int, int, int, str, dict[str, str]]] = []
    fence_keys = variant_keys.get("acacia_fence", [])
    if len(fence_keys) != 16:
        raise RuntimeError(f"acacia_fence 变体数异常: {len(fence_keys)}")
    for index, key in enumerate(fence_keys):
        connection_items.append(((index % 4) * 2, 0, (index // 4) * 2, "minecraft:acacia_fence", parse_variant_key(key)))
    wall_filters = [
        {"east": "low", "north": "none", "south": "none", "west": "none", "up": "false"},
        {"east": "none", "north": "low", "south": "low", "west": "none", "up": "false"},
        {"east": "low", "north": "low", "south": "low", "west": "low", "up": "false"},
        {"east": "tall", "north": "tall", "south": "tall", "west": "tall", "up": "false"},
        {"east": "tall", "north": "none", "south": "none", "west": "none", "up": "false"},
        {"east": "low", "north": "tall", "south": "none", "west": "none", "up": "false"},
        {"east": "low", "north": "low", "south": "low", "west": "low", "up": "true"},
        {"east": "none", "north": "none", "south": "none", "west": "none", "up": "true"},
    ]
    wall_column = 0
    for filters in wall_filters:
        states = pick("cobblestone_wall", **filters)
        if states is None:
            continue
        connection_items.append((wall_column * 2, 0, 9, "minecraft:cobblestone_wall", states))
        wall_column += 1
    examples["state_connections"] = ((15, 1, 10), connection_items)

    # 6) 轴向方块：原木 / 干草块 / 石英柱 / 玄武岩 axis=x/y/z
    axis_items: list[tuple[int, int, int, str, dict[str, str]]] = []
    for family_index, short_id in enumerate(("oak_log", "hay_block", "quartz_pillar", "basalt")):
        for axis_index, axis in enumerate(("x", "y", "z")):
            states = require(short_id, axis=axis)
            axis_items.append(((family_index * 3 + axis_index) * 2, 0, 0, f"minecraft:{short_id}", states))
    examples["state_axes"] = ((23, 1, 1), axis_items)

    # 7) 床：16 色 × 头/脚（朝南）
    bed_colors = (
        "white", "orange", "magenta", "light_blue", "yellow", "lime", "pink", "gray",
        "light_gray", "cyan", "purple", "blue", "brown", "green", "red", "black",
    )
    bed_items: list[tuple[int, int, int, str, dict[str, str]]] = []
    for index, color in enumerate(bed_colors):
        short_id = f"{color}_bed"
        x = index * 2
        bed_items.append((x, 0, 0, f"minecraft:{short_id}", require(short_id, facing="south", part="foot")))
        bed_items.append((x, 0, 1, f"minecraft:{short_id}", require(short_id, facing="south", part="head")))
    examples["state_beds"] = ((31, 1, 2), bed_items)

    # 8) 作物生长阶段（小麦 / 胡萝卜 8 阶段）+ 堆肥桶 8 级 + 红石线 8 种连接形状
    growth_items: list[tuple[int, int, int, str, dict[str, str]]] = []
    for row_index, short_id in enumerate(("wheat", "carrots")):
        for index, key in enumerate(variant_keys.get(short_id, [])[:8]):
            growth_items.append((index * 2, 0, row_index * 2, f"minecraft:{short_id}", parse_variant_key(key)))
    wire_patterns = (
        {"east": "none", "north": "none", "south": "none", "west": "none"},
        {"east": "side", "north": "none", "south": "none", "west": "side"},
        {"east": "none", "north": "side", "south": "side", "west": "none"},
        {"east": "side", "north": "side", "south": "none", "west": "none"},
        {"east": "side", "north": "side", "south": "side", "west": "none"},
        {"east": "side", "north": "side", "south": "side", "west": "side"},
        {"east": "up", "north": "up", "south": "none", "west": "none"},
        {"east": "up", "north": "up", "south": "up", "west": "up"},
    )
    wire_column = 0
    for filters in wire_patterns:
        states = pick("redstone_wire", **filters)
        if states is None:
            continue
        growth_items.append((wire_column * 2, 0, 4, "minecraft:redstone_wire", states))
        wire_column += 1
    for index, key in enumerate(variant_keys.get("composter", [])[:8]):
        growth_items.append((index * 2, 0, 6, "minecraft:composter", parse_variant_key(key)))
    examples["state_growth_redstone"] = ((15, 1, 7), growth_items)

    results: list[tuple[str, int]] = []
    for name, (size, items) in examples.items():
        target = EXAMPLES_DIR / f"{name}.nbt"
        write_java_structure(_example_grid(size, items), target)
        results.append((name, target.stat().st_size))
    return results


def copy_save_template() -> list[str]:
    """复制空存档模板文件到 public/save-template 并返回相对路径清单。"""
    TEMPLATE_OUT_DIR.mkdir(parents=True, exist_ok=True)
    shutil.copytree(TEMPLATE_SAVE_DIR, TEMPLATE_OUT_DIR, dirs_exist_ok=True)
    files: list[str] = []
    for path in sorted(TEMPLATE_SAVE_DIR.rglob("*")):
        if path.is_file():
            files.append(path.relative_to(TEMPLATE_SAVE_DIR).as_posix())
    return files


# ---------------------------------------------------------------------------
# 方块贴图图集（匹配方块三维预览用）
# ---------------------------------------------------------------------------


def _hex_to_rgb(hex_str: str) -> tuple[int, int, int]:
    h = hex_str.lstrip("#")
    return int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16)


def _solid_tile(hex_color: str) -> Image.Image:
    """用平均色生成 16×16 纯色 tile（带极轻微的边缘暗纹，避免完全死板）。"""
    r, g, b = _hex_to_rgb(hex_color)
    arr = np.zeros((ATLAS_TILE_SIZE, ATLAS_TILE_SIZE, 4), dtype=np.uint8)
    arr[..., 0] = r
    arr[..., 1] = g
    arr[..., 2] = b
    arr[..., 3] = 255
    # 1px 轻微棋盘暗纹（模拟像素块层次，不影响整体平均色判断）
    for y in range(0, ATLAS_TILE_SIZE, 8):
        for x in range(0, ATLAS_TILE_SIZE, 8):
            if ((x // 8) + (y // 8)) % 2 == 0:
                arr[y : y + 8, x : x + 8, :3] = np.clip(
                    arr[y : y + 8, x : x + 8, :3].astype(np.int16) * 15 // 16, 0, 255
                ).astype(np.uint8)
    return Image.fromarray(arr, "RGBA")


def _missing_tile() -> Image.Image:
    """缺失贴图占位：紫黑棋盘格。"""
    arr = np.zeros((ATLAS_TILE_SIZE, ATLAS_TILE_SIZE, 4), dtype=np.uint8)
    for y in range(ATLAS_TILE_SIZE):
        for x in range(ATLAS_TILE_SIZE):
            if ((x // 4) + (y // 4)) % 2 == 0:
                arr[y, x] = (255, 0, 255, 255)
            else:
                arr[y, x] = (24, 24, 32, 255)
    return Image.fromarray(arr, "RGBA")


def _pick_face_refs(model: dict[str, Any]) -> dict[str, Any]:
    """从模型中取出立方体主导元素的 faces 引用（完整方块通常是唯一元素）。"""
    elements = model.get("elements") or []
    best_faces: dict[str, Any] = {}
    best_score = -1.0
    for element in elements:
        faces = element.get("faces") or {}
        if not faces:
            continue
        start = element.get("from") or [0, 0, 0]
        end = element.get("to") or [16, 16, 16]
        volume = 1.0
        for axis in range(3):
            try:
                volume *= abs(float(end[axis]) - float(start[axis]))
            except (TypeError, ValueError):
                volume *= 0.0
        score = len(faces) * 1000.0 + volume
        if score > best_score:
            best_score = score
            best_faces = faces
    return best_faces


def _dominant_face(vec: tuple[float, float, float]) -> str:
    """把旋转后的法线归到最近的六面方向（east, west, up, down, south, north）。"""
    x, y, z = vec
    ax, ay, az = abs(x), abs(y), abs(z)
    if ax >= ay and ax >= az:
        return "east" if x >= 0 else "west"
    if ay >= az:
        return "up" if y >= 0 else "down"
    return "south" if z >= 0 else "north"


#: 原始模型面法线（Minecraft 模型坐标：+x east，+y up，+z south）。
FACE_NORMALS: dict[str, tuple[float, float, float]] = {
    "east": (1.0, 0.0, 0.0),
    "west": (-1.0, 0.0, 0.0),
    "up": (0.0, 1.0, 0.0),
    "down": (0.0, -1.0, 0.0),
    "south": (0.0, 0.0, 1.0),
    "north": (0.0, 0.0, -1.0),
}


def _rotate_direction(
    vec: tuple[float, float, float],
    x_rot: float = 0.0,
    y_rot: float = 0.0,
) -> tuple[float, float, float]:
    """按 blockstate 变体的 x/y 旋转方向（与 geometry.rotate_model_quad 一致）。"""
    point = Vec3(vec[0], vec[1], vec[2])
    origin = Vec3(0.0, 0.0, 0.0)
    if x_rot:
        point = rotate_element(point, origin, "x", -x_rot)
    if y_rot:
        point = rotate_element(point, origin, "y", -y_rot)
    return (point.x, point.y, point.z)


def build_block_atlas(
    variants_by_block: dict[str, list[str]] | None = None,
) -> dict[str, Any]:
    """生成全部方块的六面贴图图集与映射 JSON（匹配方块 + 源结构三维预览共用）。

    - 全部 ``block_colors`` 方块（1194 个）：解析 blockstate 默认朝向模型 → 六个方向贴图引用
      → 读取 16×16 贴图（动画条带首帧、TINT_MAP 染色）；模型无 elements（箱子/雕像等）时用
      ``particle`` 贴图或平均色纯色兜底；
    - 变体贴图映射：对每个方块的全部 blockstate 变体按 x/y 旋转重新映射六面贴图，仅记录与
      默认朝向不同的变体（与 ``java_variants.json`` 的键顺序对齐；相同项为 null）；
    - tile 0 固定为紫黑棋盘缺失占位。
    """
    colors: dict[str, str] = json.loads(BLOCK_COLORS_JSON.read_text(encoding="utf8"))
    full_blocks: set[str] = set(json.loads(FULL_BLOCKS_JSON.read_text(encoding="utf8")))
    ban_blocks: set[str] = set(json.loads(BAN_BLOCKS_JSON.read_text(encoding="utf8")))
    candidates = [bid for bid in colors if bid in full_blocks and bid not in ban_blocks]

    blockstate_dir = get_blockstate_dir(JAVA_RESOURCE_PACK)
    model_dir = get_model_dir(JAVA_RESOURCE_PACK)
    texture_dir = get_texture_dir(JAVA_RESOURCE_PACK)

    tile_images: list[Image.Image] = [_missing_tile()]
    tile_index: dict[str, int] = {}

    def add_tile(key: str, image: Image.Image) -> int:
        existing = tile_index.get(key)
        if existing is not None:
            return existing
        idx = len(tile_images)
        tile_images.append(image)
        tile_index[key] = idx
        return idx

    def color_tile_index(bid: str) -> int:
        hex_color = colors.get(bid, "#94A3B8")
        return add_tile(f"color:{hex_color.upper()}", _solid_tile(hex_color))

    def texture_tile_index(resolved: str) -> int | None:
        path = resolved.split(":", 1)[-1]
        if not path:
            return None
        cached = tile_index.get(f"tex:{path}")
        if cached is not None:
            return cached
        texture_path = texture_dir / f"{path}.png"
        if not texture_path.exists():
            return None
        try:
            image = Image.open(texture_path).convert("RGBA")
        except OSError:
            return None
        if image.width == 16 and image.height >= 16:
            image = image.crop((0, 0, 16, 16))  # 动画贴图取首帧
        elif image.size != (ATLAS_TILE_SIZE, ATLAS_TILE_SIZE):
            image = image.resize((ATLAS_TILE_SIZE, ATLAS_TILE_SIZE), Image.NEAREST)
        arr = np.array(image, dtype=np.uint8)
        tint = TINT_MAP.get(path)
        if tint is not None:
            tr, tg, tb = tint
            rgb = arr[..., :3].astype(np.float32)
            rgb[..., 0] *= tr
            rgb[..., 1] *= tg
            rgb[..., 2] *= tb
            arr[..., :3] = np.clip(rgb, 0, 255).astype(np.uint8)
            image = Image.fromarray(arr, "RGBA")
        return add_tile(f"tex:{path}", image)

    entity_images: dict[tuple[str, tuple[int, int, int] | None], Image.Image | None] = {}

    def entity_face_tile(
        tex_rel: str,
        u1: float,
        v1: float,
        u2: float,
        v2: float,
        tint: tuple[float, float, float] | None = None,
    ) -> tuple[int, int, int, int, int] | None:
        """把原版贴图（相对 textures/ 的路径）中的一个面矩形裁成 16×16 图集 tile。

        返回 (tile 索引, 裁剪原点 x, y, 裁剪宽, 高)；裁剪区域放在 tile 左上角原始像素
        位置（不缩放），其余用边缘像素补齐；宽高 ≤16 像素。tint 为可选 RGB 染色倍率
        （如染料颜色、水色），在裁剪前乘到贴图上。
        """
        tint_key = (
            None
            if tint is None
            else tuple(int(round(max(0.0, min(4.0, float(c))) * 255)) for c in tint)
        )
        cache_key = (tex_rel, tint_key)
        if cache_key not in entity_images:
            path = texture_dir / f"{tex_rel}.png"
            image: Image.Image | None = None
            if path.exists():
                try:
                    image = Image.open(path).convert("RGBA")
                except OSError:
                    image = None
            if image is not None and tex_rel == "entity/end_portal/end_portal":
                # end_portal.png 整体近乎纯黑（均值约 3/255）：提亮星点并加一层暗靛蓝底色，
                # 否则在缩放后的三维预览里几乎看不见；仅在预览贴图副本上处理，不改原贴图。
                arr = np.array(image, dtype=np.uint8)
                rgb = arr[..., :3].astype(np.float32) * 2.2
                rgb += np.array([10.0, 7.0, 26.0], dtype=np.float32)
                arr[..., :3] = np.uint8(np.clip(np.rint(rgb), 0, 255))
                image = Image.fromarray(arr, "RGBA")
            if image is not None and tint_key is not None:
                arr = np.array(image, dtype=np.uint8)
                rgb = arr[..., :3].astype(np.float32)
                rgb[..., 0] *= tint_key[0] / 255.0
                rgb[..., 1] *= tint_key[1] / 255.0
                rgb[..., 2] *= tint_key[2] / 255.0
                arr[..., :3] = np.uint8(np.clip(np.rint(rgb), 0, 255))
                image = Image.fromarray(arr, "RGBA")
            entity_images[cache_key] = image
        image = entity_images[cache_key]
        if image is None:
            return None
        if u2 <= u1 or v2 <= v1:
            return None
        ix1 = max(0, int(math.floor(u1 + 1e-4)))
        iy1 = max(0, int(math.floor(v1 + 1e-4)))
        ix2 = min(image.width, int(math.ceil(u2 - 1e-4)))
        iy2 = min(image.height, int(math.ceil(v2 - 1e-4)))
        if ix2 <= ix1:
            ix2 = min(image.width, ix1 + 1)
        if iy2 <= iy1:
            iy2 = min(image.height, iy1 + 1)
        # 浮点边界向外取整可能多出 1 像素：收回到 16 像素以内
        if ix2 - ix1 > ATLAS_TILE_SIZE and (u2 - u1) <= ATLAS_TILE_SIZE + 1e-3:
            ix2 = ix1 + ATLAS_TILE_SIZE
        if iy2 - iy1 > ATLAS_TILE_SIZE and (v2 - v1) <= ATLAS_TILE_SIZE + 1e-3:
            iy2 = iy1 + ATLAS_TILE_SIZE
        width = ix2 - ix1
        height = iy2 - iy1
        if width <= 0 or height <= 0:
            return None
        if width > ATLAS_TILE_SIZE or height > ATLAS_TILE_SIZE:
            raise ValueError(
                f"贴图面区域超过 tile 尺寸: {tex_rel} {(u1, v1, u2, v2)} -> {width}x{height}"
            )
        key = f"face:{tex_rel}:{ix1},{iy1},{width},{height}:{tint_key}"
        existing = tile_index.get(key)
        if existing is None:
            crop = image.crop((ix1, iy1, ix2, iy2))
            arr = np.array(crop, dtype=np.uint8)
            padded = np.zeros((ATLAS_TILE_SIZE, ATLAS_TILE_SIZE, 4), dtype=np.uint8)
            padded[:height, :width] = arr
            padded[:height, width:] = arr[:, width - 1 : width]
            padded[height:, :] = padded[height - 1 : height, :]
            existing = add_tile(key, Image.fromarray(padded, "RGBA"))
        return existing, ix1, iy1, width, height

    def resolve_model_config_tiles(config: dict[str, Any]) -> list[int] | None:
        """解析单个 blockstate 变体配置，返回六面 tile（顺序 east,west,up,down,south,north）。"""
        model_name = str(config.get("model", "")).split(":", 1)[-1]
        if not model_name:
            return None
        model_path = model_dir / f"{model_name}.json"
        if not model_path.exists():
            return None
        try:
            model = resolve_model(model_path)
        except Exception:
            return None
        textures = model.get("textures", {})
        x_rot = float(config.get("x", 0) or 0)
        y_rot = float(config.get("y", 0) or 0)

        elements = model.get("elements") or []
        best: dict[str, tuple[float, int]] = {}
        first_tile: int | None = None
        for element in elements:
            element_from = element.get("from") or [0, 0, 0]
            element_to = element.get("to") or [16, 16, 16]
            dx = abs(float(element_to[0]) - float(element_from[0]))
            dy = abs(float(element_to[1]) - float(element_from[1]))
            dz = abs(float(element_to[2]) - float(element_from[2]))
            rotation = element.get("rotation")
            for face_name, face_data in (element.get("faces") or {}).items():
                normal = FACE_NORMALS.get(face_name)
                if normal is None:
                    continue
                # 元素自身旋转
                if isinstance(rotation, dict):
                    axis = str(rotation.get("axis", "y"))
                    angle = float(rotation.get("angle", 0) or 0)
                    point = Vec3(normal[0], normal[1], normal[2])
                    point = rotate_element(point, Vec3(0.0, 0.0, 0.0), axis, angle)
                    normal = (point.x, point.y, point.z)
                # blockstate 变体模型旋转（x 再 y）
                normal = _rotate_direction(normal, x_rot, y_rot)
                target = _dominant_face(normal)
                raw_ref = face_data.get("texture")
                if not raw_ref:
                    continue
                try:
                    resolved = resolve_texture(str(raw_ref), textures)
                except (KeyError, TypeError):
                    continue
                idx = texture_tile_index(str(resolved))
                if idx is None:
                    continue
                if first_tile is None:
                    first_tile = idx
                # 以元素在原始面平面上的面积作为该朝向的优先级
                if face_name in ("east", "west"):
                    area = dy * dz
                elif face_name in ("up", "down"):
                    area = dx * dz
                else:
                    area = dx * dy
                prev = best.get(target)
                if prev is None or area > prev[0]:
                    best[target] = (area, idx)

        # 无 elements（箱子等 entity 模型）：用 particle 贴图兜底
        if first_tile is None:
            particle = textures.get("particle")
            if particle:
                try:
                    resolved = resolve_texture(str(particle), textures)
                except (KeyError, TypeError):
                    resolved = None
                if resolved is not None:
                    first_tile = texture_tile_index(str(resolved))
            if first_tile is None:
                return None

        fallback = first_tile
        return [
            best[face][1] if face in best else fallback
            for face in CUBE_FACE_ORDER
        ]

    config_cache: dict[tuple[str, float, float], list[int] | None] = {}

    def config_tiles(config: dict[str, Any]) -> list[int] | None:
        model_name = str(config.get("model", ""))
        x_rot = float(config.get("x", 0) or 0)
        y_rot = float(config.get("y", 0) or 0)
        key = (model_name, x_rot, y_rot)
        if key not in config_cache:
            config_cache[key] = resolve_model_config_tiles(config)
        return config_cache[key]

    block_tiles: dict[str, list[int]] = {}
    color_tiles: dict[str, int] = {}
    variant_tiles: dict[str, list[list[int] | None]] = {}
    geometry_blocks: dict[str, dict[str, Any]] = {}
    model_baker = BlockModelBaker(model_dir, texture_tile_index)
    stats = {
        "textured_blocks": 0,
        "fallback_color_blocks": 0,
        "variant_blocks": 0,
        "variant_entries": 0,
        "variant_diff_entries": 0,
    }

    all_variants: dict[str, dict[str, list[dict]]] = {}
    for bid in colors:
        try:
            loaded = load_blockstate(bid, blockstate_dir)
        except Exception:
            loaded = {}
        all_variants[bid] = loaded

        default_config = None
        default_variant_key: str | None = None
        # 优先取默认方块状态：含 axis=y 的变体（原木/柱子的默认轴向）
        for variant_key, configs in loaded.items():
            props = {}
            for part in variant_key.split(","):
                if "=" in part:
                    k, v = part.split("=", 1)
                    props[k.strip()] = v.strip()
            if props.get("axis") == "y" and configs:
                default_config = configs[0]
                default_variant_key = variant_key
                break
        # 其次取无旋转（x=y=z=0）的变体
        if default_config is None:
            for variant_key, configs in loaded.items():
                for config in configs:
                    if (
                        int(config.get("x", 0) or 0) == 0
                        and int(config.get("y", 0) or 0) == 0
                        and int(config.get("z", 0) or 0) == 0
                    ):
                        default_config = config
                        default_variant_key = variant_key
                        break
                if default_config is not None:
                    break
        if default_config is None:
            for variant_key, configs in loaded.items():
                if configs:
                    default_config = configs[0]
                    default_variant_key = variant_key
                    break

        default_tuple: tuple[int, ...] | None = None
        if default_config is not None:
            tiles = config_tiles(default_config)
            if tiles is not None:
                default_tuple = tuple(tiles)
                block_tiles[bid] = tiles
                stats["textured_blocks"] += 1
        if default_tuple is None:
            idx = color_tile_index(bid)
            color_tiles[bid] = idx
            block_tiles[bid] = [idx] * len(CUBE_FACE_ORDER)
            stats["fallback_color_blocks"] += 1

        # 变体贴图映射（顺序与 java_variants.json 对齐）
        variant_keys = (variants_by_block or {}).get(bid)
        if not variant_keys:
            variant_keys = list(loaded.keys())
        if variant_keys:
            entries: list[list[int] | None] = []
            has_diff = False
            for vk in variant_keys:
                configs = loaded.get(vk)
                if not configs:
                    entries.append(None)
                    continue
                tiles = config_tiles(configs[0])
                if tiles is None or tuple(tiles) == default_tuple:
                    entries.append(None)
                else:
                    entries.append(tiles)
                    has_diff = True
                stats["variant_entries"] += 1
                if tiles is not None and tuple(tiles) != default_tuple:
                    stats["variant_diff_entries"] += 1
            if has_diff:
                variant_tiles[bid] = entries
                stats["variant_blocks"] += 1

        # ---- 真实模型几何（multipart 叠加全部部件；variants 随机模型列表取首个） ----
        is_multipart = blockstate_is_multipart(blockstate_dir / f"{bid}.json")

        def configs_for_variant(vk: str) -> list[dict]:
            configs = loaded.get(vk) or []
            return configs if is_multipart else configs[:1]

        if variant_keys:
            list_ids = [model_baker.bake_list(configs_for_variant(vk)) for vk in variant_keys]
            if default_variant_key is not None and default_variant_key in variant_keys:
                default_list = list_ids[variant_keys.index(default_variant_key)]
            elif default_variant_key is not None and default_variant_key in loaded:
                default_list = model_baker.bake_list(configs_for_variant(default_variant_key))
            elif list_ids:
                default_list = list_ids[0]
            else:
                default_list = model_baker.bake_list([])
            if any(model_baker.lists[lid] for lid in set(list_ids)) or model_baker.lists[default_list]:
                entry: dict[str, Any] = {"d": default_list}
                if any(lid != default_list for lid in list_ids):
                    entry["v"] = [-1 if lid == default_list else lid for lid in list_ids]
                geometry_blocks[bid] = entry

    # ---- 原版硬编码方块（资源包无模型 JSON）：箱子/潜影盒/旗帜/头颅/铜傀儡雕像/陶罐/潮涌核心/传送门/流体 ----
    hardcoded_entries = bake_all_hardcoded(model_baker, entity_face_tile)
    for short_id, entry in hardcoded_entries.items():
        if not is_hardcoded(short_id):
            raise RuntimeError(f"烘焙出的硬编码方块缺少状态规范: {short_id}")
        keys, values = expected_state_metadata(short_id)
        meta_h = entry.get("h")
        if not meta_h or meta_h.get("k") != keys or meta_h.get("v") != values:
            raise RuntimeError(f"{short_id} 的状态元数据与 hardcoded_spec 不一致")
        geometry_blocks[short_id] = entry
        stats["hardcoded_blocks"] = stats.get("hardcoded_blocks", 0) + 1
    missing_hardcoded = sorted(
        short_id for short_id in all_hardcoded_ids() if short_id not in hardcoded_entries
    )
    if missing_hardcoded:
        raise RuntimeError(f"以下硬编码方块未烘焙出模型: {missing_hardcoded}")

    if len(tile_images) > ATLAS_COLS * ATLAS_ROWS:
        raise RuntimeError(
            f"贴图图集容量不足: {len(tile_images)} > {ATLAS_COLS * ATLAS_ROWS}"
        )
    atlas = Image.new("RGBA", (ATLAS_COLS * ATLAS_TILE_SIZE, ATLAS_ROWS * ATLAS_TILE_SIZE), (0, 0, 0, 0))
    for idx, image in enumerate(tile_images):
        col = idx % ATLAS_COLS
        row = idx // ATLAS_COLS
        atlas.paste(image, (col * ATLAS_TILE_SIZE, row * ATLAS_TILE_SIZE))
    ATLAS_PATH.parent.mkdir(parents=True, exist_ok=True)
    atlas.save(ATLAS_PATH, optimize=True)

    meta = {
        "cols": ATLAS_COLS,
        "rows": ATLAS_ROWS,
        "tileSize": ATLAS_TILE_SIZE,
        "missingTile": 0,
        "tileCount": len(tile_images),
        "tiles": block_tiles,
        "colorTiles": color_tiles,
        "variantTiles": variant_tiles,
    }
    model_binary = model_baker.serialize_binary()
    MODEL_BIN_PATH.parent.mkdir(parents=True, exist_ok=True)
    MODEL_BIN_PATH.write_bytes(model_binary)
    model_meta = {
        "version": 1,
        "partCount": model_baker.stats()["parts"],
        "listCount": model_baker.stats()["lists"],
        "quadCount": model_baker.stats()["quads"],
        "shadeValues": list(SHADE_VALUES),
        "blocks": geometry_blocks,
    }
    return {
        "meta": meta,
        "model_meta": model_meta,
        "stats": {
            **stats,
            "tiles": len(tile_images),
            "atlas_bytes": ATLAS_PATH.stat().st_size,
            "candidates": len(candidates),
            "model_blocks": len(geometry_blocks),
            "model_quads": model_baker.stats()["quads"],
            "model_parts": model_baker.stats()["parts"],
            "model_lists": model_baker.stats()["lists"],
            "model_binary_bytes": len(model_binary),
            "model_missing_textures": model_baker.stats()["missing_textures"],
        },
    }


def main() -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    PUBLIC_DIR.mkdir(parents=True, exist_ok=True)

    for source, target in (
        (BLOCK_COLORS_JSON, "block_colors.json"),
        (FULL_BLOCKS_JSON, "full_blocks.json"),
        (BAN_BLOCKS_JSON, "ban_blocks.json"),
    ):
        data = json.loads(source.read_text(encoding="utf8"))
        size = write_compact_json(DATA_DIR / target, data)
        print(f"{target}: {size / 1024:.1f} KB")

    variants = build_java_variants()
    size = write_compact_json(DATA_DIR / "java_variants.json", variants)
    total_keys = sum(len(keys) for keys in variants.values())
    print(f"java_variants.json: {size / 1024:.1f} KB ({len(variants)} blocks, {total_keys} variants)")

    atlas_result = build_block_atlas(variants)
    meta = atlas_result["meta"]
    meta_size = write_compact_json(DATA_DIR / "block_textures.json", meta)
    model_size = write_compact_json(DATA_DIR / "block_models.json", atlas_result["model_meta"])
    stats = atlas_result["stats"]
    print(
        "block atlas: "
        f"{stats['tiles']} tiles ({stats['atlas_bytes'] / 1024:.1f} KB png), "
        f"{stats['textured_blocks']} blocks textured / {stats['fallback_color_blocks']} color fallback, "
        f"{stats['variant_blocks']} blocks with {stats['variant_diff_entries']} state-specific tiles "
        f"({stats['variant_entries']} entries), candidates={stats['candidates']}, "
        f"meta {meta_size / 1024:.1f} KB, colorTiles={len(meta['colorTiles'])}"
    )
    print(
        "block models: "
        f"{stats['model_blocks']} blocks, {stats['model_parts']} parts, {stats['model_lists']} lists, "
        f"{stats['model_quads']} quads, {stats['model_binary_bytes'] / 1024:.1f} KB bin, "
        f"{model_size / 1024:.1f} KB meta, missing textures={stats['model_missing_textures']}"
    )

    template_files = copy_save_template()
    manifest_size = write_compact_json(DATA_DIR / "save_template_files.json", template_files)
    print(f"save template: {len(template_files)} files -> public/save-template ({manifest_size}B manifest)")

    example_files = build_examples()
    print(
        "examples: "
        + ", ".join(f"{name}.nbt({size}B)" for name, size in example_files)
    )


if __name__ == "__main__":
    main()
