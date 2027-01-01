# AGENTS.md —— 给接手项目的 AI 助手（WorkBuddy 等）

本文件是项目的"交接说明书"。先读这里，再按需读 `docs/STATUS.md` → `docs/IR_SPEC.md` → `docs/ARCHITECTURE.md`。

**README 双语约定**：根目录 `README.md` 为英文（GitHub 默认显示），`README.zh-CN.md` 为中文；修改 README 时必须两份同步更新，并保留顶部 `English | 简体中文` 切换链接。

**项目整体总结**：`docs/PROJECT_SUMMARY.md`（2027-01-02 复核：定位/功能全景/架构/部署/验证/限制/路线图，快速了解全貌先读它）。

## 0. 一句话现状

Python 参考实现已完成：Java 26.2 方块体素化、体素→方块结构输出（基岩 `.mcstructure` + Java `.nbt`）、
结构方块（基岩 `.mcstructure` / Java `.nbt` 输入）→ 统一 IR → 每方块 16³ 巨型化 → 基岩版存档（输出 `output/saves/`）。
32 个单测通过，`tools/verify_save.py` 校验通过。**最终目标**：做成网页工具（JS/TS），
输入输出支持 Java 版/基岩版，详见 `docs/STATUS.md` 的 Web 路线图。
**Web 版统一管线已完成**（`web/`，TypeScript + Vite + Three.js）：方块 ID / 结构文件 → 统一 IR →
16³ 体素化与最近色匹配 → Three.js 三维预览 → 基岩/Java 巨型结构文件或基岩 `.mcworld` 存档；
全量 1.2GB 体素变体已不保留：解析输入后由 `tools/gen_web_voxels.py` 按需生成用到的变体到 `web/.cache/voxels`
（`tools/gen_web_voxels.py` 现仅供 Python 参考与测试缓存）；浏览器运行时体素化由 Worker 基于 GBM1 + 图集现场完成（纯静态可部署）；`tools/build_web_data.py` 生成颜色表/变体键/方块贴图图集/模型几何/存档模板/示例结构；
匹配方块三维预览用 Minecraft 贴图图集（默认抽样 10 万方块、可点「完整展示」上限 200 万）；**源结构三维预览用真实 Minecraft 方块模型**
（`tools/block_models_baker.py` 烘焙官方 blockstate/model JSON → `block_models.json` + GBM1 `block-models.bin`，1189 方块/96,104 四边形；
`tools/hardcoded_block_models.py` 按原版模型层/渲染器覆盖全部 88 个硬编码方块（11 箱子族 + 77 其他）：箱子族/潜影盒/旗帜/头颅/铜傀儡雕像/陶罐/潮涌核心/末地传送门/末地折跃门/水/岩浆；
门/活板门/十字植物/楼梯/栅栏/墙/床/告示牌等普通方块按状态显示真实形状，仅 barrier 等 5 个隐形方块隐藏）；匹配设置支持自定义禁用方块；
选择输入卡内提供两个示例折叠：「原版硬编码方块示例」（6 组）与「更多示例：全部方块与状态变体」（全部可见方块 1189 种 + 门/活板门/楼梯/栅栏与墙/轴向/床/作物与红石 7 组，共 14 个内置 .nbt，点击自动切源结构预览）；
结构文件按版本给出尺寸警告（Java 48³ / 基岩 64×384×64）；
输出支持基岩 `.mcworld` 与 **Java 26.3 `.zip` 存档**（Anvil 区域 + 26.1+ 目录 + level.dat/world_gen_settings；主世界为原版超平坦 `minecraft:flat` 4 层，模型基座 y=-60，区块写满 24 section + full，补全 26.3 字段，防原版地形覆盖）；
Java 结构 `.nbt` 与世界区块均为 **Java 26.3 格式**（DataVersion 5023；结构 palette 用 `id`/`properties`，区块无属性调色板用字符串；旧 `Name`/`Properties` 结构仍可读）；
基岩存档 WAL 末尾追加删除模板玩家数据 `~local_player`（mcdk 实测修复出生位置）；单测 `cd web && npm test`（117 项），说明见 `web/README.md`。
**已部署（2026-12-25）**：GitHub 公开仓库 `qiq2i/qizi-block-lab`（`main`）→ GitHub Pages
**https://qiq2i.github.io/qizi-block-lab/**；`.github/workflows/deploy-pages.yml` 在 push `web/**` 时用 Node 22 `npm ci && npm run build` 构建 `web/dist` 并 `deploy-pages`（CI 不跑 `npm test`：测试依赖本机 Python 与 `../26.2`）。本机推送：`git -c http.proxy=http://127.0.0.1:7897 push`（GCM 凭据已用 `git credential-manager github login --browser` 刷新；默认 env 代理 51468 连不上 github.com；WorkBuddy GitHub 连接器只能读、不能建仓）。

