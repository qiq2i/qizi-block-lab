# -*- coding: utf-8 -*-
"""Build .mcstructure (Bedrock NBT) files from voxel RGB data.

Matches each voxel color to the closest block in:
  block_colors.json ∩ full_blocks.json ∖ ban_blocks.json
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import numpy as np
import nbtlib


def hex_to_rgb(hex_str: str) -> tuple[int, int, int]:
    """Convert '#RRGGBB' to (R, G, B) ints."""
    h = hex_str.lstrip("#")
    return (int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16))


def load_json(path: Path) -> Any:
    """Load a JSON file."""
    return json.loads(path.read_text(encoding="utf8"))


def json_to_rgb_array(json_path: Path, size: int = 16) -> np.ndarray:
    """Read a voxel JSON file from voxel_output/ and reconstruct a 16×16×16 RGB array.

    JSON format: [{"x": i, "y": j, "z": k, "r": r, "g": g, "b": b}, ...]
    Only non-empty voxels are included. Empty voxels remain black (0, 0, 0).
    """
    data = json.loads(json_path.read_text(encoding="utf8"))
    # Handle both old format (dict with x/y/z/r/g/b) and hex format ([x, y, z, "RRGGBB"])
    rgb = np.zeros((size, size, size, 3), dtype=np.float32)
    if data and isinstance(data[0], dict):
        for entry in data:
            rgb[int(entry["x"]), int(entry["y"]), int(entry["z"])] = [
                entry["r"], entry["g"], entry["b"]
            ]
    elif data and isinstance(data[0], list):
        for entry in data:
            if len(entry) == 6:
                x, y, z, r, g, b = entry
                rgb[int(x), int(y), int(z)] = [r, g, b]
            elif len(entry) == 4:
                x, y, z, hex_str = entry
                r, g, b = hex_to_rgb(hex_str)
                rgb[int(x), int(y), int(z)] = [r, g, b]
    return rgb


def color_distance(rgb1: tuple[int, int, int], rgb2: tuple[int, int, int]) -> float:
    """Euclidean distance between two RGB colors."""
    dr = rgb1[0] - rgb2[0]
    dg = rgb1[1] - rgb2[1]
    db = rgb1[2] - rgb2[2]
    return dr * dr + dg * dg + db * db


def closest_block(
    voxel_rgb: tuple[int, int, int],
    block_list: list[tuple[str, tuple[int, int, int]]],
) -> str:
    """Find the block ID with the closest average color to voxel_rgb."""
    best_block = "minecraft:air"
    best_dist = float("inf")
    for block_id, avg_rgb in block_list:
        dist = color_distance(voxel_rgb, avg_rgb)
        if dist < best_dist:
            best_dist = dist
            best_block = f"minecraft:{block_id}"
    return best_block


def build_structure(
    rgb: np.ndarray,
    output_path: Path,
    block_colors: dict[str, str],
    full_blocks: set[str],
    ban_blocks: set[str],
    origin: tuple[int, int, int] = (0, 0, 0),
) -> None:
    """Build and save a .mcstructure file from a 16×16×16 RGB array.

    Args:
        rgb: (16, 16, 16, 3) float32 array, values in [0, 255].
        output_path: Where to write the .mcstructure file.
        block_colors: Dict mapping block_id -> "#RRGGBB".
        full_blocks: Set of block IDs that are full cubes.
        ban_blocks: Set of block IDs to exclude.
        origin: World origin coordinates.
    """
    size = rgb.shape[0]  # 16
    occupied = np.any(rgb > 0, axis=-1)

    # Build block list from intersection
    valid_blocks: list[tuple[str, tuple[int, int, int]]] = []
    for bid, color_hex in block_colors.items():
        if bid in full_blocks and bid not in ban_blocks:
            valid_blocks.append((bid, hex_to_rgb(color_hex)))

    # Palette: index 0 = first matched block placeholder (will be replaced),
    # index 1 = minecraft:air
    palette_blocks: list[str] = ["minecraft:air", "minecraft:air"]
    palette_used: set[str] = {"minecraft:air"}
    block_indices: list[int] = []

    for i in range(size):
        for j in range(size):
            for k in range(size):
                if not occupied[i, j, k]:
                    block_indices.append(1)  # air palette index
                else:
                    vox_rgb = (int(round(rgb[i, j, k, 0])),
                               int(round(rgb[i, j, k, 1])),
                               int(round(rgb[i, j, k, 2])))
                    best = closest_block(vox_rgb, valid_blocks)
                    if best not in palette_used:
                        palette_used.add(best)
                        palette_blocks.append(best)
                    block_indices.append(palette_blocks.index(best))

    # Build NBT tree using nbtlib
    block_palette = nbtlib.List[nbtlib.Compound]()
    for pb in palette_blocks:
        block_palette.append(nbtlib.Compound({
            "name": nbtlib.String(pb),
            "states": nbtlib.Compound({}),
            "val": nbtlib.Short(0),
            "version": nbtlib.Int(18168865),
        }))

    # block_indices[0] = palette indices, [1] = all -1s
    index_count = size * size * size
    secondary = nbtlib.List[nbtlib.Int]()
    for _ in range(index_count):
        secondary.append(nbtlib.Int(-1))

    primary = nbtlib.List[nbtlib.Int]()
    for idx in block_indices:
        primary.append(nbtlib.Int(idx))

    block_indices_nbt = nbtlib.List[nbtlib.List[nbtlib.Int]]()
    block_indices_nbt.append(primary)
    block_indices_nbt.append(secondary)

    root = nbtlib.Compound({
        "format_version": nbtlib.Int(1),
        "size": nbtlib.List[nbtlib.Int]([nbtlib.Int(size), nbtlib.Int(size), nbtlib.Int(size)]),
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
            nbtlib.Int(origin[0]),
            nbtlib.Int(origin[1]),
            nbtlib.Int(origin[2]),
        ]),
    })

    output_path.parent.mkdir(parents=True, exist_ok=True)
    nbt_file = nbtlib.File(root, byteorder='little')
    nbt_file.save(str(output_path))
