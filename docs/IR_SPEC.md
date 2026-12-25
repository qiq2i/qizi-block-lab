# 统一 IR 命名规范（以 Java 版为主）

实现位于 `giant_block/ir.py` 与 `giant_block/adapters.py`，测试见 `tests/test_ir.py`（16 个用例）。
**核心原则**：所有内部处理一律使用 Java 版命名；Java 版与基岩版的差异（方块名、状态编码、aux）只出现在
输入/输出适配层。

## 1. 方块标识（`CanonicalBlock`）

```python
CanonicalBlock(block_id="minecraft:oak_stairs",
               states={"facing": "east", "half": "bottom", "shape": "straight"})
```

| 字段 | 规则 |
|---|---|
| `block_id` | Java 版资源位置：小写、始终带命名空间（缺省 `minecraft:`），如 `minecraft:oak_stairs`、`minecraft:red_bed`、`minecraft:bricks` |
| `states` | Java blockstate 属性字典 `{属性名: 字符串值}`；键值小写；布尔用 `"true"/"false"`；`int/bool` 会被归一化为字符串；属性按键名排序 |
| 空气 | 网格中为 `None`（不是方块对象） |

**规范文本**（等价于 Minecraft `/setblock` 语法，属性按字母序）：

```
minecraft:stone
minecraft:oak_stairs[facing=east,half=bottom,shape=straight]
minecraft:tuff_brick_wall[east=low,north=low,south=none,up=true,west=low]
```

API：
- `format_block_state(block) -> str`
- `parse_block_state(text) -> CanonicalBlock`（`id` 可省略命名空间；无方括号=无状态）
- `normalize_block_id(id) -> str`

注意：**基岩版 legacy aux/`val` 不进 IR**——例如基岩床的颜色通过输入适配器翻成 Java `minecraft:<color>_bed`
（或输出时反向还原为 `bed` + aux）。

## 2. 结构网格（`StructureGrid`）

```python
StructureGrid(size=(x, y, z), blocks=[CanonicalBlock | None, ...])
```

- `blocks` 按 **x→y→z** 扁平存储：`index = (x * size_y + y) * size_z + z`（与 `.mcstructure` 的 block_indices 展开一致）
- 方法：`index_of(x,y,z)`（越界抛 `IndexError`）、`get_block`、`set_block`、`voxel_count`、`palette_usage`（key 为规范文本）
- 巨型化存档约束：`size_y <= MAX_SOURCE_SIZE_Y = 24`（世界高度 -64..320 = 384 格 = 24 个 16³）

## 3. 输入适配（外部 → IR）

### 3.1 单个方块 id
```python
block_id_to_canonical(id: str, edition: str = "java") -> CanonicalBlock
```
- `java`：`parse_block_state`（可带 `[prop=val,...]`）。
- `bedrock`（基岩/网易旧 id，不含属性）：`bedrock_id_to_java_id` = `resolve_source_name`（`NETEASE_NAME_MAP`）
  → `rename_for_lookup` → `BEDROCK_TO_JAVA_LOOKUP` → 补命名空间。
  例：`brick_block→minecraft:bricks`、`lit_pumpkin→minecraft:jack_o_lantern`、`grass_path→minecraft:dirt_path`、
  `wooden_door→minecraft:oak_door`；`bed` 无颜色信息时默认 `white_bed`。
- `normalize_edition`: 接受 `java`/`je`、`bedrock`/`be`。

### 3.2 基岩方块（带 states/aux）→ IR
`canonical_from_bedrock_block(block, structure=None, position=None, full_blocks=None) -> CanonicalBlock`：
1. `official = resolve_source_name(block.name)`
2. `safe_name = compute_safe_name(official, states, structure, position, full_blocks, block.aux)`（含火把取反、门上半取下半、
   栅栏/墙连接、床颜色 aux、箱子 facing 等全部既有规则）
3. `java_id = rename_for_lookup(official, safe_name, states, aux)`（如 `bed→red_bed`、`torch→wall_torch`、`brick_block→bricks`）
4. 在 Java blockstate 变体键中找 `variant_key_to_safe_name(key) == safe_name` 的键，`variant_key_to_states(key)` 即 Java 属性
   （`_states_for_java_variant` 按 `(java_id, safe_name)` 缓存）
5. 匹配不到时 `states={}` 作为保底（id 仍为规范 Java id）

