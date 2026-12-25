# -*- coding: utf-8 -*-
"""巨大化方块解析器核心包。

分层（对应流水线）：
- ``java``       Java 26.2 资源包读取 + 方块模型/blockstate 体素化
- ``structure``  结构文件解析（Bedrock .mcstructure → 统一网格 IR）与
                  体素 → 方块 → 结构方块输出
- ``bedrock``    基岩版状态映射、NBT、LevelDB、巨型化存档生成
- ``paths``      项目路径集中配置
"""
