# -*- coding: utf-8 -*-
"""把原版硬编码方块（无模型 JSON）的烘焙几何体素化为 16³ RGB。

数据来源与源结构三维预览完全一致（由 ``tools/build_web_data.py`` 生成）：

- ``web/src/data/block_models.json``：``h.ids[状态下标]`` 给出 GBM1 列表 id；
- ``web/public/data/block-models.bin``：GBM1 四边形（像素坐标 + 图集 tile UV）；
- ``web/public/data/block-atlas.png``：32 列图集，每格 16×16 像素（tile 0 为缺失占位）。

体素化规则沿用 ``giant_block.java.rasterizer.rasterize_quad``：对每个四边形按
体素中心到平面距离 ≤ 0.6、投影参数 alpha/beta ∈ [0,1] 采样贴图；同一体素多个
采样取平均（与 ``VoxelBuffer.to_rgb_array`` 一致），alpha < 128 的像素镂空。
贴图已在烘焙时完成染色（染料 / 水色 / 末地星空调提亮）。

生成结果按 ``[[x, y, z, "RRGGBB"], ...]`` 写入缓存目录，供 Web 端与 Python 参考实现
按需读取；``gen_web_voxels.generate_requests`` 在识别到硬编码方块时调用本模块。
"""

from __future__ import annotations

import struct
from pathlib import Path
from typing import Any

import numpy as np

from giant_block.hardcoded_spec import index_from_safe, is_hardcoded

PROJECT_DIR = Path(__file__).resolve().parent.parent
WEB_DIR = PROJECT_DIR / "web"
MODEL_META_PATH = WEB_DIR / "src" / "data" / "block_models.json"
MODEL_BIN_PATH = WEB_DIR / "public" / "data" / "block-models.bin"
ATLAS_PATH = WEB_DIR / "public" / "data" / "block-atlas.png"

#: 体素网格边长与图集参数（必须与编译/烘焙端一致）。
VOXEL_EDGE = 16
ATLAS_COLS = 32
TILE_SIZE = 16
#: 非轴对齐（旋转）面：体素中心到平面的最大距离（沿用 rasterize_quad 的 0.6）。
PLANE_TOLERANCE = 0.6
#: 轴对齐面：只取法线反侧一层，最近体素中心到平面距离恒 < 1 像素。
AXIS_PLANE_TOLERANCE = 1.0 - 1e-6
#: 贴图 alpha 低于该值视为透明镂空（与 Web 预览着色器 / voxelizer 的 0.1 cutout 一致）。
ALPHA_CUTOFF = 0.1 * 255
#: 模型中每轴像素坐标 → 体素坐标的缩放（GBM1 顶点存 px × 256）。
GBM1_POSITION_SCALE = 256.0
GBM1_UV_SCALE = 65535.0


class _BakedAssets:
    """懒加载的烘焙几何元数据 / GBM1 二进制 / 图集。"""

    def __init__(self) -> None:
        self._meta: dict[str, Any] | None = None
        self._bin: bytes | None = None
        self._atlas: np.ndarray | None = None

    @property
    def meta(self) -> dict[str, Any]:
        if self._meta is None:
            import json

            self._meta = json.loads(MODEL_META_PATH.read_text(encoding="utf8"))
        return self._meta

    @property
    def binary(self) -> bytes:
        if self._bin is None:
            self._bin = MODEL_BIN_PATH.read_bytes()
        return self._bin

    @property
    def atlas(self) -> np.ndarray:
        if self._atlas is None:
            from PIL import Image

            self._atlas = np.asarray(Image.open(ATLAS_PATH).convert("RGBA"), dtype=np.uint8)
        return self._atlas

    def list_id(self, short_id: str, index: int) -> int | None:
        """硬编码方块短 id + 状态下标 → GBM1 列表 id。"""
        entry = self.meta.get("blocks", {}).get(short_id)
        if not entry or "h" not in entry:
            return None
        ids = entry["h"].get("ids") or []
        if not 0 <= index < len(ids):
            return None
        return int(ids[index])


_ASSETS = _BakedAssets()


