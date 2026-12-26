# 测试与实机验证

## 1. 自动化测试（必须通过）

```powershell
$env:PYTHONIOENCODING='utf-8'
D:/Program/python/3.13.2/python -m unittest tests.test_ir tests.test_mcstructure_parser tests.test_leveldb_mcpe
# Ran 24 tests ... OK
```

覆盖：
- `tests/test_ir.py`（16）：规范文本解析/格式化、Java/基岩方块 id 解析、基岩→IR（火把取反/床配色/门上半/栅栏连接）、
  fish1 → IR、Java `.nbt` 往返、`.mcstructure` 往返、RGB→Java 结构。
- `tests/test_mcstructure_parser.py`：基岩 `.mcstructure` 解析（尺寸/索引顺序/palette/aux）。
- `tests/test_leveldb_mcpe.py`：CRC32C 组合 200 组随机验证 + `append_record_parts` 与 `append_batches` 字节级等价。

## 2. 小型回归（改代码后建议跑）

```powershell
$env:PYTHONIOENCODING='utf-8'
py main.py mcstructure fish1 --save       # ~1.7s → output/saves/fish1
py tools/verify_save.py                    # 期望末行 "校验通过"
py main.py mcstructure jxfk_ck1            # 仅解析报告；期望 144 个 (方块,states) 组合，仅铜傀儡雕像 3 个回退
py main.py blockstate acacia_button --json --structure-java   # 检查体素+Java 结构输出
dev\test_phase1_geometry.py / dev\test_voxelizer.py            # 可选（需要先 cd 项目根）
```

历史基准：`jvfk_ys`（100×24×100）约 18–35s、WAL ~636MB；生成后不要频繁重跑。

## 3. Windows 基岩版实机测试（当前状态）

### 3.1 环境现状（2026-12-16）
- 游戏：`Microsoft.MinecraftUWP` **1.26.71.1**（2026-12-16 通过 Microsoft Store 更新并启动；
  此前旧版 1.26.7003.0 启动会提示需要更新且下载卡 0.0B）。
- 启动方式：官方启动器，或 `explorer.exe shell:AppsFolder\Microsoft.MinecraftUWP_8wekyb3d8bbwe!Game`。
- 窗口进程：`Minecraft.Windows`，主窗口标题 `Minecraft`；主菜单显示 游戏 / 设置 / Realms / 市场。
- 显示器：物理 2560×1600 @125% 缩放 → PowerShell（未声明 DPI 感知）看到逻辑屏幕 2048×1280；
  游戏窗口 DPI=120（125%）。截屏（`CopyFromScreen`，1024×640 缩放）能正常保存并通过图片查看工具读取。

