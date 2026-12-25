# -*- coding: utf-8 -*-
"""Entry point for voxelizing Minecraft block models and blockstates.

Usage:
    # Model mode
    py main.py model block/green_wool                      # voxelize a model
    py main.py model block/tnt --html --model               # + model reference overlay
    py main.py model block/oak_stairs --all                 # export JSON + HTML

    # Blockstate mode
    py main.py blockstate acacia_button                    # voxelize all variants
    py main.py blockstate acacia_button --json --structure # 导出体素 JSON 与结构方块
    py main.py blockstate brick_block --bedrock --json     # 用基岩/网易方块 id 输入
    py main.py blockstate acacia_button --structure-java   # 输出 Java 版 .nbt 结构方块
    py main.py blockstate acacia_button --html              # export HTML per variant

    # Batch mode (all blockstates)
    py main.py batch --json                                 # voxelize all blocks
    py main.py batch --voxel_dict                           # 导出 voxel_dict.py
    py main.py batch --structure                            # 仅将已有 JSON 转为结构方块
    py main.py batch --structure-java                       # 输出 Java 版 .nbt 结构方块
    py main.py batch --all                                  # JSON + HTML + 结构方块

    # Dataset modes
    py main.py full_blocks                                  # 扫描完整立方体方块
    py main.py colors [--tint]                              # 生成方块平均颜色表
    py main.py all_blocks                                   # 导出全部 Java 方块 id

    # mcstructure mode: giantize a structure file (Bedrock .mcstructure / Java .nbt)
    py main.py mcstructure fish1 --save                     # 生成基岩版存档 → output/saves/
    py main.py mcstructure <path.mcstructure|path.nbt>      # 仅解析并报告（统一 IR 文本）

    # Legacy (model mode, backward compatible)
    py main.py block/green_wool --html
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np

from giant_block.java.blockstate_loader import (
    get_blockstate_dir,
    get_model_dir,
    get_texture_dir,
    load_blockstate,
)
from giant_block.java.model_loader import clear_cache, resolve_model, resolve_texture
from giant_block.java.rasterizer import TINT_MAP
from giant_block.java.texture_manager import TextureManager
from giant_block.java.voxel_buffer import VoxelBuffer
from giant_block.java.voxelizer import (
    build_rotated_faces,
    get_resource_paths,
    resolve_model_name,
    variant_safe_name,
    voxelize,
    voxelize_model,
    voxelize_variant,
)
from giant_block.paths import (
    ALL_BLOCKS_JSON,
    BAN_BLOCKS_JSON,
    BLOCK_COLORS_JSON,
    FULL_BLOCKS_JSON,
    JAVA_RESOURCE_PACK,
    REFERENCE_STRUCTURES_DIR,
    SAVE_OUTPUT_DIR,
    STRUCTURE_OUTPUT_DIR,
    VOXEL_DIR,
)
from giant_block.bedrock.block_mapper import GiantBlockFactory
from giant_block.bedrock.save_builder import SaveBuildOptions, build_save
from giant_block.adapters import block_id_to_canonical, read_structure
from giant_block.ir import MAX_SOURCE_SIZE_Y, format_block_state
from giant_block.structure.structure_builder import build_structure
from giant_block.structure.java_structure import build_java_structure_from_rgb


def print_voxel_stats(buffer: VoxelBuffer) -> None:
    """Print statistics about the voxelized result."""
    rgb = buffer.to_rgb_array()
    occupied = np.any(rgb > 0, axis=-1)
    n_voxels = np.sum(occupied)
    print(f"Occupied voxels: {n_voxels} / {16*16*16} ({n_voxels/4096*100:.1f}%)")

    if n_voxels > 0:
        occupied_coords = np.argwhere(occupied)
        n_sample = min(5, n_voxels)
        print(f"\nSample voxels (first {n_sample}):")
        for idx in occupied_coords[:n_sample]:
            i, j, k = idx
            color = rgb[i, j, k]
            print(f"  ({i}, {j}, {k}) -> RGB({color[0]:.0f}, {color[1]:.0f}, {color[2]:.0f})")


def _handle_model_mode(args: list[str], flags: set[str]) -> None:
    """Handle 'model <name>' mode."""
    if not args:
        print("Usage: py main.py model <model_name> [options]")
        return
    model_name = args[0]
    _run_model_voxelization(model_name, flags)


def _run_model_voxelization(model_name: str, flags: set[str]) -> None:
    """Voxelize a single model and optionally export."""
    do_json = "--json" in flags or "--all" in flags
    do_html = "--html" in flags or "--all" in flags
    do_model = "--model" in flags

    print(f"Voxelizing: {model_name}")
    buffer = voxelize(model_name)

    faces_data = None
    if do_model and do_html:
        faces_data = build_rotated_faces(model_name)
        if faces_data:
            print(f"Model faces: {len(faces_data)}")

    if do_json:
        json_path = VOXEL_DIR / f"{model_name.replace('/', '_')}.json"
        json_path.parent.mkdir(parents=True, exist_ok=True)
        buffer.export_json(json_path)
        print(f"JSON exported: {json_path}")

    if do_html:
        html_path = VOXEL_DIR / f"{model_name.replace('/', '_')}.html"
        html_path.parent.mkdir(parents=True, exist_ok=True)
        buffer.export_html(html_path, faces_data=faces_data)
        print(f"HTML exported: {html_path}")

    print_voxel_stats(buffer)
    print("\nDone.")


def _handle_blockstate_mode(args: list[str], flags: set[str]) -> None:
    """Handle 'blockstate <name>' mode."""
    if not args:
        print("Usage: py main.py blockstate <block_id> [options]")
        return
    block_id = args[0]
    _voxelize_blockstate(block_id, flags)


def _load_match_sets() -> tuple[dict[str, str], set[str], set[str]]:
    """Load the color-matching block datasets from data/voxels."""
    block_colors = json.loads(BLOCK_COLORS_JSON.read_text(encoding="utf8"))
    full_blocks = set(json.loads(FULL_BLOCKS_JSON.read_text(encoding="utf8")))
    ban_blocks = set(json.loads(BAN_BLOCKS_JSON.read_text(encoding="utf8")))
    return block_colors, full_blocks, ban_blocks


def _voxelize_blockstate(block_id: str, flags: set[str]) -> None:
    """Voxelize all variants of a blockstate."""
    do_json = "--json" in flags or "--all" in flags
    do_html = "--html" in flags or "--all" in flags
    do_structure = "--structure" in flags
    do_structure_java = "--structure-java" in flags

    if "--bedrock" in flags:
        # 输入基岩版 / 网易方块 id → IR 规范化后的 Java id
        block_id = block_id_to_canonical(block_id, "bedrock").short_id

    blockstate_dir = get_blockstate_dir(JAVA_RESOURCE_PACK)
    variants = load_blockstate(block_id, blockstate_dir)

    base_dir = VOXEL_DIR / block_id
    base_dir.mkdir(parents=True, exist_ok=True)

    print(f"Blockstate: {block_id}")
    print(f"Variants: {len(variants)}")

    match_sets = _load_match_sets() if (do_structure or do_structure_java) else None

    for variant_key, configs in sorted(variants.items()):
        # Accumulate voxels from all configs (multipart may have multiple parts)
        buffer = VoxelBuffer()
        for config in configs:
            model_name = config["model"]
            x_rot = config["x"]
            y_rot = config["y"]
            uvlock = config["uvlock"]

            print(f"\n  Variant: {variant_key}")
            print(f"    part: {model_name}, x={x_rot}, y={y_rot}, uvlock={uvlock}")

            part_buffer = voxelize_model(model_name, x_rot, y_rot, uvlock)
            # Accumulate part_buffer into main buffer
            for (i, j, k), voxel in part_buffer._data.items():
                for sample in voxel.samples:
                    buffer.write(i, j, k, (sample.r, sample.g, sample.b, sample.a), sample.weight)

        safe_name = variant_safe_name(variant_key)

        if do_json:
            json_path = base_dir / f"{safe_name}.json"
            buffer.export_json(json_path)

        if do_html:
            # Build faces from all configs merged
            all_faces = []
            for config in configs:
                faces_data = build_rotated_faces(
                    config["model"], config["x"], config["y"], config["uvlock"])
                if faces_data:
                    all_faces.extend(faces_data)
            html_path = base_dir / f"{safe_name}.html"
            buffer.export_html(html_path, faces_data=all_faces if all_faces else None)

        # Export structure file if requested
        if (do_structure or do_structure_java) and match_sets is not None:
            block_colors, full_blocks, ban_blocks = match_sets
            struct_dir = STRUCTURE_OUTPUT_DIR / block_id
            rgb = buffer.to_rgb_array()
            if do_structure:
                struct_path = struct_dir / f"{safe_name}.mcstructure"
                build_structure(rgb, struct_path, block_colors, full_blocks, ban_blocks)
                print(f"    structure: {struct_path}")
            if do_structure_java:
                struct_path = struct_dir / f"{safe_name}.nbt"
                build_java_structure_from_rgb(
                    rgb, struct_path, block_colors, full_blocks, ban_blocks)
                print(f"    structure(java): {struct_path}")

        print_voxel_stats(buffer)

    print(f"\nAll variants exported to: {base_dir}")


def _handle_batch_mode(flags: set[str]) -> None:
    """Handle 'batch' mode: voxelize all blockstates in the blockstates directory."""
    do_json = "--json" in flags or "--all" in flags
    do_html = "--html" in flags or "--all" in flags
    do_voxel_dict = "--voxel_dict" in flags
    do_structure = "--structure" in flags
    do_structure_java = "--structure-java" in flags
    # When only structure output is specified, skip voxelization and read JSON files
    convert_only = (
        (do_structure or do_structure_java)
        and not do_json and not do_html and not do_voxel_dict
    )

    all_voxel_data: dict[str, dict[str, list]] = {}
    blockstate_dir = get_blockstate_dir(JAVA_RESOURCE_PACK)
    match_sets = _load_match_sets() if (do_structure or do_structure_java) else None

    if convert_only:
        print("Converting voxel JSONs to structure files...")
    else:
        print(f"Batch voxelizing {len(list(blockstate_dir.glob('*.json')))} blockstates...")
    print(f"Output: {VOXEL_DIR / '<block_id>'}\n")

    json_files = sorted(blockstate_dir.glob("*.json"))
    total = len(json_files)
    errors: list[tuple[str, str]] = []
    success = 0

    for idx, json_file in enumerate(json_files, 1):
        block_id = json_file.stem
        try:
            print(f"[{idx}/{total}] {block_id}... ", end="", flush=True)
            clear_cache()

            if not convert_only:
                variants = load_blockstate(block_id, blockstate_dir)
            base_dir = VOXEL_DIR / block_id

            if convert_only:
                # Read existing JSON files from data/voxels
                json_dir = base_dir
                if not json_dir.exists():
                    print("SKIP (no JSON dir)")
                    continue
                json_paths = sorted(json_dir.glob("*.json"))
                if not json_paths:
                    print("SKIP (no JSON files)")
                    continue
                if match_sets is None:
                    match_sets = _load_match_sets()
                block_colors, full_blocks, ban_blocks = match_sets
                for jp in json_paths:
                    safe_name = jp.stem
                    rgb = json_to_rgb_array(jp)
                    struct_dir = STRUCTURE_OUTPUT_DIR / block_id
                    if do_structure:
                        build_structure(
                            rgb, struct_dir / f"{safe_name}.mcstructure",
                            block_colors, full_blocks, ban_blocks)
                    if do_structure_java:
                        build_java_structure_from_rgb(
                            rgb, struct_dir / f"{safe_name}.nbt",
                            block_colors, full_blocks, ban_blocks)
                print(f"{len(json_paths)} structures")
                success += 1
                continue

            variants = load_blockstate(block_id, blockstate_dir)
            base_dir.mkdir(parents=True, exist_ok=True)

            for variant_key, configs in sorted(variants.items()):
                # Accumulate voxels from all configs (multipart may have multiple parts)
                buffer = VoxelBuffer()
                all_faces = []
                for config in configs:
                    model_name = config["model"]
                    x_rot = config["x"]
                    y_rot = config["y"]
                    uvlock = config["uvlock"]

                    try:
                        part_buffer = voxelize_model(model_name, x_rot, y_rot, uvlock)
                    except Exception as e:
                        print(f"SKIP (voxelization of {variant_key} failed: {e})")
                        continue

                    # Accumulate part_buffer into main buffer
                    for (i, j, k), voxel in part_buffer._data.items():
                        for sample in voxel.samples:
                            buffer.write(i, j, k, (sample.r, sample.g, sample.b, sample.a), sample.weight)

                    if do_html:
                        faces = build_rotated_faces(model_name, x_rot, y_rot, uvlock)
                        if faces:
                            all_faces.extend(faces)

                safe_name = variant_safe_name(variant_key)

                # Collect voxel data for Python dict
                if do_voxel_dict:
                    rgb = buffer.to_rgb_array()
                    occupied = np.any(rgb > 0, axis=-1)
                    coords = np.argwhere(occupied)
                    voxel_list = []
                    for c in coords:
                        i, j, k = c
                        color = rgb[i, j, k]
                        hex_rgb = f"{int(round(color[0])):02X}{int(round(color[1])):02X}{int(round(color[2])):02X}"
                        voxel_list.append([int(i), int(j), int(k), hex_rgb])
                    if block_id not in all_voxel_data:
                        all_voxel_data[block_id] = {}
                    all_voxel_data[block_id][safe_name] = voxel_list

                if do_json:
                    buffer.export_json(base_dir / f"{safe_name}.json")

                if do_html:
                    html_path = base_dir / f"{safe_name}.html"
                    buffer.export_html(html_path, faces_data=all_faces if all_faces else None)

                # Export structure file if requested
                if (do_structure or do_structure_java) and match_sets is not None:
                    block_colors, full_blocks, ban_blocks = match_sets
                    struct_dir = STRUCTURE_OUTPUT_DIR / block_id
                    rgb = buffer.to_rgb_array()
                    if do_structure:
                        build_structure(
                            rgb, struct_dir / f"{safe_name}.mcstructure",
                            block_colors, full_blocks, ban_blocks)
                    if do_structure_java:
                        build_java_structure_from_rgb(
                            rgb, struct_dir / f"{safe_name}.nbt",
                            block_colors, full_blocks, ban_blocks)

            print(f"{len(variants)} variants")
            success += 1
        except Exception as e:
            error_msg = f"{type(e).__name__}: {e}"
            print(f"ERROR: {error_msg}")
            errors.append((block_id, error_msg))

    # Export voxel_dict.py if requested
    if do_voxel_dict and all_voxel_data:
        out_dir = VOXEL_DIR
        out_dir.mkdir(parents=True, exist_ok=True)
        py_path = out_dir / "voxel_dict.py"
        with open(py_path, "w", encoding="utf8") as f:
            f.write("# -*- coding: utf-8 -*-\n")
            f.write("# Auto-generated voxel dictionary from Minecraft blockstate models\n\n")
            f.write("voxel_dict = ")
            f.write(json.dumps(all_voxel_data, indent=2, ensure_ascii=False))
            f.write("\n")
        print(f"\nVoxel dict exported: {py_path} ({sum(len(v) for v in all_voxel_data.values())} variants)")

    print(f"\n{'='*60}")
    print(f"Batch complete: {success}/{total} blocks voxelized")
    if errors:
        print(f"Errors ({len(errors)}):")
        for block_id, msg in errors:
            print(f"  {block_id}: {msg}")


def _handle_colors_mode(flags: set[str]) -> None:
    """Handle 'colors' mode: generate a block color dictionary."""
    use_tint = "--tint" in flags or "--all" in flags

    blockstate_dir = get_blockstate_dir(JAVA_RESOURCE_PACK)
    texture_dir = get_texture_dir(JAVA_RESOURCE_PACK)
    model_dir = get_model_dir(JAVA_RESOURCE_PACK)

    json_files = sorted(blockstate_dir.glob("*.json"))
    total = len(json_files)
    print(f"Generating color map for {total} blockstates")
    print(f"Tint: {'ON' if use_tint else 'OFF'}\n")

    color_map: dict[str, str] = {}

    for idx, json_file in enumerate(json_files, 1):
        block_id = json_file.stem
        try:
            variants = load_blockstate(block_id, blockstate_dir)
        except Exception:
            continue

        # Collect all unique texture references across all variants
        all_textures: set[str] = set()
        for configs in variants.values():
            for config in configs:
                model_name = config["model"]
                if ":" in model_name:
                    model_name = model_name.split(":", 1)[1]
                model_path = model_dir / f"{model_name}.json"
                if not model_path.exists():
                    continue
                clear_cache()
                model = resolve_model(model_path)
                textures = model.get("textures", {})
                for tex_value in textures.values():
                    if isinstance(tex_value, dict):
                        tex_value = tex_value.get("sprite", "")
                    if isinstance(tex_value, str) and tex_value.startswith("#"):
                        # Resolve texture reference
                        tex_value = resolve_texture(tex_value, textures)
                    if tex_value:
                        all_textures.add(tex_value)

        # Compute average color from all textures
        colors_r: list[float] = []
        colors_g: list[float] = []
        colors_b: list[float] = []
        tex_manager = TextureManager(texture_dir)
        for tex_name in all_textures:
            try:
                img = tex_manager.get(tex_name)
            except FileNotFoundError:
                continue
            pixels = list(img.getdata())  # Returns (R, G, B, A) tuples
            # Apply tint if enabled
            tint_key = tex_name.split(":", 1)[1] if ":" in tex_name else tex_name
            tr, tg, tb = TINT_MAP.get(tint_key, (1.0, 1.0, 1.0)) if use_tint else (1.0, 1.0, 1.0)
            for p in pixels:
                if len(p) >= 4 and p[3] < 128:
                    continue
                colors_r.append(p[0] * tr)
                colors_g.append(p[1] * tg)
                colors_b.append(p[2] * tb)

        if colors_r:
            avg_r = round(sum(colors_r) / len(colors_r))
            avg_g = round(sum(colors_g) / len(colors_g))
            avg_b = round(sum(colors_b) / len(colors_b))
            color_map[block_id] = f"#{avg_r:02X}{avg_g:02X}{avg_b:02X}"

        if idx % 50 == 0:
            print(f"  [{idx}/{total}] {block_id}: {color_map.get(block_id, 'N/A')}")

    # Save to data/voxels/block_colors.json
    BLOCK_COLORS_JSON.parent.mkdir(parents=True, exist_ok=True)
    with open(BLOCK_COLORS_JSON, "w", encoding="utf8") as f:
        json.dump(color_map, f, indent=2, ensure_ascii=False)

    print(f"\n{'='*60}")
    print(f"Color map saved to: {BLOCK_COLORS_JSON}")
    print(f"Blocks with colors: {len(color_map)} / {total}")


def _has_cube_parent(model_name: str) -> bool:
    """Check if a model (resolved) descends from block/cube or block/cube_directional."""
    model_dir, _ = get_resource_paths()
    path = model_dir / f"{resolve_model_name(model_name)}.json"
    if not path.exists():
        return False
    try:
        resolve_model(path)
    except Exception:
        return False
    # Check the resolved model's parent chain by walking up
    # We look at the original file's parent field
    try:
        raw = json.loads(path.read_text(encoding="utf8"))
    except Exception:
        raw = {}
    parent = raw.get("parent", "")
    if parent in ("block/cube", "minecraft:block/cube",
                  "block/cube_directional", "minecraft:block/cube_directional"):
        return True
    if parent:
        return _has_cube_parent(parent.split(":", 1)[-1])
    return False


def _check_full_block(block_id: str, blockstate_dir: Path) -> bool:
    """Check if a blockstate's first variant model is a full 16×16×16 cube."""
    try:
        variants = load_blockstate(block_id, blockstate_dir)
    except Exception:
        return False
    if not variants:
        return False
    # Get first variant's first config
    first_configs = next(iter(variants.values()))
    if not first_configs:
        return False
    model_name = first_configs[0]["model"]
    return _has_cube_parent(model_name)


