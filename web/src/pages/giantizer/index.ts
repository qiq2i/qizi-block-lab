/**
 * 巨大化方块解析器（独立工具页）：统一管线入口。
 *
 * 流程：方块 ID / 结构文件 → 统一 IR → 每方块 16³ 体素化 → 最近色方块匹配
 *      → 三维预览（Three.js）→ 输出基岩/Java 结构文件或基岩版 .mcworld / Java 存档。
 *
 * 由站点路由 `#/tools/giantizer` 动态 import 后调用 `mount(root)`；页面模板从
 * `tool.html` 注入。站点壳（顶栏/导航/页脚/toast）由 index.html 提供，本模块内
 * `byId('toast')` 仍指向壳里的全局提示条。
 *
 * 体素数据不再依赖本地 Python 服务：由浏览器 Worker 基于 GBM1 烘焙几何 + 贴图
 * 图集现场体素化（见 `core/voxelize.ts`、`core/voxelWorkerClient.ts`）。
 */

import {
  MAX_GIANT_STRUCTURE_VOLUME,
  buildGiantJavaStructure,
  buildGiantMcstructure,
  structureBlockLimitWarning,
} from '../../core/giantStructure';
import {
  MAX_FULL_TEXTURED_PREVIEW,
  TEXTURED_PREVIEW_POINTS,
  buildMatchedTextureData,
  buildPreviewData,
  giantizeStructure,
  type GiantizeResult,
  type MatchedBlockStat,
  type MatchedTextureData,
  type PreviewData,
  type PreviewMode,
} from '../../core/giantize';
import { buildJavaWorldSave, checkJavaWorldLimits } from '../../core/javaWorld';
import { buildColorCandidates, type ColorCandidate } from '../../core/colorMatch';
import {
  DEFAULT_BAN_IDS,
  addBanIds,
  clearBanIds,
  effectiveBanIds,
  loadBanSettings,
  parseBanJson,
  parseBanText,
  removeBanIds,
  resetBanSettings,
  saveBanSettings,
  type BanEntryResolution,
  type BanSettings,
} from '../../core/banList';
import {
  MAX_SOURCE_SIZE_Y,
  StructureGrid,
  formatBlockState,
} from '../../core/ir';
import { buildBedrockSave } from '../../core/saveBuilder';
import { blockIdToCanonical, detectEdition, parseStructure, type Edition } from '../../core/adapters';
import { assetUrl } from '../../core/assets';
import { BLOCK_ATLAS_LAYOUT, getBlockFaceTiles, loadBlockAtlas } from '../../blockTextures';
import {
  buildSourceModelGeometry,
  loadBlockModels,
  type SourceModelGeometry,
} from '../../blockModels';
import { BLOCK_COLORS, FULL_BLOCKS, JAVA_VARIANTS } from '../../data';
import { VoxelViewer } from '../../viewer';
import { createVoxelClient } from '../../core/voxelWorkerClient';
import { currentLang, numberLocale, t, tr } from '../../site/i18n';

import toolTemplate from './tool.html?raw';
import toolTemplateEn from './tool.en.html?raw';

/** 当前挂载实例的清理函数；切换语言时路由调用 `dispose()` 终止 Worker、销毁渲染器。 */
let activeCleanup: (() => void) | null = null;

/** 释放当前工具页占用的 Worker 与 WebGL 资源（路由在重建 keepAlive 页前调用）。 */
export function dispose(): void {
  activeCleanup?.();
  activeCleanup = null;
}

/** 页面挂载：进入路由时调用（切换语言时会重建）；之后路由通过隐藏/显示保留本页 DOM 与状态。 */
export async function mount(root: HTMLElement): Promise<void> {
  root.innerHTML = currentLang() === 'en' ? toolTemplateEn : toolTemplate;

// ---------------------------------------------------------------------------
// 通用工具
// ---------------------------------------------------------------------------

type InputMode = 'id' | 'structure';
type OutputKind = 'mcstructure' | 'nbt' | 'mcworld' | 'javaworld';

interface PendingFile {
  name: string;
  bytes: Uint8Array;
}

interface OutputMeta {
  ok: boolean;
  meta: string;
  reason?: string;
  /** 可导出但需警告（如超出对应版本结构方块尺寸限制） */
  warning?: string;
}

interface TexturedPreviewCache {
  matchedSampled?: MatchedTextureData;
  matchedFull?: MatchedTextureData;
}

interface PipelineState {
  result: GiantizeResult;
  baseName: string;
  inputLabel: string;
  isSingleBlock: boolean;
  /** 体素 RGB 点云缓存（按模式） */
  previews: Partial<Record<PreviewMode, PreviewData>>;
  /** 贴图立方体实例数据缓存（抽样 / 完整） */
  textures: TexturedPreviewCache;
  /** 源结构真实模型几何缓存（按需构建） */
  sourceModels?: SourceModelGeometry;
  /** 是否完整渲染贴图立方体（默认 false 抽样） */
  fullPreview: boolean;
  selectedOutput: OutputKind;
  outputMeta: Record<OutputKind, OutputMeta>;
  viewMode: PreviewMode;
}

/** 浏览器内生成存档的源结构体积上限（源格数；约 20,000 格 ≈ 30MB WAL）。 */
const MAX_SAVE_SOURCE_VOLUME = 20_000;

function viewLabel(mode: PreviewMode): string {
  if (mode === 'voxel') {
    return t('体素化 RGB（16³ 原始体素）');
  }
  if (mode === 'matched') {
    return t('匹配方块（Minecraft 贴图）');
  }
  return t('源结构（Minecraft 模型）');
}

function listSeparator(): string {
  return currentLang() === 'en' ? ', ' : '、';
}

function byId<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) {
    throw new Error(tr`缺少 DOM 元素 #${id}`);
  }
  return element as T;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function formatNumber(value: number): string {
  return value.toLocaleString(numberLocale());
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function yieldToUI(): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, 0);
  });
}

let lastYieldAt = 0;
async function maybeYield(): Promise<void> {
  if (performance.now() - lastYieldAt >= 24) {
    await yieldToUI();
    lastYieldAt = performance.now();
  }
}

let toastTimer: number | undefined;
function showToast(message: string): void {
  const toast = byId('toast');
  toast.textContent = message;
  toast.classList.add('show');
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toast.classList.remove('show'), 1900);
}

function setAlert(element: HTMLElement, kind: 'error' | 'success' | 'warn', message: string): void {
  element.className = `alert ${kind}`;
  element.textContent = message;
  element.hidden = false;
}

