# -*- coding: utf-8 -*-
"""项目路径集中配置。

外部共享资源（Java 资源包 26.2、ban_blocks.json、参考信息）位于项目上一级
工作区目录；其余数据/输出都在项目内部。所有模块统一从这里取路径，
避免散落的 ``Path(__file__).resolve().parent...`` 拼接。
"""

from __future__ import annotations

import os
from pathlib import Path

#: 项目根目录（巨大化方块解析器/）
PROJECT_DIR = Path(__file__).resolve().parent.parent
#: 工作区根目录（项目上一级，存放 26.2 资源包与参考信息）
WORKSPACE_DIR = PROJECT_DIR.parent

#: Java 版原版资源包目录（解压后的 26.2），可用环境变量 GIANT_JAVA_PACK 覆盖
JAVA_RESOURCE_PACK = Path(
    os.environ.get("GIANT_JAVA_PACK", str(WORKSPACE_DIR / "26.2"))
)

#: 参考信息目录（结构样本、空存档模板）
REFERENCE_DIR = WORKSPACE_DIR / "参考信息"
#: 结构方块参考样本目录（fish1 / jxfk_ck1 / jvfk_ys 等 .mcstructure）
REFERENCE_STRUCTURES_DIR = REFERENCE_DIR / "结构方块参考"
#: 基岩版空存档模板（BE 1.21.130）
TEMPLATE_SAVE_DIR = REFERENCE_DIR / "基岩版我的世界存档" / "空存档"
#: 禁用方块列表（颜色匹配时排除）
BAN_BLOCKS_JSON = WORKSPACE_DIR / "ban_blocks.json"

#: 数据目录（体素缓存与索引）
DATA_DIR = PROJECT_DIR / "data"
#: 原 voxel_output：Java 方块各变体的 16³ 体素 JSON（<block_id>/<safe_name>.json）
VOXEL_DIR = DATA_DIR / "voxels"
#: 全部 Java 方块 id 列表
ALL_BLOCKS_JSON = VOXEL_DIR / "all.json"
#: Java 方块平均颜色表（block_id -> "#RRGGBB"）
BLOCK_COLORS_JSON = VOXEL_DIR / "block_colors.json"
#: 完整立方体 Java 方块集合（用于颜色匹配与栅栏/墙连接判定）
FULL_BLOCKS_JSON = VOXEL_DIR / "full_blocks.json"

#: 输出目录
OUTPUT_DIR = PROJECT_DIR / "output"
#: 原 structure_output：单方块体素化转方块产物（.mcstructure 结构方块）
STRUCTURE_OUTPUT_DIR = OUTPUT_DIR / "structures"
#: 原 save_output：结构巨型化后的基岩版存档目录
SAVE_OUTPUT_DIR = OUTPUT_DIR / "saves"
