# -*- coding: utf-8 -*-
"""统一 IR 与 Java/基岩版适配层测试。"""

from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from giant_block.adapters import (
    bedrock_structure_to_ir,
    block_id_to_canonical,
    canonical_from_bedrock_block,
    ir_to_bedrock_structure,
    normalize_edition,
    read_structure,
    write_structure,
)
from giant_block.ir import (
    CanonicalBlock,
    StructureGrid,
    format_block_state,
    parse_block_state,
)
from giant_block.paths import (
    BAN_BLOCKS_JSON,
    BLOCK_COLORS_JSON,
    FULL_BLOCKS_JSON,
    REFERENCE_STRUCTURES_DIR,
)
from giant_block.structure.java_structure import (
    build_java_structure_from_rgb,
    parse_java_structure,
    write_java_structure,
)
from giant_block.structure.mcstructure import (
    SourceBlock,
    SourceStructure,
    parse_mcstructure,
)


class TestCanonicalText(unittest.TestCase):
    def test_plain_id_defaults_namespace(self) -> None:
        block = parse_block_state("Stone")
        self.assertEqual(block.block_id, "minecraft:stone")
        self.assertEqual(block.states, {})
        self.assertEqual(format_block_state(block), "minecraft:stone")

    def test_states_sorted_and_roundtrip(self) -> None:
        text = "minecraft:oak_stairs[waterlogged=false,half=bottom,facing=east,shape=straight]"
        block = parse_block_state(text)
        self.assertEqual(
            format_block_state(block),
            "minecraft:oak_stairs[facing=east,half=bottom,shape=straight,waterlogged=false]",
        )
        self.assertEqual(block.states["half"], "bottom")

    def test_bool_and_int_values_normalized(self) -> None:
        block = CanonicalBlock("Oak_Door", {"OPEN": True, "facing": "West"})
        self.assertEqual(block.states, {"facing": "west", "open": "true"})

    def test_invalid_text_raises(self) -> None:
        with self.assertRaises(ValueError):
            parse_block_state("minecraft:oak_door[facing]")


class TestBlockIdResolution(unittest.TestCase):
    def test_java_id_with_states(self) -> None:
        block = block_id_to_canonical(
            "minecraft:oak_stairs[facing=east,half=bottom,shape=straight]", "java")
        self.assertEqual(block.block_id, "minecraft:oak_stairs")
        self.assertEqual(block.states["facing"], "east")

    def test_bedrock_ids_normalized_to_java(self) -> None:
        self.assertEqual(block_id_to_canonical("brick_block", "bedrock").block_id,
                         "minecraft:bricks")
        self.assertEqual(block_id_to_canonical("lit_pumpkin", "bedrock").block_id,
                         "minecraft:jack_o_lantern")
        self.assertEqual(block_id_to_canonical("grass_path", "bedrock").block_id,
                         "minecraft:dirt_path")
        self.assertEqual(block_id_to_canonical("minecraft:wooden_door", "bedrock").block_id,
                         "minecraft:oak_door")

    def test_normalize_edition(self) -> None:
        self.assertEqual(normalize_edition("JE"), "java")
        self.assertEqual(normalize_edition("Bedrock"), "bedrock")
        with self.assertRaises(ValueError):
            normalize_edition("unknown")


