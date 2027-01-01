# 巨大化方块解析器（Giant Block Parser）

[English](README.md) | **简体中文**

把 Minecraft **Java 版 26.2** 的方块模型 / blockstate 体素化为 16×16×16 的 RGB 体素，
再把体素颜色匹配为完整方块（“体素化转方块”），或把结构方块内的每个方块替换为对应的
16³ 巨型方块并直接生成 **基岩版（BE 1.21.130 常量语义）** 可打开的 LevelDB 存档。

当前形态：**Web 版（`web/`，TypeScript + Vite + Three.js，纯静态）** + **Python 参考实现（本目录 CLI 与数据生成）**。
统一 IR 以 Java 版命名为主，输入/输出均支持 Java 版与基岩版（结构文件、基岩 `.mcworld` 与 Java 26.3 世界存档）。

**在线站点（GitHub Pages）**：https://qiq2i.github.io/qizi-block-lab/ —— 站点品牌「棋孜方块工坊 Qizi Block Lab」，
全部在浏览器本地运行、不上传文件；推送到 `main` 后由 `.github/workflows/deploy-pages.yml` 自动构建 `web/dist` 并发布。
**云服务器站点**：主站「棋孜小窝」`http://106.52.14.198/` 下的 `/giantizer/` 子路径（`http://106.52.14.198/giantizer/`；备案完成后启用 `https://qizilab.cn/giantizer/`）。同一份 `web/dist` 同时发布到云服务器与 GitHub Pages，后续更新两边同步。

## 环境与依赖

| 项 | 说明 |
|---|---|
| 工作目录 | `d:/Game/Minecraft/工具/JAVA版jar/巨大化方块解析器` |
| Python | `D:/Program/python/3.13.2/python`（依赖：`numpy`、`Pillow`、`nbtlib 2.0.4`） |
| Shell | Windows PowerShell；输出中文前设 `$env:PYTHONIOENCODING='utf-8'` |
| Java 资源包 | `../26.2`（解压后的 Java 26.2 资源包；`version.json` 的 `world_version = 4903`）；可用环境变量 `GIANT_JAVA_PACK` 覆盖 |
| 其他外部资源 | `../ban_blocks.json`、`../参考信息/`（结构样本、空存档模板、工坊参考源码）、`../docs/`（含 `CODING_STYLE.md`） |

路径常量全部集中在 `giant_block/paths.py`，不要在业务代码里写死相对路径。

## 快速开始

```powershell
$env:PYTHONIOENCODING='utf-8'
$py = 'D:/Program/python/3.13.2/python'

# 1) 解析结构并报告（打印统一 IR 规范文本）
& $py main.py mcstructure jxfk_ck1

# 2) 结构巨型化 → 基岩存档（同时支持 .mcstructure 与 Java .nbt）
& $py main.py mcstructure fish1 --save           # → output/saves/fish1/
& $py main.py mcstructure path/to/model.nbt --save

# 3) 单个方块体素化 / 结构方块输出
& $py main.py blockstate acacia_button --json --structure          # 基岩 .mcstructure
& $py main.py blockstate acacia_button --json --structure-java     # Java .nbt
& $py main.py blockstate brick_block --bedrock --json              # 基岩/网易 id 输入
& $py main.py blockstate acacia_button --html                      # 3D 预览 HTML（调试）

# 4) 批量（全部 Java blockstates）
& $py main.py batch --json            # 全部体素 JSON → data/voxels/<id>/
& $py main.py batch --structure       # 已有 JSON → 基岩结构方块 → output/structures/
& $py main.py batch --structure-java  # 已有 JSON → Java 结构方块 → output/structures/
& $py main.py batch --all             # JSON + HTML + 基岩结构

# 5) 数据集索引
& $py main.py colors [--tint]         # data/voxels/block_colors.json
& $py main.py full_blocks             # data/voxels/full_blocks.json
& $py main.py all_blocks              # data/voxels/all.json

# 6) 测试与校验
& $py -m unittest tests.test_ir tests.test_mcstructure_parser tests.test_leveldb_mcpe
& $py tools/verify_save.py            # 校验 output/saves/fish1
```

`main.py` 的参数说明也在文件顶部 docstring（`& $py main.py --help`）。

## 部署（GitHub Pages 与云服务器）

- **GitHub Pages**：仓库 https://github.com/qiq2i/qizi-block-lab （公开）；`web/dist` 不提交（见 `.gitignore`），由 GitHub Actions 现场 `npm ci && npm run build` 生成；工作流 `.github/workflows/deploy-pages.yml`（push `main` 且改动 `web/**` 或工作流本身、或手动 `workflow_dispatch` → 构建 → `actions/upload-pages-artifact` → `actions/deploy-pages`）；站点地址 https://qiq2i.github.io/qizi-block-lab/ （`vite` 的 `base: './'` + Hash 路由，天然适配 `/仓库名/` 子路径，无需 404 兜底）。
- **云服务器（腾讯云轻量 · 广州）**：主站「棋孜小窝」的独立项目部署在 `/var/www/site`（属主 `webuser`），本工具整份 `web/dist` 部署到 `/var/www/site/giantizer/`，主站卡片“打开工具”指向 `./giantizer/#/tools/giantizer`；备案完成后使用 `https://qizilab.cn/giantizer/`。Nginx 要点：
  - `/giantizer/` 单独设置 CSP：构建产物 `index.html` 含主题/语言内联初始化脚本，需允许内联 `script-src 'self' 'unsafe-inline'`、`style-src 'self' 'unsafe-inline'`，并允许 `worker-src 'self' blob:`、`img-src` 的 `data: blob:`；
  - `location ^~ /giantizer/save-template/` 必须绕过全局 `.log` 拒绝规则（基岩/Java 存档模板含 LevelDB WAL `db/000005.log`，被拒会无法生成存档）；
  - `gzip_types` 加入 `application/octet-stream`，使 `data/block-models.bin`（4.9MB）压缩传输（约 1.1MB）；`/giantizer/assets/` 带哈希长缓存（30 天），页面与数据 `no-cache` 走协商缓存；
  - 本机一键同步脚本 `../../../云服务器/deploy_sites.sh`（`--nginx` 同时下发并 reload 配置，备份旧配置）；本机配置副本 `../../../云服务器/qizixiaowo.nginx.conf`。主站与工具两个项目分开维护，部署时不要相互覆盖。
