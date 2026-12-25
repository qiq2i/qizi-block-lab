# 架构与格式说明

## 1. 总览

项目有两条"源"和三条"产物"：

**输入源**
- Java 26.2 资源包（`../26.2`）：blockstates / models / textures，用于把单个方块体素化为 16³ RGB。
- 结构文件：基岩版 `.mcstructure`（网易编辑器/基岩结构方块导出）或 Java 版 `.nbt`（结构方块 gzip NBT）。
  两者经 `giant_block/adapters.py` 统一转换为 **IR（`StructureGrid`）**。

**产物**
1. **体素文件**：`data/voxels/<block_id>/<safe_name>.json`（16³ 非空体素 `[x,y,z,"RRGGBB"]`）；
   以及索引 `data/voxels/{all,block_colors,full_blocks}.json`。
2. **体素化转方块（结构方块）**：16³ 体素颜色匹配为完整方块，写成
   - 基岩版 `.mcstructure` → `output/structures/<block_id>/<safe_name>.mcstructure`
   - Java 版 `.nbt` → `output/structures/<block_id>/<safe_name>.nbt`
3. **结构巨型化 → 基岩版存档**：结构网格中每个方块替换为其 16³ 巨型方块（颜色匹配后的完整方块），
   写出 LevelDB 存档 → `output/saves/<结构名>/`。

## 2. 模块职责

| 路径 | 职责 |
|---|---|
| `main.py` | CLI 入口：`model` / `blockstate` / `batch` / `colors` / `full_blocks` / `all_blocks` / `mcstructure`（末者现接受 `.mcstructure` 与 `.nbt` 结构） |
| `giant_block/paths.py` | 全部路径常量（见第 7 节） |
| `giant_block/ir.py` | `CanonicalBlock`（Java id + Java states，规范文本）、`StructureGrid`、`MAX_SOURCE_SIZE_Y=24` |
| `giant_block/adapters.py` | 版本适配：`block_id_to_canonical`、`canonical_from_bedrock_block`、`bedrock_structure_to_ir`、`canonical_to_bedrock_source`、`ir_to_bedrock_structure`、`read_structure`/`write_structure` |
| `giant_block/java/voxelizer.py` | 体素化流程：`voxelize_model`、`voxelize`、`voxelize_variant`、`build_rotated_faces`、`variant_safe_name` |
| `giant_block/java/blockstate_loader.py` | 读 blockstate JSON（`variants` 与 `multipart`，multipart 自动枚举属性组合；对 `{low,tall}` 补 `none`）；`variant_key_to_states`、`variant_key_to_safe_name`、`match_variant_key`；`get_blockstate_dir`/`get_model_dir`/`get_texture_dir` |
| `giant_block/java/model_loader.py` | 解析模型 JSON（parent 继承、texture 引用解析；`clear_cache`） |
| `giant_block/java/texture_manager.py` | 加载贴图（Pillow，支持动画帧索引等） |
| `giant_block/java/geometry.py` / `sampler.py` / `rasterizer.py` | 面→quad、UV 插值/采样、光栅化到 16³ 体素（`TINT_MAP` 染色） |
| `giant_block/java/voxel_buffer.py` | 体素缓冲（`write/to_rgb_array/export_json/export_html`） |
| `giant_block/java/model_renderer.py` | HTML 3D 预览用的面数据（仅调试） |
| `giant_block/structure/mcstructure.py` | 基岩 `.mcstructure` 解析（`SourceStructure/SourceBlock`，`SourceBlock.aux` 来自调色板 `val`）与通用写出 `write_mcstructure` |
| `giant_block/structure/java_structure.py` | Java `.nbt` 结构读写（gzip 大端 NBT；DataVersion 取 `../26.2/version.json` 的 `world_version`=4903）；`build_java_structure_from_rgb` |
| `giant_block/structure/structure_builder.py` | `build_structure(rgb, path, block_colors, full_blocks, ban_blocks)`：RGB→最近方块→基岩 `.mcstructure`；`json_to_rgb_array`、`hex_to_rgb`、`closest_block` |
| `giant_block/bedrock/block_mapper.py` | 核心映射：Bedrock 源方块（或 IR 方块）→ 体素 JSON → 颜色匹配 → 基岩名；连接判定、特殊方块（箱子/床/火把/门/墙等） |
| `giant_block/bedrock/nbt.py` | 自研小端 NBT 序列化（`serialize_root`/`parse_root`/`roundtrip_is_lossless`） |
| `giant_block/bedrock/leveldb.py` | 纯 Python LevelDB WAL 解析/追加（CRC32C + GF(2) 组合 `crc32c_combine`、`append_record_parts`） |
| `giant_block/bedrock/save_builder.py` | `build_save`：复制模板存档→写子区块/区块键→level.dat/levelname.txt |
| `tools/verify_save.py` | 校验 `output/saves/fish1`：键完整性、子区块解码、调色板、非空气方块数、level.dat |
| `dev/` | 调试脚本；`dev/win_ui.ps1` 为 Windows 截图/键鼠辅助（见 TESTING.md） |

