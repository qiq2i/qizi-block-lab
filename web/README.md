# 棋孜方块工坊（Qizi Block Lab）· Web 版

Minecraft 结构与方块工具集（TypeScript + Vite + Three.js）。当前站点是**多页壳 + Hash 路由 + 按页懒加载**，
顶栏品牌为「棋孜方块工坊（Qizi Block Lab）」。当前工具页是「巨大化方块解析器」；后续工具（结构互转、模型查看器、存档检查器）
仍作为独立页面加入 `src/pages/` 与 `src/site/main.ts` 路由表（**首页暂不展示规划中的工具卡片**，模板保留在 `home/index.html` 注释中）。

许可：自写代码 **MIT**（根目录 `LICENSE`）；Minecraft 贴图/模型/存档模板/示例等素材不在 MIT 范围内，见根目录 `NOTICE`。

```
#/                     首页（站点入口、工具索引；仅展示可用工具）
#/tools/giantizer      巨大化方块解析器（懒加载分包，keepAlive 保留状态）
#/help                 帮助与说明（快速开始 / 输入输出 / 管线 / 限制 / FAQ / 声明）
其他 hash              404 页面
```

## 工具页管线

```
输入（方块 ID / 结构文件 .mcstructure|.nbt）
  → 统一 IR（Java 命名 + 结构网格）
  → 每方块体素化（16³ RGB）           ← 浏览器 Worker：GBM1 烘焙几何 + 贴图图集（core/voxelize.ts）
  → 最近色匹配完整方块（16³ 巨型方块）
  → Three.js 三维预览（体素 RGB / 匹配方块贴图立方体 / 源结构 Minecraft 真实模型）
  → 输出：基岩 .mcstructure / Java .nbt 巨型结构文件，
          基岩版 .mcworld（LevelDB WAL）或 Java 26.3 .zip 存档（Anvil 区域文件）
```

**运行时不依赖 Python 或 Node 中间件**：构建产物是纯静态文件（`base: './'`，可放任意子目录 / 对象存储 / 轻量服务器）。
体素化、匹配、预览、存档打包都在浏览器内完成，文件不会上传。

**匹配方块构成面板**（`#card-voxel` →「巨型结构方块构成」）：每行由 Canvas 从 `block-atlas.png` 采样原版贴图绘制 40×46
等距方块图标（顶/南/东三面，按朝向加明暗与描边；移动端 34×39），名称旁同时显示匹配体素颜色圆点 + HEX 徽章
（悬停显示 `rgb(...)`）；贴图未加载时回退为匹配体素颜色纯色立方体；筛选、中英与深浅主题同步适配。

**Java 26.3 世界存档**（`core/javaWorld.ts`）：主世界写为原版超平坦 `minecraft:flat`（`bedrock×1 + dirt×2 + grass_block×1`，
`features/lakes=0`、`structure_overrides=[]`、`generate_structures=0`），模型基座在 y=-60（4 层地面 y=-64..-61 之上，脚踩 y=-60，不再被地面埋住）；
每个源层跨两个 section 写入（下 12 行 + 上 4 行，模型优先于地面）；每个区块写满 24 个 section、`Status=full`，
补齐 26.3 的 `PostProcessing` / `structures` / `block_ticks` / `fluid_ticks` 与四张 `Heightmaps`，无属性调色板用字符串；
未写入区块由超平坦生成器生成同款地面，配合完整区块数据避免原版地形覆盖模型。Java 源结构高度上限为 23 个 section。

## 语言设置（简体中文 / English）

- 顶栏语言下拉（`#lang-select`）：**默认中文**，选择写入 `localStorage: blocklab-lang`（未选择时不跟随浏览器语言）；
  `index.html` 内联脚本预置 `<html lang>`，`src/site/i18n.ts` 的 `initI18n()` 应用站点壳文案（导航 / 页脚 / meta / 主题按钮提示）并绑定切换；
- 页面模板按语言成对存在：`index.html` / `index.en.html`（首页、帮助、404）与 `tool.html` / `tool.en.html`（工具页）；
  两份模板的 `id`、`data-*` 属性一致且英文模板不含中文字符（`tests/i18n.test.ts` 校验）；`<title>` 由路由统一拼成
  `页面标题 · 站点名`（英文：`Giant Block Analyzer · Qizi Block Lab` 等）；
