# -*- coding: utf-8 -*-
"""硬编码方块（资源包无模型 JSON）与全方块状态覆盖回归。

覆盖：
- `giant_block/hardcoded_spec.py` 的 88 个硬编码方块 / 861 个状态与烘焙元数据一致；
- 烘焙裁片 UV 像素吸附（铜傀儡 / 猪灵等 64×64 贴图边缘不再被多裁 1 像素）；
- 全部硬编码状态几何非空且能体素化非空，朝向 / 姿态改变确实改变体素；
- 全 1189 个可见方块（1194 去除 5 个隐藏方块）的默认与全部状态几何存在；
- 维基/资源包核对发现的薄片方块（绊线 32 状态、瓜/南瓜茎 age=0、重核）体素化非空。
"""

from __future__ import annotations

import json
import struct
import sys
import unittest
from pathlib import Path

import numpy as np

PROJECT_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(PROJECT_DIR))
sys.path.insert(0, str(PROJECT_DIR / "tools"))

from giant_block.hardcoded_spec import (  # noqa: E402
    HARDCODED_STATE_SPECS,
    all_hardcoded_ids,
    expected_state_metadata,
    index_from_safe,
    safe_name,
    state_count,
    state_index,
    states_for_index,
)
from giant_block.ir import CanonicalBlock  # noqa: E402
from giant_block.adapters import bedrock_id_to_java_id, canonical_from_bedrock_block  # noqa: E402
from giant_block.structure.mcstructure import SourceBlock  # noqa: E402
from giant_block.java.voxelizer import voxelize_model  # noqa: E402
import hardcoded_block_models as hbm  # noqa: E402
import hardcoded_voxels as hv  # noqa: E402

WEB_DIR = PROJECT_DIR / "web"
MODEL_META = json.loads((WEB_DIR / "src" / "data" / "block_models.json").read_text(encoding="utf8"))
MODEL_BLOCKS = MODEL_META["blocks"]
BLOCK_COLORS = json.loads((PROJECT_DIR / "data" / "voxels" / "block_colors.json").read_text(encoding="utf8"))
JAVA_VARIANTS = json.loads((WEB_DIR / "src" / "data" / "java_variants.json").read_text(encoding="utf8"))
MODEL_BIN = (WEB_DIR / "public" / "data" / "block-models.bin").read_bytes()

HIDDEN_BLOCKS = {"barrier", "bubble_column", "light", "moving_piston", "structure_void"}


def _gbm1_layout() -> tuple[dict[int, int], bytes]:
    """返回 GBM1 的 list id → 四边形数量映射。"""
    _, quad_count, part_count, list_count, list_part_count = struct.unpack_from("<4sIIII", MODEL_BIN, 0)
    parts_off = 20
    lists_off = parts_off + part_count * 8
    list_parts_off = lists_off + list_count * 8
    part_quads = [
        struct.unpack_from("<II", MODEL_BIN, parts_off + i * 8)[1] for i in range(part_count)
    ]
    counts: dict[int, int] = {}
    for lid in range(list_count):
        ps, pn = struct.unpack_from("<II", MODEL_BIN, lists_off + lid * 8)
        counts[lid] = sum(
            part_quads[struct.unpack_from("<I", MODEL_BIN, list_parts_off + (ps + i) * 4)[0]]
            for i in range(pn)
        )
    return counts, MODEL_BIN


LIST_QUADS, _ = _gbm1_layout()