## 3. 数据流细节

### 3.1 方块 → 16³ 体素（Java 26.2）
1. `load_blockstate(block_id, blockstate_dir)` → `{variant_key: [{"model","x","y","z","uvlock"}]}`。
   变体键如 `face=ceiling,facing=east,powered=false`，`multipart` 会枚举所有属性组合（布尔补全，墙 `{low,tall}` 补 `none`）。
2. `safe_name = variant_key.replace("=", "_").replace(",", "__")`，空键为 `"default"`。
3. 对每个变体配置调用 `voxelize_model(model, x_rot, y_rot, uvlock)`：
   - `model_loader.resolve_model` 解析 parent 继承后的模型；elements 的每个 face → `element_face_to_quad`，
     元素旋转 `_apply_rotation_to_quad`，变体旋转 `rotate_model_quad`。
   - 贴图解析 `resolve_texture` → `TextureManager.get`；`rasterize_quad` 给出 (i,j,k,alpha,beta)，
     `quad_uv_at` + `sample_nearest` 采样 RGBA；alpha<128 跳过；`TINT_MAP` 染色（`resolved_texture` 去 `minecraft:` 后查表）。
   - multipart 多部分通过 `buffer.write(i,j,k,rgba,weight)` 累积（`voxelize_variant`）。
4. 写出 `data/voxels/<block_id>/<safe_name>.json`。JSON 支持两种格式：dict（x/y/z/r/g/b）或
   `[x,y,z,"RRGGBB"]`（`json_to_rgb_array` 两者都读）。
5. 其他数据集命令：
   - `colors [--tint]`：每个方块所有变体所引用贴图的平均色 → `data/voxels/block_colors.json`（`#RRGGBB`）。
   - `full_blocks`：模型父链追溯到 `block/cube` 或 `block/cube_directional` 的方块 → `data/voxels/full_blocks.json`。
   - `all_blocks` → `data/voxels/all.json`。

### 3.2 体素 → 最近色方块（体素化转方块）
候选集 = `block_colors.json` 中 `id ∈ full_blocks.json` 且 `id ∉ ban_blocks.json` 的方块。
距离为平方欧氏距离（RGB）。`structure_builder.build_structure` 用 `block_indices` 双层 Int（layer0=调色板索引，
layer1 全 -1）+ palette（每条 `{name, states:{}, val:0, version:18168865}`）写 `.mcstructure`（小端 NBT）。
Java 结构输出 `build_java_structure_from_rgb` 用 `{DataVersion, size, palette:[{Name}], blocks:[{pos, state}], entities:[]}`
写 gzip 大端 `.nbt`。巨型化时的向量化最近色匹配在 `block_mapper.GiantBlockFactory._match_colors_to_palette`。

