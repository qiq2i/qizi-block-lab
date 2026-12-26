# 当前状态、已知限制与 Web 版路线图

更新：2026-12-26

## 1. 当前完成度

### 已实现并验证
- **匹配方块构成面板贴图图标 + 匹配体素颜色（2026-12-26）**：`#card-voxel`「巨型结构方块构成」列表中，
  每行用 Canvas 按 `block-atlas.png` 原版贴图绘制 40×46 等距方块图标（顶/南/东三面，按朝向明暗 + 细描边；移动端 34×39），
  旁边同时保留匹配体素颜色圆点 + HEX 徽章（`title` 含 `rgb(...)`）；贴图未加载时回退匹配体素颜色纯色立方体；
  筛选、中英双语、深浅主题、移动端均适配；301 个默认匹配候选全部有原版贴图 tile（`blockTextures.test.ts` 断言）。
- **Java 26.2 → 16³ 体素化**：`main.py blockstate/batch/model` 全流程可用；全量 14,531 个体素变体 JSON（约 1.2GB）不再保留，
  Web/测试按需由 `tools/gen_web_voxels.py` 生成用到的变体（写入 `web/.cache/voxels`）；`data/voxels/` 仅保留 3 个索引表（77KB）。
- **体素化转方块**：RGB 最近色匹配 → 基岩 `.mcstructure`（`--structure`）与 Java `.nbt`（`--structure-java`）；
  `output/structures/` 已生成约 1 万份基岩结构 + `bricks/default.nbt` 验证样本。
- **结构巨型化 → 基岩存档**：`main.py mcstructure <name|path> --save`
  - 输入同时支持基岩 `.mcstructure` 与 Java `.nbt`（均经统一 IR）
  - 已生成 `output/saves/{fish1,jxfk_ck1,jvfk_ys}`
  - 验证：fish1 从 `.mcstructure` 与转出的 `.nbt` 两种输入生成存档 WAL 字节数完全一致（695,782）；`tools/verify_save.py` 全项通过
- **统一 IR（Java 为主）**：`giant_block/ir.py` + `giant_block/adapters.py`（规范见 `docs/IR_SPEC.md`）。
- **已修复的映射问题**（详见 `docs/ARCHITECTURE.md` 4.1）：
  深板岩轴映射、火把墙面挂靠（方向取反）、门上半状态取 y-1 下半、栅栏/玻璃板/铜栏杆连接完整方块（含 `brick_block→bricks` 名称归一）、
  墙（含 none 变体重体素化）、箱子族实体贴图特例、床颜色（调色板 `val` aux）、脚手架、红树胎生苗、末地传送门框架、发光地衣、滴水石锥等。
- **单测**：`tests/test_ir.py`(16) + `test_mcstructure_parser.py` + `test_leveldb_mcpe.py` + `test_hardcoded_models.py`(8) 共 32 个，全部通过。
- **目录重构**：代码归入 `giant_block/` 包；数据归入 `data/voxels`、`output/structures`、`output/saves`；外部资源路径集中到 `paths.py`。

### 历史修复节点（避免重回旧坑）
1. 子区块索引 YZX→XZY（y 最快）修复地面分层/墙面竖立。
2. nbtlib 2.0.4 写出小端字符串长度 bug → `bedrock/nbt.py:serialize_root`。
3. CRC 记录含 1 字节类型字节；`crc32c_combine` GF(2) 组合 + `append_record_parts` 分片（jvfk_ys 636MB 从"几十分钟"优化到 ~18–35s）。
4. 模板存档仅 5 区块有地形 → 合成 ClassicFlat 地面合入最底层；
5. `compute_safe_name` 缺 deepslate axis → 补分支；`chest/default.json` 为空属上游体素化未生成，改走实体贴图特例；
6. 栅栏连接 `full_blocks` 漏传修复；`brick_block` 邻居未归一到 Java `bricks` 修复。

## 2. 已知限制 / 未完成

