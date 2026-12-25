# -*- coding: utf-8 -*-
"""资源包无模型 JSON 的原版硬编码方块：方块清单与状态（aux）规范。

这些方块由方块实体 / 特殊渲染器绘制，资源包只有 ``particles`` 占位模型：箱子族、
潜影盒、旗帜、头颅、铜傀儡雕像、装饰陶罐、潮涌核心、末地传送门 / 折跃门、水 / 岩浆。
Web 端与 Python 端都用本模块计算「状态组合 → 混合进制下标 → ``state_<下标>``」，
生成器再按 ``web/src/data/block_models.json`` 里 ``h.ids[下标]`` 取烘焙好的几何。

状态键顺序 / 取值顺序必须与 ``tools/hardcoded_block_models.py`` 的烘焙元数据一致
（``build_web_data.py`` 构建时会用 :func:`expected_state_metadata` 校验）。
"""

from __future__ import annotations

from dataclasses import dataclass

#: 16 种染料颜色（顺序与原版 ``DyeColor`` 一致）。
DYE_COLOR_NAMES: tuple[str, ...] = (
    "white", "orange", "magenta", "light_blue", "yellow", "lime", "pink", "gray",
    "light_gray", "cyan", "purple", "blue", "brown", "green", "red", "black",
)

#: 水平朝向顺序（与 ``tools/hardcoded_block_models.py`` 的 HORIZONTAL_FACINGS 一致）。
HORIZONTAL_FACINGS: tuple[str, ...] = ("north", "south", "east", "west")

#: 箱子状态键顺序：type 在高位，facing 在低位（facing 顺序为 south/north/east/west）。
CHEST_TYPES: tuple[str, ...] = ("single", "left", "right")
CHEST_FACINGS: tuple[str, ...] = ("south", "north", "east", "west")

SHULKER_FACINGS: tuple[str, ...] = ("up", "down", "north", "south", "east", "west")
GOLEM_POSES: tuple[str, ...] = ("standing", "sitting", "running", "star")

#: 箱子族 11 个方块（与 block_mapper.CHEST_TEXTURE_FILES 一致）。
CHEST_IDS: tuple[str, ...] = (
    "chest", "trapped_chest", "ender_chest",
    "copper_chest", "exposed_copper_chest", "weathered_copper_chest",
    "oxidized_copper_chest", "waxed_copper_chest",
    "waxed_exposed_copper_chest", "waxed_weathered_copper_chest",
    "waxed_oxidized_copper_chest",
)

#: 潜影盒 17 个方块（无色 + 16 色）。
SHULKER_IDS: tuple[str, ...] = ("shulker_box",) + tuple(
    f"{color}_shulker_box" for color in DYE_COLOR_NAMES
)

#: 头颅：地面 7 种 + 墙面 7 种。
FLOOR_HEAD_IDS: tuple[str, ...] = (
    "skeleton_skull", "wither_skeleton_skull", "zombie_head", "creeper_head",
    "player_head", "dragon_head", "piglin_head",
)
WALL_HEAD_IDS: tuple[str, ...] = (
    "skeleton_wall_skull", "wither_skeleton_wall_skull", "zombie_wall_head",
    "creeper_wall_head", "player_wall_head", "dragon_wall_head", "piglin_wall_head",
)

#: 铜傀儡雕像 8 个方块（4 种氧化 × 打蜡）。
GOLEM_IDS: tuple[str, ...] = (
    "copper_golem_statue", "exposed_copper_golem_statue",
    "weathered_copper_golem_statue", "oxidized_copper_golem_statue",
    "waxed_copper_golem_statue", "waxed_exposed_copper_golem_statue",
    "waxed_weathered_copper_golem_statue", "waxed_oxidized_copper_golem_statue",
)

STANDING_BANNER_IDS: tuple[str, ...] = tuple(
    f"{color}_banner" for color in DYE_COLOR_NAMES
)
WALL_BANNER_IDS: tuple[str, ...] = tuple(
    f"{color}_wall_banner" for color in DYE_COLOR_NAMES
)


@dataclass(frozen=True)
class StateSpec:
    """一个硬编码方块的 blockstate 状态键与取值（首位为默认值）。"""

    keys: tuple[str, ...]
    values: dict[str, tuple[str, ...]]


_ROTATION_SPEC = StateSpec(("rotation",), {"rotation": tuple(str(i) for i in range(16))})
_HORIZONTAL_SPEC = StateSpec(("facing",), {"facing": HORIZONTAL_FACINGS})
_LEVEL_SPEC = StateSpec(("level",), {"level": tuple(str(i) for i in range(16))})
_EMPTY_SPEC = StateSpec((), {})
_CHEST_SPEC = StateSpec(("type", "facing"), {"type": CHEST_TYPES, "facing": CHEST_FACINGS})
_SHULKER_SPEC = StateSpec(("facing",), {"facing": SHULKER_FACINGS})
_GOLEM_SPEC = StateSpec(
    ("facing", "copper_golem_pose"),
    {"facing": HORIZONTAL_FACINGS, "copper_golem_pose": GOLEM_POSES},
)