### 3.3 结构解析
- **基岩 `.mcstructure`**（`structure/mcstructure.py:parse_mcstructure`）：
  小端 NBT：`size [x,y,z]`、`structure.palette.default.block_palette`（`{name, states, val, version}`）、
  `structure.block_indices`（双层 Int，layer0 按 x→y→z 展开，-1=结构外，layer1 水层忽略）。
  `val`→`SourceBlock.aux`；`minecraft:air` 视为 `None`；`size[1] > 24` 报错（世界 y -64..320 共 384 格 = 24 个 16³）。
  通用写出 `write_mcstructure` 保留 states/aux/version（`serialize_root` 小端）。
- **Java `.nbt`**（`structure/java_structure.py:parse_java_structure`）：
  gzip 压缩大端 NBT：`DataVersion`、`size`、`palette`（`{Name, Properties?}`）、`blocks`（`{pos, state}`，无空气条目）、`entities`。
  palette 直接对应 IR（Java id + states）。写出时自动取 `../26.2/version.json` 的 `world_version`（兜底 4903）。

### 3.4 结构巨型化 → 基岩存档
1. `main.py mcstructure <路径或名称> [--save]`：`read_structure` 得到 IR `StructureGrid`。
   名称在 `../参考信息/结构方块参考/` 下依次找 `<name>.mcstructure`、`<name>.nbt`。
2. `GiantBlockFactory.get_giant_block(block)`（IR 分支 `_get_giant_block_ir`）：
   - 硬编码方块（`hardcoded_spec.is_hardcoded`，88 个）：`hardcoded_spec.safe_name(short_id, states)` 得到
     `state_<下标>` → `_build_from_voxel_json`（缺失时由 `tools/gen_web_voxels.py` 调 `hardcoded_voxels.py` 生成）；箱子族
     生成器不可用时才回退旧 `_build_chest_block` 实体贴图近似。
   - 其他：`_java_variants(short_id)` 载入 blockstate 变体，`match_variant_key(variants, states)` 找到变体键后
     `variant_key_to_safe_name` 得到 safe_name → `_build_from_voxel_json`（读 `data/voxels/<id>/<safe>.json` 或按需生成缓存）。
   - 找不到 → `_build_uniform_fallback(self.to_bedrock_name(short_id))`（整块源方块，`fallback=True`，报告里会列出）。
   - 缓存键 `("ir", block_id, sorted(states))`。
   - 旧路径（`SourceBlock` 原始基岩方块）仍保留，`verify_save` 等仍可用。
3. `GiantBlock` 的 `palette_indices` 是 (16,16,16) 全局调色板索引（0=空气，`bedrock_palette` 为全局列表）。
4. `save_builder.build_save`：
   - `copy_template_save`：从 `../参考信息/基岩版我的世界存档/空存档` 复制模板（不动模板）。
   - 源体素 (i,j,k) → 子区块 (cx=i, cz=k, y_index = -4+j)；起始世界坐标 (0,-64,0)。
   - `value_for(cx,cz,j,block)`：按 `(id(giant), y_index)` 缓存子区块值+原始 CRC（`value_crc_cache`）；
     `j==0` 时把超平坦地面（`FLAT_GROUND_BLOCKS`：基岩/泥土/泥土/草方块，每列 4 格重复铺满）合入模型层，模型优先。
   - `build_subchunk_value`：局部调色板裁剪（`used=sorted(set(indices))`）、bits 计算、打包字（bits 3/5/6 每词高位填充 2bit）、
     XZY 顺序 `giant.palette_indices.transpose(0,2,1).flatten()`。
   - 每个区块写入：ChunkVersion(44, value 42)、FinalizedState(54, value 2=完成)、Blending(63)、
     Maintenance(112/113)、Data3D(43)、ActorDigest (`digp`+key)、子区块键 `SubChunkPrefix(47)` + y_index int8。
   - 流式写 WAL：`append_record_parts`，`sequence += len(operations)`（op 数），记录 CRC 含类型字节，用 `crc32c_combine`。
   - 更新 `level.dat`（LevelName、SpawnX/Y/Z，用 `serialize_root` 写小端 NBT）与 `levelname.txt`。
     出生点 `(8, -64 + size_y*16 + 2, 8)`，LevelName=`巨大化<stem>`。

## 4. 已验证的格式事实与踩坑（勿重复验证）