| # | 限制 | 位置 / 说明 |
|---|---|---|
| 1 | Java→基岩 **带状态方块**反向映射未实现 | `adapters.canonical_to_bedrock_source` 仅支持无状态方块（所有 OUTPUT 都是颜色匹配后的完整方块，所以当前流程不受影响）与 `<color>_bed → bed+aux`；带 states 抛 `NotImplementedError` |
| 2 | 巨型化 **Java 结构方块输出** 未做 | 目前巨型化只输出基岩存档；Java 单方块 `.nbt` 已支持，理论上可加 Java 巨型结构输出或 Java 存档（后者体积大） |
| 3 | Java 世界存档 未做 | 只需基岩 LevelDB 存档（用户主要诉求）；Java 区域文件格式复杂，优先级低 |
| 4 | 版本单一 | Java 固定 `../26.2`（`GIANT_JAVA_PACK` 可换目录但映射按 26.2 验证）；基岩常量固定 1.21.130（palette version=18168865、子区块 v9、模板 `空存档`） |
| 5 | 少数方块回退 | 88 个硬编码方块（含铜傀儡雕像/潜影盒）已由烘焙几何体素化，无回退；仅原版空模型 `pitcher_crop` upper age 0..2 体素为空走均匀回退；IR 无方块实体 NBT（旗帜仅底色/陶罐默认侧面/玩家头 Steve） |
| 6 | 体素数据体积大 | 全量 14,531 个变体 JSON 约 1.2GB 已不保留；Web/测试按需生成用到的变体（`tools/gen_web_voxels.py` → `web/.cache/voxels`）；`data/voxels/` 仅留 `all/block_colors/full_blocks.json` |
| 7 | 大结构性能 | 巨型化 `jvfk_ys` 约 18–35s、600MB+ WAL；`mcstructure` 解析现在先转 IR（逐块 `compute_safe_name`，已做变体匹配缓存），大结构解析耗时增加但可接受 |
| 8 | **实机加载未确认** | `fish1` 存档已复制到基岩版世界目录 `GiantFish1`（新版 1.26.71.1 数据目录），但桌面自动化点击进入世界未成功（见 `docs/TESTING.md`），尚未在游戏内目视确认 1.21.130 模板存档在 1.26.71.1 中加载正常。新版游戏已有世界的 `db` 是 `000005.ldb/000007.log/CURRENT/MANIFEST`，我们的存档是 `000005.log`（模板）；level.dat 键集与现有世界基本一致（多 `netease*` 键）。如果游戏里看不到/打不开世界，先检查这些差异 |
| 9 | 项目级 skill 引用 | 历史 CodeBuddy skill 位于 `C:\Users\qiq2i\.codebuddy\skills\giant-block-bedrock-save`（含 `references/`、`scripts/diagnose.py`），内容已同步到本目录 `docs/`，以项目内文档为准 |

## 3. Web 版路线图（最终目标）

目标：网页工具供大家使用；输入可以是 Java 或基岩版的单个方块 id 或结构文件；输出可选
体素文件 / 体素化转方块（Java/基岩结构方块）/（结构条目下）巨型化存档（Java/基岩）；内部统一 IR 以 Java 为主。

### 3.1 技术选型
- **TypeScript + Vite**（前端静态站）；CPU 密集任务放 **Web Worker**（体素化、颜色匹配、巨型化）；预览用 **Three.js**。
- NBT 读写自研 TS 模块（保留大小端/压缩差异）；图片采样用 Canvas/ImageData；ZIP 用 `fflate` 等。
- 输入输出文件：`.mcstructure`（小端 NBT）、Java `.nbt`（gzip 大端 NBT）、体素 JSON。

### 3.2 Python → TS 模块映射（按迁移顺序）
| 阶段 | Python 模块（本仓库） | TS 等价移植 | 难度/备注 |
|---|---|---|---|
| 1 | `ir.py`, `adapters.py`（不含状态依赖部分）, `structure/java_structure.py`, `structure/mcstructure.py`, `structure_builder.py` | `core/ir.ts`, `core/adapters.ts`, `io/javaStructure.ts`, `io/mcstructure.ts`, `core/colorMatch.ts` | 纯逻辑，无依赖，最适合先做；JS 已有优秀 NBT 库（prismarine-nbt 等）或自写 |
| 2 | `bedrock/block_mapper.py` 的 `compute_safe_name` / `rename_for_lookup` / `NETEASE_NAME_MAP` / 连接判定 / 床/火把/门等 | `core/stateMapping.ts` | 纯查表与邻接逻辑，直接翻译；注意保持已修复规则 |
| 3 | `java/geometry.py`, `sampler.py`, `rasterizer.py`, `model_loader.py`, `texture_manager.py`, `blockstate_loader.py`, `voxelizer.py` | `voxel/*.ts` | 中难；贴图需从资源包读取：可让用户上传 26.2 资源包 zip 在本地体素化，或服务端预体素化 |
| 4 | `bedrock/save_builder.py`, `leveldb.py`, `nbt.py`（CRC32C 组合、WAL 写入） | `save/*.ts` | 难；WAL 写入可移植（需要 CRC32C 表/矩阵 + Buffer），或服务端生成再下载；大结构 600MB 不适合浏览器内存，建议服务端/分片 |
| 5 | 数据准备脚本（`main.py colors/full_blocks/batch`） | 构建期 Python 脚本（保留）→ `public/data/*.json` | 预生成精简数据包（见下） |

