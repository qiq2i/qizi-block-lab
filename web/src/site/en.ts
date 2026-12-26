/**
 * 英文文案词典（站点壳、路由、工具页动态提示、核心模块生成句的翻译规则）。
 *
 * - `EN`：中文原文 → 英文（用于 `t()`，静态单句与整句报错）；
 * - `EN_TPL`：模板句 → 英文模板，`{0}`、`{1}`… 对应插值顺序（用于 `tr` 标签模板）；
 * - `EN_PATTERNS`：核心模块拼出的动态提示（结构方块上限警告、Java 存档上限、JSON 解析错误等）的正则翻译。
 *
 * 新增中文提示时：在 `pages/giantizer/index.ts` 用 `t('…')` 或 ``tr`…${x}…` ``，
 * 并在此文件补齐对应英文；`tests/i18n.test.ts` 会检查工具页模板/动态文案的覆盖情况。
 */

export type EnPattern = readonly [RegExp, (...groups: string[]) => string];

export const EN: Record<string, string> = {
  // ---------- 站点壳 / 路由 / 主题 ----------
  '棋孜方块工坊': 'Qizi Block Lab',
  'Minecraft 结构与方块工具集': 'Minecraft Structure & Block Toolkit',
  '巨大化方块解析器': 'Giant Block Analyzer',
  '帮助与说明': 'Help & Guide',
  '页面不存在': 'Page Not Found',
  '正在加载页面…': 'Loading page…',
  '页面加载失败': 'Failed to load page',
  '重新加载': 'Reload',
  '回到首页': 'Back to Home',
  '切换浅色 / 深色主题': 'Toggle light / dark theme',
  '切换到浅色主题': 'Switch to light theme',
  '切换到深色主题': 'Switch to dark theme',

  // ---------- 工具页：动态提示（单句） ----------
  '体素化 RGB（16³ 原始体素）': 'Voxels RGB (raw 16³ voxels)',
  '匹配方块（Minecraft 贴图）': 'Matched blocks (Minecraft textures)',
  '匹配体素颜色': 'Matched voxel color',
  '源结构（Minecraft 模型）': 'Source structure (Minecraft models)',
  '输入方块 ID（Java 可带 [属性=值,...]）；体素化与匹配在浏览器 Worker 中完成。':
    'Enter a block ID (Java IDs may include [property=value,...]); voxelization and matching run in a browser Worker.',
  '选择结构文件后自动开始处理；体素化与匹配在浏览器 Worker 中完成。':
    'Processing starts automatically once a structure file is chosen; voxelization and matching run in a browser Worker.',
  'brick_block（基岩 / 网易旧名，不支持属性）': 'brick_block (Bedrock / NetEase legacy ID, no properties)',
  '正在解析输入…': 'Parsing input…',
  '请输入方块 ID（如 minecraft:oak_stairs[facing=east,half=bottom,shape=straight]）':
    'Enter a block ID (e.g. minecraft:oak_stairs[facing=east,half=bottom,shape=straight])',
  '空气方块（minecraft:air）没有可体素化的模型，请输入其他方块':
    'Air (minecraft:air) has no model to voxelize; enter another block',
  '请先点击上方区域选择结构文件（.mcstructure 或 .nbt）':
    'Pick a structure file (.mcstructure or .nbt) in the area above first',
  '无法根据扩展名判断结构格式，请在格式下拉框中手动选择':
    'Cannot detect the structure format from the file extension; choose it manually in the format dropdown',
  '正在解析结构文件并转换为统一 IR…': 'Parsing the structure file into the unified IR…',
  '统一 IR 完成，开始浏览器内体素化与最近色匹配（首次加载约 5 MB 模型数据）…':
    'Unified IR ready; starting in-browser voxelization and nearest-color matching (about 5 MB of model data on first load)…',
  '正在生成三维预览与输出选项…': 'Building the 3D preview and output options…',
  '基岩 .mcstructure': 'Bedrock .mcstructure',
  'Java .nbt': 'Java .nbt',
  '（完整）': ' (full)',
  '（准备抽样）': ' (sampling)',
  '当前输出类型不可用': 'This output type is not available',
  '完整展示（方块过多）': 'Show all (too many blocks)',
  '恢复抽样预览': 'Back to sampled preview',
  '恢复流畅抽样预览': 'Restore the fast sampled preview',
  '正在准备 Minecraft 贴图…': 'Preparing Minecraft textures…',
  '正在加载方块贴图图集…': 'Loading the block texture atlas…',
  '正在加载方块模型与贴图（门/活板门/植物/楼梯等真实几何）…':
    'Loading block models and textures (real geometry for doors, trapdoors, plants, stairs…)…',
  '收起设置 ▴': 'Collapse ▴',
  '展开设置 ▾': 'Settings ▾',
  '默认禁用（可点击 × 解除）': 'Banned by default (click × to unban)',
  '自定义禁用（可点击 × 解除）': 'Custom ban (click × to unban)',
  '没有匹配的已禁用方块': 'No banned blocks match the filter',
  '请输入要禁用的方块 ID（每行一个或逗号分隔）':
    'Enter block IDs to ban (one per line or comma-separated)',
  '当前已是默认禁用列表': 'Already using the default ban list',
  '已清空全部禁用方块，重新匹配中…': 'Cleared all banned blocks; re-matching…',
  '当前没有禁用方块': 'No blocks are banned',
  '当前生效的禁用方块数': 'Number of blocks currently banned',
  '正在生成…': 'Generating…',
  '生成并下载': 'Generate & download',
  '已取消本次处理。': 'Cancelled.',
  '输入': 'Input',

  // ---------- 工具页：核心模块拼出的整句错误 ----------
  'JSON 中未找到禁用方块列表（应为字符串数组，如 ["sand", "gravel"]，或 {"ban_blocks": [...]}）':
    'No banned-block list found in the JSON (expected an array of strings like ["sand", "gravel"], or {"ban_blocks": [...]})',
  '方块状态文本为空': 'Block state text is empty',
  '缺少 size 或 structure 键': 'Missing "size" or "structure" key',
};

