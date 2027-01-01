# 巨大化方块解析器 · 项目整体总结

> 更新时间：2027-01-02  
> 功能代码基线：`main` @ `20fc4d3`（本总结为随后的 docs 提交；生成时工作区干净）  
> 测试状态：Web Vitest **117 项通过**（9 个测试文件），Python unittest **32 项通过**  
> 一句话：把 Minecraft 方块/结构变成 16³ 巨型方块，并把体素颜色匹配回原版方块；纯静态浏览器工具 + Python 参考实现。

---

## 1. 项目定位

「巨大化方块解析器」（站点品牌 **棋孜方块工坊 / Qizi Block Lab**）是一个 Minecraft 结构与方块工具：

1. **体素化转方块**：读取 Java 版 26.2 的方块模型 / blockstate，把单个方块体素化成 16×16×16 的 RGB 体素，再把体素颜色按最近色匹配回原版完整方块，可输出结构。
2. **结构巨型化**：读取基岩版 `.mcstructure` 或 Java 版 `.nbt` 结构，把里面每个方块替换成对应的 16³ 巨型方块（巨型方块本身也是由原版方块按模型/贴图体素化、匹配得到的），再生成游戏可直接加载的结构文件或世界存档。
3. **3D 预览**：浏览器内直接看体素 RGB、匹配方块（Minecraft 贴图）、源结构（真实方块模型）三种视图。
4. **四类输出**：基岩 `.mcstructure`、Java `.nbt`（26.3）、基岩 `.mcworld` 存档、Java 26.3 世界 `.zip`。
5. **纯静态运行**：所有解析、体素化、匹配、预览、存档打包都在浏览器本地完成；没有后端 API，不上传文件。

统一 IR 以 Java 版命名为主，输入/输出同时支持 Java 版与基岩版。

---

## 2. 当前形态

| 形态 | 说明 |
|---|---|
| **Web 版**（主形态） | `web/`，TypeScript + Vite + Three.js；纯静态可部署；浏览器内 Web Worker 体素化；中文/English 双语、浅色/深色主题 |
| **Python 参考实现** | `giant_block/` + `main.py` + `tools/`；CLI、数据生成、格式/算法参考，也是 Web 端一致性的对照基准 |

两个实现的关系：Web 端输出（体素/存档/结构）与 Python 参考实现对齐，并用单测与实机验证锁住关键事实（尤其是硬编码方块体素化与基岩存档 WAL）。

---

## 3. 功能全景

### 3.1 输入

| 输入 | 说明 |
|---|---|
| 方块 ID | Java：`minecraft:oak_stairs[facing=east,half=bottom,shape=straight]`；基岩/网易旧名（如 `brick_block`，不支持属性） |
| 基岩结构 | `.mcstructure`（自动识别或手动选择版本） |
| Java 结构 | `.nbt`（Java 26.3 格式；兼容旧 `Name`/`Properties` 结构） |
| 结构示例 | 14 个内置 `.nbt` 示例，位于输入卡内的折叠面板 |

### 3.2 统一 IR

- 规范形式：`minecraft:<java_id>[prop=val,...]`（属性字母序）。
- `StructureGrid` 尺寸与方块表，索引顺序 `x → y → z`。
- 基岩差异（旧名、aux、状态差异、床/门/箱子等特殊映射）集中在 `giant_block/adapters.py` 与 `giant_block/bedrock/`；Web 端在 `web/src/core/` 对应实现。
- 巨大型网格单元：源结构每个源格 → 16×16×16 巨型方块；可输出巨型结构文件或存档。

### 3.3 16³ 体素化与最近色匹配