class HardcodedSpecTest(unittest.TestCase):
    def test_88_hardcoded_blocks_and_metadata_sync(self) -> None:
        self.assertEqual(len(HARDCODED_STATE_SPECS), 88)
        self.assertEqual(len(all_hardcoded_ids()), 88)
        meta_hardcoded = {bid for bid, entry in MODEL_BLOCKS.items() if "h" in entry}
        self.assertEqual(meta_hardcoded, set(all_hardcoded_ids()))
        total_states = 0
        for short_id in all_hardcoded_ids():
            entry = MODEL_BLOCKS[short_id]["h"]
            keys, values = expected_state_metadata(short_id)
            self.assertEqual(entry["k"], keys, short_id)
            self.assertEqual(entry["v"], values, short_id)
            self.assertEqual(len(entry["ids"]), state_count(short_id), short_id)
            total_states += state_count(short_id)
        # 11 箱×12 + 17 潜影×6 + 32 旗(16×16+16×4) + 14 头(7×16+7×4) + 8 像×16 + 陶罐4 + 潮涌1 + 传送门2 + 流体32
        self.assertEqual(total_states, 861)

    def test_safe_name_and_state_index_roundtrip(self) -> None:
        self.assertEqual(safe_name("chest", {"type": "single", "facing": "north"}), "state_1")
        self.assertEqual(index_from_safe("chest", "state_1"), 1)
        self.assertEqual(index_from_safe("chest", "facing_north"), 1)
        self.assertEqual(index_from_safe("shulker_box", "default"), 0)
        self.assertEqual(index_from_safe("shulker_box", "state_99"), None)
        for short_id in all_hardcoded_ids():
            for idx in range(state_count(short_id)):
                states = states_for_index(short_id, idx)
                self.assertEqual(state_index(short_id, states), idx, f"{short_id}:{states}")
                self.assertEqual(index_from_safe(short_id, safe_name(short_id, states)), idx)

    def test_bedrock_states_restored_for_chests_and_golem_statues(self) -> None:
        self.assertEqual(bedrock_id_to_java_id("minecraft:undyed_shulker_box"), "minecraft:shulker_box")
        chest = canonical_from_bedrock_block(
            SourceBlock("minecraft:chest", {"minecraft:cardinal_direction": "north"}, 2)
        )
        self.assertEqual(chest.block_id, "minecraft:chest")
        self.assertEqual(chest.states, {"type": "single", "facing": "north"})
        chest_east = canonical_from_bedrock_block(
            SourceBlock("minecraft:copper_chest", {"minecraft:cardinal_direction": "east"}, 3)
        )
        self.assertEqual(chest_east.states["facing"], "east")
        golem = canonical_from_bedrock_block(
            SourceBlock("minecraft:copper_golem_statue", {"minecraft:cardinal_direction": "east"}, 3)
        )
        self.assertEqual(golem.states, {"facing": "east", "copper_golem_pose": "standing"})
        # 旧 aux 回退（无 cardinal_direction 时）：0=南 1=西 2=北 3=东
        self.assertEqual(
            canonical_from_bedrock_block(SourceBlock("minecraft:chest", {}, 3)).states["facing"],
            "east",
        )
        # 无状态硬编码方块也生成 state_0 等变体名
        self.assertEqual(safe_name("conduit", {}), "state_0")
        self.assertEqual(safe_name("water", {"level": "4"}), "state_4")
        # 未知状态取默认值 0
        self.assertEqual(CanonicalBlock("minecraft:chest", {"facing": "bogus"}).states.get("facing"), "bogus")
        self.assertEqual(state_index("chest", {"facing": "bogus"}), 0)