**云服务器同步部署（2026-12-27）**：主站「棋孜小窝」（`D:/Game/Minecraft/棋孜小窝`，独立本地 git 仓库）部署在腾讯云轻量广州 `106.52.14.198` `/var/www/site`（属主 `webuser`，Nginx `qizixiaowo.conf` 80 `default_server`、`server_name _`，备案通过后切 `qizilab.cn`）；本工具整份 `web/dist` 部署到 `/var/www/site/giantizer/`，主站“打开工具”改为 `./giantizer/#/tools/giantizer`（不再跳 GitHub Pages）。Nginx 要点：`/giantizer/` 独立 CSP（`script-src`/`style-src` 允许 `'unsafe-inline'`，`worker-src 'self' blob:`，`img-src` 加 `blob:`）；`location ^~ /giantizer/save-template/` 绕过全局 `.log` 拒绝规则（LevelDB 模板 `db/000005.log` 必需）；`gzip_types` 加 `application/octet-stream`（block-models.bin 4.9MB→约 1.1MB）；`/giantizer/assets/` 30 天缓存，页面/数据 `expires -1`。本机配置副本 `../../../云服务器/qizixiaowo.nginx.conf`；一键同步脚本 `../../../云服务器/deploy_sites.sh`（`--nginx` 时备份并下发配置+reload）；ssh 密钥 `../../../云服务器/qiq2i.pem`。qqbot-min、`.env`、3000 端口不动。

**多页站点与纯静态部署（2026-12-25）**：`web/index.html` 为站点壳「棋孜方块工坊 Qizi Block Lab」（语言默认中文 / English：`src/site/{i18n,en}.ts` + 各页 `*.en.html`，`localStorage blocklab-lang`；首页规划中工具卡片已注释隐藏），Hash 路由 `#/` 首页、`#/tools/giantizer`（巨大化工具页，`pages/giantizer/`，keepAlive 保留状态）、`#/help` 帮助、其余 404；
按页懒加载（工具页 1.62MB 独立分包，首页不加载 Three.js），支持浅色/深色主题；处理中可取消；**运行时不依赖 `/api/*` 或 Python 中间件**。

## 1. 环境

- 项目目录：`d:/Game/Minecraft/工具/JAVA版jar/巨大化方块解析器`
- Python：`D:/Program/python/3.13.2/python`（已装 `numpy`、`Pillow`、`nbtlib==2.0.4`）
- 运行命令前设置 `$env:PYTHONIOENCODING='utf-8'`（否则中文输出会因控制台编码报错/乱码）
- 外部共享资源在**上一级目录** `d:/Game/Minecraft/工具/JAVA版jar/`：
  - `26.2/`：解压后的 Java 26.2 原版资源包（blockstates/models/textures，`version.json` 里 `world_version=4903`）；
    可用环境变量 `GIANT_JAVA_PACK` 覆盖路径（见 `giant_block/paths.py`）
  - `ban_blocks.json`、`参考信息/结构方块参考/{fish1,jxfk_ck1,jvfk_ys}.mcstructure`、
    `参考信息/基岩版我的世界存档/空存档`（LevelDB 模板）、工坊参考源码等
  - `docs/CODING_STYLE.md`（全工作区代码规范：类型注解、dataclass、pathlib、禁止 `os.path`、
    魔法数字抽常量并注明来源；说明文字用中文）