### 3.3 数据策略（1.2GB 体素 JSON 不能全量发前端）
- 方案 A（推荐）：构建期把 `data/voxels` 压成按方块 id 分片的懒加载数据（或只保留 Web 端常用的完整方块颜色表 + 需要时按需加载变体体素）。
  `block_colors.json`(40KB)/`full_blocks.json`(8.5KB)/`all.json`(27KB) 很小，直接下发。
  体素 JSON 用 gzip/brotli 静态托管 + `fetch` 按需取（可改造 `block_mapper` 查表为异步）。
- 方案 B：允许用户上传自己的 Java 资源包，在浏览器本地体素化（需移植 rasterizer + 资源包解压）。
- 颜色匹配：内置 `block_colors` + `full_blocks` + `ban_blocks` 即可；巨型化只需颜色表 + 查到的体素 JSON。

### 3.4 版本兼容策略
- Java 以最新版为基准（当前 26.2，资源包 + blockstate 变体键）；版本差异集中在 `blockstate_loader`、`NETEASE_NAME_MAP`、方块变体键名。
- 基岩输出：把存档格式常量（子区块 v9、palette version 18168865、Data3D 模板等）做成配置；目前模板存档 `空存档` 来自 BE 1.21.130。
- 参考：zh.minecraft.wiki（方块状态）、mcid.lingningyu.cn（Java id 查询）、learn.microsoft.com/minecraft/creator（基岩 id/states），
  实测发现的差异已记录在本项目 `docs/ARCHITECTURE.md` 4.1。

### 3.5 建议里程碑
- **M1（纯前端 MVP）**：单方块 id（Java/基岩）↔ IR 文本；结构文件（`.mcstructure`/`.nbt`）↔ IR；
  体素 JSON → 最近色方块 → 输出 Java `.nbt` / 基岩 `.mcstructure`；内置精简颜色表。无需资源包。
- **M2**：把已生成的 `data/voxels` 作为静态数据（分片懒加载）；前端实现"方块 id → 体素预览/下载"与"体素→方块结构"。
- **M3**：移植体素化（Java 资源包本地/服务端）；支持任意 Java blockstate 变体体素化。
- **M4**：结构巨型化：IR → 巨型方块网格 → 输出巨型结构 `.mcstructure`/`.nbt`（先在浏览器内输出结构文件，适合中小结构）。
- **M5**：基岩存档生成（CRC32C/WAL 在 Worker 或后端；大结构走后端任务）；Java 存档/区域文件可选。

### 3.6 Web 版进度（2026-12-23 更新）

**统一管线已实现**，代码在 `web/`（TypeScript + Vite + Three.js），说明见 `web/README.md`：
```
输入（方块 ID / 结构文件 .mcstructure | Java .nbt）
 → 统一 IR → 每方块 16³ 体素化（按需生成变体 JSON；箱子走实体贴图特例）
 → 最近色完整方块匹配 → Three.js 三维预览（体素 RGB / 匹配方块贴图 / 源结构状态贴图）
 → 输出：基岩 .mcstructure / Java 26.3 .nbt 巨型结构文件、基岩 .mcworld 或 Java 26.3 .zip 存档
```

- **输入卡内示例折叠与 8 组新示例（2026-12-25 续）**：
  - 原「原版硬编码方块示例」卡片从独立卡片移入「选择输入」卡（`hero-card`，`#examples-card`），改为两个可展开折叠（`data-fold-toggle`，`aria-expanded` / `aria-controls`，默认折叠）：
    ① 原版硬编码方块示例（6 组）；② 更多示例：全部方块与状态变体。
  - `tools/build_web_data.py:build_examples()` 新增 8 个示例 `.nbt`（`web/public/examples/`，共 14 个）：
    `all_visible_blocks`（1189 种可见方块各取合法变体，平放 XZ 平面单层 40×1×30，15,067B）、`state_doors`（橡木门 4 朝向 × 开/关 × 铰链 × 上下半，32 方块）、
    `state_trapdoors`（活板门 朝向 × 开/关 × 上下半 + 木板地板，32）、`state_stairs`（4 朝向 × 上下半 × 5 形状，40）、
    `state_connections`（金合欢栅栏 16 连接 + 圆石墙 8 代表组合，24）、`state_axes`（原木/干草块/石英柱/玄武岩 × axis=x/y/z，12）、
    `state_beds`（16 色 × 头/脚朝南，32）、`state_growth_redstone`（小麦/胡萝卜 8 阶段 + 堆肥桶 8 级 + 红石线 8 种连接，32）。
  - 纯静态浏览器实测（TS Worker 路径，0 `/api` 请求、0 控制台错误）：折叠位于输入卡内且默认收起；7 组状态示例完整管线无回退，
    占用体素数 16,256 / 29,632 / 52,992 / 12,620 / 16,224 / 23,872 / 24,986；`all_visible_blocks` 1,189 模型、1,011,684 体素、
    15,970 面、巨型 640×16×480（平放单层，高度仅 16 格）、无回退、耗时约 5.2s（1189 方块全部解析到体素任务）。
  - 新测试 `web/tests/examples.test.ts` 11 项（折叠 HTML、14 个示例可解析、7 组状态示例 TS 完整管线占用、状态几何差异、全部方块 1189 无未知任务 + 占用 1,011,684）；
    Web 共 110 项。