class HardcodedRenderAndVoxelTest(unittest.TestCase):
    def test_texture_uv_crops_are_integer_pixels(self) -> None:
        """修复前 64×64 贴图 5 位小数 UV 会被向外多裁 1 像素（铜傀儡边缘被压缩）。"""
        calls: list[tuple[str, float, float, float, float]] = []

        def spy(tex, u1, v1, u2, v2, tint=None):
            calls.append((tex, u1, v1, u2, v2))
            ix1, iy1 = int(np.floor(u1 + 1e-4)), int(np.floor(v1 + 1e-4))
            ix2, iy2 = int(np.ceil(u2 - 1e-4)), int(np.ceil(v2 - 1e-4))
            return (0, ix1, iy1, max(1, ix2 - ix1), max(1, iy2 - iy1))

        class DummyBaker:
            def __init__(self) -> None:
                self.lists: dict[int, list[int]] = {}
                self.parts: list[list[object]] = []

            def add_quad_part(self, key, quads):  # noqa: ANN001
                self.parts.append(quads)
                return len(self.parts) - 1

            def list_id(self, parts):  # noqa: ANN001
                lid = len(self.lists)
                self.lists[lid] = list(parts)
                return lid

        baker = DummyBaker()
        hbm.bake_golem_statue_blocks(baker, spy)
        hbm.bake_head_blocks(baker, spy)
        hbm.bake_chest_family(baker, spy)
        self.assertGreater(len(calls), 1000)
        for tex, u1, v1, u2, v2 in calls:
            for value in (u1, v1, u2, v2):
                self.assertAlmostEqual(value, round(value), places=6, msg=f"{tex} {(u1, v1, u2, v2)}")
        # 铜傀儡 4×4 像素的面必须恰好裁 4 像素宽（而非 5）
        golem_calls = [c for c in calls if c[0] == "entity/copper_golem/copper_golem"][:54]
        spans = {(round(c[3] - c[1]), round(c[4] - c[2])) for c in golem_calls}
        self.assertIn((4, 4), spans)
        self.assertNotIn((5, 5), spans)

    def test_all_hardcoded_geometry_and_voxels(self) -> None:
        total = 0
        for short_id in all_hardcoded_ids():
            entry = MODEL_BLOCKS[short_id]["h"]
            for idx, list_id in enumerate(entry["ids"]):
                total += 1
                self.assertGreater(LIST_QUADS[list_id], 0, f"{short_id}/{idx} 几何为空")
                rgb = hv.voxelize_hardcoded_index(short_id, idx)
                self.assertIsNotNone(rgb, f"{short_id}/{idx} 体素化为空")
                assert rgb is not None
                self.assertGreater(int(np.any(rgb > 0, axis=-1).sum()), 0, f"{short_id}/{idx}")
        self.assertEqual(total, 861)

    def test_hardcoded_state_changes_voxels(self) -> None:
        def vox(short_id: str, states: dict[str, str]) -> bytes:
            rgb = hv.voxelize_hardcoded_index(short_id, state_index(short_id, states))
            self.assertIsNotNone(rgb)
            return rgb.tobytes()  # type: ignore[union-attr]

        # 箱子 4 朝向 / 单双箱不同
        chests = [vox("chest", {"type": "single", "facing": f}) for f in ("north", "south", "east", "west")]
        self.assertEqual(len(set(chests)), 4)
        self.assertNotEqual(vox("chest", {"type": "single", "facing": "south"}),
                            vox("chest", {"type": "left", "facing": "south"}))
        self.assertNotEqual(vox("chest", {"type": "left", "facing": "south"}),
                            vox("chest", {"type": "right", "facing": "south"}))
        # 末影箱只能单箱：type 变化不影响外观
        self.assertEqual(vox("ender_chest", {"type": "single", "facing": "south"}),
                         vox("ender_chest", {"type": "left", "facing": "south"}))
        # 潜影盒 6 朝向 / 17 色
        shulkers = [vox("shulker_box", {"facing": f}) for f in ("up", "down", "north", "south", "east", "west")]
        self.assertEqual(len(set(shulkers)), 6)
        self.assertNotEqual(vox("shulker_box", {"facing": "up"}),
                            vox("white_shulker_box", {"facing": "up"}))
        # 旗帜 16 向 + 16 色 + 墙旗 4 向
        self.assertEqual(len({vox("red_banner", {"rotation": str(r)}) for r in range(0, 16, 4)}), 4)
        self.assertNotEqual(vox("red_banner", {"rotation": "0"}), vox("blue_banner", {"rotation": "0"}))
        self.assertEqual(
            len({vox("red_wall_banner", {"facing": f}) for f in ("north", "south", "east", "west")}), 4
        )
        # 头颅旋转 / 墙头朝向 / 不同头颅
        self.assertEqual(len({vox("skeleton_skull", {"rotation": str(r)}) for r in range(0, 16, 4)}), 4)
        self.assertEqual(
            len({vox("skeleton_wall_skull", {"facing": f}) for f in ("north", "south", "east", "west")}), 4
        )
        self.assertNotEqual(vox("skeleton_skull", {"rotation": "0"}), vox("zombie_head", {"rotation": "0"}))
        # 铜傀儡 4 姿态 × 4 朝向
        poses = [vox("copper_golem_statue", {"facing": "south", "copper_golem_pose": p})
                 for p in ("standing", "sitting", "running", "star")]
        self.assertEqual(len(set(poses)), 4)
        self.assertEqual(
            len({vox("copper_golem_statue", {"facing": f, "copper_golem_pose": "standing"})
                 for f in ("north", "south", "east", "west")}), 4
        )
        # 陶罐 / 流体
        self.assertEqual(len({vox("decorated_pot", {"facing": f}) for f in ("north", "south", "east", "west")}), 4)
        levels = [vox("water", {"level": str(lv)}) for lv in range(8)]
        self.assertEqual(len(set(levels)), 8)
        self.assertEqual(vox("water", {"level": "8"}), levels[0])  # 8..15 复用满高
        self.assertNotEqual(vox("lava", {"level": "0"}), levels[0])  # 岩浆不染色
        self.assertEqual(vox("end_portal", {}), vox("end_portal", {}))