- 单测命令：
  ```powershell
  D:/Program/python/3.13.2/python -m unittest tests.test_ir tests.test_mcstructure_parser tests.test_leveldb_mcpe
  ```
- 不要把 `__pycache__`、临时截图、临时脚本放进项目；调试脚本放 `dev/`，临时文件放 `%TEMP%`。

## 2. 架构速览

```
Java 26.2 资源包 ──(giant_block/java/*)──> 16³ 体素 JSON（data/voxels/<id>/<safe_name>.json）
                                                    │
结构文件输入 ──(giant_block/adapters.py)──> 统一 IR StructureGrid
  ├ 基岩 .mcstructure ──(structure/mcstructure.py)──> SourceBlock/SourceStructure ──(adapters.bedrock_structure_to_ir)──┐
  └ Java .nbt         ──(structure/java_structure.py)──────────────────────────────────────────────────────────────────┤
                                                                                                                         ▼
                     体素颜色匹配 ──(structure/structure_builder.py)──> 最近色方块 → 体素化转方块输出（.mcstructure / .nbt）
                                                                                                                         │
IR StructureGrid ──(bedrock/block_mapper.GiantBlockFactory)──> 每个方块 16³ 巨型调色板索引 ──(bedrock/save_builder.py)──> 基岩存档 LevelDB
```

模块分层（新增/迁移代码请遵守）：
- `giant_block/ir.py`：统一 IR（`CanonicalBlock` Java id + Java states、`StructureGrid`、`MAX_SOURCE_SIZE_Y=24`）
- `giant_block/adapters.py`：版本适配（`block_id_to_canonical`、`read_structure`/`write_structure`、
  `bedrock_structure_to_ir`、`ir_to_bedrock_structure`）——**Java/基岩差异只允许出现在这一层及 `bedrock/`**
- `giant_block/java/`：Java 资源读取与体素化（`voxelizer.py` 核心流程；`blockstate_loader.py` 加载变体键，含
  `variant_key_to_states`/`variant_key_to_safe_name`/`match_variant_key`）
- `giant_block/structure/`：结构文件 IO 与体素→方块（`mcstructure.py`、`java_structure.py`、`structure_builder.py`）
- `giant_block/bedrock/`：基岩状态映射（`block_mapper.py`）、NBT（`nbt.py`）、LevelDB（`leveldb.py`）、存档（`save_builder.py`）
- 路径统一用 `giant_block/paths.py` 的常量（`VOXEL_DIR` 等），不要写死 `voxel_output`/`save_output` 旧路径
  （旧目录已改名：`voxel_output`→`data/voxels`，`structure_output`→`output/structures`，`save_output`→`output/saves`）

## 3. 必须遵守的约定

1. **IR 以 Java 版命名为主**（详见 `docs/IR_SPEC.md`）：
   - 方块 id = Java 带命名空间小写 id（`minecraft:oak_stairs`）；状态 = Java blockstate 属性（字符串值）
   - 规范文本 `minecraft:oak_stairs[facing=east,half=bottom,shape=straight]`（属性字母序）
   - 基岩 aux/val、网易旧名（`brick_block`、`lit_pumpkin`、`standing_sign`…）在 adapters 层转换，不进入 IR
2. **不可靠的基岩状态要用 IR/适配层修正**：火把方向取反、门上半 open 取 y-1 下半、栅栏/玻璃板/栏杆连接含完整方块
   （`full_blocks` 必须传入）、床颜色在调色板 `val`（`aux=color*16+direction+head*8`）等，全部已实现，别改回去。
3. **已实证的格式事实（不要重复踩坑，详见 `docs/ARCHITECTURE.md` 第 4 节）**：
   - 子区块索引 XZY（y 最快）：`index = x*256 + z*16 + y`
   - nbtlib 2.0.4 小端写出有 bug：基岩小端 NBT 必须用 `giant_block.bedrock.nbt.serialize_root`
   - 子区块 v9、调色板 version=18168865（BE 1.21.130）、LevelDB 记录 CRC 含类型字节、sequence 按操作数递增、
     模板存档只有 5 个区块有地形所以必须合成超平坦地面、区块级 7 类键缺一不可
   - 墙的 `none` 变体由 `blockstate_loader` 对 `{low,tall}` 补 `none` 枚举生成
   - 箱子族（chest/ender_chest/copper_chest/waxed*/trapped）Java 无 blockstate 模型：预览/体素均走烘焙几何
     `hardcoded_block_models.py` + `hardcoded_voxels.py`（状态 `state_<n>`，双箱 left/right 各裁一面）；旧 `chest_rgb_array`
     仅作为生成器不可用时的兼容回退保留