- Java 26.2 资源包：方块模型 + blockstate + 贴图；每个方块按实际模型几何与贴图采样到 16³ RGB。
- 硬编码方块（箱子族、潜影盒、旗帜、头颅、铜傀儡雕像、陶罐、潮涌核心、传送门、流体等 **88 个方块 / 861 个状态**）有专门的几何/状态规范与烘焙模型，接入体素化。
- 浏览器 Worker 基于 **GBM1 模型几何**（1189 方块 / 7418 部件 / 96,104 四边形，`block-models.bin` 约 4.9MB）+ **贴图图集**（32×128、2800 tile、`block-atlas.png` 约 505KB）现场体素化。
- 硬编码方块体素化与 Python 缓存逐字节一致（测试覆盖 34+ 状态）；普通方块按 GBM1 内法线取内侧采样，旋转状态与 Python 可能相差一层（已在文档说明）。
- 最近色匹配候选：`block_colors.json` 中 1194 种颜色、其中完整方块 378 种，扣除默认禁用 77 种后默认候选 **301 种**（可自定义增减）。
- 匹配结果是完整方块（Java 26.3 palette，带状态属性则保留）；无体素模型的方块走均匀填充回退并给出提示。

### 3.4 巨型化、输出与上限

| 输出 | 格式与要点 |
|---|---|
| 基岩结构 `.mcstructure` | 巨型结构；Java/基岩方块命名转换；超过 64×384×64 给出警告（不阻止导出） |
| Java 结构 `.nbt` | Java 26.3 格式：DataVersion 5023，palette `{id, properties?}`；超过 48³ 给出警告（不阻止导出） |
| 基岩存档 `.mcworld` | BE 1.21.130 常量语义的 LevelDB 模板 + 写入 WAL；世界名「巨大化<name>」；出生点 `(8, -64+sy*16+2, 8)`；WAL 末尾删除模板玩家 `~local_player`；含超平坦地面（基岩/泥土×2/草方块） |
| Java 世界 `.zip` | Java 26.3（DataVersion 5023 / Anvil）；主世界 `minecraft:flat` 4 层（基岩1+泥土2+草方块1），关闭特征/湖泊/结构；模型基座 **y=-60**（地面 -64..-61）；每区块写满 24 个 section + `Status=full` + 26.3 所需字段/四张 Heightmaps；zip 根直接是 `level.dat`、`dimensions/`、`data/`、`session.lock`（无外层世界文件夹） |

尺寸与限制：

- 源结构高度 ≤ 24 个 section（384 体素）；Java 存档要求源高度 ≤ 23 个 section（基座上移 4 格后顶部空间减少）。
- 巨型结构文件体积 ≤ 12,000,000 格；浏览器内存档源结构 ≤ 20,000 源格。
- Java 存档出生点：`y = -60 + 巨型高度 + 2`；Java 结构方块上限 48³，基岩结构方块上限 64×384×64。
- 巨型化后的方块仍保持源结构空间布局：源格 `(x, y, z)` 对应巨型空间 `(16x..16x+15, 16y..16y+15, 16z..16z+15)`；Java 世界中每个源层跨越两个 section（下 12 行 + 上 4 行），按全局 y 组装写出。

### 3.5 3D 预览与交互

- **三种视图**：
  - 体素化 RGB：16³ 原始体素颜色（按颜色合并为实例化点）。
  - 匹配方块：匹配后的完整方块，Minecraft 贴图图集实例化渲染（默认抽样 100,000 点，可点「完整展示」，上限 2,000,000）。
  - 源结构：真实方块模型渲染，1189 个可见方块 / 96,104 四边形，按状态选用模型与贴图，**不抽样**；仅 5 个隐形方块（barrier、bubble_column、light、moving_piston、structure_void）隐藏；未知/无几何方块回退立方体并计数。
- **匹配方块构成表**（体素化与最近色匹配栏）：
  - 每行用 Canvas 从 `block-atlas.png` 采样原版贴图绘制等距方块图标（顶/南/东三面，40×46，移动端 34×39）；
  - 同时显示匹配体素颜色圆点 + `#RRGGBB` 徽章（悬停含 `rgb(...)`）；
  - 支持筛选；贴图未加载时回退为匹配体素颜色的纯色方块。
- 处理进度、取消、Toast 提示、错误提示；移动端适配（窄屏布局、折叠面板；触控支持单指旋转、双指缩放）。

### 3.6 禁用方块设置