实测输出示例：
| 基岩输入 | IR 文本 |
|---|---|
| `torch` `torch_facing_direction=south` | `minecraft:wall_torch[facing=north]`（取反） |
| `bed` `direction=2, head_piece_bit=1` + `val=224` | `minecraft:red_bed[facing=north,part=head]` |
| `spruce_door` 上半 `open=0`（下半 `open=1`） | `minecraft:spruce_door[facing=west,half=upper,hinge=right,open=true]` |
| `oak_fence` 东侧邻接石头 | `minecraft:oak_fence[east=true,north=false,south=false,west=false]` |

### 3.3 结构文件
```python
read_structure(path, edition=None) -> StructureGrid   # edition=None 按扩展名自动识别
```
- `.mcstructure`（基岩）→ `parse_mcstructure` → `bedrock_structure_to_ir`（逐块调用上面的转换，连接判定使用真实邻接）
- `.nbt`（Java）→ `parse_java_structure`：`palette` 的 `Name/Properties` 直接就是 IR；`blocks` 给 `pos` 与 `state` 索引；
  空气不出现在 blocks 中；忽略 block entity 的 `nbt` 字段。

## 4. 输出适配（IR → 外部）

```python
write_structure(grid, path, edition=None) -> None   # edition=None 按扩展名 .mcstructure / .nbt 识别
```
- `java`：`write_java_structure` — gzip 大端 NBT；`DataVersion` = `../26.2/version.json` 的 `world_version`（4903，
  不可用时兜底 `JAVA_DATA_VERSION_FALLBACK=4903`）；调色板条目 `Name` +（有状态时）`Properties`；`blocks` 条目 `pos/state`。
- `bedrock`：`ir_to_bedrock_structure(grid)` → `canonical_to_bedrock_source` → `write_mcstructure`
  - `canonical_to_bedrock_source` 目前支持：**无状态方块**（`java_id_to_bedrock_id`：`JAVA_TO_BEDROCK_NAME` 修正，
    `snow→snow_block`）；以及 `<color>_bed` → `SourceBlock("minecraft:bed", {}, aux=color_index*16)`。
  - **带 Java 状态（states 非空且不是床）→ 抛 `NotImplementedError`**：Java→基岩的状态反向映射尚未实现（见 `docs/STATUS.md`）。

### 4.1 体素化转方块输出
- 基岩：`structure_builder.build_structure(rgb, path, block_colors, full_blocks, ban_blocks)` → `.mcstructure`
- Java：`java_structure.build_java_structure_from_rgb(rgb, path, block_colors, full_blocks, ban_blocks)` → `.nbt`
- 候选方块 = `block_colors.json ∩ full_blocks.json ∖ ban_blocks.json`；最近色为平方欧氏距离；输出全为无状态完整方块
  （因此可无损转为任一版本的结构文件）。

### 4.2 CLI 与版本选择
| 命令 | 输入版本 | 输出 |
|---|---|---|
| `py main.py blockstate <id> --json ...` | Java id（默认） | 体素 JSON 写入 `data/voxels/<java_id>/` |
| `py main.py blockstate <id> --bedrock --json ...` | 基岩/网易 id（先转为 Java id） | 同上（以 Java id 为目录） |
| `... --structure` | — | 基岩 `.mcstructure` → `output/structures/<id>/<safe>.mcstructure` |
| `... --structure-java` | — | Java `.nbt` → `output/structures/<id>/<safe>.nbt` |
| `py main.py batch --json / --structure / --structure-java / --all` | 全部 Java blockstate | 批量 |
| `py main.py mcstructure <name|path.mcstructure|path.nbt> [--save]` | 结构：基岩或 Java（按后缀/名称） | 解析报告（IR 文本）；`--save` → 基岩存档 `output/saves/<stem>/` |
| `py main.py colors/full_blocks/all_blocks` | Java 26.2 资源包 | 索引 JSON |

## 5. 规则清单（新增方块/版本时遵守）

1. 任何通用逻辑（体素化、颜色匹配、存储格式）都面向 IR（Java 命名）。
2. 基岩输入特有规则（旧名映射、aux、状态差异、连接判定）写在 `bedrock/block_mapper.py` 或 `adapters.py`；
   Java 输入不需要经过基岩状态逻辑（IR 自带完整 Java 状态）。
3. 输出基岩存档时只写颜色匹配后的完整方块（无状态）——这是设计事实（巨型方块外观全部烘焙为方块颜色）；
   若将来要输出带状态/非完整方块，需补齐 Java→基岩状态映射表。
4. 新增方块映射后：重跑相关体素化（`main.py blockstate <id> --json`，必要时 `--structure`），
   在 `tests/test_ir.py` 加例子，并用 `jxfk_ck1` 检查回退清单。