function downloadBytes(bytes: Uint8Array, filename: string): void {
  const blob = new Blob([bytes as BlobPart], { type: 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function sanitizeOutputName(name: string): string {
  const cleaned = name
    .trim()
    .replace(/[\\/:*?"<>|]/g, '')
    .replace(/\s+/g, '_');
  return cleaned || 'output';
}

// ---------------------------------------------------------------------------
// 数据源：浏览器内 Worker 体素化（纯静态即可运行）与静态资源（存档模板）
// ---------------------------------------------------------------------------

const voxelClient = createVoxelClient();

/** 传给 giantize 的体素读取器：Worker 按 GBM1 几何 + 图集体素化（同一会话缓存）。 */
async function loadVoxelJson(shortId: string, safeName: string): Promise<unknown | null> {
  return voxelClient.getVoxelJson(shortId, safeName);
}

const templateCache = new Map<string, Uint8Array>();
async function loadTemplateFile(relativePath: string): Promise<Uint8Array> {
  const cached = templateCache.get(relativePath);
  if (cached) {
    return cached;
  }
  const url = assetUrl(`save-template/${relativePath}`);
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(tr`加载存档模板失败（HTTP ${response.status}）：${relativePath}`);
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  templateCache.set(relativePath, bytes);
  return bytes;
}

// ---------------------------------------------------------------------------
// 全局状态与 DOM 引用
// ---------------------------------------------------------------------------

let inputMode: InputMode = 'id';
let idEdition: Edition = 'java';
let pendingFile: PendingFile | null = null;
let currentState: PipelineState | null = null;
let runToken = 0;
let generating = false;

// 禁用方块设置（默认列表 + 玩家自定义增减；修改后自动重新匹配）
let banSettings: BanSettings = loadBanSettings();
let effectiveBans: Set<string> = effectiveBanIds(banSettings);
let activeCandidates: ColorCandidate[] = buildColorCandidates(BLOCK_COLORS, FULL_BLOCKS, effectiveBans);

const idInput = byId<HTMLInputElement>('id-input');
const inputError = byId('input-error');
const processingEl = byId('processing');
const processingText = byId('processing-text');
const progressBar = byId('progress-bar');
const runButton = byId<HTMLButtonElement>('run-btn');
const structureFileInput = byId<HTMLInputElement>('structure-file');
const structureEditionSelect = byId<HTMLSelectElement>('structure-edition');
const outputNameInput = byId<HTMLInputElement>('output-name');
const downloadButton = byId<HTMLButtonElement>('download-btn');
const outputMsg = byId('output-msg');
const outputButtons = Array.from(
  document.querySelectorAll<HTMLButtonElement>('.option-card[data-output]'),
);

function totalVariantCount(): number {
  return Object.values(JAVA_VARIANTS).reduce((sum, keys) => sum + keys.length, 0);
}

byId('stat-variants').textContent = formatNumber(totalVariantCount());

// ---------------------------------------------------------------------------
// 流程条 / 处理状态
// ---------------------------------------------------------------------------

const FLOW_IDS = ['flow-input', 'flow-ir', 'flow-voxel', 'flow-output'];

function resetFlowSteps(): void {
  for (const id of FLOW_IDS) {
    const el = byId(id);
    el.classList.remove('active', 'done');
  }
  byId('flow-input').classList.add('active');
}

function markFlowDone(id: string): void {
  const el = byId(id);
  el.classList.remove('active');
  el.classList.add('done');
}

function setProcessing(active: boolean, text?: string, percent?: number): void {
  processingEl.hidden = !active;
  if (typeof text === 'string') {
    processingText.textContent = text;
  }
  if (typeof percent === 'number') {
    progressBar.style.width = `${Math.min(100, Math.max(0, percent))}%`;
  }
}

function setProcessingText(text: string, percent?: number): void {
  setProcessing(true, text, percent);
}

// ---------------------------------------------------------------------------
// 输入切换
// ---------------------------------------------------------------------------

const inputModeButtons = Array.from(
  document.querySelectorAll<HTMLButtonElement>('#input-mode .seg'),
);
const idEditionButtons = Array.from(
  document.querySelectorAll<HTMLButtonElement>('#id-edition .seg'),
);

function setInputMode(mode: InputMode): void {
  inputMode = mode;
  for (const button of inputModeButtons) {
    const active = button.dataset.mode === mode;
    button.classList.toggle('active', active);
    button.setAttribute('aria-selected', String(active));
  }
  byId('input-id').classList.toggle('active', mode === 'id');
  byId('input-structure').classList.toggle('active', mode === 'structure');
  byId('run-hint').textContent =
    mode === 'id'
      ? t('输入方块 ID（Java 可带 [属性=值,...]）；体素化与匹配在浏览器 Worker 中完成。')
      : t('选择结构文件后自动开始处理；体素化与匹配在浏览器 Worker 中完成。');
}

function setIdEdition(edition: Edition): void {
  idEdition = edition;
  for (const button of idEditionButtons) {
    button.classList.toggle('active', button.dataset.value === edition);
  }
  idInput.placeholder =
    edition === 'java'
      ? 'minecraft:oak_stairs[facing=east,half=bottom,shape=straight]'
      : t('brick_block（基岩 / 网易旧名，不支持属性）');
}

function setupDropzone(zone: HTMLElement, input: HTMLInputElement, onFile: (file: File) => void): void {
  zone.addEventListener('click', (event) => {
    const target = event.target as HTMLElement | null;
    if (target && target.closest('select, input, button')) {
      return;
    }
    input.click();
  });
  zone.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      input.click();
    }
  });
  input.addEventListener('change', () => {
    const file = input.files?.[0];
    if (file) {
      onFile(file);
    }
    input.value = '';
  });
  zone.addEventListener('dragover', (event) => {
    event.preventDefault();
    zone.classList.add('dragover');
  });
  zone.addEventListener('dragleave', () => zone.classList.remove('dragover'));
  zone.addEventListener('drop', (event) => {
    event.preventDefault();
    zone.classList.remove('dragover');
    const file = event.dataTransfer?.files?.[0];
    if (file) {
      onFile(file);
    }
  });
}

// ---------------------------------------------------------------------------
// 主流程：输入 → IR → 体素化/匹配 → 预览/输出
// ---------------------------------------------------------------------------

function buildOutputMeta(result: GiantizeResult): Record<OutputKind, OutputMeta> {
  const [gx, gy, gz] = result.giantSize;
  const [sx, sy, sz] = result.sourceSize;
  const giantVolume = gx * gy * gz;
  const sourceVolume = sx * sy * sz;
  const structureOk = giantVolume <= MAX_GIANT_STRUCTURE_VOLUME;
  const structureReason = tr`巨型结构体积 ${formatNumber(giantVolume)} 格超过浏览器内结构文件导出上限 ${formatNumber(MAX_GIANT_STRUCTURE_VOLUME)} 格，请改用「游戏存档」输出`;
  const saveOk = sourceVolume <= MAX_SAVE_SOURCE_VOLUME;
  const saveReason = tr`源结构 ${sx}×${sy}×${sz}（${formatNumber(sourceVolume)} 源格）超过浏览器内存档生成上限 ${formatNumber(MAX_SAVE_SOURCE_VOLUME)} 源格`;
  const javaWorldReasonRaw = checkJavaWorldLimits(result);
  const javaWorldOk = javaWorldReasonRaw === null;
  const javaWorldReason = javaWorldReasonRaw === null ? null : t(javaWorldReasonRaw);
  const bedrockWarning = structureOk
    ? structureBlockLimitWarning([gx, gy, gz], 'bedrock') ?? undefined
    : undefined;
  const javaWarning = structureOk
    ? structureBlockLimitWarning([gx, gy, gz], 'java') ?? undefined
    : undefined;
  return {
    mcstructure: {
      ok: structureOk,
      meta: structureOk
        ? tr`${gx}×${gy}×${gz} · ${formatNumber(giantVolume)} 格 · 约 ${formatBytes(giantVolume * 8 + 4096)}`
        : tr`${gx}×${gy}×${gz} · 超出体积上限（${formatNumber(MAX_GIANT_STRUCTURE_VOLUME)} 格）`,
      reason: structureOk ? undefined : structureReason,
      warning: bedrockWarning,
    },
    nbt: {
      ok: structureOk,
      meta: structureOk
        ? tr`${gx}×${gy}×${gz} · ${formatNumber(result.occupiedVoxels)} 方块 · gzip 压缩`
        : tr`${gx}×${gy}×${gz} · 超出体积上限（${formatNumber(MAX_GIANT_STRUCTURE_VOLUME)} 格）`,
      reason: structureOk ? undefined : structureReason,
      warning: javaWarning,
    },
    mcworld: {
      ok: saveOk,
      meta: saveOk
        ? tr`${sx}×${sy}×${sz} 源格 · 预计 ${formatBytes(120_000 + sourceVolume * 1400)}`
        : tr`${sx}×${sy}×${sz} · ${formatNumber(sourceVolume)} 源格超出上限（${formatNumber(MAX_SAVE_SOURCE_VOLUME)}）`,
      reason: saveOk ? undefined : saveReason,
    },
    javaworld: {
      ok: javaWorldOk,
      meta: javaWorldOk
        ? tr`${sx}×${sy}×${sz} · ${formatNumber(sx * sz)} 区块 · Java 26.3 Anvil`
        : tr`${sx}×${sy}×${sz} · 超出 Java 存档上限`,
      reason: javaWorldReason ?? undefined,
    },
  };
}

async function runPipeline(options: { keepView?: boolean } = {}): Promise<void> {
  const token = ++runToken;
  const previousViewMode = options.keepView ? currentState?.viewMode : undefined;
  inputError.hidden = true;
  byId('result-area').hidden = true;
  resetFlowSteps();
  runButton.disabled = true;
  setProcessing(true, t('正在解析输入…'), 5);
  await yieldToUI();

  try {
    let grid: StructureGrid;
    let baseName: string;
    let inputLabel: string;
    let isSingleBlock = false;

    if (inputMode === 'id') {
      const rawText = idInput.value.trim();
      if (!rawText) {
        throw new Error(
          t('请输入方块 ID（如 minecraft:oak_stairs[facing=east,half=bottom,shape=straight]）'),
        );
      }
      const block = blockIdToCanonical(rawText, idEdition);
      if (block.blockId === 'minecraft:air') {
        throw new Error(t('空气方块（minecraft:air）没有可体素化的模型，请输入其他方块'));
      }
      grid = new StructureGrid([1, 1, 1], [block]);
      baseName = block.shortId;
      inputLabel = tr`单个方块 · ${formatBlockState(block)}`;
      isSingleBlock = true;
    } else {
      if (!pendingFile) {
        throw new Error(t('请先点击上方区域选择结构文件（.mcstructure 或 .nbt）'));
      }
      const selectValue = structureEditionSelect.value;
      const edition: Edition | null =
        selectValue === 'auto' ? detectEdition(pendingFile.name) : (selectValue as Edition);
      if (edition === null) {
        throw new Error(t('无法根据扩展名判断结构格式，请在格式下拉框中手动选择'));
      }
      setProcessingText(t('正在解析结构文件并转换为统一 IR…'), 12);
      await yieldToUI();
      grid = parseStructure(pendingFile.bytes, edition);
      baseName = pendingFile.name.replace(/\.(mcstructure|nbt)$/i, '') || 'structure';
      inputLabel = tr`${pendingFile.name} · ${edition === 'bedrock' ? t('基岩 .mcstructure') : t('Java .nbt')}`;
    }

    if (grid.size[1] > MAX_SOURCE_SIZE_Y) {
      throw new Error(
        tr`模型纵向 ${grid.size[1]} 体素超过上限 ${MAX_SOURCE_SIZE_Y}（世界 y 范围 -64..320 共 ${MAX_SOURCE_SIZE_Y * 16} 格）`,
      );
    }
    const [sx, sy, sz] = grid.size;
    const sourceVolume = sx * sy * sz;
    const giantVolume = sx * 16 * (sy * 16) * (sz * 16);
    if (
      giantVolume > MAX_GIANT_STRUCTURE_VOLUME &&
      sourceVolume > MAX_SAVE_SOURCE_VOLUME
    ) {
      throw new Error(
        tr`结构过大：源 ${sx}×${sy}×${sz}（${formatNumber(sourceVolume)} 源格），巨型化后 约 ${formatNumber(giantVolume)} 格；浏览器内导出上限为结构文件 ${formatNumber(MAX_GIANT_STRUCTURE_VOLUME)} 格 / 存档 ${formatNumber(MAX_SAVE_SOURCE_VOLUME)} 源格`,
      );
    }
    if (token !== runToken) {
      return;
    }

    markFlowDone('flow-ir');
    byId('flow-voxel').classList.add('active');
    setProcessingText(t('统一 IR 完成，开始浏览器内体素化与最近色匹配（首次加载约 5 MB 模型数据）…'), 18);
    await yieldToUI();

    const result = await giantizeStructure(grid, {
      loadVoxelJson,
      candidates: activeCandidates,
      onProgress: (done, total, text) => {
        if (token !== runToken) {
          return;
        }
        const percent = 18 + (done / total) * 64;
        setProcessing(true, tr`体素化与颜色匹配 (${done}/${total})：${text}`, percent);
      },
      onYield: maybeYield,
    });
    if (token !== runToken) {
      return;
    }

    markFlowDone('flow-voxel');
    byId('flow-output').classList.add('active');
    setProcessingText(t('正在生成三维预览与输出选项…'), 86);
    await yieldToUI();

    const outputMeta = buildOutputMeta(result);
    let selectedOutput: OutputKind = 'mcstructure';
    if (!outputMeta.mcstructure.ok) {
      selectedOutput = outputMeta.mcworld.ok
        ? 'mcworld'
        : outputMeta.javaworld.ok
          ? 'javaworld'
          : 'nbt';
    }
    const state: PipelineState = {
      result,
      baseName,
      inputLabel,
      isSingleBlock,
      previews: {},
      textures: {},
      sourceModels: undefined,
      fullPreview: false,
      selectedOutput,
      outputMeta,
      viewMode: previousViewMode ?? 'voxel',
    };
    currentState = state;

    renderIr(state);
    renderVoxel(state);
    renderOutput(state);
    void renderPreview(state.viewMode);
    byId('result-area').hidden = false;
    setProcessing(false);
    runButton.disabled = false;
    markFlowDone('flow-output');
    byId('flow-input').classList.add('done');
    showToast(tr`处理完成：${formatNumber(result.occupiedVoxels)} 个巨型方块`);
  } catch (error) {
    if (token !== runToken) {
      return;
    }
    currentState = null;
    setProcessing(false);
    runButton.disabled = false;
    resetFlowSteps();
    byId('result-area').hidden = true;
    setAlert(inputError, 'error', t(errorMessage(error)));
  }
}

// ---------------------------------------------------------------------------
// 渲染：IR 摘要 / 体素化统计 / 输出选项 / 三维预览
// ---------------------------------------------------------------------------

function renderIr(state: PipelineState): void {
  const grid = state.result.grid;
  const [sx, sy, sz] = grid.size;
  const badge = byId('ir-badge');
  badge.textContent = state.inputLabel;
  badge.hidden = false;

  byId('ir-size').textContent = `${sx}×${sy}×${sz}`;
  byId('ir-voxels').textContent = formatNumber(grid.voxelCount);
  byId('ir-kinds').textContent = formatNumber(Object.keys(grid.paletteUsage).length);
  byId('ir-volume').textContent = formatNumber(sx * sy * sz);

  const canonicalWrap = byId('ir-canonical-wrap');
  if (state.isSingleBlock) {
    const block = grid.blocks[0];
    byId('ir-canonical').textContent = block ? formatBlockState(block) : '';
    canonicalWrap.hidden = false;
  } else {
    canonicalWrap.hidden = true;
  }

  byId<HTMLInputElement>('ir-filter').value = '';
  renderIrPalette();
  byId('ir-content').hidden = false;
}

function renderIrPalette(): void {
  if (!currentState) {
    return;
  }
  const usage = currentState.result.grid.paletteUsage;
  const filter = byId<HTMLInputElement>('ir-filter').value.trim().toLowerCase();
  const entries = Object.entries(usage).sort(
    (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
  );
  const filtered = filter
    ? entries.filter(([text]) => text.toLowerCase().includes(filter))
    : entries;
  const body = byId('ir-palette-body');
  const fragment = document.createDocumentFragment();
  for (const [text, count] of filtered) {
    const row = document.createElement('tr');
    const textCell = document.createElement('td');
    textCell.className = 'mono';
    textCell.textContent = text;
    const countCell = document.createElement('td');
    countCell.className = 'num';
    countCell.textContent = formatNumber(count);
    row.append(textCell, countCell);
    fragment.appendChild(row);
  }
  body.replaceChildren(fragment);
  byId('ir-palette-note').textContent = filter
    ? tr`筛选后显示 ${formatNumber(filtered.length)} / ${formatNumber(entries.length)} 种方块`
    : tr`共 ${formatNumber(entries.length)} 种方块（IR 规范文本），按数量降序排列`;
}

function renderVoxel(state: PipelineState): void {
  const { result } = state;
  byId('voxel-models').textContent = formatNumber(result.models.length);
  byId('voxel-occupied').textContent = formatNumber(result.occupiedVoxels);
  byId('voxel-giant-size').textContent = `${result.giantSize[0]}×${result.giantSize[1]}×${result.giantSize[2]}`;
  byId('voxel-kinds').textContent = formatNumber(result.matchedStats.length);

  const fallbackWrap = byId('fallback-wrap');
  if (result.fallbackBlocks.length > 0) {
    const shown = result.fallbackBlocks.slice(0, 8);
    const suffix =
      result.fallbackBlocks.length > shown.length
        ? tr` 等 ${result.fallbackBlocks.length} 种`
        : '';
    setAlert(
      fallbackWrap,
      'warn',
      tr`均匀填充回退（无体素模型，整块填充源方块，共 ${result.fallbackBlocks.length} 种）：${shown.join(listSeparator())}${suffix}`,
    );
  } else {
    fallbackWrap.hidden = true;
  }

  byId<HTMLInputElement>('matched-filter').value = '';
  renderMatchedPalette();
  byId('matched-note').textContent =
    tr`共 ${formatNumber(result.matchedStats.length)} 种匹配方块（颜色匹配后的完整方块）；合计 ${formatNumber(result.occupiedVoxels)} 个巨型方块，尺寸 ${result.giantSize.join('×')}；图标为原版贴图，色点与色值为匹配体素颜色`;
  byId('voxel-content').hidden = false;
}

// ---------------------------------------------------------------------------
// 匹配方块图标：原版贴图等距方块 + 匹配体素颜色
// ---------------------------------------------------------------------------

/** 图标逻辑尺寸（CSS 像素）；画布按 2× 像素绘制，保持 Minecraft 像素贴图清晰。 */
const ICON_SCALE = 2;

interface IconPoint {
  x: number;
  y: number;
}

interface IconFace {
  tile: number;
  origin: IconPoint;
  u: IconPoint;
  v: IconPoint;
  /** 贴图明暗遮罩（>0 提亮，<0 压暗）：顶面最亮、左侧次之、右侧最暗 */
  shade: number;
  /** 无贴图（回退纯色立方体）时该面的明暗系数 */
  fallbackShade: number;
}

let blockAtlasImage: HTMLImageElement | null = null;
let blockAtlasImagePromise: Promise<HTMLImageElement | null> | null = null;

/** 加载原版贴图图集（供图标 Canvas 采样；失败时图标回退到匹配体素颜色立方体）。 */
function loadBlockAtlasImage(): Promise<HTMLImageElement | null> {
  if (blockAtlasImage) {
    return Promise.resolve(blockAtlasImage);
  }
  if (!blockAtlasImagePromise) {
    blockAtlasImagePromise = new Promise((resolve) => {
      const image = new Image();
      image.decoding = 'async';
      image.onload = () => {
        blockAtlasImage = image;
        resolve(image);
      };
      image.onerror = () => {
        blockAtlasImagePromise = null;
        resolve(null);
      };
      image.src = assetUrl('data/block-atlas.png');
    });
  }
  return blockAtlasImagePromise;
}

function iconRgb(rgb: readonly [number, number, number], factor: number): string {
  const channel = (value: number): number => Math.max(0, Math.min(255, Math.round(value * factor)));
  return `rgb(${channel(rgb[0])}, ${channel(rgb[1])}, ${channel(rgb[2])})`;
}

function rgbHex(rgb: readonly [number, number, number]): string {
  return `#${rgb
    .map((value) => Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase()}`;
}

/** 把一个 16×16 tile 经仿射变换画到等距立方体面上，并叠加朝向明暗与细描边。 */
function drawIconFace(
  ctx: CanvasRenderingContext2D,
  canvasWidth: number,
  canvasHeight: number,
  face: IconFace,
  quad: readonly IconPoint[],
  stat: MatchedBlockStat,
  atlas: HTMLImageElement | null,
): void {
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(quad[0].x * ICON_SCALE, quad[0].y * ICON_SCALE);
  for (let index = 1; index < quad.length; index += 1) {
    ctx.lineTo(quad[index].x * ICON_SCALE, quad[index].y * ICON_SCALE);
  }
  ctx.closePath();
  ctx.clip();

  let textured = false;
  if (atlas && atlas.naturalWidth > 0) {
    const { cols, rows } = BLOCK_ATLAS_LAYOUT;
    const col = face.tile % cols;
    const row = Math.floor(face.tile / cols);
    if (col >= 0 && col < cols && row >= 0 && row < rows) {
      const tileW = atlas.naturalWidth / cols;
      const tileH = atlas.naturalHeight / rows;
      const a = (face.u.x * ICON_SCALE) / 16;
      const b = (face.u.y * ICON_SCALE) / 16;
      const c = (face.v.x * ICON_SCALE) / 16;
      const d = (face.v.y * ICON_SCALE) / 16;
      const e = face.origin.x * ICON_SCALE;
      const f = face.origin.y * ICON_SCALE;
      ctx.imageSmoothingEnabled = false;
      ctx.setTransform(a, b, c, d, e, f);
      ctx.drawImage(atlas, col * tileW, row * tileH, tileW, tileH, 0, 0, 16, 16);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      textured = true;
    }
  }
  if (!textured) {
    ctx.fillStyle = iconRgb(stat.rgb, face.fallbackShade);
    ctx.fillRect(0, 0, canvasWidth, canvasHeight);
  }

  ctx.fillStyle =
    face.shade >= 0 ? `rgba(255, 255, 255, ${face.shade})` : `rgba(8, 15, 12, ${-face.shade})`;
  ctx.fillRect(0, 0, canvasWidth, canvasHeight);
  ctx.restore();

  ctx.save();
  ctx.beginPath();
  ctx.moveTo(quad[0].x * ICON_SCALE, quad[0].y * ICON_SCALE);
  for (let index = 1; index < quad.length; index += 1) {
    ctx.lineTo(quad[index].x * ICON_SCALE, quad[index].y * ICON_SCALE);
  }
  ctx.closePath();
  ctx.strokeStyle = 'rgba(15, 23, 42, 0.26)';
  ctx.lineWidth = 1.4;
  ctx.lineJoin = 'round';
  ctx.stroke();
  ctx.restore();
}

/** 在 `<canvas class="block-icon">` 上绘制“原版贴图等距方块 + 匹配体素颜色”图标。 */
function drawBlockIcon(canvas: HTMLCanvasElement, stat: MatchedBlockStat, atlas: HTMLImageElement | null): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return;
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  const tiles = getBlockFaceTiles(stat.id);
  const top: IconPoint = { x: 20, y: 2 };
  const right: IconPoint = { x: 38, y: 12 };
  const bottom: IconPoint = { x: 20, y: 22 };
  const left: IconPoint = { x: 2, y: 12 };
  const sharedU: IconPoint = { x: right.x - top.x, y: right.y - top.y };
  const sideHeight = 20;

  const faces: Array<{ face: IconFace; quad: IconPoint[] }> = [
    {
      // 南面（+Z）：左前侧
      face: {
        tile: tiles[4],
        origin: left,
        u: { x: bottom.x - left.x, y: bottom.y - left.y },
        v: { x: 0, y: sideHeight },
        shade: -0.08,
        fallbackShade: 0.88,
      },
      quad: [left, bottom, { x: bottom.x, y: bottom.y + sideHeight }, { x: left.x, y: left.y + sideHeight }],
    },
    {
      // 东面（+X）：右前侧
      face: {
        tile: tiles[0],
        origin: bottom,
        u: { x: right.x - bottom.x, y: right.y - bottom.y },
        v: { x: 0, y: sideHeight },
        shade: -0.22,
        fallbackShade: 0.7,
      },
      quad: [bottom, right, { x: right.x, y: right.y + sideHeight }, { x: bottom.x, y: bottom.y + sideHeight }],
    },
    {
      // 顶面（+Y）
      face: {
        tile: tiles[2],
        origin: top,
        u: sharedU,
        v: { x: left.x - top.x, y: left.y - top.y },
        shade: 0.05,
        fallbackShade: 1.12,
      },
      quad: [top, right, bottom, left],
    },
  ];

  for (const { face, quad } of faces) {
    drawIconFace(ctx, canvas.width, canvas.height, face, quad, stat, atlas);
  }
}

function renderMatchedPalette(): void {
  if (!currentState) {
    return;
  }
  const stats = currentState.result.matchedStats;
  const filter = byId<HTMLInputElement>('matched-filter').value.trim().toLowerCase();
  const filtered = filter
    ? stats.filter(
        (item) =>
          item.javaName.toLowerCase().includes(filter) ||
          item.bedrockName.toLowerCase().includes(filter),
      )
    : stats;
  const body = byId('matched-body');
  const fragment = document.createDocumentFragment();
  const atlas = blockAtlasImage;
  const colorLabel = t('匹配体素颜色');
  for (const stat of filtered) {
    const row = document.createElement('tr');
    row.className = 'matched-row';
    const nameCell = document.createElement('td');

    const block = document.createElement('div');
    block.className = 'matched-block';
    const canvas = document.createElement('canvas');
    canvas.className = 'block-icon';
    canvas.width = 40 * ICON_SCALE;
    canvas.height = 46 * ICON_SCALE;
    canvas.setAttribute('aria-hidden', 'true');
    drawBlockIcon(canvas, stat, atlas);

    const info = document.createElement('div');
    info.className = 'matched-info';
    const title = document.createElement('div');
    title.className = 'matched-title';
    const name = document.createElement('span');
    name.className = 'mono block-name';
    name.textContent = stat.javaName;

    const color = document.createElement('span');
    color.className = 'matched-color';
    const r = stat.rgb[0];
    const g = stat.rgb[1];
    const b = stat.rgb[2];
    const hex = rgbHex(stat.rgb);
    const dot = document.createElement('span');
    dot.className = 'matched-color-dot';
    dot.style.backgroundColor = `rgb(${r}, ${g}, ${b})`;
    const colorText = document.createElement('span');
    colorText.className = 'matched-color-hex';
    colorText.textContent = hex;
    color.title = `${colorLabel} ${hex} · rgb(${r}, ${g}, ${b})`;
    color.append(dot, colorText);
    title.append(name, color);
    info.append(title);

    if (stat.bedrockName !== stat.javaName) {
      const sub = document.createElement('div');
      sub.className = 'matched-sub';
      const alias = document.createElement('span');
      alias.className = 'bedrock-alias mono';
      alias.textContent = `→ ${stat.bedrockName}`;
      sub.append(alias);
      info.append(sub);
    }
    block.append(canvas, info);
    nameCell.append(block);
    const countCell = document.createElement('td');
    countCell.className = 'num';
    countCell.textContent = formatNumber(stat.count);
    row.append(nameCell, countCell);
    fragment.appendChild(row);
  }
  body.replaceChildren(fragment);
}

function applyOutputSelection(state: PipelineState, hideMessage = true): void {
  for (const button of outputButtons) {
    const kind = button.dataset.output as OutputKind;
    const meta = state.outputMeta[kind];
    const hasWarning = meta.ok && Boolean(meta.warning);
    button.classList.toggle('active', kind === state.selectedOutput);
    button.classList.toggle('unavailable', !meta.ok);
    button.classList.toggle('has-warning', hasWarning);
    button.setAttribute('aria-checked', String(kind === state.selectedOutput));
    button.title = meta.ok ? (meta.warning ? t(meta.warning) : '') : (meta.reason ?? '');
  }
  const selectedMeta = state.outputMeta[state.selectedOutput];
  downloadButton.disabled = !selectedMeta.ok || generating;
  const outputWarning = byId('output-warning');
  if (selectedMeta.ok && selectedMeta.warning) {
    setAlert(outputWarning, 'warn', `⚠ ${t(selectedMeta.warning)}`);
  } else {
    outputWarning.hidden = true;
  }
  if (!selectedMeta.ok) {
    setAlert(outputMsg, 'warn', selectedMeta.reason ?? t('当前输出类型不可用'));
  } else if (hideMessage) {
    outputMsg.hidden = true;
  }
}

function renderOutput(state: PipelineState): void {
  for (const button of outputButtons) {
    const kind = button.dataset.output as OutputKind;
    const meta = state.outputMeta[kind];
    const metaEl = byId(`opt-meta-${kind}`);
    metaEl.textContent = meta.ok ? meta.meta : (meta.reason ?? meta.meta);
    const warningEl = byId(`opt-warning-${kind}`);
    // 卡片内只显示简要提示，完整警告（含「仍可导出」说明）显示在选中输出下方的警告条
    const fullWarning = meta.ok && meta.warning ? t(meta.warning) : '';
    const warn = fullWarning ? `⚠ ${fullWarning.split(/[；;]/)[0]}` : '';
    warningEl.textContent = warn;
    warningEl.hidden = !warn;
  }
  outputNameInput.value = state.baseName;
  outputNameInput.placeholder = state.baseName;
  byId('output-progress-wrap').hidden = true;
  byId('output-progress-bar').style.width = '0%';
  applyOutputSelection(state);
  byId('output-content').hidden = false;
}

// ---------------------------------------------------------------------------
// 三维预览
// ---------------------------------------------------------------------------

let viewer: VoxelViewer | null = null;
let viewerUnavailable = false;

function getViewer(): VoxelViewer | null {
  if (viewer || viewerUnavailable) {
    return viewer;
  }
  try {
    viewer = new VoxelViewer(byId('viewer'));
  } catch (error) {
    viewerUnavailable = true;
    const hint = byId('viewer-hint');
    hint.hidden = false;
    hint.textContent = tr`当前环境无法初始化 WebGL 三维预览：${errorMessage(error)}`;
  }
  return viewer;
}

let previewRunToken = 0;
const fullPreviewButton = byId<HTMLButtonElement>('full-preview-btn');

function updateFullPreviewButton(state: PipelineState, mode: PreviewMode, total: number): void {
  // 仅「匹配方块」是贴图立方体抽样；源结构使用真实模型几何不做抽样
  if (mode !== 'matched' || total <= TEXTURED_PREVIEW_POINTS) {
    fullPreviewButton.hidden = true;
    return;
  }
  fullPreviewButton.hidden = false;
  if (total > MAX_FULL_TEXTURED_PREVIEW) {
    fullPreviewButton.disabled = true;
    fullPreviewButton.textContent = t('完整展示（方块过多）');
    fullPreviewButton.title =
      tr`共 ${formatNumber(total)} 个方块，超过完整渲染上限 ${formatNumber(MAX_FULL_TEXTURED_PREVIEW)}；继续使用抽样预览以避免浏览器卡死`;
    return;
  }
  fullPreviewButton.disabled = false;
  fullPreviewButton.textContent = state.fullPreview
    ? t('恢复抽样预览')
    : tr`完整展示（${formatNumber(total)} 方块）`;
  fullPreviewButton.title = state.fullPreview
    ? t('恢复流畅抽样预览')
    : tr`完整渲染全部 ${formatNumber(total)} 个方块；方块很多时可能需要数秒并可能卡顿`;
}

async function renderMatchedPreview(state: PipelineState, runId: number): Promise<void> {
  const mode: PreviewMode = 'matched';
  const total = state.result.occupiedVoxels;
  const useFull = state.fullPreview && total <= MAX_FULL_TEXTURED_PREVIEW;
  updateFullPreviewButton(state, mode, total);
  renderViewerLegend(state, mode);

  const label = t('匹配方块（Minecraft 贴图）');
  const stateText = useFull
    ? t('（完整）')
    : total > TEXTURED_PREVIEW_POINTS
      ? t('（准备抽样）')
      : '';
  byId('viewer-info').textContent =
    tr`${label} · ${formatNumber(total)} 方块${stateText} · 场景 ${state.result.giantSize.join('×')}`;

  const viewerInstance = getViewer();
  const hint = byId('viewer-hint');
  if (!viewerInstance) {
    return;
  }

  const cacheKey = useFull ? 'matchedFull' : 'matchedSampled';
  let data = state.textures[cacheKey];
  if (!data) {
    hint.hidden = false;
    hint.textContent = useFull
      ? tr`正在完整渲染 ${formatNumber(total)} 个方块…`
      : total > TEXTURED_PREVIEW_POINTS
        ? tr`正在准备抽样预览（显示约 ${formatNumber(TEXTURED_PREVIEW_POINTS)} / ${formatNumber(total)} 方块）…`
        : t('正在准备 Minecraft 贴图…');
    if (useFull && total > 200_000) {
      await yieldToUI();
    }
    if (runId !== previewRunToken || currentState !== state || state.viewMode !== mode) {
      return;
    }
    const maxPoints = useFull ? Number.POSITIVE_INFINITY : TEXTURED_PREVIEW_POINTS;
    data = buildMatchedTextureData(state.result, getBlockFaceTiles, maxPoints);
    state.textures[cacheKey] = data;
  }

  if (runId !== previewRunToken || currentState !== state || state.viewMode !== mode) {
    return;
  }
  const countText = data.sampled
    ? tr`显示 ${formatNumber(data.count)} / ${formatNumber(data.totalPoints)} 方块（均匀抽样）`
    : tr`${formatNumber(data.count)} 方块${useFull && total > TEXTURED_PREVIEW_POINTS ? t('（完整）') : ''}`;
  byId('viewer-info').textContent =
    tr`${label} · ${countText} · 场景 ${data.boundsSize.join('×')}`;

  hint.hidden = false;
  hint.textContent = useFull
    ? tr`正在加载贴图并渲染 ${formatNumber(total)} 个方块…`
    : t('正在加载方块贴图图集…');
  try {
    const atlas = await loadBlockAtlas();
    if (runId !== previewRunToken || currentState !== state || state.viewMode !== mode) {
      return;
    }
    hint.hidden = true;
    viewerInstance.setMatchedData(data, atlas);
  } catch (error) {
    if (runId !== previewRunToken || currentState !== state) {
      return;
    }
    hint.hidden = false;
    hint.textContent = tr`方块贴图图集加载失败：${errorMessage(error)}`;
  }
}

async function renderSourceModelPreview(state: PipelineState, runId: number): Promise<void> {
  const mode: PreviewMode = 'source';
  fullPreviewButton.hidden = true;
  renderViewerLegend(state, mode);
  const total = state.result.grid.voxelCount;
  byId('viewer-info').textContent =
    tr`源结构（Minecraft 模型） · ${formatNumber(total)} 方块 · 场景 ${state.result.sourceSize.join('×')}`;

  const viewerInstance = getViewer();
  const hint = byId('viewer-hint');
  if (!viewerInstance) {
    return;
  }
  if (!state.sourceModels) {
    hint.hidden = false;
    hint.textContent = t('正在加载方块模型与贴图（门/活板门/植物/楼梯等真实几何）…');
  }
  try {
    const [store, atlas] = await Promise.all([loadBlockModels(), loadBlockAtlas()]);
    if (runId !== previewRunToken || currentState !== state || state.viewMode !== mode) {
      return;
    }
    if (!state.sourceModels) {
      if (total > 20_000) {
        await yieldToUI();
        if (runId !== previewRunToken || currentState !== state || state.viewMode !== mode) {
          return;
        }
      }
      state.sourceModels = buildSourceModelGeometry(state.result, store);
    }
    const data = state.sourceModels;
    hint.hidden = true;
    viewerInstance.setSourceModels(data, atlas);
    const rendered = data.modelBlocks + data.fallbackBlocks;
    const fallbackText =
      data.fallbackBlocks > 0
        ? tr` · ${formatNumber(data.fallbackBlocks)} 个特殊方块以立方体回退`
        : '';
    byId('viewer-info').textContent =
      tr`源结构（Minecraft 模型） · ${formatNumber(rendered)} 方块${fallbackText} · ${formatNumber(data.quadCount)} 面 · 场景 ${data.boundsSize.join('×')}`;
  } catch (error) {
    if (runId !== previewRunToken || currentState !== state) {
      return;
    }
    hint.hidden = false;
    hint.textContent = tr`方块模型加载失败：${errorMessage(error)}`;
  }
}

async function renderPreview(mode: PreviewMode): Promise<void> {
  if (!currentState) {
    return;
  }
  const state = currentState;
  state.viewMode = mode;
  for (const button of Array.from(document.querySelectorAll<HTMLButtonElement>('#view-mode .seg'))) {
    button.classList.toggle('active', button.dataset.view === mode);
  }
  const runId = ++previewRunToken;

  if (mode === 'matched') {
    await renderMatchedPreview(state, runId);
    return;
  }
  if (mode === 'source') {
    await renderSourceModelPreview(state, runId);
    return;
  }

  fullPreviewButton.hidden = true;
  let data = state.previews[mode];
  if (!data) {
    data = buildPreviewData(state.result, mode);
    state.previews[mode] = data;
  }

  const hint = byId('viewer-hint');
  const viewerInstance = getViewer();
  if (viewerInstance) {
    hint.hidden = true;
    viewerInstance.setData(data);
  } else {
    hint.hidden = false;
  }

  const sampledText = data.sampled
    ? tr`（总 ${formatNumber(data.totalPoints)} 点，均匀抽样）`
    : '';
  byId('viewer-info').textContent =
    tr`${viewLabel(mode)} · ${formatNumber(data.count)} 点${sampledText} · 场景 ${data.boundsSize.join('×')}`;

  renderViewerLegend(state, mode);
}

function renderViewerLegend(state: PipelineState, mode: PreviewMode): void {
  const legend = byId('viewer-legend');
  const entries: Array<{ label: string; color: string; count: number }> = [];
  if (mode === 'source') {
    const usage = Object.entries(state.result.grid.paletteUsage).sort((a, b) => b[1] - a[1]);
    for (const [text, count] of usage.slice(0, 5)) {
      const short = text.replace(/^minecraft:/, '');
      const hex = BLOCK_COLORS[short.split('[')[0]] ?? '#94a3b8';
      entries.push({ label: short, color: hex, count });
    }
  } else {
    for (const stat of state.result.matchedStats.slice(0, 5)) {
      entries.push({
        label: stat.id,
        color: `rgb(${stat.rgb[0]}, ${stat.rgb[1]}, ${stat.rgb[2]})`,
        count: stat.count,
      });
    }
  }
  const fragment = document.createDocumentFragment();
  for (const entry of entries) {
    const item = document.createElement('span');
    item.className = 'legend-item';
    const dot = document.createElement('span');
    dot.className = 'legend-dot';
    dot.style.backgroundColor = entry.color;
    const text = document.createElement('span');
    text.textContent = `${entry.label}`;
    item.append(dot, text);
    fragment.appendChild(item);
  }
  const totalKinds = mode === 'source' ? Object.keys(state.result.grid.paletteUsage).length : state.result.matchedStats.length;
  if (totalKinds > entries.length) {
    const more = document.createElement('span');
    more.className = 'legend-item';
    more.textContent = `+${totalKinds - entries.length}`;
    fragment.appendChild(more);
  }
  legend.replaceChildren(fragment);
  legend.hidden = entries.length === 0;
}

// ---------------------------------------------------------------------------
// 匹配设置：禁用方块
// ---------------------------------------------------------------------------

const banToggleButton = byId<HTMLButtonElement>('ban-toggle');
const banBody = byId('ban-body');
const banTextInput = byId<HTMLTextAreaElement>('ban-input');
const banAddButton = byId<HTMLButtonElement>('ban-add-btn');
const banUploadButton = byId<HTMLButtonElement>('ban-upload-btn');
const banFileInput = byId<HTMLInputElement>('ban-file');
const banResetButton = byId<HTMLButtonElement>('ban-reset-btn');
const banClearButton = byId<HTMLButtonElement>('ban-clear-btn');
const banError = byId('ban-error');
const banChips = byId('ban-chips');
const banChipFilter = byId<HTMLInputElement>('ban-chip-filter');
const banEmptyHint = byId('ban-empty-hint');
let banRerunTimer: number | undefined;

function setBanPanelOpen(open: boolean): void {
  banBody.hidden = !open;
  byId('settings-card').classList.toggle('open', open);
  banToggleButton.textContent = open ? t('收起设置 ▴') : t('展开设置 ▾');
  banToggleButton.setAttribute('aria-expanded', String(open));
  if (open) {
    renderBanChips();
  }
}

function updateBanStats(): void {
  byId('stat-candidates').textContent = formatNumber(activeCandidates.length);
  byId('stat-banned').textContent = formatNumber(effectiveBans.size);
  byId('ban-default-count').textContent = formatNumber(DEFAULT_BAN_IDS.size);

  const customParts: string[] = [];
  if (banSettings.added.length > 0) {
    customParts.push(tr`新增 ${formatNumber(banSettings.added.length)}`);
  }
  if (banSettings.removed.length > 0) {
    customParts.push(tr`解除默认 ${formatNumber(banSettings.removed.length)}`);
  }
  const customText =
    customParts.length > 0 ? tr` · 自定义调整（${customParts.join(listSeparator())}）` : '';
  byId('ban-summary-text').textContent =
    tr`已禁用 ${formatNumber(effectiveBans.size)} 个方块 · 剩余候选 ${formatNumber(activeCandidates.length)} 个${customText}`;

  const badge = byId('ban-count-badge');
  badge.textContent = tr`${formatNumber(effectiveBans.size)} 个`;
  const modified = banSettings.added.length + banSettings.removed.length > 0;
  badge.classList.toggle('has-custom', modified);
  badge.title = modified
    ? tr`默认 ${DEFAULT_BAN_IDS.size} 个，已自定义调整 ${banSettings.added.length + banSettings.removed.length} 项`
    : t('当前生效的禁用方块数');
}

function renderBanChips(): void {
  const filter = banChipFilter.value.trim().toLowerCase();
  const ids = [...effectiveBans].sort((a, b) => a.localeCompare(b));
  const filtered = filter ? ids.filter((id) => id.includes(filter)) : ids;
  const fragment = document.createDocumentFragment();
  for (const id of filtered) {
    const isDefault = DEFAULT_BAN_IDS.has(id);
    const chip = document.createElement('span');
    chip.className = `ban-chip ${isDefault ? 'is-default' : 'is-custom'}`;
    chip.setAttribute('role', 'listitem');
    chip.title = isDefault ? t('默认禁用（可点击 × 解除）') : t('自定义禁用（可点击 × 解除）');

    const label = document.createElement('span');
    label.className = 'ban-chip-id mono';
    label.textContent = id;

    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'ban-chip-remove';
    remove.textContent = '×';
    remove.title = tr`解除禁用 ${id}`;
    remove.setAttribute('aria-label', tr`解除禁用 ${id}`);
    remove.addEventListener('click', () => handleRemoveBanId(id));

    chip.append(label, remove);
    fragment.appendChild(chip);
  }
  if (filtered.length === 0 && filter) {
    const empty = document.createElement('span');
    empty.className = 'ban-empty-chip';
    empty.textContent = t('没有匹配的已禁用方块');
    fragment.appendChild(empty);
  }
  banChips.replaceChildren(fragment);
  banEmptyHint.hidden = ids.length > 0;
  banChips.hidden = ids.length === 0;
}

function scheduleBanRerun(): void {
  window.clearTimeout(banRerunTimer);
  banRerunTimer = window.setTimeout(() => {
    void runPipeline({ keepView: true });
  }, 180);
}

function setBanSettings(next: BanSettings, options: { rerun?: boolean } = {}): void {
  const previousEffective = effectiveBans;
  banSettings = next;
  effectiveBans = effectiveBanIds(banSettings);
  activeCandidates = buildColorCandidates(BLOCK_COLORS, FULL_BLOCKS, effectiveBans);
  saveBanSettings(banSettings);
  updateBanStats();
  renderBanChips();
  const changed =
    previousEffective.size !== effectiveBans.size ||
    [...effectiveBans].some((id) => !previousEffective.has(id));
  if (changed && options.rerun !== false) {
    scheduleBanRerun();
  }
}

function applyBanEntries(resolved: BanEntryResolution, sourceLabel: string): void {
  if (resolved.ids.length === 0) {
    const detail = resolved.unknown.length > 0
      ? tr`（未识别：${resolved.unknown.slice(0, 10).join(listSeparator())}${resolved.unknown.length > 10 ? tr` 等 ${resolved.unknown.length} 个` : ''}）`
      : '';
    setAlert(banError, 'error', tr`${sourceLabel} 中没有可识别的方块 ID${detail}`);
    return;
  }
  const before = effectiveBans.size;
  const next = addBanIds(banSettings, resolved.ids);
  const addedCount = effectiveBanIds(next).size - before;
  setBanSettings(next, { rerun: addedCount > 0 });

  if (resolved.unknown.length > 0) {
    const shown = resolved.unknown.slice(0, 10).join(listSeparator());
    const suffix = resolved.unknown.length > 10 ? tr` 等 ${resolved.unknown.length} 个` : '';
    setAlert(
      banError,
      'warn',
      tr`已添加 ${formatNumber(addedCount)} 个禁用方块；忽略 ${formatNumber(resolved.unknown.length)} 个未识别 ID：${shown}${suffix}`,
    );
  } else {
    banError.hidden = true;
  }
  showToast(
    addedCount > 0
      ? tr`已添加 ${formatNumber(addedCount)} 个禁用方块（${sourceLabel}），重新匹配中…`
      : tr`${sourceLabel} 中的方块均已在禁用列表`,
  );
}

function handleAddBanText(): void {
  const text = banTextInput.value.trim();
  if (!text) {
    setAlert(banError, 'error', t('请输入要禁用的方块 ID（每行一个或逗号分隔）'));
    return;
  }
  const resolved = parseBanText(text);
  applyBanEntries(resolved, t('输入'));
  if (resolved.ids.length > 0) {
    banTextInput.value = '';
  }
}

function handleRemoveBanId(id: string): void {
  setBanSettings(removeBanIds(banSettings, [id]));
  banError.hidden = true;
  showToast(tr`已解除禁用：${id}，重新匹配中…`);
}

async function handleBanFile(file: File): Promise<void> {
  setBanPanelOpen(true);
  try {
    const text = await file.text();
    const resolved = /\.json$/i.test(file.name) ? parseBanJson(text) : parseBanText(text);
    applyBanEntries(resolved, tr`文件 ${file.name}`);
  } catch (error) {
    setAlert(banError, 'error', `${file.name}：${t(errorMessage(error))}`);
  }
}

banToggleButton.addEventListener('click', () => {
  setBanPanelOpen(banBody.hidden);
});
banAddButton.addEventListener('click', handleAddBanText);
banTextInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
    event.preventDefault();
    handleAddBanText();
  }
});
banUploadButton.addEventListener('click', () => banFileInput.click());
banFileInput.addEventListener('change', () => {
  const file = banFileInput.files?.[0];
  banFileInput.value = '';
  if (file) {
    void handleBanFile(file);
  }
});
banResetButton.addEventListener('click', () => {
  const modified = banSettings.added.length > 0 || banSettings.removed.length > 0;
  setBanSettings(resetBanSettings(), { rerun: modified });
  banError.hidden = true;
  showToast(modified ? tr`已恢复默认禁用列表（${DEFAULT_BAN_IDS.size} 个）` : t('当前已是默认禁用列表'));
});
banClearButton.addEventListener('click', () => {
  const hadBans = effectiveBans.size > 0;
  setBanSettings(clearBanIds(), { rerun: hadBans });
  banError.hidden = true;
  showToast(hadBans ? t('已清空全部禁用方块，重新匹配中…') : t('当前没有禁用方块'));
});
banChipFilter.addEventListener('input', renderBanChips);

