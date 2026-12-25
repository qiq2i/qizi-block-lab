# -*- coding: utf-8 -*-
"""Java 版结构方块文件（.nbt）读写，以及体素 RGB → Java 结构方块。

Java 结构文件格式（gzip 压缩的大端 NBT）：
- root: ``DataVersion``(int), ``size``([x,y,z]), ``palette``([{id, properties?}]),
  ``blocks``([{pos:[x,y,z], state:int, nbt?}]), ``entities``([])
- **Java 26.3 起**调色板条目用 ``id`` / ``properties``（旧版本为 ``Name`` / ``Properties``）；
  解析兼容两种写法，写出统一为 26.3 格式（DataVersion 5023）；
- ``palette`` 条目即 Java 方块 id + blockstate 属性，与统一 IR 一一对应。

对应基岩版格式见 ``mcstructure.py``；两者都通过继承 ``StructureGrid`` 的
统一 IR 读写（见 ``giant_block/adapters.py``）。
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import nbtlib

from ..ir import CanonicalBlock, StructureGrid, format_block_state
from ..paths import JAVA_RESOURCE_PACK
from .structure_builder import closest_block, hex_to_rgb

#: Java 26.3 structure DataVersion (参考结构 ../参考信息/JAVA版26.3结构方块/26.3.nbt).
JAVA_STRUCTURE_DATA_VERSION = 5023
JAVA_DATA_VERSION_FALLBACK = JAVA_STRUCTURE_DATA_VERSION


def java_data_version() -> int:
    """Return the Java structure DataVersion (26.3 = 5023)."""
    return JAVA_STRUCTURE_DATA_VERSION


def _property_value_to_str(value: Any) -> str:
    """把 blockstate 属性值转为字符串（26.3 为 String；兼容字节布尔/数值）。"""
    if isinstance(value, str):
        return value
    if isinstance(value, bool):
        return "true" if value else "false"
    return str(value)


def parse_java_structure(path: Path) -> StructureGrid:
    """Parse a Java structure block .nbt file into the unified IR grid."""
    root = nbtlib.load(str(path))
    for key in ("size", "palette", "blocks"):
        if key not in root:
            raise ValueError(f"缺少 {key} 键: {path}")

    size = tuple(int(v) for v in root["size"])
    if len(size) != 3 or min(size) < 1:
        raise ValueError(f"非法 size: {size}")

    palette: list[CanonicalBlock] = []
    for entry in root["palette"]:
        # Java 26.3: {id, properties?}; 旧格式: {Name, Properties?}
        name = str(entry["id"] if "id" in entry else entry["Name"])
        props = entry.get("properties", entry.get("Properties", {}))
        states = {str(k): _property_value_to_str(v) for k, v in props.items()}
        palette.append(CanonicalBlock(name, states))

    size_x, size_y, size_z = size
    blocks: list[CanonicalBlock | None] = [None] * (size_x * size_y * size_z)
    for entry in root["blocks"]:
        pos = [int(v) for v in entry["pos"]]
        if len(pos) != 3:
            raise ValueError(f"非法 pos: {pos}")
        x, y, z = pos
        if not (0 <= x < size_x and 0 <= y < size_y and 0 <= z < size_z):
            raise ValueError(f"方块坐标越界: {pos}, size={size}")
        state_index = int(entry["state"])
        if not (0 <= state_index < len(palette)):
            raise ValueError(f"非法 state 索引: {state_index}")
        block = palette[state_index]
        if block.block_id == "minecraft:air":
            continue
        blocks[(x * size_y + y) * size_z + z] = block

    return StructureGrid(size=size, blocks=blocks)


def write_java_structure(
    grid: StructureGrid,
    output_path: Path,
    data_version: int | None = None,
) -> None:
    """Write a StructureGrid IR grid as a Java structure block .nbt file."""
    palette: list[CanonicalBlock] = []
    palette_index: dict[str, int] = {}
    blocks_nbt = nbtlib.List[nbtlib.Compound]()

    size_x, size_y, size_z = grid.size
    for x in range(size_x):
        for y in range(size_y):
            for z in range(size_z):
                block = grid.get_block(x, y, z)
                if block is None or block.block_id == "minecraft:air":
                    continue
                text = format_block_state(block)
                index = palette_index.get(text)
                if index is None:
                    index = len(palette)
                    palette_index[text] = index
                    palette.append(block)
                blocks_nbt.append(nbtlib.Compound({
                    "pos": nbtlib.List[nbtlib.Int]([
                        nbtlib.Int(x), nbtlib.Int(y), nbtlib.Int(z),
                    ]),
                    "state": nbtlib.Int(index),
                }))

    palette_nbt = nbtlib.List[nbtlib.Compound]()
    for block in palette:
        # Java 26.3 结构格式：调色板条目为 {id, properties?}（属性按字母序）
        entry: dict[str, Any] = {"id": nbtlib.String(block.block_id)}
        if block.states:
            entry["properties"] = nbtlib.Compound({
                str(k): nbtlib.String(block.states[k])
                for k in sorted(block.states.keys())
            })
        palette_nbt.append(nbtlib.Compound(entry))

    root = nbtlib.Compound({
        "DataVersion": nbtlib.Int(java_data_version() if data_version is None else data_version),
        "size": nbtlib.List[nbtlib.Int]([
            nbtlib.Int(size_x), nbtlib.Int(size_y), nbtlib.Int(size_z),
        ]),
        "palette": palette_nbt,
        "blocks": blocks_nbt,
        "entities": nbtlib.List[nbtlib.Compound](),
    })
    output_path.parent.mkdir(parents=True, exist_ok=True)
    nbtlib.File(root).save(str(output_path), gzipped=True)


def build_java_structure_from_rgb(
    rgb: Any,
    output_path: Path,
    block_colors: dict[str, str],
    full_blocks: set[str],
    ban_blocks: set[str],
) -> None:
    """Match 16³ RGB voxels to Java full-cube blocks and write a Java .nbt structure."""
    import numpy as np

    size = rgb.shape[0]
    occupied = np.any(rgb > 0, axis=-1)
    valid_blocks = [
        (bid, hex_to_rgb(color_hex))
        for bid, color_hex in block_colors.items()
        if bid in full_blocks and bid not in ban_blocks
    ]
    grid_blocks: list[CanonicalBlock | None] = []
    for i in range(size):
        for j in range(size):
            for k in range(size):
                if not occupied[i, j, k]:
                    grid_blocks.append(None)
                    continue
                voxel_rgb = (
                    int(round(rgb[i, j, k, 0])),
                    int(round(rgb[i, j, k, 1])),
                    int(round(rgb[i, j, k, 2])),
                )
                grid_blocks.append(CanonicalBlock(closest_block(voxel_rgb, valid_blocks)))
    grid = StructureGrid(size=(size, size, size), blocks=grid_blocks)
    write_java_structure(grid, output_path)