4. **数据文件不要随意删**：`data/voxels/` 仅存 3 个索引表（`all/block_colors/full_blocks.json`，Python CLI/构建脚本查表用）；
   全量体素变体是生成物、已不保留（`tools/gen_web_voxels.py` 按需写到 `web/.cache/voxels`，勿提交缓存）；`output/structures/`、`output/saves/` 是产物。
   HTML 预览（`--html`）是可再生调试产物，默认不生成。`voxel_dict.py`（507MB 旧导出）已于重构时删除，功能保留在 `batch --voxel_dict`。
5. 改动后必须回归：
   - 跑 32 个单测（含 `tests.test_hardcoded_models`）。
   - 至少跑 `py main.py mcstructure fish1 --save` 然后用 `py tools/verify_save.py` 校验（约几秒）。
   - 涉及状态映射的改动，再跑 `py main.py mcstructure jxfk_ck1`（解析报告）或 `--save`；涉及体素化的改动，
     跑 `py main.py blockstate acacia_button --json --structure-java` 检查产物。
6. 输出结构文件/存档时注意 `--bedrock`/`--structure-java`/`--structure` 等 flag 的含义（见 `README.md` 快速开始）。

## 4. 当前完成度与待办（详见 `docs/STATUS.md`）

已完成：
- 统一 IR + Java/基岩双向结构 IO（`.nbt` ↔ IR ↔ `.mcstructure`）；单方块 id Java/基岩输入；体素→Java/基岩结构输出
- 巨型化流水线已改为 IR-first：`main.py mcstructure` 同时接受基岩 `.mcstructure` 和 Java `.nbt`
- 全部状态映射修复（火把、门、栅栏/墙/玻璃板/栏杆、床颜色、箱子族、深板岩轴、发光地衣等）
- **Web 版统一管线**（`web/`，TS+Vite+Three.js）：`core/` 已移植 NBT/IR/stateMapping/adapters/mcstructure/javaStructure/
  giantize（变体匹配、体素读取、最近色匹配、回退、贴图实例数据）/giantStructure（巨型结构写出）/leveldb+saveBuilder、
  `viewer.ts`（三维预览，匹配方块/源结构按 Minecraft 贴图实例化渲染）/`blockTextures.ts`（图集+状态变体）/`core/banList.ts`（禁用方块设置）/
  `core/javaWorld.ts`（Java 26.3 Anvil 世界存档）、`blockModels.ts`（源结构真实方块模型几何）、`blockTextures.ts`（贴图图集+状态变体）；
  `web/tests/` 117 项单测（含示例 `examples.test.ts` 11 项、语言 `i18n.test.ts` 7 项）；站点壳 `web/src/site/{main,router,theme,i18n,en}.ts` + `web/src/pages/{home,help,notFound,giantizer}/`（各页含 `*.en.html` 英文模板）；浏览器体素化 `web/src/core/{png,voxelize,voxelProtocol,voxelWorkerClient}.ts` + `web/src/workers/voxel.worker.ts`；`tools/build_web_data.py` 生成颜色表/变体键/贴图图集/模型几何/存档模板/示例结构；
  `tools/block_models_baker.py` 烘焙 blockstate/model JSON；`tools/hardcoded_block_models.py` 烘焙全部可见硬编码方块
  （模型层数据在 `tools/data/hardcoded_models.json`）；`tools/gen_web_voxels.py` 按需生成体素变体；
  与当前 Python 参考实现交叉验证通过（IR 指纹、巨型结构指纹、存档 WAL/level.dat 逐字节一致）；
  **已实机验证**：Java 26.3 服务端（Java 25 运行时 + server.jar）加载 26.3/fish1/jxfk 世界 zip 并 `/place template` 放置结构；
  mcdk（NetEase ModPC 1.21.130）加载 `.mcworld`（26.3/fish1）与 `PlaceStructure` 放置 `26.3.mcstructure`，方块均核对一致