- **多页站点壳 + 纯静态浏览器体素化（2026-12-25）**：
  - 单页改为站点壳 + Hash 路由 + 按页懒加载：`src/site/{main,router,theme}.ts`、`site.css`；`index.html` 为「方块工坊 Block Lab」壳；
    `#/` 首页（工具索引 + 规划中工具：结构互转/模型查看器/存档检查器）、`#/tools/giantizer`（旧 `main.ts` 迁入 `pages/giantizer/{tool.html,index.ts}` 包成 `mount(root)`，keepAlive 保留结果与 3D 状态）、
    `#/help` 帮助（快速开始/IO/管线/限制/FAQ/声明）、未知 hash 404；顶栏导航高亮 + 主题切换（浅色/深色，localStorage `blocklab-theme`，首屏内联脚本防闪烁）。
    产物：入口 6.52KB / 首页 7.5KB / 帮助 9.76KB / 404 0.62KB / 工具页懒加载 1.62MB（gzip 298KB）/ Worker 11.9KB。
  - 体素化进浏览器 Worker：`src/core/png.ts`（fflate 解 RGBA PNG）、`src/core/voxelize.ts`（GBM1 + 图集：硬编码复刻 Python 逐字节一致；
    普通方块内法线取内侧 0..0.6px、非轴向两侧 0.6px；标准采样为空时贴图空间回退采样）、`src/workers/voxel.worker.ts`、
    `src/core/voxelWorkerClient.ts`（resolveVoxelJob：硬编码 `state_<n>` → h.ids，普通方块变体 safe 名 → d/v；会话缓存；dispose 终止 Worker）。
    工具页移除 `/api/prepare-voxels` 请求与 `collectVoxelRequests` 调用，新增处理中「取消」按钮；`vite.config.ts` 精简为纯构建 + vitest（去掉 Node 中间件）。
  - 纯静态实测（`python -m http.server --directory web/dist` + 无头 Chrome）：首页只加载主入口 + 首页分包；6 示例体素占用与 Python 一致
    （18,544 / 16,224 / 6,688 / 5,516 / 6,807 / 7,584）且无回退；`oak_stairs` 1,308、`oak_planks` 1,352；取消后重跑成功；**0 个 `/api` 请求、0 控制台错误**；
    路由往返保持状态；首页/帮助/工具/404 移动端（390px）无横向溢出。
  - 新测试 `web/tests/voxelize.test.ts` 8 项：PNG/GBM1、34+ 硬编码状态与 Python 缓存逐字节一致、861 硬编码状态非空、实心方块 1352 外壳/台阶 872/栅栏柱 200、
    1189 可见方块默认模型非空、listId 解析；Web 共 110 项。
  - 与 Python 差异：带旋转状态的普通方块（栅栏/栅栏门/墙等）Python 用未旋转元素包围盒判内侧，Web 按几何内法线判内侧，体素位置可能差一层；
    硬编码方块两边逐字节一致；`jxfk_ck1` 存档逐字节测试仍走 Python 缓存路径（未改变）。