#: 全部 88 个硬编码可见方块 → 状态规范。
HARDCODED_STATE_SPECS: dict[str, StateSpec] = {}
HARDCODED_STATE_SPECS.update({bid: _CHEST_SPEC for bid in CHEST_IDS})
HARDCODED_STATE_SPECS.update({bid: _SHULKER_SPEC for bid in SHULKER_IDS})
HARDCODED_STATE_SPECS.update({bid: _ROTATION_SPEC for bid in STANDING_BANNER_IDS})
HARDCODED_STATE_SPECS.update({bid: _HORIZONTAL_SPEC for bid in WALL_BANNER_IDS})
HARDCODED_STATE_SPECS.update({bid: _ROTATION_SPEC for bid in FLOOR_HEAD_IDS})
HARDCODED_STATE_SPECS.update({bid: _HORIZONTAL_SPEC for bid in WALL_HEAD_IDS})
HARDCODED_STATE_SPECS.update({bid: _GOLEM_SPEC for bid in GOLEM_IDS})
HARDCODED_STATE_SPECS["decorated_pot"] = _HORIZONTAL_SPEC
HARDCODED_STATE_SPECS["conduit"] = _EMPTY_SPEC
HARDCODED_STATE_SPECS["end_portal"] = _EMPTY_SPEC
HARDCODED_STATE_SPECS["end_gateway"] = _EMPTY_SPEC
HARDCODED_STATE_SPECS["water"] = _LEVEL_SPEC
HARDCODED_STATE_SPECS["lava"] = _LEVEL_SPEC


def is_hardcoded(short_id: str) -> bool:
    """是否为硬编码方块（资源包无模型 JSON、由烘焙几何渲染）。"""
    return short_id in HARDCODED_STATE_SPECS


def all_hardcoded_ids() -> tuple[str, ...]:
    """全部硬编码方块短 id。"""
    return tuple(HARDCODED_STATE_SPECS)


def state_spec(short_id: str) -> StateSpec | None:
    """返回状态规范；非硬编码方块返回 None。"""
    return HARDCODED_STATE_SPECS.get(short_id)


def state_count(short_id: str) -> int:
    """一个硬编码方块的状态组合总数（混合进制基数积）。"""
    spec = HARDCODED_STATE_SPECS[short_id]
    total = 1
    for key in spec.keys:
        total *= len(spec.values[key])
    return total


def state_index(short_id: str, states: dict[str, object] | None = None) -> int:
    """按 ``keys`` 顺序计算混合进制下标（首键高位；未知/缺失取 0=默认值）。

    与前端 ``hardcodedStateIndex`` 及 ``tools/hardcoded_block_models.py`` 的
    ``itertools.product(*(values[k] for k in keys))`` 顺序一致。
    """
    spec = HARDCODED_STATE_SPECS[short_id]
    wanted = {str(k).lower(): str(v).lower() for k, v in (states or {}).items()}
    index = 0
    for key in spec.keys:
        values = spec.values[key]
        raw = wanted.get(key)
        idx = values.index(raw) if raw in values else 0
        index = index * len(values) + idx
    return index


def states_for_index(short_id: str, index: int) -> dict[str, str]:
    """把混合进制下标反解为状态键值字典。"""
    spec = HARDCODED_STATE_SPECS[short_id]
    total = state_count(short_id)
    if not 0 <= index < total:
        raise IndexError(f"{short_id} 状态下标越界: {index}（共 {total} 个）")
    result: dict[str, str] = {}
    remaining = index
    for key in reversed(spec.keys):
        values = spec.values[key]
        remaining, idx = divmod(remaining, len(values))
        result[key] = values[idx]
    return {key: result[key] for key in spec.keys}


def safe_name(short_id: str, states: dict[str, object] | None = None) -> str:
    """硬编码方块的体素变体文件名（不含 .json）：``state_<下标>``。"""
    return f"state_{state_index(short_id, states)}"


def index_from_safe(short_id: str, safe: str) -> int | None:
    """把请求的 safe_name 还原为状态下标；不合法返回 None。

    支持：
    - ``state_<n>``（当前统一格式）；
    - ``default``（无状态方块 / 旧请求，映射到下标 0）；
    - ``facing_<dir>``（旧箱子族请求，映射到 ``type=single`` 对应朝向）。
    """
    if not is_hardcoded(short_id):
        return None
    if safe == "default":
        return 0
    if safe.startswith("state_"):
        tail = safe[len("state_"):]
        if not tail.isdigit():
            return None
        index = int(tail)
        return index if index < state_count(short_id) else None
    if short_id.endswith("chest") and safe.startswith("facing_"):
        facing = safe[len("facing_"):]
        if facing in CHEST_FACINGS:
            return state_index(short_id, {"type": "single", "facing": facing})
    return None


def expected_state_metadata(short_id: str) -> tuple[list[str], dict[str, list[str]]]:
    """构建期校验用：返回与 ``block_models.json`` 元数据应一致的 ``(keys, values)``。"""
    spec = HARDCODED_STATE_SPECS[short_id]
    return list(spec.keys), {key: list(spec.values[key]) for key in spec.keys}