- 输入卡下方可折叠面板：多行文本输入、上传 JSON（兼容 `ban_blocks.json` 或包装对象）、标签删除/筛选、恢复默认、清空。
- 默认禁用 **77** 个方块；设置持久化在浏览器 `localStorage`（`giant-block-ban-settings-v1`）；修改后自动重新匹配并保持视图。
- 禁用集合决定可匹配候选（默认 301 种，见 3.3）。

### 3.7 内置示例（14 个 `.nbt`）

- **硬编码方块 6 组**：`hardcoded_banners`、`hardcoded_chests`、`hardcoded_golem_statues`、`hardcoded_heads`、`hardcoded_misc`、`hardcoded_shulker_boxes`。
- **全部可见方块**：`all_visible_blocks`，1189 种可见方块各取一个合法变体，**平放 XZ 单层 40×1×30**（巨型 640×16×480），避免 Y 轴过高导致存档放不下；通过 Java 存档尺寸检查；占用 1,011,684 个巨型方块，匹配出 264 种方块；处理约 5 秒，无回退。
- **同类不同状态 7 组**：
  - `state_doors`：橡木门 4 朝向 × 开关 × 铰链 × 上下半（32 格）
  - `state_trapdoors`：活板门朝向 × 开关 × 上下半 + 木板地板（32 格）
  - `state_stairs`：楼梯 4 朝向 × 上下半 × 5 形状（40 格）
  - `state_connections`：金合欢栅栏 16 连接 + 圆石墙 8 组合（24 格）
  - `state_axes`：原木/干草块/石英柱/玄武岩 axis x/y/z（12 格）
  - `state_beds`：16 色床 × 头/脚朝南（32 格）
  - `state_growth_redstone`：小麦/胡萝卜 8 阶段 + 堆肥桶 8 级 + 红石线 8 形状（32 格）
- 示例测试覆盖：占用数依次为 16,256 / 29,632 / 52,992 / 12,620 / 16,224 / 23,872 / 24,986；均无回退。

### 3.8 站点与界面

- 多页 Hash 路由：`#/` 首页（工具入口与说明）、`#/tools/giantizer`（巨大化方块解析器，keepAlive 保留状态）、`#/help` 帮助、其余 404。
- 顶栏品牌「棋孜方块工坊 / Qizi Block Lab」；语言切换：默认 **中文**，可切 **English**（全站静态文案、动态提示、报错与工具页状态；`localStorage: blocklab-lang`；英文模式文案来自 `web/src/site/en.ts` 与各页 `*.en.html`；切换语言会重挂当前页面）。
- 浅色/深色主题（`localStorage: blocklab-theme`，未选择时跟随系统）；首页规划中工具卡片已从可见区域移除（保留在 HTML 注释中）。
- 帮助页：快速开始、输入输出、管线、限制、FAQ、声明；表格可滚动。
- 响应式：窄屏顶栏两行（品牌 + 语言 + 主题 / 导航）；390px 移动端无横向溢出。

---

## 4. 技术架构

### 4.1 主数据流

```
方块 ID / 结构文件 (.mcstructure / .nbt)
        │
        ▼
统一 IR（CanonicalBlock / StructureGrid）
        │
        ├─ 单方块：方块 ID → 模型/贴图体素化 → 16³ RGB → 最近色匹配 → 候选方块
        │
        ▼
浏览器 Worker：GBM1 模型 + 图集 → 体素化 + 最近色匹配 → 巨型方块模型
        │
        ├─ 3D 预览：体素 RGB / 匹配方块 / 源结构真实模型
        │
        └─ 输出：.mcstructure / Java .nbt / .mcworld / Java 26.3 世界 .zip
```

### 4.2 Python 参考实现（`giant_block/`）

