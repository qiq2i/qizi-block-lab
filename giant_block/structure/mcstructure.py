# -*- coding: utf-8 -*-
"""Parse a Bedrock .mcstructure structure file into a 3D block grid.

Input format (verified against 网易编辑器 exports and the vanilla format):
- Little-endian NBT with root keys: format_version, size [x, y, z],
  structure_world_origin, structure.block_indices (2 layers), and
  structure.palette.default.block_palette (list of {name, states, ...}).
- block_indices layer 0 holds palette indices (flat list, iterated
  x -> y -> z, matching structure_builder.py write order);
  -1 means "structure void" (outside the structure volume).
- Layer 1 (waterlogging) is ignored by this parser.
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Any

import nbtlib

from ..bedrock.nbt import serialize_root
from ..ir import MAX_SOURCE_SIZE_Y

#: Palette index used by .mcstructure files for "outside the structure".
STRUCTURE_VOID_INDEX = -1

#: Block palette version written into .mcstructure entries (BE 1.21.130).
BLOCK_PALETTE_VERSION = 18168865


@dataclass(frozen=True)
class SourceBlock:
    """One block palette entry resolved to a concrete block."""

    name: str  # Full block name, e.g. "minecraft:lime_wool".
    states: dict[str, Any]  # Block state values converted to plain Python types.
    #: Legacy aux/data value from the palette "val" field. Blocks whose
    #: appearance is not fully described by states (beds) store it here:
    #: bed aux = color * 16 + direction + head_piece_bit * 8.
    aux: int = 0


@dataclass
class SourceStructure:
    """A parsed structure: size plus a flat block grid in x -> y -> z order."""

    size: tuple[int, int, int]
    blocks: list[SourceBlock | None]

    def index_of(self, x: int, y: int, z: int) -> int:
        """Return the flat grid index for (x, y, z)."""
        size_x, size_y, size_z = self.size
        if not (0 <= x < size_x and 0 <= y < size_y and 0 <= z < size_z):
            raise IndexError(f"坐标越界: ({x}, {y}, {z}), size={self.size}")
        return (x * size_y + y) * size_z + z

    def get_block(self, x: int, y: int, z: int) -> SourceBlock | None:
        """Return the block at (x, y, z), or None for air/void."""
        return self.blocks[self.index_of(x, y, z)]

    @property
    def voxel_count(self) -> int:
        """Number of non-air voxels in the structure."""
        return sum(1 for block in self.blocks if block is not None)

    @property
    def palette_usage(self) -> dict[str, int]:
        """Mapping of block name -> voxel count, for reporting."""
        usage: dict[str, int] = {}
        for block in self.blocks:
            if block is not None:
                usage[block.name] = usage.get(block.name, 0) + 1
        return usage


def _nbt_value_to_python(value: Any) -> Any:
    """Convert an nbtlib tag to a plain Python value (recursively)."""
    if isinstance(value, dict):
        return {str(k): _nbt_value_to_python(v) for k, v in value.items()}
    if isinstance(value, (list, nbtlib.List)):
        return [_nbt_value_to_python(v) for v in value]
    # nbtlib scalar tags (Int/Byte/Float/String/...) subclass Python types.
    if isinstance(value, nbtlib.String):
        return str(value)
    if isinstance(value, (int, float)):
        return value.real if isinstance(value, float) else int(value)
    return value


def parse_mcstructure(path: Path) -> SourceStructure:
    """Parse a .mcstructure file into a SourceStructure.

    Args:
        path: Path to the .mcstructure file (little-endian NBT).

    Returns:
        Parsed structure with a flat block grid in x -> y -> z order.

    Raises:
        ValueError: If the file is missing required keys or the model is
            taller than MAX_SOURCE_SIZE_Y voxels.
    """
    root = nbtlib.load(str(path), byteorder="little")

    if "size" not in root or "structure" not in root:
        raise ValueError(f"缺少 size 或 structure 键: {path}")
    size = tuple(int(v) for v in root["size"])
    if len(size) != 3 or min(size) < 1:
        raise ValueError(f"非法 size: {size}")

    if size[1] > MAX_SOURCE_SIZE_Y:
        raise ValueError(
            f"模型纵向 {size[1]} 体素超过上限 {MAX_SOURCE_SIZE_Y}"
            f"（世界 y 范围 -64..320 共 {MAX_SOURCE_SIZE_Y * 16} 格）"
        )

    structure = root["structure"]
    palette_root = structure.get("palette", {})
    if "default" not in palette_root:
        raise ValueError(f"缺少 structure.palette.default 键: {path}")
    block_palette = palette_root["default"].get("block_palette", [])

    palette: list[SourceBlock] = []
    for entry in block_palette:
        name = str(entry.get("name", "minecraft:air"))
        states = _nbt_value_to_python(dict(entry.get("states", {})))
        aux = int(entry.get("val", 0))
        palette.append(SourceBlock(name=name, states=states, aux=aux))

    indices = structure.get("block_indices", [])
    if not indices:
        raise ValueError(f"缺少 block_indices 键: {path}")
    primary = indices[0]
    expected = size[0] * size[1] * size[2]
    if len(primary) != expected:
        raise ValueError(
            f"block_indices 长度 {len(primary)} 与 size 体积 {expected} 不符"
        )

    blocks: list[SourceBlock | None] = []
    for raw_index in primary:
        index = int(raw_index)
        if index == STRUCTURE_VOID_INDEX or index < 0 or index >= len(palette):
            blocks.append(None)
        else:
            block = palette[index]
            blocks.append(None if block.name == "minecraft:air" else block)

    return SourceStructure(size=size, blocks=blocks)


def _state_to_nbt(value: Any) -> Any:
    """Convert a plain Python state value back to an nbtlib tag."""
    if isinstance(value, bool):
        return nbtlib.Byte(1 if value else 0)
    if isinstance(value, int):
        return nbtlib.Int(value)
    if isinstance(value, float):
        return nbtlib.Float(value)
    return nbtlib.String(str(value))


def write_mcstructure(structure: SourceStructure, output_path: Path) -> None:
    """Serialize a raw Bedrock structure grid (SourceStructure) to .mcstructure.

    Index order matches the parser (x -> y -> z). Palette index 0 is always
    ``minecraft:air``; air blocks are written as index 0 and layer 1 is all -1.
    """
    air_key = ("minecraft:air", (), 0)
    palette: list[SourceBlock] = [SourceBlock("minecraft:air", {}, 0)]
    palette_index: dict[tuple[str, tuple, int], int] = {air_key: 0}

    primary: list[int] = []
    for block in structure.blocks:
        if block is None or block.name == "minecraft:air":
            primary.append(0)
            continue
        key = (block.name, tuple(sorted(block.states.items())), block.aux)
        index = palette_index.get(key)
        if index is None:
            index = len(palette)
            palette_index[key] = index
            palette.append(block)
        primary.append(index)

    block_palette = nbtlib.List[nbtlib.Compound]()
    for entry in palette:
        block_palette.append(nbtlib.Compound({
            "name": nbtlib.String(entry.name),
            "states": nbtlib.Compound({
                str(k): _state_to_nbt(v) for k, v in entry.states.items()
            }),
            "val": nbtlib.Short(int(entry.aux)),
            "version": nbtlib.Int(BLOCK_PALETTE_VERSION),
        }))

    size_x, size_y, size_z = structure.size
    block_indices_nbt = nbtlib.List[nbtlib.List[nbtlib.Int]]()
    block_indices_nbt.append(nbtlib.List[nbtlib.Int](
        [nbtlib.Int(i) for i in primary]))
    block_indices_nbt.append(nbtlib.List[nbtlib.Int](
        [nbtlib.Int(-1) for _ in primary]))

    root = nbtlib.Compound({
        "format_version": nbtlib.Int(1),
        "size": nbtlib.List[nbtlib.Int]([
            nbtlib.Int(size_x), nbtlib.Int(size_y), nbtlib.Int(size_z),
        ]),
        "structure": nbtlib.Compound({
            "block_indices": block_indices_nbt,
            "entities": nbtlib.List[nbtlib.Compound](),
            "palette": nbtlib.Compound({
                "default": nbtlib.Compound({
                    "block_palette": block_palette,
                    "block_position_data": nbtlib.Compound({}),
                }),
            }),
        }),
        "structure_world_origin": nbtlib.List[nbtlib.Int]([
            nbtlib.Int(0), nbtlib.Int(0), nbtlib.Int(0),
        ]),
    })

    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_bytes(serialize_root(root))