1. **子区块索引 XZY（y 最快）**：`index = x*256 + z*16 + y`。历史 bug：按 YZX 打包导致地面竖直分层/墙面竖立。
2. **nbtlib 2.0.4**：小端解析正常，但 `File.write` 字符串长度总是大端 → 基岩无法读。level.dat/调色板 NBT 必须用
   `giant_block.bedrock.nbt.serialize_root`（小端 string = `<u16 LE length> + utf8`）。测试 `test_leveldb_mcpe` 覆盖 CRC 组合与写入等价性。
3. **子区块 v9 值**：`[9][1][y_index int8][(bits<<1)|persist]` + 索引字（bits 3/5/6 时每词顶部 2 位填充）+ `<i32 调色板数>` +
   每条 NBT `{name, states, val, version=18168865}`（BE 1.21.130）。调色板可裁剪到本子区块实际引用项（大幅减小体积）。
4. **LevelDB WAL**：32KiB block，记录类型 FULL/FIRST/MIDDLE/LAST；记录 CRC 输入含 1 字节类型字节；CRC32C 掩码
   `((crc>>15|crc<<17)+0xa282ead8)`；大存档用 `append_record_parts` 分片 + `crc32c_combine`（zlib 算法移植），勿逐字节哈希。
5. **写批次 sequence** 每次 `+= len(operations)`（操作数，不是 1）。批次头 12 字节 `(seq u64, count u32)`。
6. 模板空存档只有 5 个区块有地形；必须为模型区块合成 ClassicFlat 地面并合入最底层子区块（模型优先），否则模型悬空。
7. 区块级键集缺一不可：`KEY_DATA_3D=43`、`KEY_CHUNK_VERSION=44`(值 42)、`KEY_FINALIZED_STATE=54`(值 2)、
   `KEY_BLENDING=63`、`KEY_MAINTENANCE_1=112`、`KEY_MAINTENANCE_2=113`、ActorDigest(`digp`)；子区块 `KEY_SUBCHUNK_PREFIX=47`。
8. 调色板条目字段顺序：`name, states, val, version`（`structure_builder`/`write_mcstructure`/`save_builder._palette_entry_bytes` 一致）。
9. `.mcstructure` 索引由 x→y→z 展开：`index = (x*size_y + y)*size_z + z`（与 `SourceStructure.index_of` 一致）。

### 4.1 方块状态映射规则（`bedrock/block_mapper.py`，已游戏内实测的历史结论）
- **火把**：`torch_facing_direction=top` → 站立默认；否则 → Java `wall_torch/soul_wall_torch/redstone_wall_torch/copper_wall_torch`，
  **方向取反**（基岩语义"从火把指向墙"，与 Java facing 相反，N/S/E/W 均反）；redstone 带 `lit_*`。
- **门**：基岩上半块的 `open_bit` 不可靠（开/关相同）→ 上半的 facing/open 取 y-1 下半块 states（hinge 取上半自身）。
- **栅栏/玻璃板/铜栏杆**：状态为空，连接由源结构邻接计算 = 同族 **或相邻完整方块**（`full_blocks`，**必须传给 compute_safe_name**，漏传只连同类）。
  邻接方块名需经 `_java_lookup_id` 归一（`resolve_source_name` + `rename_for_lookup` + `BEDROCK_TO_JAVA_LOOKUP`），
  否则网易 `brick_block` 不是 Java `bricks` 而无法连接。
- **墙**：网易导出带 `wall_connection_type_*`(none/short/tall)+`wall_post_bit`，直接映射（short→low）；无 states 时按邻接算
  （`_wall_connections_safe_name`）；`blockstate_loader` 已为 `{low,tall}` 属性补 `none` 枚举，32 种墙已重体素化含 none 变体。
- **床**：基岩单方块 `minecraft:bed`，颜色在调色板 `val`(aux)：`aux = color*16 + direction + head*8`（0=white..15=black，
  jxfk_ck1 实证）。`rename_for_lookup` 用 `aux>>4` 选 Java `<color>_bed`；direction(0=south,1=west,2=north,3=east)+head→`facing_*__part_*`。