- **硬编码方块体素化与全状态审计（2026-12-25）**：
  - `giant_block/hardcoded_spec.py`：88 个硬编码方块（11 箱子族 + 潜影盒 17 + 旗帜 32 + 头颅 14 + 铜傀儡雕像 8 +
    陶罐/潮涌核心/传送门 2/流体 2）状态规范与混合进制 `state_<下标>` 命名；`bedrock_states_to_java` 恢复基岩状态。
  - `tools/hardcoded_voxels.py`：读取 GBM1 烘焙几何 + `block-atlas.png`，贴图空间/体素中心采样生成 16³ RGB；
    全部 861 个状态非空（之前箱子只走近似 14³ 盒、其余 77 个硬编码方块整块均匀回退）。
  - `tools/gen_web_voxels.py` 识别硬编码方块走上述路径并写 `web/.cache/voxels/<id>/state_<n>.json`；
    Web `giantize.ts` / `hardcodedState.ts` 统一按 `state_<n>` 取体素；删除静态 `web/public/data/chest-voxels/`。
  - 修复：硬编码 UV 吸附到整数像素（铜傀儡/猪灵 64×64 贴图多裁 1 像素导致边缘纹理压缩，箱子等同步校验）；
    手动流体/末地四边形绕序与外法线一致；`resolve_texture` 兼容无 `#` 变量（heavy_core）；体素透明阈值 0.1 cutout；
    绊线/幼苗等薄于或低于 1 体素的模型增加贴图空间回退采样（tripwire 32 状态 21~22 体素、瓜/南瓜茎 age=0 2 体素）。
  - 全量审计：88 硬编码 × 861 状态几何与体素均非空；普通方块 14,416 个变体仅 `pitcher_crop` upper age 0..2（原版空模型）
    为空；1189 个可见方块默认几何/全部 15,277 个变体列表几何非空；共 14,416 普通变体默认/状态体素均非空。
  - 示例完整管线（6 个硬编码内置 .nbt）无回退：占用巨型方块数 18,544 / 16,224 / 6,688 / 5,516 / 6,807 / 7,584；
    `jxfk_ck1` 基岩输入恢复箱子与铜傀儡朝向/姿态，WAL 3,437,875B（SHA-256 `d59d82d5…`），IR 146 键。