// ---------------------------------------------------------------------------
// 下载输出
// ---------------------------------------------------------------------------

async function handleDownload(): Promise<void> {
  const state = currentState;
  if (!state || generating) {
    return;
  }
  const kind = state.selectedOutput;
  const meta = state.outputMeta[kind];
  if (!meta.ok) {
    setAlert(outputMsg, 'warn', meta.reason ?? t('当前输出类型不可用'));
    return;
  }

  const name = sanitizeOutputName(outputNameInput.value || state.baseName);
  generating = true;
  downloadButton.disabled = true;
  downloadButton.textContent = t('正在生成…');
  outputMsg.hidden = true;
  const progressWrap = byId('output-progress-wrap');
  const outputProgressBar = byId('output-progress-bar');

  try {
    const warningSuffix = meta.warning ? tr`；⚠ ${t(meta.warning)}` : '';
    if (kind === 'mcworld') {
      progressWrap.hidden = false;
      outputProgressBar.style.width = '2%';
      await yieldToUI();
      const sy = state.result.sourceSize[1];
      const built = await buildBedrockSave(state.result, {
        levelName: tr`巨大化${name}`,
        spawnX: 8,
        spawnY: -64 + sy * 16 + 2,
        spawnZ: 8,
        loadTemplateFile,
        onProgress: (done, total) => {
          outputProgressBar.style.width = `${Math.min(99, 2 + (done / total) * 96)}%`;
        },
        onYield: maybeYield,
      });
      downloadBytes(built.zipBytes, `${name}.mcworld`);
      setAlert(
        outputMsg,
        'success',
        tr`已生成 ${name}.mcworld（${formatBytes(built.zipBytes.length)}）· 世界名「巨大化${name}」· 出生点 (8, ${-64 + sy * 16 + 2}, 8) · WAL ${formatBytes(built.logBytes.length)}`,
      );
      showToast(tr`已下载 ${name}.mcworld`);
    } else if (kind === 'javaworld') {
      progressWrap.hidden = false;
      outputProgressBar.style.width = '2%';
      await yieldToUI();
      const built = await buildJavaWorldSave(state.result, {
        levelName: tr`巨大化${name}`,
        folderName: name,
        onProgress: (done, total) => {
          outputProgressBar.style.width = `${Math.min(99, 2 + (done / total) * 96)}%`;
        },
        onYield: maybeYield,
      });
      downloadBytes(built.zipBytes, `${name}.zip`);
      setAlert(
        outputMsg,
        'success',
        tr`已生成 ${name}.zip（${formatBytes(built.zipBytes.length)}）· Java 26.3 世界「巨大化${name}」· ${formatNumber(built.chunkCount)} 区块 / ${built.regionCount} 个区域文件 · 出生点 (${built.spawn.join(', ')}) · 解压到 .minecraft/saves/ 即可加载`,
      );
      showToast(tr`已下载 ${name}.zip`);
    } else if (kind === 'mcstructure') {
      await yieldToUI();
      const bytes = buildGiantMcstructure(state.result);
      downloadBytes(bytes, `${name}.mcstructure`);
      setAlert(
        outputMsg,
        'success',
        tr`已生成 ${name}.mcstructure（${formatBytes(bytes.length)}）${warningSuffix}`,
      );
      showToast(tr`已下载 ${name}.mcstructure`);
    } else {
      await yieldToUI();
      const bytes = buildGiantJavaStructure(state.result);
      downloadBytes(bytes, `${name}.nbt`);
      setAlert(
        outputMsg,
        'success',
        tr`已生成 ${name}.nbt（${formatBytes(bytes.length)}）${warningSuffix}`,
      );
      showToast(tr`已下载 ${name}.nbt`);
    }
  } catch (error) {
    setAlert(outputMsg, 'error', t(errorMessage(error)));
  } finally {
    generating = false;
    progressWrap.hidden = true;
    downloadButton.textContent = t('生成并下载');
    if (currentState === state) {
      applyOutputSelection(state, false);
    }
  }
}