- **硬编码方块（88 个，无模型 JSON）**：`hardcoded_block_models.py` 烘焙真实模型几何（预览），`hardcoded_voxels.py`
  从 GBM1+图集体素化（`state_<n>` 变体，全部 861 个状态）；`hardcoded_spec.py` 定义状态键顺序与基岩状态恢复
  （箱子/铜傀儡雕像 `cardinal_direction`→facing + 默认 pose、旧 aux 低 2 位回退、旗帜 `ground_sign_direction`/`facing_direction`、
  头颅 `facing_direction`、液体 `liquid_depth`、`undyed_shulker_box`→`shulker_box` 等）。IR 不含方块实体 NBT →
  旗帜仅底色、陶罐默认侧面、玩家头默认皮肤、潜影盒朝向默认 up；旧 `chest_rgb_array`（14×14×14 盒）仅兼容回退。
- 其他分支：`deepslate/log/wood/basalt/...` → `axis_x/y/z`；`creaking_heart`；`end_portal_frame`（eye+facing）；
  `glow_lichen` 位掩码（1=down,2=up,4=south,8=west,16=north,32=east）；`pointed_dripstone`（thickness+vertical_direction）；
  `scaffolding`（stability>=7→bottom_true）；`mangrove_propagule`；`grass_block/mycelium/podzol`(snowy)；
  `button`/`trapdoor`/`fence_gate`/`stairs`/`slab`/`sign`/`hanging_sign`/`chain`/`double_slab` 等。
- 网易/旧版命名：`NETEASE_NAME_MAP`（`snow_layer→snow`、`snow→snow_block`、`stonecutter_block→stonecutter`、`trip_wire→tripwire`、
  `mob_spawner→spawner`、`melon_block→melon`、`azalea_leaves_flowered→flowering_azalea_leaves`、`web→cobweb`、
  `fence_gate→oak_fence_gate`、`normal_stone_stairs→stone_stairs`、`prismarine_bricks_stairs→prismarine_brick_stairs`、
  `trapdoor→oak_trapdoor`、`wooden_door→oak_door`、`slime→slime_block`、`waxed_copper→waxed_copper_block`、
  `end_bricks→end_stone_bricks`、`quartz_ore→nether_quartz_ore`、`grass_path→dirt_path`、`lit_redstone_ore→redstone_ore`、
  `dirt_with_roots→rooted_dirt`、`reeds→sugar_cane`、`noteblock→note_block`、`silver_glazed_terracotta→light_gray_glazed_terracotta`、
  `lit_pumpkin→jack_o_lantern`）；`rename_for_lookup`：`brick_block→bricks`、`chain→iron_chain`、站立告示牌→`sign`、
  悬挂告示牌→`wall_hanging_sign`、墙火把重命名、床颜色名等。`JAVA_TO_BEDROCK_NAME`：`snow→snow_block`（颜色匹配 Java id→基岩输出名修正）。

## 5. 数据与目录

| 路径 | 内容 | 备注 |
|---|---|---|
| `data/voxels/<id>/<safe_name>.json` | 体素变体（约 14,531 个 JSON，约 1.19GB） | 体素缓存，`--json` 可重生成单个 |
| `data/voxels/all.json` / `block_colors.json` / `full_blocks.json` | 方块列表 / 平均色表 / 完整方块集合 | 由 `colors`/`full_blocks`/`all_blocks` 生成 |
| `output/structures/<id>/` | 单方块体素化转方块（.mcstructure，约 1 万；另有少量 .nbt） | `--structure` / `--structure-java` 可重生成 |
| `output/saves/<名称>/` | 巨型化基岩存档（fish1/jxfk_ck1/jvfk_ys） | `mcstructure ... --save` 生成 |
| `../26.2` | Java 26.2 解压资源包（78MB） | 只读；`GIANT_JAVA_PACK` 可覆盖 |
| `../ban_blocks.json` | 颜色匹配禁用方块 | 只读 |
| `../参考信息/结构方块参考/` | 结构样本（fish1 10×10×7、jxfk_ck1 32×11×7、jvfk_ys 100×24×100） | 只读 |
| `../参考信息/基岩版我的世界存档/空存档` | 存档模板（BE 1.21.130） | 只读，`save_builder.TEMPLATE_SAVE_DIR` |