### 3.2 世界存档目录（新版路径已变化）
- **新版（官方启动器 1.26.71.1）**：
  `%APPDATA%\Minecraft Bedrock\Users\8531180234665571629\games\com.mojang\minecraftWorlds\`
  （已有两个世界 `+wJ-ry5t2rw=`、`lOepZbGbpRA=`；世界目录同级有 `db/` `level.dat` `level.dat_old` `levelname.txt` 等）
  注意：`%APPDATA%\Minecraft Bedrock\games\com.mojang` 与 `Users\Shared\...` 下也可能有空目录。
- **旧 UWP 路径**（`%LOCALAPPDATA%\Packages\Microsoft.MinecraftUWP_8wekyb3d8bbwe\LocalState\games\com.mojang\minecraftWorlds`）
  在本次启动器版本下**不存在**（属于已迁移数据），不要把世界放到那里。
- 游戏当前 `minecraftpe\options.txt` 等配置在 `Users\<xuid>\games\com.mojang\minecraftpe\`。

### 3.3 如何把生成存档放进游戏
1. 生成：`py main.py mcstructure fish1 --save`（或 `jxfk_ck1`/`jvfk_ys`）
2. 复制到世界目录下的一个**新文件夹名**（例如 `GiantFish1`）：
   ```python
   import shutil, os, pathlib
   src = pathlib.Path(r'd:/Game/Minecraft/工具/JAVA版jar/巨大化方块解析器/output/saves/fish1')
   worlds = pathlib.Path(os.path.expandvars(r'%APPDATA%\Minecraft Bedrock\Users\8531180234665571629\games\com.mojang\minecraftWorlds'))
   dst = worlds / 'GiantFish1'
   shutil.rmtree(dst, ignore_errors=True)
   shutil.copytree(src, dst)
   ```
3. 重启/刷新游戏后，"游戏"→世界列表应出现 LevelName=`巨大化fish1` 的世界；
   出生点 (8, 98, 8)（fish1 10×10×7 → y=-64+7*16+2=98），模型铺在 x=0..159,z=0..111,y=-64 起。
4. 当前已复制：`worlds\GiantFish1`（fish1 存档），**尚未在游戏内实际进入**（原因见 3.4）。

### 3.4 桌面自动化现状
- `dev/win_ui.ps1`（Windows PowerShell + .NET）提供：
  `-Action focus|shot|click|key|hold|move`（截图缩放到 1024 宽保存 PNG；点击/按键用 `SetCursorPos` + `mouse_event` / `keybd_event`）。
  用法：
  ```powershell
  powershell -NoProfile -ExecutionPolicy Bypass -File "d:/Game/Minecraft/工具/JAVA版jar/巨大化方块解析器/dev/win_ui.ps1" -Action shot -Out "C:/Users/qiq2i/AppData/Local/Temp/shot.png"
  ```
- **截图/图片查看已验证可用**（能看清游戏主菜单/CodeBuddy IDE 窗口）。
- **键鼠注入在 Minecraft 窗口上未生效**（已尝试：`SetForegroundWindow`/`WScript.AppActivate` 前置窗口成功、
  `SetCursorPos` 可移动光标、`mouse_event`、`SendInput` 绝对坐标+点击、`PostMessage(WM_MOUSEMOVE/LBUTTONDOWN/UP)`、
  `keybd_event` TAB——主菜单界面均无反应；坐标按 2048×1280 逻辑坐标和 ×1.25 物理坐标都试过）。
  原因未确认（可能涉及 UWP/GDK 输入或焦点机制，或注入被游戏忽略）。
  ⇒ 目前**进入世界这一步需要人工在游戏里点一下**；进入后可用 `win_ui.ps1 -Action shot` 或手动 F12 截图，我看图确认。
- `ComputerUse`（CodeBuddy CLI 的桌面操控工具）官方仅 macOS 可用；Windows 上即使设置了
  `CODEBUDDY_COMPUTER_USE_ENABLED=1`（已设置用户级），ToolSearch 也搜不到相关工具。
- 测试过程遗留：为验证输入曾启动过记事本窗口（可能仍开着，请手动关闭）；`%TEMP%` 下有若干临时脚本
  `mc_*.ps1` 和截图 `mc_*.png`、`cb_screen_test.png`，可忽略/清理。

### 3.5 人工实测步骤（建议）
1. 把要测的存档复制到 `worlds\<新文件夹>`（不要覆盖已有世界）。
2. 打开游戏（若已开着先回主菜单/重启），进入 游戏 → 世界列表 → 选择 `巨大化<名称>` → 游玩。
3. 检查：出生点地面与模型位置、颜色还原、特殊方块（火把方向、门、栅栏/玻璃板/墙连接、床颜色、箱子、告示牌等）。
4. 可用 F2/F12 或脚本截图留存；发现异常对照 `docs/ARCHITECTURE.md` 4.1 与 `docs/STATUS.md` 已知限制。

### 3.6 兼容性风险提示（未实机确认项）
- 模板空存档为 BE 1.21.130 语义，游戏现为 1.26.71.1；已有世界的 `db/` 为
  `000005.ldb / 000007.log / CURRENT / MANIFEST-000006`，我们存档是 `000005.log`（含追加记录），
  `level.dat` 键集与现有世界基本一致但多出 `neteaseEncryptFlag`/`neteaseStrongholdSelectedChunks` 及
  `netease_world_*.json` 文件（网易模板残留）。
- 如果游戏里看不到 `GiantFish1` 或打不开，排查方向：
  1) 文件夹必须在 `%APPDATA%\Minecraft Bedrock\Users\<xuid>\games\com.mojang\minecraftWorlds\` 下且包含 `level.dat` + `db/`；
  2) 重启游戏让世界列表刷新；
  3) 用游戏新建一个世界对比 `level.dat` 字段/`db` 结构（尤其是 `StorageVersion`/`MinimumCompatibleClientVersion`/`lastOpenedWithVersion`）；
  4) 必要时用游戏内自建存档做模板（旧模板可能因版本升级行为差异需要调整）。

## 4. 其他校验工具
- `tests/test_hardcoded_models.py`（8 项）：硬编码 88 方块/861 状态与烘焙元数据一致；`state_<n>` 往返；基岩状态恢复；
  UV 裁片整数像素（铜傀儡 4×4 面不被裁成 5×5）；861 个硬编码状态几何与体素均非空且朝向/姿态/颜色/液面变化确实改变体素；
  1189 个可见方块全部变体几何非空（仅 `pitcher_crop` upper age 0..2 原生空）；薄片方块体素化非空回归。
- `tools/verify_save.py`：硬编码校验 fish1 存档（键类型 43/44/54/63/112/113 齐全、子区块数 700、y 索引 -4..5、
  调色板/NBT 无剩余字节、全部子区块非空气方块数 = 生成端重算、level.dat 出生点 (8,98,8)）。
- `dev/check.py`：统计当前目录树下 `.mcstructure` 数量。
- `dev/debug_uv_mapping.py`、`dev/test_voxelizer.py`、`dev/test_phase1_geometry.py`、`dev/test_tex_orientation.py`：体素化历史调试脚本。

## 5. Web 版测试（2026-12-16）

```powershell
cd web
npm test                 # Vitest 117 项（core 26 + giantize 15 + banList 11 + blockTextures 3 + blockModels 28 + hardcodedVoxels 8 + voxelize 8 + examples 11 + i18n 7；首次运行按需生成测试体素变体约 4s）
npm run build            # tsc --noEmit + vite build
npm run preview          # http://localhost:4173（纯静态预览；工具与 Worker 按路由懒加载，无 /api 接口）
npx vite preview --port 4190  # 或直接 python -m http.server --directory dist 验证纯静态部署
```

- `tests/core.test.ts`（26 项）：M1 回归（IR/适配/状态规则/fish1、jxfk_ck1 全网格 IR 指纹/结构互转/bricks 体素产物与 Python 逐字节一致）；
  **Java 26.3 结构格式**：解析 `参考信息/JAVA版26.3结构方块/26.3.nbt`（`id/properties`、忽略 `nbt`，4×4×4/22 方块/17 种）、
  写出 `DataVersion=5023` 与 `palette.id/properties` 校验、旧版 `Name/Properties` 夹具仍可读。
- `tests/giantize.test.ts`（15 项）：完整管线（fish1 与 jxfk_ck1 巨型化统计、巨型结构指纹/可解析性、存档 WAL 与 level.dat 对齐
  当前 Python 参考实现（含末尾删除 `~local_player`）、jxfk 回退/箱子贴图特例、匹配方块贴图实例数据（默认抽样/完整模式）、
  源结构贴图数据、体积上限保护、禁用方块影响匹配、结构限制警告、**Java 26.3 世界存档**（DataVersion 5023 / Version 26.3 /
  `block_states.palette` 为 `id`，fish1 70 区块、jxfk 224 区块，布局/字段/位打包/高度图/方块总数）、
  **Java 26.3 结构输入（26.3.nbt）统一转化**（64³ / 13,279 方块 / 51 种、无回退；Java `.nbt` 5023、基岩 `.mcstructure`、
  Java 世界 16 区块、基岩存档四种输出与回环）。
  测试通过 `tests/helpers/voxelCache.ts` 调用 `tools/gen_web_voxels.py` 按需生成体素变体到 `web/.cache/voxels`
  （不再依赖已删除的 1.2GB `data/voxels` 变体数据；需项目 Python 与 `../26.2` 资源包）。
- `tests/banList.test.ts`（11 项）：禁用方块设置（ID 归一化与基岩旧名反查、文本/JSON 多种格式与错误提示、默认列表增删/
  恢复/清空/持久化、候选集变化：额外禁用与解除默认禁用）。
- `tests/blockTextures.test.ts`（3 项）：全部方块默认贴图有效、原木 `axis=x/y/z` 状态贴图差异、未知状态回退与其他有状态方块（楼梯/墙/树叶/铜格栅）贴图有效。
- `tests/hardcodedVoxels.test.ts`（8 项）：`hardcodedState` 88 方块状态下标/安全名/大小写；基岩 hardcoded 状态恢复
  （箱子/铜傀儡 `cardinal_direction`、旧 aux 回退、`undyed_shulker_box`、水 `liquid_depth`、旗帜 `ground_sign_direction`）；
  6 个硬编码内置示例 `.nbt` 完整管线无回退且占用体素数为 18,544 / 16,224 / 6,688 / 5,516 / 6,807 / 7,584，全部 `state_<n>`。
- `tests/examples.test.ts`（11 项）：选择输入卡内两个示例折叠（`hero-card` 内、aria 属性、14 个按钮与文件）；`all_visible_blocks`（1189 种、平放 XZ 平面 40×1×30、
  全部有合法体素任务无未知、完整管线 1,011,684 体素/640×16×480 且通过 Java 存档尺寸检查）；7 组状态变体示例 TS 完整管线无回退（16,256 / 29,632 / 52,992 /
  12,620 / 16,224 / 23,872 / 24,986）；楼梯 40 状态/24 份几何差异、红石线 8 形状。
- `tests/voxelize.test.ts`（8 项）：PNG 解码（512×2048 RGBA）与 GBM1 头部；**34+ 硬编码状态与 Python 缓存逐字节一致**；
  861 硬编码状态几何/体素非空；普通方块实心 1352 外壳、台阶 872、栅栏柱 200、薄片/幼苗回退采样；1189 可见方块默认模型非空；
  `resolveVoxelJob` 对硬编码 `state_<n>` 与普通变体 safe 名的 listId 解析。
- `tests/blockModels.test.ts`（28 项）：GBM1 模型几何库（96,104 四边形全量位置/tile/明暗校验）；dead_bush/cobweb/short_grass
  交叉平面；门（4 朝向、开/关、上/下半、铰链左右、双格组合）；活板门（bottom/top、开/关、4 朝向）；台阶/楼梯/栅栏/墙/
  栅栏门开合/玻璃板/铁栏杆/锁链/灯笼/告示牌/铁砧/床/中继器/铁轨/梯子/小麦/火把；箱子族硬编码模型（单箱 18 面、四朝向锁扣位置、
  双箱 left/right 各 15 面且拼接 30/16 宽、11 个箱子变体贴图分组与打蜡复用、末影箱无 type 仍取单箱）；潜影盒（12 面满格、
  6 朝向、17 种贴图）；旗帜（站立 46 面 rotation 几何、墙旗 32 面四朝向、16 色染色）；头颅（6/12/42/36 面与包围盒、
  地面 16 向旋转、墙头四侧、14 方块）；铜傀儡雕像（4 姿态面数/包围盒、朝向、4 种氧化贴图与打蜡复用、8 方块）；
  装饰陶罐（20 面）/潮涌核心（6 面居中）/末地传送门（y 0.375..0.75 薄层）/末地折跃门（整格）星空调（1536 面、256 tile、满亮）；
  水/岩浆高度 (8-level)/9、水染色、level 8..15 复用满高；未知方块回退立方体与 barrier 隐藏。
- 内置示例（`web/public/examples/*.nbt`，14 个，由 `build_web_data.py:build_examples()` 生成）：选择输入卡内两个折叠（原版硬编码方块示例 / 更多示例：全部方块与状态变体）；无头 Chrome 逐个点击，
  自动切到源结构模型视图——chests 16 方块/282 面、shulker 12/144、banners 16/624、heads 14/240、golems 8/444、misc 8/3,122 面，控制台零错误；
  离线光栅化核对各家族朝向/姿态/染色/包围盒（`tools/data/hardcoded_models.json` 为原版模型层反射烘焙数据）。
- 浏览器无头 Chrome 手工冒烟（Playwright 临装 `--no-save`，不入依赖）：验证方块 ID（oak_stairs/crafting_table/chest）、
  `参考信息/结构方块参考/fish1.mcstructure`、`jxfk_ck1.mcstructure`、`jvfk_ys.mcstructure`（提前拒绝提示）全流程、
  三种 3D 视图与三种输出下载，并经 Python 校验下载产物（结构指纹/计数/WAL 与 level.dat 字节一致），控制台零错误。
- 匹配方块贴图预览：验证工作台/楼梯/fish1(186,576)/jxfk_ck1(629,082) 按 Minecraft 贴图实例化渲染，位置与体素 RGB 对应；
  默认抽样 100k（fish1 93,288/186,576，jxfk 89,869/629,082），「完整展示」按钮切换完整渲染与恢复抽样（fish1 完整约 1.3s）。
- 源结构真实模型预览：合成 16×6×12 Java 26.3 结构（273 方块、1,791 面、1 个回退立方体）含 dead_bush、cobweb、short_grass、
  fern、花、树苗、小麦、torch、redstone_torch、ladder、rail、redstone_wire、lever、button、4 扇关闭门 + 4 扇打开门 + 铰链/上下半、
  活板门 bottom/top×开关×4 朝向、楼梯、台阶、栅栏、栅栏门开关、墙、玻璃板、铁栏杆、铁链、灯笼、告示牌、压力板、铁砧、床、
  工作台、附魔台、原木、树叶、TNT、书架、熔炉、红石灯等；逐方块特写（门 5 面/活板门 6 面/楼梯 11 面/床 15 面/栅栏门 40 面/
  铁砧 21 面/灯笼 15 面/告示牌 11 面/中继器 16 面/铁链 4 面/小麦 8 面/梯子 2 面等）核对；fish1（138/828 面）、jxfk_ck1
  （530/4,412 面/8 回退）、26.3 样例（22/102 面）源结构视图正常。
- 输出警告与 Java 存档：fish1/jxfk 基岩/Java 结构卡片橙色警告 + 输出区警告条；Java 版存档下载 `.zip`（jxfk 约 966KB / 224 区块）
  经 Python 解压解析校验通过；26.3.nbt 输入：4×4×4 / 22 方块 → 64³ / 13,279 方块 / 51 种，Java 结构卡片警告（64 > 48）、
  基岩结构无警告（64×384×64 内），四输出下载正常。
- **Java 26.3 真实服务端验证（2026-12-21）**：使用本机 `.minecraft/versions/26.3` + Java 25 运行时 + 26.3 `server.jar`：
  1. 把浏览器导出的世界 zip 解压为服务端 `world/`，`java -jar server.jar nogui` 启动 → `Done (0.48~0.75s)`、无异常；
     `forceload` 后 `execute if block <x> <y> <z> <block> run say FOUND` 核对 26.3/fish1/jxfk 的已知方块全部命中。
  2. 将导出的 `.nbt` 放入 `world/datapacks/<ns>/data/<ns>/structure/*.nbt`，`pack.mcmeta` 使用
     `{"pack":{"pack_format":121,"min_format":[121,0],"max_format":[121,0],...}}`，游戏自动启用数据包；
     `place template <ns>:<name> 0 100 0` 返回 `Loaded template ...`，`execute if block` 核对坐标方块命中。
- **基岩 mcdk 实机验证（2026-12-21）**：`mcdk.exe` v1.6.5（`D:/Game/Minecraft/wy/mcdk165`）以
  `run --session <S> --detach --reuse --background --lane-root <dir>` 启动（`--detach` 不阻塞终端；脚本用
  `subprocess.run(timeout=...)` + 线程轮询 `ps` 等待 `game_ready`，`call execute_code --session` 查询/放置，避免被游戏进程阻塞）：
  1. `.mcworld` 解压目录作为 `world_source_path` → 进入世界后 `CreateBlockInfo(levelId).GetBlockNew(pos, 0)` 核对方块，
     `CreateGame(levelId).GetSpawnPosition()` 核对出生点（删除 `~local_player` 后玩家按 SpawnX/Z 出生）。
  2. `.mcstructure` 放入世界行为包 `structures/<ns>/<name>.mcstructure` 并注册
     `netease_world_behavior_packs.json`；`CreateGame(levelId).PlaceStructure(None, (0,10,0), '<ns>:<name>', 0)` 返回 True 后核对坐标方块。
- 禁用方块设置：验证展开面板 77 个默认标签、多 ID 输入（含旧名/重复）、JSON 上传（含未知 ID 告警）、移除/解除默认/恢复/清空/筛选、
  localStorage 刷新保留、变更后自动重匹配（匹配表与三维视图保持）及桌面/移动端无溢出，控制台零错误。
- 数据前置：`tools/build_web_data.py` 生成 `web/src/data/*`（贴图 2800 tile / 1194 方块 + 201 方块状态变体映射；模型几何 `block_models.json` + `public/data/block-models.bin` 1189 方块/96,104 四边形，含全部 88 个硬编码方块模型）、`public/data/block-atlas.png`、`public/examples/*.nbt`、
  `public/save-template/`；运行时体素化由浏览器 Worker 基于 GBM1 + 图集完成（纯静态）；`tools/gen_web_voxels.py` 仅供测试/参考缓存生成到 `web/.cache/voxels`（`data/voxels` 仅保留 3 个索引 JSON）。
- 纯静态部署冒烟（2026-12-25）：`python -m http.server 4190 --directory web/dist` + 无头 Chrome：
  首页不加载 giantizer/worker 分包；`#/` `#/tools/giantizer` `#/help` `#/no-such-page` 标题/导航/404 正确；主题切换持久化；
  默认 `oak_stairs` 1,308、`oak_planks` 1,352 体素无回退；6 个硬编码示例占用与 Python 一致（18,544/16,224/6,688/5,516/6,807/7,584）；
  路由往返 keepAlive 保留结果；取消按钮中止并可重跑；390px 移动端四页面无横向溢出；全程 0 个 `/api` 请求、0 控制台错误。
- 示例折叠/新增示例冒烟（2026-12-25 续）：两个折叠都在 `hero-card` 内、默认收起，展开后 6+8 个按钮；7 组状态示例无回退（占用 16,256 /
  29,632 / 52,992 / 12,620 / 16,224 / 23,872 / 24,986）；`all_visible_blocks` 1,189 方块/模型/唯一状态、15,970 面、1,011,684 体素、
  640×16×480（平放单层，高度 16 格）、约 5.2s、无回退；0 `/api` 请求、0 控制台错误。
- Python 端 `GiantBlockFactory` 缺变体时也会调用 `tools/gen_web_voxels.generate_requests` 生成到 `web/.cache/voxels`
  （`GIANT_VOXEL_CACHE` 可覆盖），因此 `main.py mcstructure fish1/jxfk_ck1 --save` 与 `tools/verify_save.py` 在无 data/voxels 变体时仍可用。
- 匹配方块构成面板图标（2026-12-26）：`#matched-body` 每行 Canvas 等距方块图标（原版贴图：非空 4,285 px / 315 色、40×46；移动端 34×39）
  + 匹配体素颜色圆点/HEX 徽章（`title` 含 rgb）；筛选后仍正常重绘；英文切换后表头/说明/徽章提示为英文；深色主题行分隔线/徽章背景适配；
  390px 移动端无横向溢出；`blockTextures.test.ts` 增加 301 个默认候选全部具备原版贴图 tile 的断言；无头 Chrome 9 项全过、0 控制台错误。
- Java 超平坦世界对齐（2026-12-26）：`giantize.test.ts` 断言 `world_gen_settings` 为 `minecraft:flat`（4 层/无特征无湖泊无结构、`generate_structures=0`）、
  每区块 24 个 section、`PostProcessing`/`structures`/ticks/四张 Heightmaps、字符串调色板、每区块 4×256 地面方块、spawn 改为 `y=-60+gy+2`；
  26.3 服务端实测 `flat_test`（4×4×4 样例）：地面 bedrock/dirt/dirt/grass、模型基座 (0,-60,0)、空源格 -60 空气、跨 section 各带（y=-44/-32/-28/-12/0）
  全部命中；外部区块（chunk 4,0）超平坦且 -60 空气；重载已保存世界后模型与地面保持（被模型覆盖的草方块按原版规则变为泥土）；0 错误。
- Java 存档 zip 根目录（2026-12-26）：`giantize.test.ts` 断言 `unzipSync(zipBytes)` 的条目与 `built.files` 完全一致（`level.dat`、`dimensions/...mca` 等直接位于 zip 根，无 `fish1/` 外层文件夹）；帮助/下载提示同步。