class TestBedrockToIr(unittest.TestCase):
    def test_wall_torch_direction_inverted(self) -> None:
        torch = SourceBlock("minecraft:torch", {"torch_facing_direction": "south"})
        canonical = canonical_from_bedrock_block(torch)
        self.assertEqual(canonical.block_id, "minecraft:wall_torch")
        self.assertEqual(canonical.states, {"facing": "north"})

    def test_bed_color_from_aux(self) -> None:
        bed = SourceBlock(
            "minecraft:bed",
            {"direction": 2, "head_piece_bit": 1, "occupied_bit": 0},
            aux=14 * 16,
        )
        canonical = canonical_from_bedrock_block(bed)
        self.assertEqual(canonical.block_id, "minecraft:red_bed")
        self.assertEqual(canonical.states, {"facing": "north", "part": "head"})

    def test_fence_connects_to_full_block(self) -> None:
        fence = SourceBlock("minecraft:oak_fence", {})
        stone = SourceBlock("minecraft:stone", {})
        structure = SourceStructure((2, 1, 1), [fence, stone])
        canonical = canonical_from_bedrock_block(fence, structure, (0, 0, 0))
        self.assertEqual(canonical.block_id, "minecraft:oak_fence")
        self.assertEqual(canonical.states["east"], "true")
        self.assertEqual(canonical.states["west"], "false")

    def test_door_upper_uses_lower_state(self) -> None:
        lower = SourceBlock("minecraft:spruce_door", {
            "door_hinge_bit": 0, "minecraft:cardinal_direction": "west",
            "open_bit": 1, "upper_block_bit": 0,
        })
        upper = SourceBlock("minecraft:spruce_door", {
            "door_hinge_bit": 0, "minecraft:cardinal_direction": "west",
            "open_bit": 0, "upper_block_bit": 1,
        })
        structure = SourceStructure((1, 2, 1), [lower, upper])
        canonical = canonical_from_bedrock_block(upper, structure, (0, 1, 0))
        self.assertEqual(canonical.block_id, "minecraft:spruce_door")
        self.assertEqual(canonical.states["half"], "upper")
        self.assertEqual(canonical.states["open"], "true")

    def test_fish1_structure_parsed_to_ir(self) -> None:
        path = REFERENCE_STRUCTURES_DIR / "fish1.mcstructure"
        grid = read_structure(path, "bedrock")
        self.assertEqual(grid.size, (10, 10, 7))
        expected_count = parse_mcstructure(path).voxel_count
        self.assertEqual(grid.voxel_count, expected_count)
        self.assertIn("minecraft:lime_wool", grid.palette_usage)


class TestStructureIoRoundtrip(unittest.TestCase):
    def _sample_grid(self) -> StructureGrid:
        blocks: list[CanonicalBlock | None] = [
            CanonicalBlock("minecraft:stone"),
            None,
            CanonicalBlock(
                "minecraft:oak_stairs",
                {"facing": "east", "half": "bottom", "shape": "straight"},
            ),
            CanonicalBlock("minecraft:dirt"),
            None,
            CanonicalBlock("minecraft:stone"),
            None,
            CanonicalBlock("minecraft:oak_stairs", {"facing": "east"}),
        ]
        return StructureGrid(size=(2, 2, 2), blocks=blocks)

    def test_java_structure_nbt_roundtrip(self) -> None:
        grid = self._sample_grid()
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "sample.nbt"
            write_java_structure(grid, path)
            restored = parse_java_structure(path)
        self.assertEqual(restored.size, grid.size)
        self.assertEqual(
            [None if b is None else format_block_state(b) for b in restored.blocks],
            [None if b is None else format_block_state(b) for b in grid.blocks],
        )

    def test_write_structure_dispatches_by_suffix(self) -> None:
        grid = StructureGrid(size=(2, 1, 1), blocks=[
            CanonicalBlock("minecraft:stone"),
            CanonicalBlock("minecraft:bricks"),
        ])
        with tempfile.TemporaryDirectory() as tmp:
            java_path = Path(tmp) / "a.nbt"
            write_structure(grid, java_path)
            self.assertTrue(java_path.exists())
            restored_java = read_structure(java_path)
            self.assertEqual(
                [format_block_state(b) for b in restored_java.blocks],
                ["minecraft:stone", "minecraft:bricks"],
            )

            bedrock_path = Path(tmp) / "b.mcstructure"
            write_structure(grid, bedrock_path, "bedrock")
            restored_bedrock = read_structure(bedrock_path)
            self.assertEqual(
                [format_block_state(b) for b in restored_bedrock.blocks],
                ["minecraft:stone", "minecraft:bricks"],
            )

    def test_ir_to_bedrock_rejects_stateful_blocks(self) -> None:
        grid = self._sample_grid()
        with self.assertRaises(NotImplementedError):
            ir_to_bedrock_structure(grid)

    def test_build_java_structure_from_rgb(self) -> None:
        rgb = np.zeros((16, 16, 16, 3), dtype=np.float32)
        rgb[0, 0, 0] = (255, 255, 255)
        colors = json.loads(BLOCK_COLORS_JSON.read_text(encoding="utf8"))
        full_blocks = set(json.loads(FULL_BLOCKS_JSON.read_text(encoding="utf8")))
        ban_blocks = set(json.loads(BAN_BLOCKS_JSON.read_text(encoding="utf8")))
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "voxel.nbt"
            build_java_structure_from_rgb(rgb, path, colors, full_blocks, ban_blocks)
            grid = parse_java_structure(path)
        self.assertEqual(grid.size, (16, 16, 16))
        self.assertEqual(grid.voxel_count, 1)
        block = grid.get_block(0, 0, 0)
        assert block is not None
        self.assertIn(block.short_id, full_blocks)


if __name__ == "__main__":
    unittest.main()