- **源结构真实方块模型渲染（2026-12-23 起，2026-12-25 覆盖全部可见硬编码方块）**：
  - `tools/block_models_baker.py`：按官方 blockstate/model JSON 烘焙几何（elements 旋转/`rescale`、默认 UV 推导、面 UV 旋转、
    `shade:false`、变体 x/y/z 旋转 + `uvlock`、`multipart` 全部件叠加、`variants` 随机列表取首个、`TINT_MAP` 染色贴图、
    `heavy_core` 无 `#` 贴图变量兼容、`texture_tile_index` 复用图集），输出 `web/src/data/block_models.json`（120KB）+
    `web/public/data/block-models.bin`（GBM1，4.68MB，1189 方块 / 7418 部件 / 13348 变体列表 / 96,104 四边形，0 缺失贴图）；
    图集扩至 2800 tile（505KB PNG，32×128 格）。
  - `tools/hardcoded_block_models.py`：覆盖全部 **88 个硬编码方块**（11 箱子族 + 潜影盒 17 / 旗帜 32 / 头颅 14 / 铜傀儡雕像 8 / 陶罐 1 / 潮涌核心 1 / 末地传送门与折跃门 2 / 水与岩浆 2）（资源包无模型 JSON）：
    箱子族 11（箱子/陷阱箱/末影箱 + 4 氧化 + 4 打蜡铜箱，手写箱型 UV，`ChestModel` 数值）；
    潜影盒 17（6 个 `facing`）；旗帜 32（16 色站立 16 向 + 16 色墙旗 4 向，布料按 `DyeColor` 染色）；
    头颅 14（7 种地面 `rotation` 16 向 + 7 种墙面 `facing` 4 向：骷髅/凋灵骷髅/苦力怕 64×32 生物头层，僵尸/玩家 64×64 双层头，
    龙首、猪灵头）；铜傀儡雕像 8（4 朝向 × `copper_golem_pose` standing/sitting/running/star，打蜡复用氧化贴图）；
    装饰陶罐（底座+四侧默认侧面贴图）；潮涌核心未激活壳体（6×6×6）；末地传送门（y 0.375..0.75 薄层）/末地折跃门（整格）
    星空间方块；水/岩浆（`level` 0..7 高度 `(8-level)/9`，水染 0x3F76E4，8..15 复用满高）。
    通用元数据条目 `{"h":{"k":["facing",...],"v":{...},"ids":[...]}}`（第一个状态键为高位，取值首位为默认）。
    几何来自 `tools/data/hardcoded_models.json`（反射调用 26.2 原版模型层 `create*Layer()` 并应用默认姿态烘焙的多边形：
    位置/UV/法线；导出器见 `tools/` 外脚本记录），世界变换与贴图路径按反编译 26.2 的 `ShulkerBoxRenderer` /
    `BannerRenderer` / `SkullBlockRenderer` / `CopperGolemStatueBlockRenderer` / `DecoratedPotRenderer` /
    `ConduitRenderer` / `TheEndPortalRenderer` / `FluidRenderer` 实现；贴图面 ≤16px 裁入图集 tile，超过 16px（旗帜 20×40）
    自动按网格切分补丁；`end_portal.png` 以 16×16 补丁铺满整张 256×256（仅在预览副本提亮并加暗靛蓝底）。
    限制说明：IR 不含方块实体 NBT → 旗帜只显示底色（无图案层）、装饰陶罐用默认侧面、玩家头用默认 Steve 皮肤；
    箱盖/雕像/水等为静态默认外观；水预览为不透明蓝色。
  - 剩余 5 个方块（barrier/light/structure_void/moving_piston/bubble_column）保持隐藏不渲染。
  - 前端 `src/blockModels.ts` / `src/core/hardcodedState.ts`（懒加载 GBM1、普通方块按 `java_variants` 变体、硬编码方块按 `h` 状态键混合进制取 list）、
    `src/viewer.ts:setSourceModels`（自定义着色器：atlas tile + 面光照/满亮 + alpha 镂空 + DoubleSide）、
    `src/pages/giantizer/index.ts` 源结构视图切到真实模型（信息栏显示方块数/面数/回退数；匹配方块仍为抽样贴图立方体 + 完整展示）。
  - 内置示例：`tools/build_web_data.py:build_examples()` 生成 6 个 Java `.nbt` 到 `web/public/examples/`
    （hardcoded_chests / shulker_boxes / banners / heads / golem_statues / misc，源宽 ≤4 避免巨型输出尺寸警告）；
    页面新增「原版硬编码方块示例」卡片，点击载入并自动切到源结构模型预览。
  - 验证：`tests/blockModels.test.ts` 28 项（全量 96,104 四边形校验；dead_bush/cobweb/short_grass 交叉平面；
    门 4 朝向×开关×上下半×铰链×双格组合；活板门 bottom/top×开关×4 朝向；台阶/楼梯/栅栏/墙/栅栏门/玻璃板/铁栏杆/锁链/灯笼/
    告示牌/铁砧/床/中继器/铁轨/梯子/小麦；箱子族；潜影盒 6 朝向/17 贴图；旗帜 46/32 面与 16 色染色；头颅各面数与包围盒/旋转；
    铜傀儡 4 姿态包围盒与氧化分组；陶罐/潮涌核心/末地传送门/流体高度与染色）；Web 共 110 项全过。
  - 无头 Chrome 实测 6 个内置示例：chests 16 方块/282 面、shulker 12/144、banners 16/624、heads 14/240、golems 8/444、
    misc 8/3,122 面，控制台零错误（示例方块无 16³ 体素模型，「匹配方块」阶段回退提示属预期）；
    另用离线软件光栅化（直接读 GBM1 + 图集）逐一核对各家族朝向/姿态/染色/包围盒；此前 16×6×12 测试结构、fish1、jxfk_ck1、
    26.3 样例与 28+ 张单方块特写截图均保持通过。
  - 参考：Minecraft Wiki 模型/Fabric 方块模型格式；社区开源 Cubane、PrismarineJS minecraft-assets/prismarine-viewer、
    minecraft-render、misode/deepslate、MCP 1.8.9 `ModelBox`（构建期烘焙官方模型/类文件 + 现有图集，无新增运行时依赖）。
- **Java 26.3 格式适配（2026-12-21）**：参考结构 `参考信息/JAVA版26.3结构方块/26.3.nbt`（4×4×4）与 26.3 jar 常量确认：
  - 结构方块：`DataVersion=5023`、`palette[{id, properties?}]`（旧版为 `Name`/`Properties`）、
    `blocks[{pos:[x,y,z], state, nbt?}]`（`nbt` 方块实体不在 IR 中保留）、`entities`；解析兼容新旧两种调色板，写出统一 26.3。
  - 世界存档：`Version{Id:5023, Name:"26.3"}`；区块 `block_states.palette` 条目改为 `{id}`（旧版 `Name`）。
  - 涉及 `web/src/core/{javaStructure,giantStructure,javaWorld}.ts` 与 Python `giant_block/structure/java_structure.py`
    （Python `JAVA_STRUCTURE_DATA_VERSION = 5023`；`output/structures/bricks/default.nbt` 已重建为 26.3 格式）。
  - 体素化资源包仍为 `../26.2`（仅 NBT 结构/世界格式变化，方块模型/贴图未变）。