// ---------------------------------------------------------------------------
// 事件绑定
// ---------------------------------------------------------------------------

for (const button of inputModeButtons) {
  button.addEventListener('click', () => {
    const mode: InputMode = button.dataset.mode === 'structure' ? 'structure' : 'id';
    setInputMode(mode);
  });
}

for (const button of idEditionButtons) {
  button.addEventListener('click', () => {
    const edition: Edition = button.dataset.value === 'bedrock' ? 'bedrock' : 'java';
    setIdEdition(edition);
  });
}

for (const chip of Array.from(document.querySelectorAll<HTMLButtonElement>('.examples .chip'))) {
  chip.addEventListener('click', () => {
    const edition: Edition = chip.dataset.edition === 'bedrock' ? 'bedrock' : 'java';
    setInputMode('id');
    setIdEdition(edition);
    idInput.value = chip.dataset.value ?? '';
    void runPipeline();
  });
}

idInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') {
    event.preventDefault();
    void runPipeline();
  }
});
runButton.addEventListener('click', () => {
  void runPipeline();
});

/** 取消当前处理：递增 runToken 使管线提前返回，并终止 Worker 中断进行中的体素化。 */
function cancelProcessing(): void {
  if (processingEl.hidden) {
    return;
  }
  runToken += 1;
  voxelClient.dispose();
  setProcessing(false);
  runButton.disabled = false;
  resetFlowSteps();
  byId('result-area').hidden = true;
  setAlert(inputError, 'warn', t('已取消本次处理。'));
}