- 体素数据：`data/voxels/` 变体子目录已删（约 1.2GB），只留 3 个索引 JSON；变体由生成脚本按需写到 `web/.cache/voxels`（gitignore）；
  Python `GiantBlockFactory` 缺变体时也自动调用 `tools/gen_web_voxels.generate_requests` 生成（`GIANT_VOXEL_CACHE` 可覆盖）
- Web 版限制：源高度 ≤24；巨型结构文件体积 ≤12M 格；存档源结构 ≤20k 源格；`jvfk_ys` 会被提前拒绝

- **硬编码方块体素化（2026-12-25）**：`giant_block/hardcoded_spec.py` 定义 88 个硬编码方块状态规范（首键高位混合进制，
  `state_<下标>` 变体名）；`tools/hardcoded_voxels.py` 读取 GBM1 烘焙几何 + 图集体素化全部 861 个状态（16³ RGB）；
  `tools/gen_web_voxels.py` 识别硬编码方块走该路径，Web `giantize.ts`/`hardenCodeState` 按 `state_<n>` 取体素；
  删除静态 `public/data/chest-voxels/`（旧箱子近似贴图）。Python `block_mapper` 同步使用 `state_<n>`；
  基岩结构输入的硬编码方块恢复 `facing`/`copper_golem_pose`/`level` 等状态（`hardcoded_spec.bedrock_states_to_java`，
  Web `hardcodedState.bedrockStatesToJava`）；`jxfk_ck1` 无回退（WAL 3,437,875B / SHA-256 `d59d82d5…`）。
  同时修复：**UV 像素吸附**（铜傀儡/猪灵 64×64 贴图 5 位小数 UV 不再多裁 1 像素导致边缘压缩）、
  流体/末地四边形绕序统一（体素化取内侧单层）、`resolve_texture` 支持无 `#` 变量（heavy_core）、
  透明阈值改 0.1 cutout、薄片/越界模型（绊线 32 状态、瓜/南瓜茎 age=0）贴图空间回退采样。
  全量审计：88 硬编码×861 状态几何与体素均非空；普通方块 14,416 个变体仅 `pitcher_crop` upper age 0..2（原版空模型）为空；
  1189 个可见方块（含 5 个隐藏之外）几何全部非空（`tests/test_hardcoded_models.py` 8 项 + 117 项 Web 测试）。
  **浏览器内体素化（2026-12-25）**：硬编码方块逐字节复刻 Python 规则（测试 34+ 状态与缓存完全一致）；普通方块按 GBM1 内法线体素化
  （旋转状态与 Python 可能相差一层，原因见 `docs/STATUS.md` 3.6）；全部 1189 可见方块默认模型非空；静态部署 0 `/api` 请求。
- 源结构模型渲染（2026-12-23 起，2026-12-25 覆盖全部硬编码方块）：`block_models.json` + `block-models.bin`
  （1189 方块 / 7418 部件 / 13348 变体列表 / 96,104 四边形，4.68MB；0 缺失贴图；图集 2800 tile / 505KB，32×128 格）；
  `blockModels.ts` 合并几何 + `viewer.setSourceModels` 着色器（atlas tile、面光照/`shade:false` 满亮、alpha 镂空）；
  **88 个硬编码方块**（11 箱子族 + 潜影盒 17 / 旗帜 32 / 头颅 14 / 铜傀儡雕像 8 / 陶罐 1 / 潮涌核心 1 / 末地传送门与折跃门 2 / 水与岩浆 2）全部由 `hardcoded_block_models.py` 覆盖：箱子族 11、潜影盒 17、旗帜 32、头颅 14、铜傀儡雕像 8、
  装饰陶罐、潮涌核心、末地传送门/末地折跃门、水/岩浆；状态选择条目 `{"h":{"k":[...],"v":{...},"ids":[...]}}`。
  限制：IR 无方块实体 NBT → 旗帜仅底色、陶罐默认侧面、玩家头默认 Steve；水不透明、静态默认姿态。
  仅 barrier/light/structure_void/moving_piston/bubble_column 5 个隐形方块不渲染。
  内置示例 `web/public/examples/*.nbt`（14 个：6 硬编码 + 全部 1189 可见方块 + 7 组状态变体）+ 选择输入卡内两个折叠（原版硬编码方块示例 / 更多示例：全部方块与状态变体），点击自动切源结构预览。

