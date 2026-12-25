# -*- coding: utf-8 -*-
"""按需生成 Web 端所需体素变体 JSON（不保留全量 data/voxels）。

从 stdin 读取请求列表 ``[{"id": "oak_stairs", "safe": "facing_east__..."}, ...]``，
用项目体素化流程（Java 26.2 资源包）只生成这些变体，输出到缓存目录
（默认 ``web/.cache/voxels/<id>/<safe>.json``，体积远小于全量 1.2GB）。

- 变体选择与 ``main.py blockstate <id> --json`` 一致：
  ``load_blockstate`` + ``variant_key_to_safe_name`` + ``voxelize_model``（multipart 累积）；
- 输出格式为紧凑的 ``[[x,y,z,"RRGGBB"], ...]``（前端 `voxelJsonToRgb` 原生支持，
  也比旧 dict 格式小很多）；
- 已存在的文件默认跳过（缓存）；模型缺失/为空时不写文件（前端按“无体素模型 → 均匀回退”处理）；
- 仅供 Web 本地中间件按需调用，不替代 `main.py batch --json` 的全量生成。

用法::

    echo '[{"id":"bricks","safe":"default"}]' | python tools/gen_web_voxels.py
    python tools/gen_web_voxels.py --out-dir web/.cache/voxels
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import numpy as np

PROJECT_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(PROJECT_DIR))

from giant_block.java.blockstate_loader import (  # noqa: E402
    get_blockstate_dir,
    load_blockstate,
    variant_key_to_safe_name,
)
from giant_block.hardcoded_spec import is_hardcoded  # noqa: E402
from giant_block.java.voxel_buffer import VoxelBuffer  # noqa: E402
from giant_block.java.voxelizer import voxelize_model  # noqa: E402
from giant_block.paths import JAVA_RESOURCE_PACK  # noqa: E402

DEFAULT_OUT_DIR = PROJECT_DIR / "web" / ".cache" / "voxels"


def _write_voxels(voxels: list[list[object]], output_path: Path) -> bool:
    """把体素列表写为紧凑 hex JSON；空列表返回 False（不落盘）。"""
    if not voxels:
        return False
    output_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = output_path.with_suffix(".json.tmp")
    tmp_path.write_text(
        json.dumps(voxels, ensure_ascii=False, separators=(",", ":")),
        encoding="utf8",
    )
    tmp_path.replace(output_path)
    return True


def _write_hex_json(buffer: VoxelBuffer, output_path: Path) -> bool:
    """把 VoxelBuffer 写为紧凑 hex JSON；空体素模型返回 False（不落盘）。"""
    rgb = buffer.to_rgb_array()
    occupied = np.any(rgb > 0, axis=-1)
    coords = np.argwhere(occupied)
    if coords.size == 0:
        return False
    voxels: list[list[object]] = []
    for i, j, k in coords:
        i, j, k = int(i), int(j), int(k)
        color = rgb[i, j, k]
        hex_rgb = (
            f"{int(round(float(color[0]))):02X}"
            f"{int(round(float(color[1]))):02X}"
            f"{int(round(float(color[2]))):02X}"
        )
        voxels.append([i, j, k, hex_rgb])
    return _write_voxels(voxels, output_path)


def generate_requests(
    requests: list[dict],
    out_dir: Path,
    overwrite: bool = False,
) -> dict[str, list]:
    """生成请求列表中的体素变体，返回统计摘要。"""
    blockstate_dir = get_blockstate_dir(JAVA_RESOURCE_PACK)
    variants_cache: dict[str, dict] = {}
    generated: list[str] = []
    cached: list[str] = []
    missing: list[str] = []
    failed: list[str] = []

    seen: set[str] = set()
    for raw in requests:
        if not isinstance(raw, dict):
            continue
        short_id = str(raw.get("id", "")).strip()
        safe_name = str(raw.get("safe", "")).strip()
        if not short_id or not safe_name:
            continue
        key = f"{short_id}/{safe_name}"
        if key in seen:
            continue
        seen.add(key)
        output_path = out_dir / short_id / f"{safe_name}.json"
        if output_path.exists() and not overwrite:
            cached.append(key)
            continue
        if is_hardcoded(short_id):
            # 资源包无模型 JSON 的硬编码方块：读取烘焙几何 + 图集体素化
            try:
                from hardcoded_voxels import (
                    rgb_array_to_voxel_list,
                    voxelize_hardcoded_variant,
                )

                rgb = voxelize_hardcoded_variant(short_id, safe_name)
                if rgb is None:
                    missing.append(key)
                    continue
                voxels = rgb_array_to_voxel_list(rgb)
                if _write_voxels(voxels, output_path):
                    generated.append(key)
                else:
                    missing.append(key)
            except Exception:
                failed.append(key)
            continue
        try:
            variants = variants_cache.get(short_id)
            if variants is None:
                try:
                    variants = load_blockstate(short_id, blockstate_dir)
                except FileNotFoundError:
                    variants = {}
                variants_cache[short_id] = variants
            if not variants:
                missing.append(key)
                continue
            variant_key = next(
                (k for k in variants if variant_key_to_safe_name(k) == safe_name),
                None,
            )
            if variant_key is None:
                missing.append(key)
                continue
            buffer = VoxelBuffer()
            ok_config = False
            for config in variants[variant_key]:
                try:
                    part_buffer = voxelize_model(
                        config["model"],
                        config.get("x", 0),
                        config.get("y", 0),
                        config.get("uvlock", False),
                    )
                    ok_config = True
                except SystemExit:
                    # voxelize_model 在模型文件不存在时会 sys.exit(1)，这里按失败配置跳过
                    continue
                except Exception:
                    continue
                for (i, j, k), voxel in part_buffer._data.items():
                    for sample in voxel.samples:
                        buffer.write(
                            i, j, k,
                            (sample.r, sample.g, sample.b, sample.a),
                            sample.weight,
                        )
            if not ok_config:
                missing.append(key)
                continue
            if _write_hex_json(buffer, output_path):
                generated.append(key)
            else:
                missing.append(key)
        except Exception:
            failed.append(key)
    return {
        "generated": generated,
        "cached": cached,
        "missing": missing,
        "failed": failed,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="按需生成 Web 端体素变体 JSON")
    parser.add_argument(
        "--out-dir",
        type=Path,
        default=DEFAULT_OUT_DIR,
        help=f"输出缓存目录（默认 {DEFAULT_OUT_DIR}）",
    )
    parser.add_argument("--overwrite", action="store_true", help="覆盖已存在缓存")
    args = parser.parse_args()

    try:
        payload = json.loads(sys.stdin.read() or "[]")
    except json.JSONDecodeError as exc:
        print(json.dumps({"error": f"输入 JSON 非法: {exc}"}, ensure_ascii=False))
        sys.exit(2)
    if not isinstance(payload, list):
        payload = []
    summary = generate_requests(payload, args.out_dir.resolve(), args.overwrite)
    print(json.dumps(summary, ensure_ascii=False))


if __name__ == "__main__":
    main()