def _iter_list_quads(binary: bytes, list_id: int) -> list[list[tuple[float, float, float, float, float, int]]]:
    """读取 GBM1 中一个列表的全部四边形顶点。

    每个顶点返回 ``(x_px, y_px, z_px, tile_u, tile_v, tile)``；tile_u / tile_v 为
    归一化到 16×16 图集格内的 UV（与 WebGL 采样一致）。
    """
    magic, quad_count, part_count, list_count, list_part_count = struct.unpack_from("<4sIIII", binary, 0)
    if magic != b"GBM1":
        raise ValueError(f"block-models.bin 魔数不正确: {magic!r}")
    parts_off = 20
    lists_off = parts_off + part_count * 8
    list_parts_off = lists_off + list_count * 8
    quads_off = list_parts_off + list_part_count * 4
    if list_id < 0 or list_id >= list_count:
        return []
    part_start, part_num = struct.unpack_from("<II", binary, lists_off + list_id * 8)
    result: list[list[tuple[float, float, float, float, float, int]]] = []
    for i in range(part_num):
        part_id = struct.unpack_from("<I", binary, list_parts_off + (part_start + i) * 4)[0]
        quad_start, quad_num = struct.unpack_from("<II", binary, parts_off + part_id * 8)
        for q in range(quad_num):
            if quad_start + q >= quad_count:
                break
            base = quads_off + (quad_start + q) * 48
            vertices: list[tuple[float, float, float, float, float, int]] = []
            for k in range(4):
                x, y, z, u, v, ts = struct.unpack_from("<hhhHHH", binary, base + k * 12)
                vertices.append((
                    x / GBM1_POSITION_SCALE,
                    y / GBM1_POSITION_SCALE,
                    z / GBM1_POSITION_SCALE,
                    u / GBM1_UV_SCALE,
                    v / GBM1_UV_SCALE,
                    ts & 0x3FFF,
                ))
            result.append(vertices)
    return result


def _sample_tile(atlas: np.ndarray, tile: int, u: float, v: float) -> tuple[int, int, int, int]:
    """按图集格内归一化 UV 采样像素（最近邻）。"""
    tx = min(TILE_SIZE - 1, max(0, int(u * TILE_SIZE)))
    ty = min(TILE_SIZE - 1, max(0, int(v * TILE_SIZE)))
    col = tile % ATLAS_COLS
    row = tile // ATLAS_COLS
    px = atlas[row * TILE_SIZE + ty, col * TILE_SIZE + tx]
    return int(px[0]), int(px[1]), int(px[2]), int(px[3])