## 5.1 Web 站点结构（2026-12-25）

- **壳与路由**：`web/index.html`（站点顶栏/导航/主题按钮/`#page-root`/页脚/toast）→ `src/site/main.ts` 注册路由：
  `/` 首页、`/tools/giantizer` 巨大化工具页、`/help` 帮助、兜底 404；`src/site/router.ts` 为 Hash 路由（`#/path`），
  按路由 `import()` 懒加载页面模块，`keepAlive` 页面隐藏而不销毁（保留表单/结果/3D 状态），切换时更新标题、导航高亮与焦点；
  `src/site/theme.ts` 管理 `data-theme` 与 `localStorage: blocklab-theme`。
  站点品牌「棋孜方块工坊（Qizi Block Lab）」；语言设置（默认中文 / English，`localStorage: blocklab-lang`）由 `src/site/i18n.ts` + `en.ts` 管理：
  页面模板成对（`index.html` / `index.en.html`、`tool.html` / `tool.en.html`），工具页动态文案经 `t()` / `tr` 标签模板翻译；
  `LANG_EVENT` 触发路由调用 `dispose()`（终止 Worker / 销毁渲染器）并重挂当前页；`#toast` 属站点壳，切换语言时清空。
- **数据与体素化**：工具页不再请求 `/api/*`。`src/core/voxelWorkerClient.ts` 将 `(shortId, safeName)` 解析为
  `{ listId, kind }`（硬编码 `h.ids[state_<n>]`；普通方块 `java_variants` 键 → safe 名 → `block_models.json` 的 `d/v`），
  交给 `src/workers/voxel.worker.ts`；Worker 首次加载 `public/data/block-models.bin`（GBM1）与 `block-atlas.png`（fflate 解码 RGBA），
  用 `src/core/voxelize.ts` 做 16³ 体素中心采样（硬编码规则同 `tools/hardcoded_voxels.py`，普通方块按内法线取内侧，薄片模型贴图空间回退），
  返回紧凑 `[[x,y,z,"RRGGBB"],...]`。主线程缓存 Promise，取消时 `dispose()` 终止 Worker。
- **数据生成**：`tools/build_web_data.py` 生成图集、模型几何、变体键、示例 `.nbt` 与存档模板；`tools/gen_web_voxels.py`
  仅作为测试/参考缓存生成器（`web/tests/helpers/voxelCache.ts` 调用），浏览器运行不依赖 Python。

## 6. 性能参考
- `fish1`（10×10×7）：存档生成约 1.7s（690KB WAL）。
- `jxfk_ck1`（32×11×7，530 方块）：约 3.6s；零回退（铜傀儡雕塑 3 个状态因无几何模型均匀填充回退，属正常）。
- `jvfk_ys`（100×24×100，226,263 非空方块 → 240,000 子区块）：约 18~35s，WAL ~636MB；子区块值缓存很关键
  （唯一值约 643~668 个）。耗时主要在写 WAL；大改后注意缓存键设计。

## 7. 路径常量（`giant_block/paths.py`）
`PROJECT_DIR`（项目根）、`WORKSPACE_DIR`（上一级）、`JAVA_RESOURCE_PACK`（默认 `../26.2`，env `GIANT_JAVA_PACK` 可覆盖）、
`REFERENCE_DIR`/`REFERENCE_STRUCTURES_DIR`/`TEMPLATE_SAVE_DIR`、`BAN_BLOCKS_JSON`、`DATA_DIR`、`VOXEL_DIR`（`data/voxels`）、
`ALL_BLOCKS_JSON`/`BLOCK_COLORS_JSON`/`FULL_BLOCKS_JSON`、`OUTPUT_DIR`、`STRUCTURE_OUTPUT_DIR`（`output/structures`）、
`SAVE_OUTPUT_DIR`（`output/saves`）。
