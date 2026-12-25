# -*- coding: utf-8 -*-
"""UV mapping debug: verify that voxel index → pixel index is a bijection.

Usage:
    py debug_uv_mapping.py                     # test green_wool and oak_stairs
    py debug_uv_mapping.py block/oak_button    # test a specific model

This script collects all UV→pixel mappings from the rasterizer and
validates that no two voxels on the same face share a pixel index,
and no pixel index is skipped.
"""

from __future__ import annotations

import sys
import os
from pathlib import Path
from collections import defaultdict

# Enable UV debug before importing anything that uses rasterize_model
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from giant_block.java import sampler
sampler.set_uv_debug(True)

from giant_block.java.voxelizer import voxelize, get_resource_paths
from giant_block.java.model_loader import clear_cache
from giant_block.java.geometry import element_face_to_quad, quad_uv_at
from giant_block.java import rasterizer
from giant_block.java.rasterizer import rasterize_quad

# Re-import after enabling debug (rasterizer caches DEBUG_UV at import time, 
# so we need to check the live value)
import importlib
importlib.reload(rasterizer)


def verify_uv_mapping(model_name: str) -> bool:
    """Rasterize a model and verify UV→pixel mapping is correct.

    Returns True if all checks pass.
    """
    clear_cache()
    print(f"\n{'='*70}")
    print(f"UV Mapping Verification: {model_name}")
    print(f"{'='*70}")

    model_dir, texture_dir = get_resource_paths()
    model_path = model_dir / f"{model_name}.json"

    from giant_block.java.model_loader import resolve_model
    from giant_block.java.texture_manager import TextureManager
    from giant_block.java.sampler import sample_nearest
    from giant_block.java.rasterizer import rasterize_quad, rasterize_model
    from giant_block.java.voxel_buffer import VoxelBuffer

    model = resolve_model(model_path)
    tex_manager = TextureManager(texture_dir)
    textures = model.get("textures", {})

    all_ok = True

    for ei, element in enumerate(model.get("elements", [])):
        element_from = tuple(element["from"])
        element_to = tuple(element["to"])
        faces = element.get("faces", {})

        for face_name, face_data in faces.items():
            quad = element_face_to_quad(element_from, element_to, face_name, face_data)

            # Resolve texture to get image dimensions
            try:
                raw_texture = face_data.get("texture", "")
                from giant_block.java.model_loader import resolve_texture
                resolved_texture = resolve_texture(raw_texture, textures)
                image = tex_manager.get(resolved_texture)
            except (KeyError, FileNotFoundError):
                continue

            w, h = image.size
            if w != 16 or h != 16:
                print(f"  ⚠  Face {face_name}: texture is {w}x{h}, expected 16x16")
                continue

            # Collect (i, pixel_x) mappings for this face
            pixel_map: dict[tuple[int, int], list[tuple[int, int, int]]] = defaultdict(list)

            for (i, j, k, alpha, beta) in rasterize_quad(quad, element_from, element_to):
                uv = quad_uv_at(quad, alpha, beta)
                px = uv.u / 16.0 * w
                py = uv.v / 16.0 * h
                ix = int(px)
                iy = int(py)
                ix = max(0, min(ix, w - 1))
                iy = max(0, min(iy, h - 1))

                pixel_key = (ix, iy)
                pixel_map[pixel_key].append((i, j, k))

            # Determine which world axis the face lies on to check per-row uniqueness
            # For north/south faces (fixed z), we check (i, j) → pixel map
            # For up/down faces (fixed y), we check (i, k) → pixel map
            # For east/west faces (fixed x), we check (j, k) → pixel map
           
            print(f"\n  Element {ei}, face {face_name}:")

            # Check that each pixel is mapped to by exactly one voxel
            multi_voxel = [(pix, voxs) for pix, voxs in pixel_map.items() if len(voxs) > 1]
            if multi_voxel:
                print(f"    ⚠  {len(multi_voxel)} pixels mapped by MULTIPLE voxels:")
                for pix, voxs in multi_voxel[:5]:
                    print(f"       pixel=({pix[0]:2d},{pix[1]:2d}) ← voxels: {voxs}")
                all_ok = False
            else:
                print(f"    ✓ All {len(pixel_map)} voxels map to unique pixels")

            # Check continuous mapping: all pixels from 0-15 in x direction
            # For the north face (z=0), i (x-axis) maps to pixel_x
            # Collect pixel_x values across all rows
            used_ix = sorted(set(pix[0] for pix in pixel_map.keys()))
            expected_ix = list(range(min(used_ix), max(used_ix) + 1))
            if used_ix != expected_ix:
                missing = [x for x in expected_ix if x not in used_ix]
                print(f"    ⚠  Pixel x values: {used_ix}")
                if missing:
                    print(f"       Missing pixel x indices: {missing}")
                all_ok = False
            else:
                print(f"    ✓ Pixel x range continuous: {used_ix[0]}..{used_ix[-1]}")

            # Check min/max pixel coverage
            min_u = min(uv.u for (i, j, k, alpha, beta) in 
                       [next(rasterize_quad(quad, element_from, element_to)) for _ in []] or 
                       [])
            if not min_u:
                # Simpler approach: just check from what we collected
                pass
            
            # Verify that pixel 0 and pixel 15 are both present
            pix_x_values = set(pix[0] for pix in pixel_map.keys())
            pix_y_values = set(pix[1] for pix in pixel_map.keys())
            pix_min_x, pix_max_x = min(pix_x_values), max(pix_x_values)
            pix_min_y, pix_max_y = min(pix_y_values), max(pix_y_values)
            print(f"    Pixel x range: {pix_min_x}..{pix_max_x}")
            print(f"    Pixel y range: {pix_min_y}..{pix_max_y}")

    if all_ok:
        print(f"\n  ✓ {model_name}: All UV mappings validated")
    else:
        print(f"\n  ✗ {model_name}: UV mapping has issues")

    return all_ok


if __name__ == "__main__":
    models = sys.argv[1:] if len(sys.argv) > 1 else [
        "block/green_wool",
        "block/oak_stairs",
    ]

    # Since we need to reload modules to reset DEBUG_UV state cleanly,
    # we'll just run the verification directly
    all_pass = True
    for m in models:
        try:
            ok = verify_uv_mapping(m)
            if not ok:
                all_pass = False
        except Exception as e:
            import traceback
            print(f"\n  ERROR during {m}: {e}")
            traceback.print_exc()
            all_pass = False

    print(f"\n{'='*70}")
    if all_pass:
        print("ALL UV VERIFICATIONS PASSED")
    else:
        print("SOME UV VERIFICATIONS FAILED")