- **基岩存档玩家数据修复（2026-12-21，mcdk 实测发现）**：模板存档自带 `~local_player`（旧位置 (0.5,-60,0.5) 与旧背包），
  导致新世界玩家落在模板旧位置而非 `level.dat` 的 SpawnX/Y/Z；现于 WAL 末尾追加删除 `~local_player`（TS `serializeBatch`/`saveBuilder`
  与 Python `leveldb.serialize_batch`/`save_builder` 同步，`output/saves/{fish1,jxfk_ck1}` 已按当前代码重新生成；fish1 WAL 695,816B、jxfk WAL 3,437,875B）。
- **Python 工厂按需体素化**：`data/voxels` 只保留 3 个索引 JSON 后，`GiantBlockFactory._build_from_voxel_json` 缺变体时调用
  `tools/gen_web_voxels.generate_requests` 生成到 `web/.cache/voxels`（`GIANT_VOXEL_CACHE` 可覆盖），`main.py mcstructure ... --save`
  与 `tools/verify_save.py` 不再依赖已删除的全量变体文件。
- **禁用方块设置**：`web/src/core/banList.ts` + 输入卡下方可折叠面板；默认 77 个禁用（内置 `ban_blocks.json`），
  支持多 ID 文本（含基岩旧名反查）与 JSON 上传（数组/包装对象/对象数组/键值映射），标签移除/筛选/恢复默认/清空，
  `localStorage`（`giant-block-ban-settings-v1`）持久化，变更后自动重匹配并保持当前三维视图。
- **三维预览**：匹配方块按 Minecraft 贴图图集实例化立方体渲染（2800 tile / 1194 方块 / 201 方块状态变体，状态变体 1607 个），
  默认抽样 `TEXTURED_PREVIEW_POINTS = 100,000`，工具栏「完整展示」上限 `MAX_FULL_TEXTURED_PREVIEW = 2,000,000`；
  体素 RGB 点云 650,000 点抽样；**源结构按真实方块模型渲染**（`block_models.json` + GBM1 `block-models.bin`：1189 方块 / 96,104 四边形，
  普通方块 + 全部 88 个硬编码方块（11 箱子族 + 77 其他）（箱子/潜影盒/旗帜/头颅/铜傀儡雕像/陶罐/潮涌核心/末地传送门/末地折跃门/水/岩浆）按状态显示原版形状与贴图；
  仅 barrier/light/structure_void/moving_piston/bubble_column 5 个隐形方块不渲染；不做抽样）。
- **结构文件尺寸警告**：Java 结构方块 48×48×48、基岩 64×384×64（Minecraft Wiki）；超限输出卡片橙色高亮 + 警告条 + 下载消息，
  仅警告不阻止；`MAX_GIANT_STRUCTURE_VOLUME = 12,000,000` 格硬上限保留。
- **Java 超平坦世界对齐（2026-12-26）**：`core/javaWorld.ts` 主世界生成器改为 26.3 原版 `minecraft:flat`
  （`bedrock×1 + dirt×2 + grass_block×1`，`features/lakes=0`、`structure_overrides=[]`、`generate_structures=0`）；
  模型基座由 y=-64 上移到 **y=-60**（坐在地面 y=-64..-61 上，不再被地面埋住），源层跨两个 section（12+4 行）组装；
  每区块写满 24 个 section + `Status=full` + `PostProcessing`/`structures`/`block_ticks`/`fluid_ticks`/四张 `Heightmaps`，
  无属性调色板改用原版字符串；Java 源高度上限相应为 23 个 section。真实 26.3 服务端实测（flat_test）：地面 4 层、模型基座/各层/跨 section、
  外部区块超平坦与 `-60` 空气、重载后模型与地面均保持，无错误。Java 存档 `.zip` 根目录直接是 `level.dat` / `dimensions/` 等存档文件（不再套外层世界文件夹，
  `JavaWorldBuildOptions.folderName` 已移除）；解压到 `.minecraft/saves/` 下新建文件夹即可加载。
- **Java 26.3 实机验证（2026-12-21，真实服务端）**：本机 `.minecraft/versions/26.3` + Mojang Java 25 运行时（HMCL 缓存）
  + 26.3 `server.jar` 无头服务端：
  - 生成的 Java 世界 zip（26.3 样例 16 区块、fish1 70 区块、jxfk_ck1 224 区块）解压后均被 26.3 服务端加载
    （`Done (0.48~0.75s)`、无报错、LevelName 正确），`forceload` + `execute if block` 核对坐标方块全部命中。
  - 生成的 `.nbt` 放入数据包 `data/<ns>/structure/*.nbt`，`/place template` 成功放置并核对坐标方块：
    `26.3.nbt`（64³ / 13,279 方块 / 51 种）与 `fish1.nbt`（160×160×112 / 186,576 方块）均通过。