byId('cancel-btn').addEventListener('click', cancelProcessing);

setupDropzone(byId('structure-drop'), structureFileInput, (file) => {
  void (async () => {
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      pendingFile = { name: file.name, bytes };
      inputError.hidden = true;
      showToast(tr`已读取 ${file.name}（${formatBytes(bytes.length)}）`);
      await runPipeline();
    } catch (error) {
      setAlert(inputError, 'error', tr`读取结构文件失败：${t(errorMessage(error))}`);
    }
  })();
});

structureEditionSelect.addEventListener('change', () => {
  if (inputMode === 'structure' && pendingFile) {
    void runPipeline();
  }
});

byId('ir-filter').addEventListener('input', renderIrPalette);
byId('matched-filter').addEventListener('input', renderMatchedPalette);

for (const button of outputButtons) {
  button.addEventListener('click', () => {
    if (!currentState) {
      return;
    }
    currentState.selectedOutput = button.dataset.output as OutputKind;
    outputMsg.hidden = true;
    applyOutputSelection(currentState);
  });
}
downloadButton.addEventListener('click', () => {
  void handleDownload();
});
outputNameInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') {
    event.preventDefault();
    void handleDownload();
  }
});

for (const button of Array.from(document.querySelectorAll<HTMLButtonElement>('#view-mode .seg'))) {
  button.addEventListener('click', () => {
    const mode = (button.dataset.view ?? 'voxel') as PreviewMode;
    if (currentState) {
      currentState.fullPreview = false;
    }
    void renderPreview(mode);
  });
}
fullPreviewButton.addEventListener('click', () => {
  if (!currentState) {
    return;
  }
  const mode = currentState.viewMode;
  if (mode !== 'matched') {
    return;
  }
  currentState.fullPreview = !currentState.fullPreview;
  void renderPreview(mode);
});
byId<HTMLInputElement>('auto-rotate').addEventListener('change', (event) => {
  viewer?.setAutoRotate((event.target as HTMLInputElement).checked);
});
byId('reset-view').addEventListener('click', () => {
  viewer?.resetView();
});