# ---------------------------------------------------------------------------
# 基岩版方块状态 → Java 硬编码方块状态（IR 以 Java 命名为准）
# ---------------------------------------------------------------------------

#: 基岩 facing_direction / 旧 aux（低 2 位）→ Java 水平朝向。
#: facing_direction: 2=north,3=south,4=west,5=east；旧 aux: 0=south,1=west,2=north,3=east。
_FACING_DIRECTION_CARDINAL: dict[int, str] = {2: "north", 3: "south", 4: "west", 5: "east"}
_LEGACY_AUX_CARDINAL: tuple[str, ...] = ("south", "west", "north", "east")
#: 基岩 facing_direction（0..5 → down/up/north/south/west/east）→ 潜影盒 facing。
_FACING_DIRECTION_ALL: dict[int, str] = {
    0: "down", 1: "up", 2: "north", 3: "south", 4: "west", 5: "east",
}


def _int_value(value: object, default: int = 0) -> int:
    """把状态值安全地转成整数（bool/数字/数字字符串）。"""
    if isinstance(value, bool):
        return int(value)
    try:
        return int(value)  # type: ignore[arg-type]
    except (TypeError, ValueError):
        return default


def _bedrock_cardinal(states: dict[str, object], aux: int = 0) -> str:
    """从基岩状态取水平朝向（cardinal_direction 优先，其次 facing_direction/aux）。"""
    for key in ("minecraft:cardinal_direction", "cardinal_direction"):
        value = states.get(key)
        if isinstance(value, str) and value in ("north", "south", "east", "west"):
            return value
    for key in ("facing_direction", "minecraft:facing_direction"):
        if key in states:
            value = _FACING_DIRECTION_CARDINAL.get(_int_value(states[key], -1))
            if value is not None:
                return value
    return _LEGACY_AUX_CARDINAL[int(aux) & 3]


def _bedrock_shulker_facing(states: dict[str, object], aux: int = 0) -> str:
    """潜影盒基岩状态 → Java facing（up/down/north/south/east/west）。"""
    for key in (
        "facing_direction",
        "minecraft:facing_direction",
        "facing",
        "minecraft:facing",
    ):
        if key in states:
            value = _FACING_DIRECTION_ALL.get(_int_value(states[key], -1))
            if value is not None:
                return value
    for key in ("minecraft:cardinal_direction", "cardinal_direction"):
        value = states.get(key)
        if isinstance(value, str) and value in ("north", "south", "east", "west"):
            return value
    return "up"


def bedrock_states_to_java(
    short_id: str,
    states: dict[str, object] | None = None,
    aux: int = 0,
) -> dict[str, str]:
    """把基岩硬编码方块的方块状态/aux 转为规范 Java 状态字典。

    基岩结构里的硬编码方块没有 Java blockstate 变体可反查（blockstate 只有单个
    ``""`` 变体），因此在转换 IR 时直接用本函数恢复朝向 / 姿态 / 液面高度；
    缺失的状态取 Java 默认值。无法可靠还原的信息（箱子 left/right、旗帜图案颜色、
    头颅种类等）保持默认，见各分支注释。
    """
    spec = HARDCODED_STATE_SPECS.get(short_id)
    if spec is None:
        return {}
    raw = states or {}
    result: dict[str, str] = {key: spec.values[key][0] for key in spec.keys}

    if short_id in CHEST_IDS:
        # 朝向可恢复；双箱 left/right 需邻接结构判定，这里保持 single（同旧行为）
        result["facing"] = _bedrock_cardinal(raw, aux)
    elif short_id in SHULKER_IDS:
        result["facing"] = _bedrock_shulker_facing(raw, aux)
    elif short_id in GOLEM_IDS:
        result["facing"] = _bedrock_cardinal(raw, aux)
        pose = raw.get("copper_golem_pose", raw.get("minecraft:copper_golem_pose", "standing"))
        pose_str = str(pose).lower()
        if pose_str in GOLEM_POSES:
            result["copper_golem_pose"] = pose_str
    elif short_id in WALL_BANNER_IDS:
        result["facing"] = _bedrock_cardinal(raw, aux)
    elif short_id in STANDING_BANNER_IDS or short_id in FLOOR_HEAD_IDS:
        for key in ("ground_sign_direction", "rotation", "minecraft:ground_sign_direction"):
            if key in raw:
                rotation = _int_value(raw[key], 0) % 16
                result["rotation"] = str(rotation)
                break
    elif short_id in WALL_HEAD_IDS:
        result["facing"] = _bedrock_cardinal(raw, aux)
    elif short_id == "decorated_pot":
        result["facing"] = _bedrock_cardinal(raw, aux)
    elif short_id in ("water", "lava"):
        # 基岩液体高度（0=满格源头，1..7 流下高度，8..15 下落）
        for key in ("liquid_depth", "level", "minecraft:liquid_depth"):
            if key in raw:
                level = max(0, min(15, _int_value(raw[key], 0)))
                result["level"] = str(level)
                break
    return result