- `giant_block/ir.py`：`CanonicalBlock`（Java id + states）、`StructureGrid`、命名规范。
- `giant_block/adapters.py`：Java/基岩 ↔ IR 适配、方块 id、结构文件读写分派。
- `giant_block/java/`：Java 26.2 资源读取、blockstate/模型加载、几何/光栅化/采样、16³ 体素化。
- `giant_block/structure/`：`.mcstructure` 与 Java `.nbt` 读写、16³ RGB → 最近色方块 → 结构。
- `giant_block/bedrock/`：基岩状态映射、NBT（小端序列化）、LevelDB WAL 读写（CRC32C 组合加速）、存档构建。
- `giant_block/hardcoded_spec.py`、`hardcoded_voxels.py`、`hardcoded_block_models.py`：88 个硬编码方块状态规范、体素化与模型烘焙。
- `main.py`：CLI（`model` / `blockstate` / `batch` / `colors` / `full_blocks` / `all_blocks` / `mcstructure`）。
- `tools/`：`build_web_data.py`（图集/颜色表/变体键/模型几何/示例/存档模板）、`block_models_baker.py`、`gen_web_voxels.py`（按需体素变体缓存）、`verify_save.py`（存档校验）。

### 4.3 Web 前端（`web/`）

- `src/core/`：NBT、IR、适配、巨型化、巨型结构写出、LevelDB 存档、颜色匹配、Java 26.3 世界存档、禁用方块、浏览器内 PNG 解码与体素化、Worker 协议与客户端。
- `src/workers/voxel.worker.ts`：浏览器 Worker 体素化（GBM1 + 图集），会话缓存与 `dispose()`。
- `src/viewer.ts`：Three.js 场景（体素/匹配方块/源结构模型三种渲染）。
- `src/blockTextures.ts` + `src/blockModels.ts`：图集布局与贴图变体映射、源结构模型几何加载。
- `src/site/`：站点壳、Hash 路由、主题、i18n（`main.ts` / `router.ts` / `theme.ts` / `i18n.ts` / `en.ts` / `site.css`）。
- `src/pages/`：`home/`、`help/`、`notFound/`、`giantizer/`（`tool.html` / `tool.en.html` + `index.ts`），按页懒加载。
- 构建：Vite，`base: './'` + Hash 路由；`dist/` 体积约 7.1MB（首次访问按需加载；模型数据 gzip 后约 1.1MB）。
- 版本：`web/package.json` `giant-block-web` 0.2.0，MIT。

### 4.4 关键数据资产（`web/public/` 与 `src/data/`）

| 文件 | 内容 |
|---|---|
| `web/public/data/block-atlas.png` | 32×128 图集（16×16 像素/tile、2800 tile，约 505KB）——Minecraft 贴图，不在 MIT 内 |
| `web/public/data/block-models.bin` | GBM1 几何（约 4.9MB，1189 个可见方块 / 96,104 四边形） |
| `web/src/data/*.json` | 颜色表（1194 色）、完整方块集合（378）、变体键（201 状态变体）、模型/贴图映射、默认禁用列表（77） |
| `web/public/examples/*.nbt` | 14 个内置结构示例 |
| `web/public/save-template/**` | 基岩 `.mcworld` 存档模板（LevelDB，含 `db/000005.log`） |
| `tools/data/hardcoded_models.json` | 硬编码方块模型烘焙数据（勿手改） |

生成链路：`tools/build_web_data.py` 重新生成 Web 数据包（贴图图集、GBM1、JSON、示例、存档模板）；`tools/hardcoded_block_models.py` / `hardcoded_voxels.py` 负责硬编码方块几何与体素化；`web/.cache/voxels` 只是按需测试缓存，不提交。

---

## 5. 质量与验证现状（2027-01-02 复核）

### 自动化测试

- **Web `cd web && npm test`：117 项通过**（9 个测试文件），包括：
  - `core` 26、`giantize` 15、`banList` 11、`blockTextures` 3、`blockModels` 28、`hardcodedVoxels` 8、`voxelize` 8、`examples` 11、`i18n` 7。
- **Python `unittest`：32 项通过**（`test_ir`、`test_mcstructure_parser`、`test_leveldb_mcpe`、`test_hardcoded_models`）。
- `tools/verify_save.py` 校验 `output/saves/fish1` 等存档。

### 已做过的实机/浏览器验证