/** 模板句（键即中文原文，插值写成 `{0}`、`{1}`…；与 ``tr`…` `` 的插值顺序一一对应）。 */
export const EN_TPL: Record<string, string> = {
  '缺少 DOM 元素 #{0}': 'Missing DOM element #{0}',
  '加载存档模板失败（HTTP {0}）：{1}': 'Failed to load the save template (HTTP {0}): {1}',
  '巨型结构体积 {0} 格超过浏览器内结构文件导出上限 {1} 格，请改用「游戏存档」输出':
    'Giant structure volume {0} cells exceeds the in-browser structure file limit of {1} cells; use the "World save" output instead',
  '源结构 {0}×{1}×{2}（{3} 源格）超过浏览器内存档生成上限 {4} 源格':
    'Source structure {0}×{1}×{2} ({3} source cells) exceeds the in-browser save limit of {4} source cells',
  '{0}×{1}×{2} · {3} 格 · 约 {4}': '{0}×{1}×{2} · {3} cells · about {4}',
  '{0}×{1}×{2} · 超出体积上限（{3} 格）': '{0}×{1}×{2} · exceeds the volume limit ({3} cells)',
  '{0}×{1}×{2} · {3} 方块 · gzip 压缩': '{0}×{1}×{2} · {3} block(s) · gzip compressed',
  '{0}×{1}×{2} 源格 · 预计 {3}': '{0}×{1}×{2} source cells · est. {3}',
  '{0}×{1}×{2} · {3} 源格超出上限（{4}）': '{0}×{1}×{2} · {3} source cells exceed the limit ({4})',
  '{0}×{1}×{2} · {3} 区块 · Java 26.3 Anvil': '{0}×{1}×{2} · {3} chunks · Java 26.3 Anvil',
  '{0}×{1}×{2} · 超出 Java 存档上限': '{0}×{1}×{2} · exceeds the Java save limit',
  '单个方块 · {0}': 'Single block · {0}',
  '{0} · {1}': '{0} · {1}',
  '模型纵向 {0} 体素超过上限 {1}（世界 y 范围 -64..320 共 {2} 格）':
    'Model height {0} voxels exceeds the limit {1} (world y range -64..320, {2} blocks)',
  '结构过大：源 {0}×{1}×{2}（{3} 源格），巨型化后 约 {4} 格；浏览器内导出上限为结构文件 {5} 格 / 存档 {6} 源格':
    'Structure too large: source {0}×{1}×{2} ({3} source cells), about {4} cells after giantizing; in-browser export limits are {5} cells for structure files / {6} source cells for saves',
  '体素化与颜色匹配 ({0}/{1})：{2}': 'Voxelizing & matching colors ({0}/{1}): {2}',
  '处理完成：{0} 个巨型方块': 'Done: {0} giant block(s)',
  '筛选后显示 {0} / {1} 种方块': 'Showing {0} / {1} block types after filtering',
  '共 {0} 种方块（IR 规范文本），按数量降序排列':
    '{0} block type(s) (canonical IR text), sorted by count descending',
  ' 等 {0} 种': ' and {0} more',
  '均匀填充回退（无体素模型，整块填充源方块，共 {0} 种）：{1}{2}':
    'Uniform-fill fallback (no voxel model; the whole giant block uses the source block color; {0} type(s)): {1}{2}',
  '共 {0} 种匹配方块（颜色匹配后的完整方块）；合计 {1} 个巨型方块，尺寸 {2}；图标为原版贴图，色点与色值为匹配体素颜色':
    '{0} matched block type(s) (full blocks after color matching); {1} giant block(s) in total, size {2}; icons use vanilla textures, and the dot + hex are the matched voxel color',
  '当前环境无法初始化 WebGL 三维预览：{0}': 'WebGL 3D preview is unavailable in this environment: {0}',
  '共 {0} 个方块，超过完整渲染上限 {1}；继续使用抽样预览以避免浏览器卡死':
    '{0} blocks exceed the full-render limit of {1}; keeping the sampled preview to avoid freezing the browser',
  '完整展示（{0} 方块）': 'Show all ({0} blocks)',
  '完整渲染全部 {0} 个方块；方块很多时可能需要数秒并可能卡顿':
    'Render all {0} blocks; with many blocks this may take a few seconds and stutter',
  '{0} · {1} 方块{2} · 场景 {3}': '{0} · {1} block(s){2} · Scene {3}',
  '正在完整渲染 {0} 个方块…': 'Rendering all {0} blocks…',
  '正在准备抽样预览（显示约 {0} / {1} 方块）…':
    'Preparing sampled preview (showing about {0} / {1} blocks)…',
  '显示 {0} / {1} 方块（均匀抽样）': 'Showing {0} / {1} blocks (uniformly sampled)',
  '{0} 方块{1}': '{0} block(s){1}',
  '{0} · {1} · 场景 {2}': '{0} · {1} · Scene {2}',
  '正在加载贴图并渲染 {0} 个方块…': 'Loading textures and rendering {0} blocks…',
  '方块贴图图集加载失败：{0}': 'Failed to load the block texture atlas: {0}',
  '源结构（Minecraft 模型） · {0} 方块 · 场景 {1}':
    'Source structure (Minecraft models) · {0} block(s) · Scene {1}',
  ' · {0} 个特殊方块以立方体回退': ' · {0} special block(s) fall back to cubes',
  '源结构（Minecraft 模型） · {0} 方块{1} · {2} 面 · 场景 {3}':
    'Source structure (Minecraft models) · {0} block(s){1} · {2} face(s) · Scene {3}',
  '方块模型加载失败：{0}': 'Failed to load block models: {0}',
  '（总 {0} 点，均匀抽样）': ' ({0} points total, uniformly sampled)',
  '{0} · {1} 点{2} · 场景 {3}': '{0} · {1} point(s){2} · Scene {3}',
  '新增 {0}': '+{0} added',
  '解除默认 {0}': '-{0} defaults removed',
  ' · 自定义调整（{0}）': ' · custom changes ({0})',
  '已禁用 {0} 个方块 · 剩余候选 {1} 个{2}': '{0} block(s) banned · {1} candidate(s) left{2}',
  '{0} 个': '{0}',
  '默认 {0} 个，已自定义调整 {1} 项': '{0} defaults, {1} custom change(s)',
  '解除禁用 {0}': 'Unban {0}',
  '（未识别：{0}{1}）': ' (unrecognized: {0}{1})',
  '{0} 中没有可识别的方块 ID{1}': 'No recognizable block IDs in {0}{1}',
  ' 等 {0} 个': ' and {0} more',
  '已添加 {0} 个禁用方块；忽略 {1} 个未识别 ID：{2}{3}':
    'Added {0} banned block(s); ignored {1} unrecognized ID(s): {2}{3}',
  '已添加 {0} 个禁用方块（{1}），重新匹配中…': 'Added {0} banned block(s) ({1}); re-matching…',
  '{0} 中的方块均已在禁用列表': 'All blocks in {0} are already banned',
  '已解除禁用：{0}，重新匹配中…': 'Unbanned: {0}; re-matching…',
  '文件 {0}': 'File {0}',
  '已恢复默认禁用列表（{0} 个）': 'Default ban list restored ({0} blocks)',
  '已清空全部禁用方块，重新匹配中…': 'Cleared all banned blocks; re-matching…',
  '巨大化{0}': 'Giant {0}',
  '已生成 {0}.mcworld（{1}）· 世界名「巨大化{2}」· 出生点 (8, {3}, 8) · WAL {4}':
    'Generated {0}.mcworld ({1}) · world name "Giant {2}" · spawn (8, {3}, 8) · WAL {4}',
  '已下载 {0}.mcworld': 'Downloaded {0}.mcworld',
  '已生成 {0}.zip（{1}）· Java 26.3 世界「巨大化{2}」· {3} 区块 / {4} 个区域文件 · 出生点 ({5}) · zip 内直接是存档文件，解压到 .minecraft/saves/ 下的文件夹即可加载':
    'Generated {0}.zip ({1}) · Java 26.3 world "Giant {2}" · {3} chunk(s) / {4} region file(s) · spawn ({5}) · the zip contains the save files directly; unzip into a folder under .minecraft/saves/ to load',
  '已下载 {0}.zip': 'Downloaded {0}.zip',
  '已生成 {0}.mcstructure（{1}）{2}': 'Generated {0}.mcstructure ({1}){2}',
  '已下载 {0}.mcstructure': 'Downloaded {0}.mcstructure',
  '已生成 {0}.nbt（{1}）{2}': 'Generated {0}.nbt ({1}){2}',
  '已下载 {0}.nbt': 'Downloaded {0}.nbt',
  '；⚠ {0}': '; ⚠ {0}',
  '已读取 {0}（{1}）': 'Loaded {0} ({1})',
  '读取结构文件失败：{0}': 'Failed to read the structure file: {0}',
  '已载入示例：{0}.nbt': 'Example loaded: {0}.nbt',
  '载入示例失败：{0}': 'Failed to load the example: {0}',
};

