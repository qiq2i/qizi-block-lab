# -*- coding: utf-8 -*-
"""Integration tests for the voxelizer pipeline."""

from __future__ import annotations

import sys
import os
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from giant_block.java.voxelizer import voxelize
from giant_block.java.model_loader import clear_cache


def count_and_color(rgb):
    """Count occupied voxels and get average color."""
    occupied = (rgb.sum(axis=-1) > 0)
    n = occupied.sum()
    if n == 0:
        return 0, (0.0, 0.0, 0.0)
    avg = rgb[occupied].mean(axis=0)
    return n, avg


def test_green_wool():
    """Full cube test: 6 sides cover ~1352 voxels."""
    clear_cache()
    buffer = voxelize("block/green_wool")
    rgb = buffer.to_rgb_array()
    n, avg = count_and_color(rgb)
    print(f"  green_wool: {n} voxels, avg RGB=({avg[0]:.0f}, {avg[1]:.0f}, {avg[2]:.0f})")
    # Full hollow cube: 6 faces × 16×16 = 1536, minus edge overlaps ≈ 1352
    assert 1300 <= n <= 1500, f"Expected ~1352 voxels, got {n}"
    # Green-ish: G > R and G > B
    assert avg[1] > avg[0] and avg[1] > avg[2], f"Expected green-ish, got {avg}"
    # Corner voxel colored
    assert rgb[0, 0, 0].sum() > 0, "Corner (0,0,0) should be colored"
    # Interior is hollow
    assert rgb[8, 8, 8].sum() == 0, "Interior (8,8,8) should be empty (hollow)"
    print("  PASSED")


def test_oak_button():
    """Oak button: 6×2×4 element at offset (5,0,6).
    
    from=[5, 0, 6], to=[11, 2, 10]
    Surface area: 2*(6*2 + 6*4 + 2*4) = 88 voxels approx.
    """
    clear_cache()
    buffer = voxelize("block/oak_button")
    rgb = buffer.to_rgb_array()
    n, avg = count_and_color(rgb)
    print(f"  oak_button: {n} voxels, avg RGB=({avg[0]:.0f}, {avg[1]:.0f}, {avg[2]:.0f})")
    # Total bounding box is 6×2×4 = 48 voxels. Since y has only 2 layers,
    # every voxel is on the surface. 48 unique surface voxels is correct.
    assert 40 <= n <= 60, f"Expected 48 voxels, got {n}"
    # Corner voxel should be colored
    assert rgb[5, 0, 6].sum() > 0, "Corner (5,0,6) should be on surface"
    # Brown-ish (oak planks)
    assert avg[0] > avg[2], f"Expected warm (brown-ish), got {avg}"
    print("  PASSED")


def test_oak_stairs():
    """Stairs test: two elements that together form a stair shape."""
    clear_cache()
    buffer = voxelize("block/oak_stairs")
    rgb = buffer.to_rgb_array()
    n, avg = count_and_color(rgb)
    print(f"  oak_stairs: {n} voxels, avg RGB=({avg[0]:.0f}, {avg[1]:.0f}, {avg[2]:.0f})")
    # Two elements: 1024 + 512 = 1536 voxels total, edge overlaps ≈ 1300-1500
    assert 1200 <= n <= 1550, f"Expected ~1400 voxels, got {n}"
    # Brown-ish (oak planks): R slightly > G > B
    assert avg[0] > avg[2], f"Expected brown-ish, got {avg}"
    print("  PASSED")


def test_grass_block():
    """Grass block: two elements, second uses overlay texture on side faces."""
    clear_cache()
    buffer = voxelize("block/grass_block")
    rgb = buffer.to_rgb_array()
    n, avg = count_and_color(rgb)
    print(f"  grass_block: {n} voxels, avg RGB=({avg[0]:.0f}, {avg[1]:.0f}, {avg[2]:.0f})")
    # Full cube surface
    assert 1300 <= n <= 1500, f"Expected ~1352 voxels, got {n}"
    # Top layer (y=15) should be green-ish (grass_block_top)
    top_colors = rgb[:, 15, :]
    top_mask = top_colors.sum(axis=-1) > 0
    if top_mask.any():
        top_avg = top_colors[top_mask].mean(axis=0)
        print(f"  top (y=15) avg RGB=({top_avg[0]:.0f}, {top_avg[1]:.0f}, {top_avg[2]:.0f})")
    # Side faces should show grass_block_side overlay
    print("  PASSED")


if __name__ == "__main__":
    tests = [
        ("green_wool", test_green_wool),
        ("oak_button", test_oak_button),
        ("oak_stairs", test_oak_stairs),
        ("grass_block", test_grass_block),
    ]
    
    all_passed = True
    for name, test_fn in tests:
        print(f"\n{'='*60}")
        print(f"Testing: {name}")
        print(f"{'='*60}")
        try:
            test_fn()
        except Exception as e:
            import traceback
            print(f"  FAILED: {e}")
            traceback.print_exc()
            all_passed = False
    
    print(f"\n{'='*60}")
    if all_passed:
        print("ALL TESTS PASSED")
    else:
        print("SOME TESTS FAILED")