- **基岩版实时验证**：mcdk v1.6.5 + 网易 ModPC 1.21.130，验证导入 `.mcworld` 可加载、出生点/模型可见；WAL 末尾删除 `~local_player` 修复出生位置；与 Python 参考实现 WAL/level.dat 逐字节一致（`fish1` 695,816B sha `26324cbc…`；`jxfk_ck1` 3,437,875B sha `d59d82d5…`）。
- **Java 26.3 实时验证**：真实 26.3 服务端验证结构 `/place template`、`.zip` 世界加载；超平坦世界中地面与模型基座（-64..-61 / y=-60）、跨 section 方块、外部区块超平坦、重载后数据保持均校验通过；顺带确认被模型覆盖的草方块按原版规则变泥土。
- **无头 Chrome（本地 + 线上）**：站点多页路由、中英切换、主题、工具页完整管线、示例加载、`.nbt` / `.mcworld` 下载、匹配方块贴图图标与 HEX 徽章、移动端布局、0 控制台错误、0 失败请求；线上 GitHub Pages 与云服务器子路径均实测。
- **部署冒烟**：`smoke_check.sh` 检查主站、`/giantizer/` 重定向、CSP、LevelDB `.log`、gzip、缓存、404/403（当前 8/8 通过）。

> 说明：Java 26.3 **客户端 GUI** 人工进存档观察仍未做；Java 26.3 世界测试是服务端逻辑验证。Web 预览里「源结构真实模型」和「匹配方块」的上限/抽样是性能取舍。

---

## 6. 部署与在线形态

| 入口 | 地址 | 说明 |
|---|---|---|
| GitHub 仓库 | https://github.com/qiq2i/qizi-block-lab | 公开仓库；`main` 分支；默认显示英文 `README.md`，中文见 `README.zh-CN.md` |
| GitHub Pages | https://qiq2i.github.io/qizi-block-lab/ | push `web/**` 触发 `.github/workflows/deploy-pages.yml`：Node 22 `npm ci && npm run build` → Pages 发布；CI 只构建不跑测试（测试依赖本机 Python/资源包） |
| 云服务器（主站子路径） | http://106.52.14.198/giantizer/ | 腾讯云轻量（广州）主站「棋孜小窝」的 `/giantizer/` 子路径；整份 `web/dist` 部署到 `/var/www/site/giantizer/`；与 GitHub Pages 同一份构建产物 |
| 主站 | http://106.52.14.198/ | 主站「棋孜小窝」部署在 `/var/www/site`，首页作品卡「巨大化方块解析器」按钮指向 `./giantizer/#/tools/giantizer` |
| 备案后域名 | https://qizilab.cn/giantizer/ （计划） | `qizilab.cn` 已购，ICP 备案已于 2026-12-27 提交；**截至 2027-01-02 域名尚未解析，HTTPS 尚未启用**，当前继续用 IP 访问 |

云服务器部署要点（与 README 部署章节一致）：

- Nginx `/giantizer/` 使用独立 CSP：允许 `script-src`/`style-src` 的 `'unsafe-inline'`（构建产物 `index.html` 有内联主题/语言初始化脚本）、`worker-src 'self' blob:`、`img-src data: blob:`；
- `location ^~ /giantizer/save-template/` 绕过全局 `.log` 拒绝规则（LevelDB 模板 `db/000005.log` 必须可取，否则 `.mcworld` 失败）；
- `gzip_types` 包含 `application/octet-stream`（`block-models.bin` 4.9MB → 约 1.1MB 传输）；`/giantizer/assets/` 30 天缓存，页面/数据协商缓存；
- 站点属主 `webuser`，与同机 QQ 机器人服务隔离；后续工具更新需同时推 GitHub（Pages 自动）与同步云服务器；
- 备案通过后：添加 `@` / `www` A 记录指向服务器 → 修改 `server_name` → certbot 申请 Let's Encrypt 证书并 80→443、HSTS → 页脚挂 ICP 备案号 → 30 日内公安联网备案。

---

## 7. 已知限制与未完成事项

### 功能 / 数据限制