/** 核心模块拼接的动态句（结构警告、Java 存档上限、JSON / 方块状态解析错误）按正则翻译。 */
export const EN_PATTERNS: readonly EnPattern[] = [
  [
    /^超出(Java 版|基岩版)结构方块上限 (\d+)×(\d+)×(\d+)（(.+)）；文件仍可导出，但可能无法在游戏内结构方块加载$/,
    (edition, x, y, z, over) =>
      `Exceeds the ${edition === 'Java 版' ? 'Java Edition' : 'Bedrock Edition'} structure block limit ${x}×${y}×${z} (${over.replace(/、/g, ', ')}); the file is still exported, but may not load in a structure block in-game`,
  ],
  [
    /^源结构高度 (\d+) 超过 Java 超平坦存档上限 (\d+) 个 section（(\d+) 格；基座 y=(-?\d+) 起）$/,
    (height, sections, blocks, baseY) =>
      `Source structure height ${height} exceeds the Java superflat save limit of ${sections} sections (${blocks} blocks; structure base y=${baseY})`,
  ],
  [
    /^源结构 (\d+)×(\d+)×(\d+)（([\d,]+) 源格）超过浏览器内 Java 存档生成上限 ([\d,]+) 源格$/,
    (sx, sy, sz, volume, max) =>
      `Source structure ${sx}×${sy}×${sz} (${volume} source cells) exceeds the in-browser Java save limit of ${max} source cells`,
  ],
  [
    /^巨型结构体积 ([\d,]+) 格超过浏览器内 Java 存档生成上限 ([\d,]+) 格$/,
    (volume, max) =>
      `Giant structure volume ${volume} cells exceeds the in-browser Java save limit of ${max} cells`,
  ],
  [/^JSON 解析失败：(.*)$/s, (detail) => `Failed to parse JSON: ${detail}`],
  [/^未知版本: (.*)（可选 java \/ bedrock）$/, (value) => `Unknown edition: ${value} (expected java / bedrock)`],
  [/^非法的方块状态文本: (.*)$/, (text) => `Invalid block state text: ${text}`],
  [/^非法属性: (.*) \(in (.*)\)$/, (part, text) => `Invalid property: ${part} (in ${text})`],
  [/^缺少 (.+?) 键$/, (key) => `Missing key: ${key}`],
  [/^缺少 (.+)$/, (name) => `Missing: ${name}`],
];