待做（按优先级建议）：
1. **Web 版后续**：更大结构与存档（Worker/分片/后端）、贴图懒加载；URL 状态恢复与分享、最近记录、移动端触控增强；
   更多工具页（结构格式互转、方块模型查看器、存档检查器，首页已列规划）；见 `docs/STATUS.md` 第 3.6 节与 `web/README.md`。
2. **Java 状态 → 基岩状态反向映射**：`adapters.canonical_to_bedrock_source` 目前只支持无状态方块和
   `<color>_bed`→`bed` aux，带状态的 IR 方块输出基岩结构会抛 `NotImplementedError`。
3. Python 参考实现的巨型化 **Java 结构/世界输出**（Web 版已支持 Java `.nbt` 巨型结构与 Java `.zip` 世界存档；Python 仅基岩存档）。
4. Java 世界/结构：Web 版已实现并已用 **Java 26.3 服务端**验证加载与 `/place template`（ZIP 上限 20k 源格 / 12M 巨型格）；
   客户端 GUI 与预置 `players/data` 未验证。Java 结构输出省略空气（未列出位置加载时保持原方块）。
5. 版本兼容：体素化资源包仍固定 `../26.2`；Java 结构/世界 NBT 输出格式固定 26.3（DataVersion 5023 / Version 26.3），
   基岩固定 1.21.130 常量（`save_builder`）；解析兼容旧版 Java 结构 `Name/Properties`。
6. 已知回退：原版空模型 `pitcher_crop` upper age 0..2（无 elements）体素为空走均匀回退；88 个硬编码方块（含箱子族/潜影盒/铜傀儡雕像）
   均已由烘焙几何体素化，不再回退。
7. 实机验证：基岩版已用 mcdk（detached 会话 + 多线程/超时调用，勿阻塞等待游戏进程）验证世界加载与结构放置；
   Java 已用 26.3 服务端验证（见 `docs/TESTING.md` 第 5 节）。

## 5. 常见操作片段

- 读取结构为 IR：`from giant_block.adapters import read_structure; grid = read_structure(Path('x.mcstructure'))`
  （`.mcstructure`/`.nbt` 自动识别；或显式 `edition='java'|'bedrock'`）
- 写结构：`write_structure(grid, Path('out.nbt'))` / `write_structure(grid, Path('out.mcstructure'), 'bedrock')`
- 单方块 id：`from giant_block.adapters import block_id_to_canonical; block_id_to_canonical('brick_block', 'bedrock')`
  → `CanonicalBlock('minecraft:bricks')`
- 巨型化：`GiantBlockFactory(VOXEL_DIR, BAN_BLOCKS_JSON).get_giant_block(canonical_block)`
- 存档：`build_save(output_dir, grid, factory, SaveBuildOptions(level_name=..., spawn_x=8, spawn_y=..., spawn_z=8))`
- 体素化：`giant_block.java.voxelizer.voxelize_model(model_name, x_rot, y_rot, uvlock)` / `voxelize_variant(configs)`

## 6. 与 AI 协作的建议

- 代码注释/文档用中文，代码标识符用英文；类型注解齐全（`from __future__ import annotations`）。
- 修改前先看对应模块与 `docs/`；先在单测/小结构（fish1）上验证，再跑大结构（jvfk_ys 约 19~35 秒）。
- 不要触碰 `../26.2`、`../参考信息`、`../docs` 等外部目录（只读参考）。
- 可以提及 `.codebuddy` 历史 skill（`C:\Users\qiq2i\.codebuddy\skills\giant-block-bedrock-save`）里的
  踩坑记录，但项目内的 `docs/` 已同步全部内容，以项目内文档为准。