def voxelize_quads(
    quads: list[list[tuple[float, float, float, float, float, int]]],
    atlas: np.ndarray,
) -> np.ndarray | None:
    """把一组 GBM1 四边形体素化为 (16,16,16,3) uint8 RGB；无采样返回 None。"""
    sum_r = np.zeros((VOXEL_EDGE, VOXEL_EDGE, VOXEL_EDGE), dtype=np.float64)
    sum_g = np.zeros_like(sum_r)
    sum_b = np.zeros_like(sum_r)
    counts = np.zeros((VOXEL_EDGE, VOXEL_EDGE, VOXEL_EDGE), dtype=np.int32)

    for quad in quads:
        (x0, y0, z0, u0, v0, tile) = quad[0]
        (x1, y1, z1, u1, v1, _) = quad[1]
        (x2, y2, z2, u2, v2, _) = quad[2]
        (x3, y3, z3, u3, v3, _) = quad[3]
        ex, ey, ez = x1 - x0, y1 - y0, z1 - z0
        fx, fy, fz = x3 - x0, y3 - y0, z3 - z0
        # 平面法线（cross(e_u, e_v)）
        nx = ey * fz - ez * fy
        ny = ez * fx - ex * fz
        nz = ex * fy - ey * fx
        len_n = (nx * nx + ny * ny + nz * nz) ** 0.5
        len_u2 = ex * ex + ey * ey + ez * ez
        len_v2 = fx * fx + fy * fy + fz * fz
        if len_n < 1e-9 or len_u2 < 1e-12 or len_v2 < 1e-12:
            continue
        nx /= len_n
        ny /= len_n
        nz /= len_n
        plane_d = -(nx * x0 + ny * y0 + nz * z0)

        xs = (x0, x1, x2, x3)
        ys = (y0, y1, y2, y3)
        zs = (z0, z1, z2, z3)
        # 轴对齐面：与 rasterize_quad 的 interior_sign 一致，只保留法线反侧（盒内一侧）
        # 的一层体素；旋转面保留平面两侧，避免薄片 / 斜放部件漏采样。
        axis_aligned = (
            max(xs) - min(xs) < 1e-6
            or max(ys) - min(ys) < 1e-6
            or max(zs) - min(zs) < 1e-6
        )
        # 与 rasterize_quad._quad_bounds 相同的体素包围盒（体素中心在 i+0.5）
        i_min = max(0, int(np.floor(min(xs) - 0.5)))
        i_max = min(VOXEL_EDGE, int(np.ceil(max(xs) + 0.5)))
        j_min = max(0, int(np.floor(min(ys) - 0.5)))
        j_max = min(VOXEL_EDGE, int(np.ceil(max(ys) + 0.5)))
        k_min = max(0, int(np.floor(min(zs) - 0.5)))
        k_max = min(VOXEL_EDGE, int(np.ceil(max(zs) + 0.5)))
        if i_min >= i_max or j_min >= j_max or k_min >= k_max:
            continue

        for i in range(i_min, i_max):
            cx = i + 0.5
            for j in range(j_min, j_max):
                cy = j + 0.5
                for k in range(k_min, k_max):
                    cz = k + 0.5
                    dist = nx * cx + ny * cy + nz * cz + plane_d
                    if axis_aligned:
                        if dist > 1e-6 or dist < -AXIS_PLANE_TOLERANCE:
                            continue
                    elif abs(dist) > PLANE_TOLERANCE:
                        continue
                    dx, dy, dz = cx - x0, cy - y0, cz - z0
                    alpha = (dx * ex + dy * ey + dz * ez) / len_u2
                    if alpha < -1e-6 or alpha > 1.0 + 1e-6:
                        continue
                    beta = (dx * fx + dy * fy + dz * fz) / len_v2
                    if beta < -1e-6 or beta > 1.0 + 1e-6:
                        continue
                    # 双线性插值 UV（顶点顺序 p0,p1,p2,p3）
                    w00 = (1 - alpha) * (1 - beta)
                    w10 = alpha * (1 - beta)
                    w11 = alpha * beta
                    w01 = (1 - alpha) * beta
                    tu = w00 * u0 + w10 * u1 + w11 * u2 + w01 * u3
                    tv = w00 * v0 + w10 * v1 + w11 * v2 + w01 * v3
                    r, g, b, a = _sample_tile(atlas, tile, tu, tv)
                    if a < ALPHA_CUTOFF:
                        continue
                    sum_r[i, j, k] += r
                    sum_g[i, j, k] += g
                    sum_b[i, j, k] += b
                    counts[i, j, k] += 1

    if not np.any(counts > 0):
        return None
    safe_counts = np.maximum(counts, 1).astype(np.float64)
    rgb = np.zeros((VOXEL_EDGE, VOXEL_EDGE, VOXEL_EDGE, 3), dtype=np.uint8)
    occupied = counts > 0
    rgb[..., 0][occupied] = np.clip(np.rint(sum_r[occupied] / safe_counts[occupied]), 0, 255).astype(np.uint8)
    rgb[..., 1][occupied] = np.clip(np.rint(sum_g[occupied] / safe_counts[occupied]), 0, 255).astype(np.uint8)
    rgb[..., 2][occupied] = np.clip(np.rint(sum_b[occupied] / safe_counts[occupied]), 0, 255).astype(np.uint8)
    if not np.any(rgb > 0):
        return None
    return rgb


def voxelize_hardcoded_index(short_id: str, index: int) -> np.ndarray | None:
    """按状态下标体素化一个硬编码方块变体，返回 (16,16,16,3) uint8 RGB 或 None。"""
    list_id = _ASSETS.list_id(short_id, index)
    if list_id is None:
        return None
    quads = _iter_list_quads(_ASSETS.binary, list_id)
    if not quads:
        return None
    return voxelize_quads(quads, _ASSETS.atlas)


def voxelize_hardcoded_variant(short_id: str, safe: str) -> np.ndarray | None:
    """按 safe_name（``state_<下标>`` / ``default`` / 旧箱子 ``facing_*``）体素化。"""
    if not is_hardcoded(short_id):
        return None
    index = index_from_safe(short_id, safe)
    if index is None:
        return None
    return voxelize_hardcoded_index(short_id, index)


def rgb_array_to_voxel_list(rgb: np.ndarray) -> list[list[Any]]:
    """把 (16,16,16,3) RGB 转为紧凑 hex JSON 列表（跳过纯黑 / 空体素）。"""
    voxels: list[list[Any]] = []
    coords = np.argwhere(np.any(rgb > 0, axis=-1))
    for x, y, z in coords:
        r, g, b = rgb[int(x), int(y), int(z)]
        voxels.append([
            int(x), int(y), int(z),
            f"{int(r):02X}{int(g):02X}{int(b):02X}",
        ])
    return voxels