class AllBlocksCoverageTest(unittest.TestCase):
    def test_all_visible_blocks_and_variants_have_geometry(self) -> None:
        visible = [bid for bid in BLOCK_COLORS if bid not in HIDDEN_BLOCKS]
        self.assertEqual(len(visible), 1189)
        for bid in visible:
            self.assertIn(bid, MODEL_BLOCKS, bid)
            entry = MODEL_BLOCKS[bid]
            if "h" in entry:
                continue
            variant_keys = JAVA_VARIANTS.get(bid, [])
            self.assertGreater(len(variant_keys), 0, bid)
            ids = entry.get("v")
            if ids is not None:
                self.assertEqual(len(ids), len(variant_keys), bid)
            for idx, key in enumerate(variant_keys):
                list_id = entry["d"] if ids is None or ids[idx] < 0 else ids[idx]
                # 唯一的原生空模型：瓶子草 age 0..2 的 upper 半（blockstate 本身无 elements）
                if bid == "pitcher_crop" and key in ("age=0,half=upper", "age=1,half=upper", "age=2,half=upper"):
                    self.assertEqual(LIST_QUADS[list_id], 0)
                    continue
                self.assertGreater(LIST_QUADS[list_id], 0, f"{bid}:{key} 几何为空")

    def test_thin_and_hidden_below_model_voxelization(self) -> None:
        def occupied(model: str) -> int:
            buffer = voxelize_model(model)
            return int(np.any(buffer.to_rgb_array() > 0, axis=-1).sum())

        # heavy_core 的贴图变量 "all" 不带 #；绊线为 0.5px 宽且贴图半透明；茎 age=0 位于方块底边下方
        self.assertGreater(occupied("block/heavy_core"), 0)
        self.assertGreater(occupied("block/tripwire_ns"), 0)
        self.assertGreater(occupied("block/tripwire_attached_ns"), 0)
        self.assertGreater(occupied("block/melon_stem_stage0"), 0)
        self.assertGreater(occupied("block/pumpkin_stem_stage0"), 0)
        # 标准实心方块体素数保持不变（只取外壳单层）
        self.assertEqual(occupied("block/bricks"), 1352)
        # 原生空模型仍保持空（不伪造体素）
        self.assertEqual(occupied("block/pitcher_crop_top_stage_0"), 0)


if __name__ == "__main__":
    unittest.main()