def _handle_full_blocks_mode() -> None:
    """Handle 'full_blocks' mode: list all blockstate ids that are full 16×16×16 cubes."""
    blockstate_dir = get_blockstate_dir(JAVA_RESOURCE_PACK)

    json_files = sorted(blockstate_dir.glob("*.json"))
    total = len(json_files)
    print(f"Scanning {total} blockstates for full cube blocks...")

    full_blocks: list[str] = []
    for idx, json_file in enumerate(json_files):
        block_id = json_file.stem
        try:
            if _check_full_block(block_id, blockstate_dir):
                full_blocks.append(block_id)
                print(f"  [{idx+1}/{total}] {block_id} -> FULL CUBE")
        except Exception:
            pass

    FULL_BLOCKS_JSON.parent.mkdir(parents=True, exist_ok=True)
    with open(FULL_BLOCKS_JSON, "w", encoding="utf8") as f:
        json.dump(full_blocks, f, indent=2, ensure_ascii=False)

    print(f"\n{'='*60}")
    print(f"Full cube blocks: {len(full_blocks)} / {total}")
    print(f"Saved to: {FULL_BLOCKS_JSON}")


def _handle_all_blocks_mode() -> None:
    """Handle 'all_blocks' mode: list all blockstate ids."""
    blockstate_dir = get_blockstate_dir(JAVA_RESOURCE_PACK)

    all_blocks = sorted(f.stem for f in blockstate_dir.glob("*.json"))
    total = len(all_blocks)
    print(f"Total blocks: {total}")

    ALL_BLOCKS_JSON.parent.mkdir(parents=True, exist_ok=True)
    with open(ALL_BLOCKS_JSON, "w", encoding="utf8") as f:
        json.dump(all_blocks, f, indent=2, ensure_ascii=False)
    print(f"Saved to: {ALL_BLOCKS_JSON}")