- 工具页动态文案：`t('中文原文')` 查 `src/site/en.ts` 的 `EN` 词典；``tr`共 ${n} 种方块` `` 标签模板按中文模板（插值写作 `{0}`）查 `EN_TPL`；
  核心模块拼出的动态句（结构方块上限警告、Java 存档上限、JSON / 方块状态解析错误）由 `EN_PATTERNS` 正则翻译；
- 切换语言时 `setLang()` 更新站点壳、清空旧 toast 并派发 `LANG_EVENT`：路由调用 `dispose()`（终止 Worker、销毁渲染器）销毁全部
  keepAlive 页并重挂当前页面——**工具页会清空当前结果并自动重跑默认输入**；未收录的底层核心报错会回退为中文原文。

## 快速开始

环境：Node.js ≥ 20。仅当需要重新生成数据或运行测试的 Python 参考路径时才需要项目 Python。

```powershell
cd web
npm install
npm run dev       # 开发服务器
npm run build     # tsc --noEmit + vite build（dist/ 为纯静态产物）
npm run preview   # 预览构建产物（http://localhost:4173）
npm test          # Vitest 117 项
```

把 `web/dist/` 整个目录交给任意静态服务器即可上线；开发/预览与生产行为一致，没有 `/api/*` 接口。

## 输入示例（选择输入卡内折叠）

工具页「选择输入」卡底部有两个折叠面板（`data-fold-toggle`，默认收起、支持键盘与 `aria-expanded`/`aria-controls`）：

- **原版硬编码方块示例**：箱子族 / 潜影盒 / 旗帜 / 头颅 / 铜傀儡雕像 / 其他（6 组）；
- **更多示例：全部方块与状态变体**：`all_visible_blocks`（全部 1189 种可见方块，大型示例，平放 XZ 平面单层 40×1×30，巨型高度仅 16 格，处理约 5s、占用约 101 万体素）；
  门（4 朝向 × 开/关 × 铰链 × 上下半）、活板门（朝向 × 开/关 × 上下半 + 地板）、楼梯（4 朝向 × 上下半 × 5 形状）、
  栅栏 16 连接 + 墙 8 代表、轴向方块（原木/干草块/石英柱/玄武岩 axis=x/y/z）、床（16 色 × 头/脚）、
  作物 8 阶段 + 堆肥桶 8 级 + 红石线 8 种连接。

点击任意示例即载入内置 `.nbt`（本质是结构输入），处理完成后自动切到源结构预览。

## 站点结构与模块

- `index.html`：站点壳（站点顶栏 + 导航 + 主题切换按钮 + `#page-root` + 页脚 + toast + 防闪烁主题内联脚本）；
- `src/site/`：`main.ts`（样式 + `initI18n()` + 路由表入口）、`router.ts`（Hash 路由：动态 import、keepAlive、404、加载失败重试、标题/导航高亮、`LANG_EVENT` 重挂当前页与 `dispose` 清理）、
  `theme.ts`（浅色/深色主题，`localStorage: blocklab-theme`，未手动选择时跟随 `prefers-color-scheme`）、`i18n.ts`（语言状态、`t` / `tr`、站点壳文案）、`en.ts`（英文词典 `EN` / 模板 `EN_TPL` / 核心句正则 `EN_PATTERNS`）、`site.css`；
- `src/pages/`：`home/`、`help/`、`notFound/`（HTML 模板 + TS 模块，各有 `index.html` 与 `index.en.html`）；`giantizer/`（`tool.html` / `tool.en.html` 模板 + `index.ts`，从旧单页 `main.ts` 迁入并包成 `mount(root)`；导出 `dispose()` 供语言切换清理）；
- `src/core/`：`nbt.ts`、`mcstructure.ts`、`javaStructure.ts`、`ir.ts`、`adapters.ts`、`stateMapping.ts`、`hardcodedState.ts`、
  `giantize.ts`、`colorMatch.ts`、`giantStructure.ts`、`leveldb.ts`、`saveBuilder.ts`、`javaWorld.ts`、`banList.ts`、
  `png.ts`（fflate 解码 RGBA PNG）、`voxelize.ts`（GBM1 + 图集体素化）、`voxelProtocol.ts`、`voxelWorkerClient.ts`；