// ---------------------------------------------------------------------------
// 输入示例：载入内置 .nbt 示例结构（硬编码方块 / 全部方块 / 状态变体）并切到源结构模型预览
// ---------------------------------------------------------------------------

let exampleBusy = false;

async function loadExample(name: string): Promise<void> {
  if (!name || exampleBusy) {
    return;
  }
  exampleBusy = true;
  try {
    setInputMode('structure');
    const response = await fetch(assetUrl(`examples/${name}.nbt`));
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    pendingFile = { name: `${name}.nbt`, bytes };
    inputError.hidden = true;
    showToast(tr`已载入示例：${name}.nbt`);
    await runPipeline();
    if (currentState) {
      currentState.fullPreview = false;
      await renderPreview('source');
      byId('viewer-card').scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  } catch (error) {
    setAlert(inputError, 'error', tr`载入示例失败：${t(errorMessage(error))}`);
  } finally {
    exampleBusy = false;
  }
}

for (const button of Array.from(
  document.querySelectorAll<HTMLButtonElement>('#examples-card [data-example]'),
)) {
  button.addEventListener('click', () => {
    void loadExample(button.dataset.example ?? '');
  });
}

// 示例折叠：输入卡内「原版硬编码方块示例」「更多示例：全部方块与状态变体」
for (const toggle of Array.from(
  document.querySelectorAll<HTMLButtonElement>('#examples-card [data-fold-toggle]'),
)) {
  toggle.addEventListener('click', () => {
    const targetId = toggle.dataset.foldToggle ?? '';
    const body = targetId ? document.getElementById(targetId) : null;
    if (!body) {
      return;
    }
    const open = body.hidden;
    body.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
    toggle.closest('.example-fold')?.classList.toggle('open', open);
  });
}

// ---------------------------------------------------------------------------
// 初始化：登记清理回调（切换语言重建页面时释放 Worker / WebGL），默认载入一个带状态的楼梯方块并自动运行
// ---------------------------------------------------------------------------

activeCleanup = () => {
  runToken += 1;
  previewRunToken += 1;
  voxelClient.dispose();
  viewer?.dispose();
  viewer = null;
};

void loadBlockAtlas().catch(() => undefined);
void loadBlockAtlasImage().then((image) => {
  if (image && currentState) {
    renderMatchedPalette();
  }
});
updateBanStats();
renderBanChips();
setInputMode('id');
setIdEdition('java');
idInput.value = 'minecraft:oak_stairs[facing=east,half=bottom,shape=straight]';
void runPipeline();
}