def _handle_mcstructure_mode(model_args: list[str], flags: set[str]) -> None:
    """Handle structure mode: giantize a Java .nbt or Bedrock .mcstructure into a save."""
    if not model_args:
        print("Usage: py main.py mcstructure <name|path.mcstructure|path.nbt> [--save]")
        return

    raw_path = Path(model_args[0])
    if raw_path.exists():
        structure_path = raw_path
    else:
        candidates = [
            REFERENCE_STRUCTURES_DIR / f"{model_args[0]}.mcstructure",
            REFERENCE_STRUCTURES_DIR / f"{model_args[0]}.nbt",
        ]
        structure_path = next((p for p in candidates if p.exists()), candidates[0])
    if not structure_path.exists():
        print(f"Error: 结构文件不存在: {model_args[0]}")
        return

    structure = read_structure(structure_path)
    print(f"结构文件: {structure_path}")
    print(f"尺寸: {structure.size}")
    print(f"非空体素数: {structure.voxel_count}")
    for text, count in sorted(structure.palette_usage.items(), key=lambda kv: -kv[1]):
        print(f"  {text}: {count}")
    if structure.size[1] > MAX_SOURCE_SIZE_Y:
        print(
            f"Error: 模型纵向 {structure.size[1]} 体素超过上限 {MAX_SOURCE_SIZE_Y}"
            f"（世界 y 范围 -64..320 共 {MAX_SOURCE_SIZE_Y * 16} 格）"
        )
        return

    if "--save" not in flags:
        print("(未指定 --save，仅解析报告)")
        return

    print("\n开始生成存档...")
    factory = GiantBlockFactory(VOXEL_DIR, BAN_BLOCKS_JSON)

    # 报告哪些方块走了均匀填充回退（缺失体素变体），便于排查外观问题。
    seen: set[str] = set()
    fallbacks: list[str] = []
    for block in structure.blocks:
        if block is None:
            continue
        text = format_block_state(block)
        if text in seen:
            continue
        seen.add(text)
        if factory.get_giant_block(block, structure).fallback:
            fallbacks.append(text)
    if fallbacks:
        print("均匀填充回退（无体素变体数据）:")
        for text in sorted(fallbacks):
            print(f"  {text}")
    else:
        print("所有方块均使用体素化数据，无回退。")

    size_y = structure.size[1]
    # 出生点放在模型中央上表面 (模型从 (0, -64, 0) 向 +X/+Z 铺开)。
    options = SaveBuildOptions(
        level_name=f"巨大化{structure_path.stem}",
        spawn_x=8,
        spawn_y=-64 + size_y * 16 + 2,
        spawn_z=8,
    )
    output_dir = SAVE_OUTPUT_DIR / structure_path.stem
    build_save(output_dir, structure, factory, options)
    print(f"\n存档已生成: {output_dir}")
    print(f"出生点: ({options.spawn_x}, {options.spawn_y}, {options.spawn_z})")
    print("全局调色板:", factory.bedrock_palette)