- `src/workers/voxel.worker.ts`：独立 Worker 分包（约 12 KB），首次请求时加载模型几何与图集并缓存，按 list id 返回紧凑体素列表；
- `src/blockModels.ts` / `src/viewer.ts` / `src/blockTextures.ts`：源结构真实模型几何（GBM1）合并与着色器、匹配方块贴图实例化、图集与状态变体映射；
- `src/style.css`：工具页与通用组件样式（含深色主题覆盖）；`src/site/site.css`：站点壳、首页、帮助页、404 与主题变量。

路由约定：
- 新增工具页：在 `src/pages/<name>/` 放 `index.html`（模板）+ `index.ts`（`export const page: PageModule` 或 `mount`），
  在 `src/site/main.ts` 的 `routes` 加一条 `{ path, load: () => import(...) }`，在 `index.html` 顶栏/页脚/首页工具索引补链接即可；
- 需要保留表单/结果/3D 状态的页面设置 `keepAlive: true`（巨大化方块解析器已设置，切到首页/帮助再回来不丢结果）。

## 浏览器内体素化（纯静态关键）

- **硬编码方块**（88 个 / 861 状态：箱子族、潜影盒、旗帜、头颅、铜傀儡雕像、装饰陶罐、潮涌核心、末地传送门/折跃门、水/岩浆）：
  `core/voxelize.ts` 逐条复刻 `tools/hardcoded_voxels.py`（轴对齐面取内侧一层 `[-1+ε, ε]`、非轴对齐 `|d| ≤ 0.6`、
  双线性 UV、alpha < 0.1 cutout、均值四舍六入五成双），输出与 Python 缓存 `state_<n>.json` **逐字节一致**；
- **普通方块**（1101 个非硬编码可见方块）：同一 GBM1 + 图集流程，轴向面按烘焙四边形内法线只取盒内一层（`0..0.6px`），
  非轴向面保留两侧（`|d| ≤ 0.6`）；标准采样为空时走贴图空间回退采样（绊线 32 状态、瓜/南瓜茎 age=0 等薄于/低于 1 体素的模型），
  像素采样加 1e-4 容差抵消 u16 UV 量化；
- **与 Python 参考实现的差异**：Python 普通方块体素化读取原始模型 JSON 与贴图，部分带旋转状态的方块（栅栏/栅栏门/墙等）
  内侧面判定依赖未旋转的元素包围盒，位置可能相差一层；浏览器实现按几何内法线取内侧，作为独立实现保留。
  硬编码方块两边一致（测试逐字节比对）；Python 仍是参考 CLI，Web 测试中的 Python 缓存对比路径保持不变；
- 缓存与取消：Worker 内缓存几何/图集资产，主线程按 `shortId/safeName` 缓存 Promise；无模型或空模型返回 `null` → 均匀填充回退；
  处理中可点「取消」终止 Worker 并中止本次管线（`runToken` 递增），再次运行会自动重建 Worker。

## 静态数据（`tools/build_web_data.py` 生成）

```powershell
$env:PYTHONIOENCODING='utf-8'
D:/Program/python/3.13.2/python tools/build_web_data.py
```

- `web/src/data/{block_colors,full_blocks,ban_blocks}.json`：颜色匹配三表；
- `web/src/data/java_variants.json`：1198 个方块 / 14,527 个 Java 变体键；
- `web/src/data/block_textures.json` + `web/public/data/block-atlas.png`：32×128 格 × 16×16 像素贴图图集（2800 tile / 505KB），
  含 1194 方块六面贴图、201 个多状态方块变体映射、硬编码方块实体贴图裁片；
- `web/src/data/block_models.json`（120KB）+ `web/public/data/block-models.bin`（GBM1，约 4.68MB）：1189 个方块 / 7418 部件 /
  13348 变体列表 / 96,104 四边形真实模型几何（含全部 88 个硬编码方块，`tools/block_models_baker.py` + `tools/hardcoded_block_models.py` 烘焙）；