- **本地复现**：`cd web && npm ci && npm run build`。CI 只构建（`tsc --noEmit && vite build`）不跑 `npm test`：单测依赖本机 Python、`../26.2` 资源包与按需生成的测试体素缓存；
- **不进仓库的内容**：`output/`（约 1.1GB 生成产物，含 691MB 日志）、`web/node_modules`、`web/dist`、`web/.cache`、`.workbuddy/`、`.codebuddy/`、Python 缓存。

## 目录结构

```
巨大化方块解析器/
├── main.py                  # CLI 入口（model/blockstate/batch/colors/full_blocks/all_blocks/mcstructure）
├── giant_block/             # 核心包（按流水线分层）
│   ├── paths.py             # 全部路径常量（项目/工作区/资源包/数据/输出）
│   ├── ir.py                # 统一 IR：CanonicalBlock（Java id+states）、StructureGrid、命名规范
│   ├── adapters.py          # Java/基岩 ↔ IR 适配（方块 id、结构文件读写、edition 分派）
│   ├── java/                # Java 26.2 资源读取 + 方块模型体素化
│   │   ├── voxelizer.py     #   模型/blockstate → 16³ 体素（原 main.py 逻辑）
│   │   ├── blockstate_loader.py / model_loader.py / texture_manager.py
│   │   ├── geometry.py / rasterizer.py / sampler.py / voxel_buffer.py / model_renderer.py
│   ├── structure/           # 结构文件与体素→方块
│   │   ├── mcstructure.py   #   基岩 .mcstructure 解析/写出（SourceBlock/SourceStructure）
│   │   ├── java_structure.py#   Java .nbt 结构读写 + 16³ RGB→Java 结构
│   │   └── structure_builder.py  # 16³ RGB → 最近色方块 → 基岩 .mcstructure
│   └── bedrock/             # 基岩版映射与存档
│       ├── block_mapper.py  #   源方块/IR → 体素 JSON → 颜色匹配 → 基岩名（含连接/箱子/床/火把/门）
│       ├── nbt.py           #   小端 NBT 序列化（规避 nbtlib 2.0.4 写字节序 bug）
│       ├── leveldb.py       #   LevelDB WAL 读写（CRC32C 组合加速、流式写入）
│       └── save_builder.py  #   模板存档 → 子区块 → level.dat/levelname.txt
├── tests/                   # 单测：test_ir.py / test_mcstructure_parser.py / test_leveldb_mcpe.py
├── tools/verify_save.py     # fish1 存档逐项校验
├── dev/                     # 调试/历史脚本 + Windows 桌面辅助 dev/win_ui.ps1
├── data/voxels/             # 仅保留 all/block_colors/full_blocks 索引；全量变体已不保留，按需生成到 web/.cache/voxels 或 main.py batch 重建
└── output/
    ├── structures/          # 单方块体素化转方块产物（.mcstructure 10k+，.nbt 少量）
    └── saves/               # 巨型化基岩存档（fish1 / jxfk_ck1 / jvfk_ys）
```

## 文档索引

- **`docs/PROJECT_SUMMARY.md`** —— 项目整体总结：定位、功能全景、架构、部署、验证现状、已知限制与路线图（想快速了解全貌先读这个）。
- **`AGENTS.md`** —— 给接手本项目的 AI 助手（WorkBuddy 等）的上下文、规则、已验证事实与待办（**先读这个**，中文）。
- `docs/ARCHITECTURE.md` —— 模块职责、三条业务流水线、文件格式与踩过的坑。
- `docs/IR_SPEC.md` —— 统一 IR 命名规范与 Java/基岩适配规则（以 Java 版为主）。
- `docs/STATUS.md` —— 当前完成度、已知限制、Web 版路线图。
- `docs/TESTING.md` —— 单测/校验命令与 Windows 基岩版实机测试流程与现状。

## 许可协议

- **代码（MIT）**：`giant_block/`、`main.py`、`tools/*.py`、`tests/`、`web/src/` 下的 TS/HTML、`web/index.html`、`web/tests/`、`.github/`、`docs/`、脚本等自写内容采用 **MIT License**，全文见 [`LICENSE`](LICENSE)。
- **Minecraft 素材（不在 MIT 范围内）**：`web/public/data/block-atlas.png`、`web/public/data/block-models.bin`、`web/src/data/*.json`（颜色/变体/模型/贴图映射等派生数据）、`web/public/examples/*.nbt`、`web/public/save-template/**`、`tools/data/hardcoded_models.json`、`data/voxels/*.json`、`dev/test_textures/*` 等版权归 Mojang Studios / Microsoft，仅用于本地预览与格式转换、随仓库分发仅为运行本站所必需；详见 [`NOTICE`](NOTICE)，收到权利人通知即移除。
- **第三方依赖**：`three`、`fflate`、`Vite`、`Vitest`（MIT），`TypeScript`（Apache-2.0）等，见 `web/package.json` 与各自许可证。
- **声明**：本项目为独立实现，非官方 Minecraft 产品，与 Mojang Studios / Microsoft / 网易无关，仅用于学习与非商业用途。