- IR 不含方块实体 NBT：**旗帜**仅还原底色、**陶罐**仅默认侧面、**玩家头颅**固定 Steve、**水**不透明（不使用方块实体/动态贴图）。
- 普通方块旋转状态：Web 与 Python 的体素化可能相差一层（Python 用未旋转元素盒判内侧；Web 按 GBM1 内法线）。
- 硬编码方块通过专门的模型烘焙与状态规范实现（88 方块 / 861 状态），不是通用 NBT 方块实体模拟；不支持的方块走均匀填充回退并提示。
- 源结构预览中，5 个隐形方块隐藏；未知/无几何方块回退成立方体。
- 大结构受浏览器内存与体积上限约束（12M 巨型格 / 20k 源格）；完整贴图预览上限 2M 方块，匹配视图默认抽样 100k。

### 站点 / 交互

- 设置（语言、主题、禁用方块）只存本机浏览器 `localStorage`，不跨设备同步。
- 无 URL 状态恢复/分享链接、无最近记录；移动端只有基础手势（单指旋转、双指缩放），无右键平移/双击复位等触控增强。
- 首页规划中的新工具（结构格式互转、方块模型查看器、存档检查器）未实现，仅保留注释。
- 英文模式极少数未配规则的底层核心报错可能保留中文原文。
- 切换语言会重建当前页面（工具页会清空当前结果并重新跑默认输入）。

### 验证待办

- **Java 26.3 客户端 GUI** 进存档人工验证尚未做。
- 更大结构的 Worker 分片/存档流式处理尚未实现。
- 备案/域名/HTTPS：等待备案通过并完成上线切换。

---

## 8. 后续路线图

1. URL 状态恢复与分享、最近记录。
2. 移动端触控与性能/布局增强。
3. 更大结构 Worker/分片与更高效的预览/导出。
4. 新工具页：结构格式互转、方块模型查看器、存档检查器。
5. Java → 基岩带状态反向映射；Java 26.3 客户端 GUI 验证。
6. 域名 `qizilab.cn` 备案通过后的 HTTPS 切换、页脚备案号与公安备案。

---

## 9. 快速上手与文档导航

- 项目介绍/安装/快速开始/部署/许可：英文 [`../README.md`](../README.md) · 中文 [`../README.zh-CN.md`](../README.zh-CN.md)
- 给 AI 助手/接手人的上下文与规则：[`../AGENTS.md`](../AGENTS.md)
- 模块架构、三条流水线与格式细节：[`ARCHITECTURE.md`](ARCHITECTURE.md)
- 统一 IR 规范与 Java/基岩适配：[`IR_SPEC.md`](IR_SPEC.md)
- 完成度、已知限制、历史里程碑：[`STATUS.md`](STATUS.md)
- 测试与实机验证流程：[`TESTING.md`](TESTING.md)
- Web 开发说明：[`../web/README.md`](../web/README.md)

常用命令（PowerShell，详见 README）：

```powershell
$env:PYTHONIOENCODING='utf-8'
$py = 'D:/Program/python/3.13.2/python'
& $py -m unittest tests.test_ir tests.test_mcstructure_parser tests.test_leveldb_mcpe tests.test_hardcoded_models
& $py main.py mcstructure fish1 --save
cd web; npm test; npm run build
```

---

## 10. 许可与声明

- **代码 MIT**：`giant_block/`、`main.py`、`tools/*.py`、`tests/`、`web/src/` 下 TS/HTML、`web/index.html`、`web/tests/`、`.github/`、`docs/`、脚本等；全文见 [`../LICENSE`](../LICENSE)。
- **Minecraft 素材不在 MIT 内**：`web/public/data/block-atlas.png`、`block-models.bin`、`web/src/data/*.json`、`web/public/examples/*.nbt`、`web/public/save-template/**`、`tools/data/hardcoded_models.json`、`data/voxels/*.json`、`dev/test_textures/*` 等版权归 Mojang Studios / Microsoft，仅用于本地预览与格式转换、随仓库分发仅为运行本站所必需；详见 [`../NOTICE`](../NOTICE)，收到权利人通知即移除。
- **第三方依赖**：`three`、`fflate`、`Vite`、`Vitest`（MIT）、`TypeScript`（Apache-2.0）等。
- **声明**：独立实现，非官方 Minecraft 产品，与 Mojang Studios / Microsoft / 网易无关，仅用于学习与非商业用途。