- `web/public/examples/*.nbt`：14 个内置示例结构——选择输入卡内两个折叠一键加载并切源结构预览：
  ① 原版硬编码方块 6 组（`hardcoded_*`）；② 全部可见方块 `all_visible_blocks`（1189 种各取合法变体，平放 XZ 平面 40×1×30）+ 7 组同类不同状态：
  `state_doors`、`state_trapdoors`、`state_stairs`、`state_connections`、`state_axes`、`state_beds`、`state_growth_redstone`；
- `web/public/save-template/`：基岩 `.mcworld` 存档模板。

`data/voxels/` 仅保留 3 个索引 JSON（77KB）；全量体素变体不保留。`tools/gen_web_voxels.py`（配合 `tools/hardcoded_voxels.py`）
仍用于测试/参考缓存：`tests/helpers/voxelCache.ts` 在测试时按需把它生成到 `web/.cache/voxels`（已 gitignore，`GIANT_VOXEL_CACHE` 可覆盖）；
浏览器运行不再读取该缓存或 `/api/*`。

## 测试与验证

```powershell
cd web && npm test   # Vitest 117 项
npm run build        # 类型检查 + 构建（产物 dist/，纯静态）
```

- `tests/i18n.test.ts`（7 项）：默认中文与英文 `t` / `tr` 翻译、核心生成句正则、工具页全部 `t()` / `tr` 键在 `en.ts` 有英文、
  四个页面中英模板 id 集合一致且英文模板无中文、工具页 data 属性一致、品牌为「棋孜方块工坊」、顶栏语言下拉默认中文、首页隐藏规划中工具；
- `tests/core.test.ts`（26 项）：IR / 适配 / 状态规则、fish1 与 jxfk_ck1 IR 指纹、结构互转、`bricks` 体素产物与 Python 逐字节一致、
  Java 26.3 结构格式（DataVersion 5023、`id/properties` 调色板、兼容旧 `Name/Properties`）；
- `tests/giantize.test.ts`（15 项）：fish1 / jxfk_ck1 巨型化统计、巨型结构指纹、基岩存档 WAL/level.dat 与当前 Python 逐字节一致、
  匹配/源结构贴图实例数据、体积上限保护、禁用方块影响、结构尺寸警告、Java 26.3 世界存档与 26.3.nbt 四输出回环；
- `tests/banList.test.ts`（11 项）、`tests/blockTextures.test.ts`（3 项）；
- `tests/blockModels.test.ts`（28 项）：GBM1 96,104 四边形全量校验，门/活板门/十字植物/楼梯/栅栏/墙/床/箱子族/潜影盒/旗帜/头颅/
  铜傀儡雕像/陶罐/潮涌核心/末地传送门/流体等真实模型几何；
- `tests/examples.test.ts`（11 项）：选择输入卡内两个折叠及 14 个 `.nbt` 按钮；7 组状态示例 TS 完整管线无回退（占用 16,256 / 29,632 /
  52,992 / 12,620 / 16,224 / 23,872 / 24,986）；楼梯 40 状态/24 份几何；`all_visible_blocks` 1189 种全部有合法体素任务、无回退、
  1,011,684 体素 / 640×16×480（通过 Java 存档尺寸检查）；
- `tests/hardcodedVoxels.test.ts`（8 项）：88 硬编码方块状态表 / `state_<n>` 混合进制 / 基岩状态恢复；6 个硬编码内置示例完整管线
  无回退，占用 18,544 / 16,224 / 6,688 / 5,516 / 6,807 / 7,584 体素；
- `tests/voxelize.test.ts`（8 项）：PNG 解码（512×2048 RGBA）、GBM1 头部、**34+ 个硬编码状态与 Python 缓存逐字节一致**、
  861 硬编码状态非空、实心方块 1352 外壳、台阶 872、栅栏柱 200、薄片/幼苗回退采样、**1189 个可见方块默认模型体素化非空**、
  `resolveVoxelJob` 变体下标与 `java_variants.json` 对齐。

