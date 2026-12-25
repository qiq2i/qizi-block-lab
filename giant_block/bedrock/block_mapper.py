# -*- coding: utf-8 -*-
"""Map source .mcstructure blocks to giant 16x16x16 voxel blocks.

Pipeline (consistent with the NetEase "巨型方块工坊" behavior):
1. Source palette entry (NetEase name + states) -> official Bedrock name
   (rbn_map ported from NeteaseServerSystem.py) -> Java block id.
2. Bedrock states -> Java blockstate variant safe_name (ported from the
   workshop's _aux_* functions), used to locate
   ``data/voxels/<block_id>/<safe_name>.json``.
3. The 16x16x16 RGB voxel data is color-matched against
   ``block_colors.json ∩ full_blocks.json ∖ ban_blocks.json`` using
   vectorized nearest-color search.
4. Matched Java ids are converted to official Bedrock 1.21.130 names
   (empty states: the appearance is baked into the mini-block colors).

Fallback: when a variant's voxel JSON is missing, the source block itself
(uniform 16x16x16 fill) is used, so the pipeline never fails hard.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
import os
from functools import lru_cache
from pathlib import Path
from typing import Any

import numpy as np

from ..hardcoded_spec import (
    bedrock_states_to_java,
    is_hardcoded,
    safe_name as hardcoded_safe_name,
)
from ..ir import CanonicalBlock, StructureGrid
from ..java.blockstate_loader import (
    get_blockstate_dir,
    load_blockstate,
    match_variant_key,
    variant_key_to_safe_name,
)
from ..paths import JAVA_RESOURCE_PACK
from ..structure.mcstructure import SourceBlock, SourceStructure
from ..structure.structure_builder import hex_to_rgb, json_to_rgb_array


@lru_cache(maxsize=None)
def _java_variants(block_id: str) -> dict[str, Any]:
    """Load Java blockstate variants for a Java block id (cached)."""
    try:
        return load_blockstate(block_id, get_blockstate_dir(JAVA_RESOURCE_PACK))
    except FileNotFoundError:
        return {}

#: 基岩硬编码方块名差异 → Java 规范名（与 adapters 保持一致）。
_BEDROCK_HARDCODED_JAVA_NAMES: dict[str, str] = {
    "minecraft:undyed_shulker_box": "minecraft:shulker_box",
    "minecraft:flowing_water": "minecraft:water",
    "minecraft:flowing_lava": "minecraft:lava",
}

#: NetEase/legacy Bedrock block name -> official Bedrock (== Java id) name.
#: Ported from the workshop's rbn_map (NeteaseServerSystem.py).
NETEASE_NAME_MAP: dict[str, str] = {
    "minecraft:snow_layer": "minecraft:snow",
    "minecraft:snow": "minecraft:snow_block",
    "minecraft:stonecutter_block": "minecraft:stonecutter",
    "minecraft:trip_wire": "minecraft:tripwire",
    "minecraft:mob_spawner": "minecraft:spawner",
    "minecraft:melon_block": "minecraft:melon",
    "minecraft:azalea_leaves_flowered": "minecraft:flowering_azalea_leaves",
    "minecraft:web": "minecraft:cobweb",
    "minecraft:fence_gate": "minecraft:oak_fence_gate",
    "minecraft:normal_stone_stairs": "minecraft:stone_stairs",
    "minecraft:prismarine_bricks_stairs": "minecraft:prismarine_brick_stairs",
    "minecraft:trapdoor": "minecraft:oak_trapdoor",
    "minecraft:wooden_door": "minecraft:oak_door",
    "minecraft:slime": "minecraft:slime_block",
    "minecraft:waxed_copper": "minecraft:waxed_copper_block",
    "minecraft:end_bricks": "minecraft:end_stone_bricks",
    "minecraft:quartz_ore": "minecraft:nether_quartz_ore",
    "minecraft:grass_path": "minecraft:dirt_path",
    "minecraft:lit_redstone_ore": "minecraft:redstone_ore",
    "minecraft:dirt_with_roots": "minecraft:rooted_dirt",
    "minecraft:reeds": "minecraft:sugar_cane",
    "minecraft:noteblock": "minecraft:note_block",
    "minecraft:silver_glazed_terracotta": "minecraft:light_gray_glazed_terracotta",
    "minecraft:lit_pumpkin": "minecraft:jack_o_lantern",
}

#: Java block id -> official Bedrock 1.21.130 name fixups for matched cubes.
#: Most full-cube ids are identical across editions; add entries only when
#: the editions differ.
JAVA_TO_BEDROCK_NAME: dict[str, str] = {
    "snow": "snow_block",
}

#: Minecraft bedrock facing_direction values -> directional suffixes.
#: 0=down, 1=up, 2=north, 3=south, 4=west, 5=east.
FACING_DIRECTION_SUFFIX: dict[int, str] = {
    0: "down",
    1: "up",
    2: "north",
    3: "south",
    4: "west",
    5: "east",
}

#: Bedrock "weirdo_direction" (stairs) -> Java facing.
WEIRDO_DIRECTION_SUFFIX: dict[int, str] = {
    0: "east",
    1: "west",
    2: "south",
    3: "north",
}

#: Bedrock trapdoor "direction" -> Java facing.
TRAPDOOR_DIRECTION_SUFFIX: dict[int, str] = {
    0: "east",
    1: "west",
    2: "south",
    3: "north",
}

#: Bedrock button "facing_direction" -> face + facing suffix.
BUTTON_FACING_SUFFIX: dict[int, str] = {
    0: "face_ceiling__facing_north",
    1: "face_floor__facing_north",
    2: "face_wall__facing_north",
    3: "face_wall__facing_south",
    4: "face_wall__facing_west",
    5: "face_wall__facing_east",
}

#: Bedrock wall sign / coral wall fan "facing_direction" -> Java facing.
WALL_FACING_SUFFIX: dict[int, str] = {
    2: "facing_north",
    3: "facing_south",
    4: "facing_west",
    5: "facing_east",
}

#: safe_name used when a block has no variants (empty variant key).
DEFAULT_SAFE_NAME = "default"

#: Standing torch blocks -> Java wall torch block id, used by
#: rename_for_lookup when the torch hangs on a wall (facing_* safe_name).
WALL_TORCH_RENAME: dict[str, str] = {
    "minecraft:torch": "minecraft:wall_torch",
    "minecraft:soul_torch": "minecraft:soul_wall_torch",
    "minecraft:redstone_torch": "minecraft:redstone_wall_torch",
    "minecraft:copper_torch": "minecraft:copper_wall_torch",
}

#: Bedrock torch_facing_direction points from the torch TO the wall, the
#: opposite of the Java wall_torch facing (verified in game). Invert it.
TORCH_FACING_INVERT: dict[str, str] = {
    "north": "south",
    "south": "north",
    "east": "west",
    "west": "east",
}

#: Bedrock legacy aux value / 16 -> bed color id (aux = color*16 + direction
#: + head_piece_bit*8, verified against jxfk_ck1 palette "val" fields).
BED_COLOR_NAMES: tuple[str, ...] = (
    "white", "orange", "magenta", "light_blue", "yellow", "lime", "pink",
    "gray", "light_gray", "cyan", "purple", "blue", "brown", "green", "red",
    "black",
)

#: Bedrock wall_connection_type_* value -> Java wall connection value.
WALL_CONNECTION_MAP: dict[str, str] = {
    "none": "none",
    "short": "low",
    "tall": "tall",
}

#: Chest-family Bedrock block -> entity texture file (no blockstate model).
CHEST_TEXTURE_FILES: dict[str, str] = {
    "minecraft:chest": "normal.png",
    "minecraft:trapped_chest": "trapped.png",
    "minecraft:ender_chest": "ender.png",
    "minecraft:copper_chest": "copper.png",
    "minecraft:waxed_copper_chest": "copper.png",
    "minecraft:exposed_copper_chest": "copper_exposed.png",
    "minecraft:waxed_exposed_copper_chest": "copper_exposed.png",
    "minecraft:weathered_copper_chest": "copper_weathered.png",
    "minecraft:waxed_weathered_copper_chest": "copper_weathered.png",
    "minecraft:oxidized_copper_chest": "copper_oxidized.png",
    "minecraft:waxed_oxidized_copper_chest": "copper_oxidized.png",
}

#: Suffix length of "_double_slab" used when renaming double slabs.
DOUBLE_SLAB_SUFFIX_LEN = len("double_slab")

#: Suffix length of "_standing_sign" used when renaming standing signs.
STANDING_SIGN_SUFFIX_LEN = len("standing_sign")

#: Suffix length of "_hanging_sign" used when renaming hanging signs.
HANGING_SIGN_SUFFIX_LEN = len("hanging_sign")


def _bool_suffix(value: Any) -> str:
    """Convert a truthy state value to the 'true'/'false' safe-name suffix."""
    return "true" if value else "false"


def resolve_source_name(name: str) -> str:
    """Map a NetEase source block name to the official Bedrock name."""
    return NETEASE_NAME_MAP.get(name, name)


def _strip_prefix(name: str) -> str:
    """Strip the 'minecraft:' prefix from a block name."""
    return name.split(":", 1)[1] if ":" in name else name


def _facing_from_direction(states: dict[str, Any]) -> str:
    """Read a directional state preferring 'minecraft:cardinal_direction'."""
    cardinal = states.get("minecraft:cardinal_direction")
    if isinstance(cardinal, str):
        return cardinal
    return FACING_DIRECTION_SUFFIX.get(int(states.get("facing_direction", 0)), "north")


def compute_safe_name(
    official_name: str,
    states: dict[str, Any],
    structure: SourceStructure | None,
    position: tuple[int, int, int] | None,
    full_blocks: frozenset[str] | set[str] | None = None,
    aux: int = 0,
) -> str:
    """Convert Bedrock block states to a Java blockstate variant safe_name.

    Ported from the workshop's _resolve_structure_name dispatcher
    (NeteaseServerSystem.py). Only variants with existing voxel JSON files
    are matched; unknown blocks fall back to DEFAULT_SAFE_NAME.

    Args:
        official_name: Official Bedrock block name (after rbn_map).
        states: Bedrock block state dict from the source palette.
        structure: Source grid, needed for connection-dependent blocks
            (fence / glass_pane / iron_bars / wall) and door upper halves.
        position: Grid position of the block, needed together with structure.
        full_blocks: Java full-cube block ids; connection blocks (fence,
            pane, bars) also connect to these neighbours.
        aux: Legacy palette "val" data value (bed colors).

    Returns:
        safe_name matching voxel_output JSON filenames, e.g.
        "facing_east__half_bottom__shape_straight".
    """
    name = official_name

    if name.endswith("chest"):
        # Chest family (chest / ender_chest / copper_chest / trapped_chest):
        # rendered by facing variants generated from the entity texture.
        return "facing_" + str(states.get("minecraft:cardinal_direction", "north"))
    if name.endswith("wall") and "wall_connection_type_east" in states:
        # Bedrock walls carry pre-computed connections in the palette.
        return "east_{}__north_{}__south_{}__up_{}__west_{}".format(
            WALL_CONNECTION_MAP.get(
                str(states.get("wall_connection_type_east", "none")), "none"),
            WALL_CONNECTION_MAP.get(
                str(states.get("wall_connection_type_north", "none")), "none"),
            WALL_CONNECTION_MAP.get(
                str(states.get("wall_connection_type_south", "none")), "none"),
            _bool_suffix(bool(states.get("wall_post_bit", False))),
            WALL_CONNECTION_MAP.get(
                str(states.get("wall_connection_type_west", "none")), "none"),
        )
    if name.endswith("wall"):
        return _wall_connections_safe_name(name, structure, position, full_blocks)
    if name.endswith("torch") and name != "minecraft:redstone_wall_torch" \
            and not name.endswith("wall_torch"):
        facing = str(states.get("torch_facing_direction", "top"))
        if name == "minecraft:redstone_torch":
            lit = _bool_suffix(bool(states.get("lit", True)))
            if facing == "top":
                return "lit_" + lit
            return "facing_{}__lit_{}".format(
                TORCH_FACING_INVERT.get(facing, facing), lit)
        if facing == "top":
            return DEFAULT_SAFE_NAME
        return "facing_" + TORCH_FACING_INVERT.get(facing, facing)

    if name in ("minecraft:grass_block", "minecraft:mycelium", "minecraft:podzol"):
        snowy = bool(states.get("snowy", False))
        return "snowy_" + _bool_suffix(snowy)
    if name.endswith("button"):
        base = BUTTON_FACING_SUFFIX.get(int(states.get("facing_direction", 0)),
                                        "face_ceiling__facing_north")
        return base + "__powered_" + _bool_suffix(states.get("button_pressed_bit", False))
    if name.endswith("_door"):
        # Bedrock stores an unreliable open_bit on the upper door half
        # (identical whether open or closed); the lower half at y-1 carries
        # the real facing/open states. Hinge stays from the upper half.
        door_states = states
        if bool(states.get("upper_block_bit", False)) \
                and structure is not None and position is not None:
            lower = _source_block_at(
                structure, position[0], position[1] - 1, position[2])
            if lower is not None and lower.name == name:
                door_states = lower.states
        return "facing_{}__half_{}__hinge_{}__open_{}".format(
            _facing_from_direction(door_states),
            "upper" if states.get("upper_block_bit", False) else "lower",
            "left" if states.get("door_hinge_bit", False) else "right",
            _bool_suffix(door_states.get("open_bit", False)),
        )
    if name.endswith("trapdoor"):
        return "facing_{}__half_{}__open_{}".format(
            TRAPDOOR_DIRECTION_SUFFIX.get(int(states.get("direction", 0)), "east"),
            "top" if states.get("upside_down_bit", False) else "bottom",
            _bool_suffix(states.get("open_bit", False)),
        )
    if (
        (name.endswith("fence") and not name.endswith("fence_gate"))
        or name.endswith("glass_pane")
        or name.endswith("bars")
    ):
        return _fence_connections_safe_name(name, structure, position, full_blocks)
    if name.endswith("fence_gate"):
        return "facing_{}__in_wall_{}__open_{}".format(
            _facing_from_direction(states),
            _bool_suffix(states.get("in_wall_bit", False)),
            _bool_suffix(states.get("open_bit", False)),
        )
    if name == "minecraft:deepslate" \
            or name.endswith("log") or name.endswith("wood") or name.endswith("basalt") \
            or name.endswith("bone_block") or name.endswith("chain") \
            or name.endswith("hay_block") or name.endswith("bamboo_block") \
            or name.endswith("purpur_pillar") or name.endswith("quartz_pillar") \
            or name.endswith("froglight") or name.endswith("crimson_stem") \
            or name.endswith("warped_stem") or name.endswith("hyphae") \
            or name.endswith("infested_deepslate") or name.endswith("muddy_mangrove_roots") \
            or name.endswith("polished_basalt"):
        return "axis_" + str(states.get("pillar_axis", "y"))
    if name == "minecraft:creaking_heart":
        return "axis_{}__creaking_heart_state_{}".format(
            states.get("pillar_axis", "y"),
            states.get("creaking_heart_state", "uprooted"),
        )
    if name == "minecraft:scaffolding":
        return "bottom_" + _bool_suffix(
            int(states.get("stability", 0)) >= 7
        )
    if name == "minecraft:mangrove_propagule":
        return "age_{}__hanging_{}".format(
            int(states.get("propagule_stage", 0)),
            _bool_suffix(bool(states.get("hanging", False))),
        )
    if name == "minecraft:bed" and "head_piece_bit" in states:
        # Single bedrock bed block -> Java <color>_bed head/foot halves.
        # Bedrock bed direction: 0=south, 1=west, 2=north, 3=east.
        part = "head" if int(states.get("head_piece_bit", 0)) else "foot"
        facing = {0: "south", 1: "west", 2: "north", 3: "east"}.get(
            int(states.get("direction", 2)), "north"
        )
        return "facing_{}__part_{}".format(facing, part)
    if name == "minecraft:end_portal_frame":
        return "eye_{}__facing_{}".format(
            _bool_suffix(bool(states.get("end_portal_eye_bit", False))),
            states.get("minecraft:cardinal_direction", "east"),
        )
    if name == "minecraft:glow_lichen":
        # Bedrock bitmask: 1=down, 2=up, 4=south, 8=west, 16=north, 32=east.
        bits = int(states.get("multi_face_direction_bits", 0))
        return "down_{}__east_{}__north_{}__south_{}__up_{}__west_{}".format(
            _bool_suffix(bool(bits & 1)),
            _bool_suffix(bool(bits & 32)),
            _bool_suffix(bool(bits & 16)),
            _bool_suffix(bool(bits & 4)),
            _bool_suffix(bool(bits & 2)),
            _bool_suffix(bool(bits & 8)),
        )
    if name == "minecraft:pointed_dripstone":
        rename = {"merge": "tip_merge"}
        thickness = states.get("dripstone_thickness", "base")
        thickness = rename.get(thickness, thickness)
        return "thickness_{}__vertical_direction_{}".format(
            thickness,
            "down" if states.get("hanging", False) else "up",
        )
    if name.endswith("pressure_plate"):
        return "powered_" + _bool_suffix(states.get("redstone_signal", 0))
    if name.endswith("stairs"):
        return "facing_{}__half_{}__shape_straight".format(
            WEIRDO_DIRECTION_SUFFIX.get(int(states.get("weirdo_direction", 0)), "east"),
            "top" if states.get("upside_down_bit", False) else "bottom",
        )
    if name.endswith("double_slab"):
        return "type_double"
    if name.endswith("slab"):
        return "type_" + str(states.get("minecraft:vertical_half", "bottom"))
    if name.endswith("wall_sign"):
        return WALL_FACING_SUFFIX.get(int(states.get("facing_direction", 2)),
                                      "facing_north")
    if name.endswith("standing_sign"):
        return "rotation_" + str(int(states.get("ground_sign_direction", 0)))
    if name.endswith("golden_rail") or name.endswith("rail"):
        powered = "powered_" + _bool_suffix(states.get("rail_data_bit", False))
        return powered
    if name.endswith("furnace") or name.endswith("smoker"):
        return "facing_{}__lit_{}".format(
            _facing_from_direction(states),
            _bool_suffix(states.get("mc_lit", states.get("lit", False))),
        )
    if name.endswith("dispenser") or name.endswith("dropper"):
        return "facing_{}__triggered_{}".format(
            _facing_from_direction(states),
            _bool_suffix(states.get("triggered_bit", False)),
        )
    if name.endswith("hopper"):
        return "enabled_{}__facing_{}".format(
            _bool_suffix(states.get("toggle_bit", True)),
            FACING_DIRECTION_SUFFIX.get(int(states.get("facing_direction", 0)), "down"),
        )
    if name.endswith("barrel"):
        return "facing_{}__open_{}".format(
            FACING_DIRECTION_SUFFIX.get(int(states.get("facing_direction", 1)), "up"),
            _bool_suffix(states.get("open_bit", False)),
        )
    if name.endswith("glazed_terracotta") or name.endswith("ladder"):
        return "facing_" + _facing_from_direction(states)
    if name.endswith("wall_torch") or name.endswith("redstone_wall_torch"):
        return WALL_FACING_SUFFIX.get(int(states.get("facing_direction", 2)),
                                      "facing_north")
    if name.endswith("anvil") or name.endswith("carved_pumpkin") \
            or name.endswith("jack_o_lantern") or name.endswith("lectern"):
        return "facing_" + _facing_from_direction(states)
    if name.endswith("melon_stem") or name.endswith("pumpkin_stem") \
            or name.endswith("beetroot") or name.endswith("carrots") \
            or name.endswith("potatoes") or name.endswith("wheat") \
            or name.endswith("torchflower_crop"):
        return "age_" + str(int(states.get("growth", states.get("age", 0))))
    if name.endswith("torch"):
        return DEFAULT_SAFE_NAME
    return DEFAULT_SAFE_NAME


def _source_block_at(
    structure: SourceStructure | None,
    x: int,
    y: int,
    z: int,
) -> SourceBlock | None:
    """Return the raw source block at (x, y, z), or None for air/out of range."""
    if structure is None:
        return None
    try:
        return structure.get_block(x, y, z)
    except IndexError:
        return None


def _neighbour_at(
    structure: SourceStructure | None,
    x: int,
    y: int,
    z: int,
) -> str | None:
    """Return the resolved name of the source block at (x, y, z), or None."""
    if structure is None:
        return None
    try:
        neighbour = structure.get_block(x, y, z)
    except IndexError:
        return None
    if neighbour is None:
        return None
    return resolve_source_name(neighbour.name)


def _is_full_solid(java_id: str, full_blocks: set[str] | frozenset[str] | None) -> bool:
    """Check whether a Java block id is a full solid cube (connectable)."""
    if full_blocks is None:
        return False
    return java_id in full_blocks


def _java_id_of(bedrock_name: str) -> str:
    """Strip the minecraft: prefix for comparisons against Java id sets."""
    return bedrock_name.removeprefix("minecraft:")


#: Bedrock/NetEase names differing from the Java id, for neighbour lookups
#: against Java id sets (full_blocks.json).
BEDROCK_TO_JAVA_LOOKUP: dict[str, str] = {
    "minecraft:snow": "minecraft:snow_block",
}


def _java_lookup_id(bedrock_name: str) -> str:
    """Normalize a Bedrock/NetEase neighbour name to its Java id.

    Applies resolve_source_name and rename_for_lookup (e.g. the NetEase
    brick_block is the Java bricks) before stripping the prefix.
    """
    official = resolve_source_name(bedrock_name)
    renamed = rename_for_lookup(official, "")
    renamed = BEDROCK_TO_JAVA_LOOKUP.get(renamed, renamed)
    return _java_id_of(renamed)


def _fence_connections_safe_name(
    name: str,
    structure: SourceStructure | None,
    position: tuple[int, int, int] | None,
    full_blocks: set[str] | frozenset[str] | None = None,
) -> str:
    """Build the connection safe_name for fence / glass_pane / iron_bars.

    A side connects when the neighbour belongs to the same family OR is a
    full solid cube (ported from the workshop's _aux_fence and extended).
    """
    if structure is None or position is None:
        return "east_false__north_false__south_false__west_false"

    x, y, z = position

    def is_connected(dx: int, dz: int) -> bool:
        neighbour_name = _neighbour_at(structure, x + dx, y, z + dz)
        if neighbour_name is None:
            return False
        if name.endswith("fence"):
            if neighbour_name.endswith("fence") or neighbour_name.endswith("fence_gate"):
                return True
        elif name.endswith("glass_pane"):
            if neighbour_name.endswith("glass_pane"):
                return True
        elif neighbour_name.endswith("bars"):
            return True
        return _is_full_solid(_java_lookup_id(neighbour_name), full_blocks)

    return "__".join([
        "east_" + _bool_suffix(is_connected(1, 0)),
        "north_" + _bool_suffix(is_connected(0, -1)),
        "south_" + _bool_suffix(is_connected(0, 1)),
        "west_" + _bool_suffix(is_connected(-1, 0)),
    ])


def _wall_connections_safe_name(
    name: str,
    structure: SourceStructure | None,
    position: tuple[int, int, int] | None,
    full_blocks: set[str] | frozenset[str] | None = None,
) -> str:
    """Build the connection safe_name for walls without palette states.

    A side connects to same-family walls or full solid neighbours: low by
    default, tall when the block above the neighbour is solid or a wall
    (vanilla raises the tower). The post is raised except for a straight
    two-opposite connection with no corner.
    """
    if structure is None or position is None:
        return "east_none__north_none__south_none__up_true__west_none"

    x, y, z = position
    directions = {"east": (1, 0), "north": (0, -1), "south": (0, 1), "west": (-1, 0)}
    connected: dict[str, str] = {}
    for side, (dx, dz) in directions.items():
        neighbour_name = _neighbour_at(structure, x + dx, y, z + dz)
        connects = (
            neighbour_name is not None
            and (neighbour_name.endswith("wall")
                 or _is_full_solid(_java_lookup_id(neighbour_name), full_blocks))
        )
        if not connects:
            connected[side] = "none"
            continue
        above = _neighbour_at(structure, x + dx, y + 1, z + dz)
        raises = above is not None and (
            above.endswith("wall") or _is_full_solid(_java_lookup_id(above), full_blocks)
        )
        connected[side] = "tall" if raises else "low"

    connections = [s for s, v in connected.items() if v != "none"]
    opposite = {"east": "west", "west": "east", "north": "south", "south": "north"}
    if len(connections) == 2 and opposite[connections[0]] == connections[1]:
        post = False
    elif len(connections) == 0:
        post = True
    else:
        post = True
    return "east_{}__north_{}__south_{}__up_{}__west_{}".format(
        connected["east"], connected["north"], connected["south"],
        _bool_suffix(post), connected["west"],
    )


# ---------------------------------------------------------------------------
# Chest entity-texture voxelization
# ---------------------------------------------------------------------------
# Chests are block-entity rendered: the resource pack has no blockstate
# model. The vanilla chest shape is a 14x14x14 box at offset (1, 0, 1)
# split into a 5-voxel lid and a 9-voxel base; face colors are sampled
# from the 64x64 entity texture atlas (verified against normal.png):
#   lid top (14,0)-(28,14); lid side strips rows 14..19;
#   base side strips rows 33..43 (west/north/east/south at x=0/14/28/42);
#   latch pixels (gray) around (0,1)-(5,4).

#: Chest box bounds (min inclusive, max inclusive) inside the 16 cube.
CHEST_MIN = 1
CHEST_MAX = 14
#: Lid height in voxels; the base occupies the remaining rows.
CHEST_LID_ROWS = 5

#: (x0, y0, x1, y1) exclusive regions of the chest entity texture atlas.
CHEST_TEX_TOP = (14, 0, 28, 14)
CHEST_TEX_BOTTOM = (28, 19, 42, 33)
CHEST_TEX_LID_SIDES: dict[str, tuple[int, int, int, int]] = {
    "west": (0, 14, 14, 19),
    "north": (14, 14, 28, 19),
    "east": (28, 14, 42, 19),
    "south": (42, 14, 56, 19),
}
CHEST_TEX_BASE_SIDES: dict[str, tuple[int, int, int, int]] = {
    "west": (0, 33, 14, 43),
    "north": (14, 33, 28, 43),
    "east": (28, 33, 42, 43),
    "south": (42, 33, 56, 43),
}
#: Latch sample region (gray pixels of the knob).
CHEST_TEX_LATCH = (1, 1, 5, 5)
#: Horizontal offset of the latch column within a side strip (0-based).
CHEST_LATCH_U = 6
#: Vertical rows covered by the latch on the front face.
CHEST_LATCH_V = (0, 4)


def chest_rgb_array(texture_path: Path, facing: str) -> np.ndarray:
    """Voxelize the vanilla chest shape with colors from its entity texture.

    Args:
        texture_path: Path to the 64x64 chest entity texture PNG.
        facing: Direction the chest front (latch) faces; one of
            north / south / east / west.

    Returns:
        (16, 16, 16, 3) uint8 RGB array; unoccupied voxels are zero.
    """
    from PIL import Image

    texture = np.asarray(Image.open(texture_path).convert("RGB"))
    rgb = np.zeros((16, 16, 16, 3), dtype=np.uint8)
    latch_color = texture[
        CHEST_TEX_LATCH[1]:CHEST_TEX_LATCH[3],
        CHEST_TEX_LATCH[0]:CHEST_TEX_LATCH[2],
    ].reshape(-1, 3).mean(axis=0).astype(np.uint8)

    def sample(region: tuple[int, int, int, int], u: int, v: int) -> tuple[int, int, int]:
        """Sample the texture at (u, v) inside an atlas region."""
        x0, y0, _, _ = region
        return tuple(int(c) for c in texture[y0 + v, x0 + u])

    def side_color(face: str, u: int, v: int) -> tuple[int, int, int]:
        """Sample a side strip: lid rows for v < lid rows, base below."""
        if v < CHEST_LID_ROWS:
            return sample(CHEST_TEX_LID_SIDES[face], u, v)
        return sample(CHEST_TEX_BASE_SIDES[face], u, v - CHEST_LID_ROWS)

    for x in range(CHEST_MIN, CHEST_MAX + 1):
        for y in range(0, CHEST_MAX):  # 0..13 (14 tall)
            for z in range(CHEST_MIN, CHEST_MAX + 1):
                shell = (
                    x in (CHEST_MIN, CHEST_MAX)
                    or y in (0, CHEST_MAX)
                    or z in (CHEST_MIN, CHEST_MAX)
                )
                if not shell:
                    continue
                if y == CHEST_MAX:
                    color = sample(CHEST_TEX_TOP, x - CHEST_MIN, z - CHEST_MIN)
                elif y == 0:
                    color = sample(CHEST_TEX_BOTTOM, x - CHEST_MIN, z - CHEST_MIN)
                elif z == CHEST_MIN:
                    color = side_color("north", x - CHEST_MIN, y)
                elif z == CHEST_MAX:
                    color = side_color("south", x - CHEST_MIN, y)
                elif x == CHEST_MIN:
                    color = side_color("west", z - CHEST_MIN, y)
                else:
                    color = side_color("east", z - CHEST_MIN, y)
                rgb[x, y, z] = color

    # Latch: gray column on the front face center.
    u = CHEST_LATCH_U
    v0, v1 = CHEST_LATCH_V
    if facing == "north":
        for v in range(v0, v1):
            rgb[CHEST_MIN + u, v, CHEST_MIN] = latch_color
    elif facing == "south":
        for v in range(v0, v1):
            rgb[CHEST_MIN + u, v, CHEST_MAX] = latch_color
    elif facing == "west":
        for v in range(v0, v1):
            rgb[CHEST_MIN, v, CHEST_MIN + u] = latch_color
    else:  # east
        for v in range(v0, v1):
            rgb[CHEST_MAX, v, CHEST_MIN + u] = latch_color
    return rgb


def rename_for_lookup(
    official_name: str,
    safe_name: str,
    states: dict[str, Any] | None = None,
    aux: int = 0,
) -> str:
    """Rename certain blocks to their Java ids before voxel lookup.

    Mirrors the workshop renames: double slabs -> slab, standing signs ->
    signs, hanging signs -> wall_hanging_sign variants, chain -> iron_chain,
    wall-hung torches -> the Java wall torch block. ``states``/``aux`` are
    needed for state-dependent renames (bed color: state "color" first,
    else the legacy aux high nibble).
    """
    if official_name.endswith("_double_slab"):
        return official_name[:-DOUBLE_SLAB_SUFFIX_LEN] + "slab"
    if official_name.endswith("_standing_sign"):
        return official_name[:-STANDING_SIGN_SUFFIX_LEN] + "sign"
    if official_name.endswith("_hanging_sign"):
        return official_name[:-HANGING_SIGN_SUFFIX_LEN] + "wall_hanging_sign"
    if official_name in WALL_TORCH_RENAME and safe_name.startswith("facing_"):
        return WALL_TORCH_RENAME[official_name]
    if official_name == "minecraft:brick_block":
        # Official Bedrock name differs from the Java id.
        return "minecraft:bricks"
    if official_name == "minecraft:bed":
        color = (states or {}).get("color")
        if color is None:
            color = BED_COLOR_NAMES[(aux >> 4) & 0xF]
        return f"minecraft:{color}_bed"
    return official_name


@dataclass
class GiantBlock:
    """A cached giant representation of one source block type."""

    source_name: str
    safe_name: str
    #: (16, 16, 16) int array of palette indices; 0 is always air.
    palette_indices: np.ndarray
    fallback: bool  # True when the uniform-fill fallback was used.


def _voxel_cache_dir() -> Path:
    """按需体素变体缓存目录（与 Web 端一致：GIANT_VOXEL_CACHE 或 web/.cache/voxels）。"""
    env = os.environ.get("GIANT_VOXEL_CACHE")
    if env:
        return Path(env)
    return Path(__file__).resolve().parents[2] / "web" / ".cache" / "voxels"


def _ensure_voxel_variant(java_block_id: str, safe_name: str) -> Path | None:
    """取按需生成的体素变体 JSON；缺失时调用 Web 生成脚本（只生成该变体）。

    ``data/voxels`` 不再保留全量变体（约 1.2GB）；生成结果写入缓存目录（默认
    ``web/.cache/voxels``，与 Web 端/Vite 中间件共用）。无体素模型时返回 None
    （调用方走均匀填充回退）。
    """
    cache_dir = _voxel_cache_dir()
    cached = cache_dir / java_block_id / f"{safe_name}.json"
    if cached.exists():
        return cached
    project_dir = Path(__file__).resolve().parents[2]
    tools_dir = project_dir / "tools"
    import sys

    if str(tools_dir) not in sys.path:
        sys.path.insert(0, str(tools_dir))
    try:
        from gen_web_voxels import generate_requests

        generate_requests([{"id": java_block_id, "safe": safe_name}], cache_dir)
    except Exception:
        return None
    return cached if cached.exists() else None


class GiantBlockFactory:
    """Builds and caches giant 16x16x16 palette-index blocks for source blocks."""

    def __init__(
        self,
        voxel_dir: Path,
        ban_blocks_path: Path,
        chest_texture_dir: Path | None = None,
    ) -> None:
        """Load color palette data and prepare the global Bedrock palette.

        Args:
            voxel_dir: Directory containing block_colors.json, full_blocks.json
                and per-block voxel JSON subdirectories.
            ban_blocks_path: Path to ban_blocks.json.
            chest_texture_dir: Directory with chest entity textures
                (textures/entity/chest from the resource pack); defaults to
                the 26.2 pack next to the project directory.
        """
        self.voxel_dir = voxel_dir
        if chest_texture_dir is None:
            from ..paths import JAVA_RESOURCE_PACK

            chest_texture_dir = (
                JAVA_RESOURCE_PACK / "assets/minecraft/textures/entity/chest"
            )
        self._chest_texture_dir = chest_texture_dir
        block_colors: dict[str, str] = _load_json(
            voxel_dir / "block_colors.json")
        full_blocks: set[str] = set(_load_json(voxel_dir / "full_blocks.json"))
        ban_blocks: set[str] = set(_load_json(ban_blocks_path))
        self._full_blocks = full_blocks

        self._java_ids: list[str] = []
        self._java_colors: list[tuple[int, int, int]] = []
        for block_id, color_hex in block_colors.items():
            if block_id in full_blocks and block_id not in ban_blocks:
                self._java_ids.append(block_id)
                self._java_colors.append(hex_to_rgb(color_hex))
        self._java_color_matrix = np.array(self._java_colors, dtype=np.float32)

        #: Global palette of official Bedrock names; index 0 is always air.
        self.bedrock_palette: list[str] = ["minecraft:air"]
        self._palette_index_by_name: dict[str, int] = {"minecraft:air": 0}
        self._cache: dict[tuple, GiantBlock] = {}

    def palette_index(self, bedrock_name: str) -> int:
        """Return the global palette index for a Bedrock name, adding if new."""
        index = self._palette_index_by_name.get(bedrock_name)
        if index is None:
            index = len(self.bedrock_palette)
            self.bedrock_palette.append(bedrock_name)
            self._palette_index_by_name[bedrock_name] = index
        return index

    def to_bedrock_name(self, java_id: str) -> str:
        """Convert a matched Java id to the official Bedrock name."""
        bedrock_id = JAVA_TO_BEDROCK_NAME.get(java_id, java_id)
        return f"minecraft:{bedrock_id}"

    def _get_giant_block_ir(self, block: CanonicalBlock) -> GiantBlock:
        """Return the cached giant block for an IR (Java canonical) block."""
        key = ("ir", block.block_id, tuple(sorted(block.states.items())))
        cached = self._cache.get(key)
        if cached is not None:
            return cached

        short_id = block.short_id
        official_name = f"minecraft:{short_id}"
        giant: GiantBlock | None = None
        if is_hardcoded(short_id):
            # 原版硬编码方块：按状态下标取烘焙几何体素化结果 state_<下标>
            safe_name = hardcoded_safe_name(short_id, block.states)
            giant = self._build_from_voxel_json(short_id, safe_name)
            if giant is None and official_name.endswith("chest"):
                # 生成器不可用时的旧实体贴图近似回退
                facing = block.states.get("facing", "north")
                giant = self._build_chest_block(official_name, f"facing_{facing}")
        else:
            variants = _java_variants(short_id)
            variant_key = match_variant_key(variants, block.states) if variants else None
            if variant_key is not None:
                safe_name = variant_key_to_safe_name(variant_key)
                giant = self._build_from_voxel_json(short_id, safe_name)
        if giant is None:
            giant = self._build_uniform_fallback(self.to_bedrock_name(short_id))
        self._cache[key] = giant
        return giant

    def get_giant_block(
        self,
        source: SourceBlock | CanonicalBlock,
        structure: SourceStructure | StructureGrid | None = None,
        position: tuple[int, int, int] | None = None,
    ) -> GiantBlock:
        """Return the cached giant block for a source palette entry or IR block.

        Lookup order: voxel_output JSON -> color match; missing variant ->
        uniform fill with the source block itself.
        """
        if isinstance(source, CanonicalBlock):
            return self._get_giant_block_ir(source)
        official_name = resolve_source_name(source.name)
        safe_name = compute_safe_name(
            official_name, source.states, structure, position,
            self._full_blocks, source.aux)
        key = (official_name, safe_name, source.aux)
        cached = self._cache.get(key)
        if cached is not None:
            return cached

        java_block_id = _strip_prefix(rename_for_lookup(
            official_name, safe_name, source.states, source.aux))
        java_block_id = _BEDROCK_HARDCODED_JAVA_NAMES.get(
            f"minecraft:{java_block_id}", f"minecraft:{java_block_id}").removeprefix("minecraft:")
        hard_states: dict[str, str] | None = None
        if is_hardcoded(java_block_id):
            hard_states = bedrock_states_to_java(java_block_id, source.states, source.aux)
            safe_name = hardcoded_safe_name(java_block_id, hard_states)
        giant = self._build_from_voxel_json(java_block_id, safe_name)
        if giant is None and official_name.endswith("chest"):
            legacy_facing = (hard_states or {}).get("facing", "north")
            giant = self._build_chest_block(official_name, f"facing_{legacy_facing}")
        if giant is None:
            giant = self._build_uniform_fallback(official_name)
        self._cache[key] = giant
        return giant

    def get_giant_block_at(
        self,
        structure: SourceStructure,
        x: int,
        y: int,
        z: int,
    ) -> GiantBlock | None:
        """Return the giant block for the source voxel at (x, y, z), or None for air."""
        source_block = structure.get_block(x, y, z)
        if source_block is None:
            return None
        return self.get_giant_block(source_block, structure, (x, y, z))

    def _build_from_voxel_json(self, java_block_id: str, safe_name: str) -> GiantBlock | None:
        """Color-match a voxel_output JSON into a giant block, or None."""
        json_path = self.voxel_dir / java_block_id / f"{safe_name}.json"
        if not json_path.exists():
            json_path = _ensure_voxel_variant(java_block_id, safe_name)  # type: ignore[assignment]
            if json_path is None:
                return None
        rgb = json_to_rgb_array(json_path)
        if not np.any(rgb > 0):
            return None
        palette_indices = self._match_colors_to_palette(rgb)
        return GiantBlock(
            source_name=f"minecraft:{java_block_id}",
            safe_name=safe_name,
            palette_indices=palette_indices.reshape(16, 16, 16),
            fallback=False,
        )

    def _match_colors_to_palette(self, rgb: np.ndarray) -> np.ndarray:
        """Vectorized nearest-color match of an RGB voxel array to the palette.

        Args:
            rgb: (16, 16, 16, 3) array; zero voxels stay air (index 0).

        Returns:
            Flat (4096,) int32 array of palette indices.
        """
        occupied = np.any(rgb > 0, axis=-1)
        flat_colors = rgb.reshape(-1, 3)
        palette_indices = np.zeros(4096, dtype=np.int32)
        occupied_flat = occupied.reshape(-1)
        distances = (
            (flat_colors[occupied_flat][:, None, :] - self._java_color_matrix[None, :, :]) ** 2
        ).sum(axis=-1)
        best_java = distances.argmin(axis=1)
        bedrock_names = [
            self.to_bedrock_name(self._java_ids[i]) for i in best_java
        ]
        for name in bedrock_names:
            self.palette_index(name)
        palette_indices[occupied_flat] = [
            self._palette_index_by_name[name] for name in bedrock_names
        ]
        return palette_indices

    def _build_chest_block(self, official_name: str, safe_name: str) -> GiantBlock | None:
        """Build a chest-family giant block from its entity texture.

        Chests have no blockstate model in the resource pack (block entity
        rendering), so the 14x14x14 box shape is voxelized directly with
        face colors sampled from ``textures/entity/chest/<variant>.png``.
        """
        texture_name = CHEST_TEXTURE_FILES.get(official_name)
        if texture_name is None:
            return None
        facing = safe_name.removeprefix("facing_")
        if facing not in ("north", "south", "east", "west"):
            return None
        texture_path = self._chest_texture_dir / texture_name
        if not texture_path.exists():
            return None
        rgb = chest_rgb_array(texture_path, facing)
        palette_indices = self._match_colors_to_palette(rgb)
        return GiantBlock(
            source_name=official_name,
            safe_name=safe_name,
            palette_indices=palette_indices.reshape(16, 16, 16),
            fallback=False,
        )

    def _build_uniform_fallback(self, official_name: str) -> GiantBlock:
        """Uniform 16x16x16 fill with the source block itself."""
        index = self.palette_index(official_name)
        return GiantBlock(
            source_name=official_name,
            safe_name=DEFAULT_SAFE_NAME,
            palette_indices=np.full((16, 16, 16), index, dtype=np.int32),
            fallback=True,
        )


def _load_json(path: Path) -> Any:
    """Load a JSON file."""
    return json.loads(path.read_text(encoding="utf8"))