def main() -> None:
    args = sys.argv[1:]

    if not args or args[0] in ("-h", "--help"):
        print(__doc__)
        return

    # Detect command mode
    mode = None
    positional = list(args)

    if args[0] == "model":
        mode = "model"
        positional = args[1:]
    elif args[0] == "blockstate":
        mode = "blockstate"
        positional = args[1:]
    elif args[0] == "batch":
        mode = "batch"
        positional = args[1:]
    elif args[0] == "colors":
        mode = "colors"
        positional = args[1:]
    elif args[0] == "full_blocks":
        mode = "full_blocks"
        positional = args[1:]
    elif args[0] == "all_blocks":
        mode = "all_blocks"
        positional = args[1:]
    elif args[0] == "mcstructure":
        mode = "mcstructure"
        positional = args[1:]
    else:
        # Legacy mode: first arg is model name
        mode = "model"
        positional = args

    flags = set(a for a in positional if a.startswith("--"))
    model_args = [a for a in positional if not a.startswith("--")]

    if mode == "model":
        _handle_model_mode(model_args, flags)
    elif mode == "blockstate":
        _handle_blockstate_mode(model_args, flags)
    elif mode == "batch":
        _handle_batch_mode(flags)
    elif mode == "colors":
        _handle_colors_mode(flags)
    elif mode == "full_blocks":
        _handle_full_blocks_mode()
    elif mode == "all_blocks":
        _handle_all_blocks_mode()
    elif mode == "mcstructure":
        _handle_mcstructure_mode(model_args, flags)


if __name__ == "__main__":
    main()