纯静态部署实测（`python -m http.server --directory web/dist` + 无头 Chrome）：首页只加载主入口 + 首页分包
（不加载 giantizer/worker）；路由、主题、帮助/404、移动端无横向溢出；6 个硬编码示例经 Worker 体素化后占用与 Python 一致且无回退；
7 组状态示例无回退（16,256 / 29,632 / 52,992 / 12,620 / 16,224 / 23,872 / 24,986）；`all_visible_blocks` 1,189 方块、1,011,684 体素、
约 5.2s；普通方块 `oak_stairs`（1,308）/ `oak_planks`（1,352）正常匹配；取消后重跑成功；全过程 **0 个 `/api` 请求、0 控制台错误**。

## 已知限制

- 浏览器普通方块体素化与 Python 参考实现存在少量差异（见上节：旋转状态的内侧层判定）；硬编码方块完全一致。
- IR 无方块实体 NBT：旗帜仅底色（无图案）、陶罐默认侧面、玩家头默认 Steve；潜影盒朝向默认 `up`（基岩 `facing_direction` 状态可恢复）；水预览不透明、雕像等静态默认姿态。
- 预览：匹配方块贴图立方体默认抽样 10 万点、「完整展示」上限 200 万；源结构真实模型合并几何一次绘制、不抽样；仅 `barrier/light/structure_void/moving_piston/bubble_column` 5 个隐形方块不渲染。
- 结构警告：Java 48³ / 基岩 64×384×64 仅警告不阻止；巨型结构 ≤12,000,000 格、存档源结构 ≤20,000 源格；源 y ≤ 384 个体素格。
- 首屏/按需加载：站点壳约 6.5 KB JS；巨大化工具页独立分包约 1.6 MB（gzip ~298 KB，含 Three.js 与编解码），Worker 约 12 KB；
  首次进入工具页需加载 `block-models.bin`（4.68MB）+ `block-atlas.png`（505KB）。
- 移动端：预览支持单指旋转、双指缩放（右键平移/双击复位等桌面手势未适配触控）；帮助页表格可横向滚动；窄屏顶栏两行（品牌 + 语言 + 主题 / 导航）。
- 多语言：切换语言会重建当前页面（工具页结果清空并自动重跑默认输入）；英文模式下极少数未配正则的底层核心报错保留中文原文。
- 实机验证记录见 `docs/TESTING.md` 第 5 节（mcdk 基岩 1.21.130 与 Java 26.3 服务端；未做 Java 26.3 客户端 GUI 与移动端真机验证）。

## 相关项目与声明

调研（2026-12-25）未发现与本工具完整重合的现成项目："任意结构 → 每个方块 16³ 巨型化 → 直出基岩 / Java 存档"尚未见到。
最接近的参考：

- [VoxelBlockMC](https://www.planetminecraft.com/project/voxelblockmc)：1185 个 16:1 巨型方块的 Litematica 静态蓝图库（Java only、空心、像素画整块取色），不是转换器；
- [ObjToSchematic](https://github.com/LucasDower/ObjToSchematic)：外部 3D 模型 → 体素化 → 颜色匹配 → 导出结构（技术路线相近，不做方块模型体素化与结构巨型化）；
- [Shulkr](https://www.shulkr.com/convert) / [minecraftmaps](https://www.minecraftmaps.com/tools/structure-converter) 等：结构与格式互转，仅与"结构互转"重叠；
- [Bloxelizer](https://bloxelizer.com)、[Chunker](https://github.com/HiveGamesOSS/Chunker)、[misode/mcmeta](https://github.com/misode/mcmeta)：相邻工具 / 数据参考。

本工具差异：原版方块模型 + 硬编码方块真实模型 → 16³ 体素化；任意结构批量巨型化；一次输出基岩 `.mcstructure` / Java `.nbt`（26.3）/ 基岩 `.mcworld` / Java 26.3 世界 zip；浏览器内纯静态完成。

完整对比表与声明见根目录 `README.md` 的「相关项目与定位（Prior art）」：本项目独立实现，非官方 Minecraft 产品，与 Mojang Studios / Microsoft / 网易无关，仅用于学习与非商业用途；Minecraft 贴图与模型数据版权归 Mojang Studios 所有，仅用于渲染预览，收到权利人通知即移除相关资产。

历史路线图与详细模块映射见 `docs/STATUS.md`、`docs/TESTING.md`、`docs/ARCHITECTURE.md`。
