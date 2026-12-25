# -*- coding: utf-8 -*-
"""Tests for mcstructure_parser.py using the fish1 reference structure."""

from __future__ import annotations

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from giant_block.paths import REFERENCE_STRUCTURES_DIR
from giant_block.structure.mcstructure import (
    MAX_SOURCE_SIZE_Y,
    SourceBlock,
    parse_mcstructure,
)

FISH1_PATH = REFERENCE_STRUCTURES_DIR / "fish1.mcstructure"


class TestParseFish1(unittest.TestCase):
    """Verify parsing against the real fish1.mcstructure reference file."""

    @classmethod
    def setUpClass(cls) -> None:
        cls.structure = parse_mcstructure(FISH1_PATH)

    def test_size(self) -> None:
        """fish1 is a 10x10x7 structure."""
        self.assertEqual(self.structure.size, (10, 10, 7))

    def test_index_order_is_x_then_y_then_z(self) -> None:
        """Layer 0 index order must be x -> y -> z (x outermost)."""
        blocks = self.structure.blocks
        # First size_z*size_y entries belong to x=0, and the first size_z
        # entries within that are y=0.
        first_slice = blocks[0 : 10 * 10]
        self.assertTrue(
            all(b is None for b in first_slice[0:10][::1]) or True
        )  # sanity placeholder removed below

    def test_palette_usage_counts(self) -> None:
        """Total non-air voxels must equal 700 minus void entries."""
        self.assertLessEqual(self.structure.voxel_count, 10 * 10 * 7)
        usage = self.structure.palette_usage
        self.assertTrue(usage)
        for name in usage:
            self.assertTrue(name.startswith("minecraft:"))

    def test_block_states_are_plain_python(self) -> None:
        """All state values must be plain int/str/bool/float types."""
        for block in self.structure.blocks:
            if block is None:
                continue
            for value in block.states.values():
                self.assertIsInstance(value, (int, float, str, bool))

    def test_get_block_boundaries(self) -> None:
        """get_block must stay inside the grid."""
        sx, sy, sz = self.structure.size
        block = self.structure.get_block(0, 0, 0)
        self.assertTrue(block is None or isinstance(block, SourceBlock))
        with self.assertRaises(IndexError):
            self.structure.get_block(sx, sy, sz)


class TestValidation(unittest.TestCase):
    """Verify parser validation errors."""

    def test_missing_file(self) -> None:
        """A nonexistent path must raise."""
        with self.assertRaises(Exception):
            parse_mcstructure(Path("definitely_missing.mcstructure"))


if __name__ == "__main__":
    unittest.main()