- **基岩 mcdk 实机验证（2026-12-21，NetEase ModPC 1.21.130，mcdk v1.6.5 detached + 多线程/超时调用）**：
  - 浏览器导出的 `.mcworld` 作为 `world_source_path` 启动并进入世界；`GetBlockNew` 核对 26.3（cracked_deepslate_tiles /
    dark_oak_wood / green_concrete / redstone_block / oak_planks / bedrock 地面）与 fish1（lime_wool / lime_concrete / cyan_wool / 地面）全部一致；
    `GetSpawnPosition()` = 配置出生点；玩家按 SpawnX/Z 出生（26.3 世界落在 (8.5,-48,8.5) 结构表面，不再落在模板旧位置）。
  - 导出的 `26.3.mcstructure` 放入行为包 `structures/giant263/giant_center.mcstructure`，
    `CreateGame(...).PlaceStructure(None, (0,10,0), 'giant263:giant_center', 0)` 返回 True，核对坐标方块一致。
- **品牌与语言设置（2026-12-25）**：
  - 站点标题 / 品牌改为「棋孜方块工坊（Qizi Block Lab）」；首页工具区**隐藏规划中的工具卡片**（结构格式互转 / 方块模型查看器 / 存档检查器），
    卡片保留在 `home/index.html` 注释中，可见区域只展示「巨大化方块解析器」。
  - 语言设置（简体中文默认 / English）：顶栏 `#lang-select`，持久化 `localStorage: blocklab-lang`（不跟随浏览器语言）；
    `src/site/i18n.ts`（`t` / `tr` 标签模板 / `EN_PATTERNS` 正则 / `applyShellLang`）+ `src/site/en.ts`（`EN` / `EN_TPL` / `EN_PATTERNS`）；
    四个页面模板成对：`index.en.html`（首页/帮助/404）与 `tool.en.html`（`id` / `data-*` 与中文模板一致，英文模板零中文）；
    工具页动态文案全部改走 `t()` / `tr`；语言切换清空旧 toast、路由调用 `dispose()` 终止 Worker/销毁渲染器并重挂当前页（工具页重新自动运行）；
    窄屏顶栏改两行（品牌 + 语言 + 主题 / 导航）。
  - 新测试 `web/tests/i18n.test.ts` 7 项；Web 共 117 项；无头 Chrome 实测 36 项断言全过（默认中文、切换英文各页无残留中文、切回中文、
    刷新保持、全新会话默认中文、移动端无横向溢出、0 `/api`、0 控制台错误）。
- **与 Python 参考一致性**：fish1 存档 WAL 695,816B（SHA-256 `26324cbc…`）与 level.dat 和 Python 产物逐字节一致（末尾含 `~local_player` 删除记录）；
  jxfk WAL 3,437,875B（SHA-256 `d59d82d5…`）；`output/saves/jxfk_ck1` 已用当前代码重新生成（旧版差 18 字节问题消除）。
- **验证**：Web Vitest 117 项全过（core 26 + giantize 15 + banList 11 + blockTextures 3 + blockModels 28 + hardcodedVoxels 8 + voxelize 8 + examples 11 + i18n 7）；Python 32 项通过；
  `tools/verify_save.py` 输出“校验通过”；无头 Chrome 实测 26.3.nbt / fish1 / jxfk 上传、三维视图、四输出下载，控制台零错误。
- **浏览器内上限**：源高度 ≤24（Java 超平坦存档 ≤23，基座 y=-60 起）；巨型结构文件体积 ≤12,000,000 格；存档 ≤20,000 源格（`jvfk_ys` 提前拒绝）；Java 存档同样限制。
- 后续：更大结构/存档 Worker/分片/后端；贴图懒加载；URL 状态恢复与分享、最近记录、移动端双指平移/复位；
  更多工具页（结构互转、方块模型查看器、存档检查器）；Java 结构省略空气（放置不清空未列出位置）；
  Java 26.3 客户端 GUI / 预置玩家数据（`players/data`）未实机验证。

## 4. 交接清单
- 已准备文档：`README.md`、`AGENTS.md`、`docs/ARCHITECTURE.md`、`docs/IR_SPEC.md`、`docs/STATUS.md`、`docs/TESTING.md`
- 新助手先读 `AGENTS.md`，再按需读其他文档。
- 当前游戏实测：基岩存档/结构已用 mcdk（NetEase ModPC）实机验证；Java 世界/结构已用 26.3 服务端（Java 25）验证，详见 3.6。
