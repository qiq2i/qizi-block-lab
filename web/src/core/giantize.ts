/**
 * 统一管线核心：IR 方块 → 体素化（16³ RGB）→ 最近色方块匹配（16³ 完整方块）。
 *
 * 对照 Python 参考实现：
 * - 变体选择：`blockstate_loader.match_variant_key` + `variant_key_to_safe_name`
 * - 体素数据：`[[x, y, z, "RRGGBB"], ...]`，由浏览器 Worker 基于 GBM1 烘焙几何 + 图集体素化
 *   （`core/voxelWorkerClient.ts`；测试中通过 `GiantizeOptions.loadVoxelJson` 注入缓存读取器）
 * - 原版硬编码方块（箱子/潜影盒/旗帜/头颅/铜傀儡雕像/陶罐/潮涌核心/传送门/流体）：
 *   由 `tools/hardcoded_voxels.py` 按烘焙几何 + 图集体素化，变体名为 `state_<下标>`
 *   （与 `core/hardcodedState.ts`、Python `hardcoded_spec.py` 一致）
 * - 最近色匹配：`block_mapper.GiantBlockFactory._match_colors_to_palette`
 *   （候选集 = block_colors ∩ full_blocks ∖ ban_blocks；平方欧氏距离；按候选顺序取先出现者）
 * - 缺失体素 / 变体 → 均匀填充回退（`_build_uniform_fallback`），回退方块为源方块本身。
 *
 * 为便于测试，体素 JSON 的读取通过 `GiantizeOptions` 注入，不在本模块直接 fetch。
 */

import {
  buildColorCandidates,
  hexToRgb,
  voxelJsonToRgb,
  type ColorCandidate,
} from './colorMatch';
import {
  CanonicalBlock,
  StructureGrid,
  formatBlockState,
  type BlockStates,
} from './ir';
import { getHardcodedSafeName } from './hardcodedState';
import { JAVA_TO_BEDROCK_NAME } from './stateMapping';
import { BAN_BLOCKS, BLOCK_COLORS, FULL_BLOCKS, JAVA_VARIANTS } from '../data';

/** 每个巨型方块的边长（16³）。 */
export const GIANT_EDGE = 16;
/** 每个巨型方块的体素数。 */
export const GIANT_VOXELS = GIANT_EDGE ** 3;

export type GiantSourceKind = 'voxel' | 'fallback';

/** 一个 IR 方块（含状态）对应的 16³ 体素化 + 最近色方块匹配结果。 */
export interface GiantBlockModel {
  /** 规范文本（Java id + 属性） */
  key: string;
  shortId: string;
  /** 使用的变体 safe_name（fallback 时为 "uniform"） */
  safeName: string;
  source: GiantSourceKind;
  /** 是否走均匀填充回退（无体素数据） */
  fallback: boolean;
  /** 量化后的 16³ RGB 体素颜色（4096×3，索引顺序 x→y→z） */
  rgb: Uint8Array;
  /** 非空体素数（回退时为 4096） */
  occupied: number;
  /**
   * 每个体素匹配到的方块调色板索引（Uint16，0=空气，其余为 paletteJava 下标）。
   * 索引顺序与 rgb 一致：idx = (x*16 + y)*16 + z。
   */
  matched: Uint16Array;
  /** 本地调色板 Java 名（含 minecraft: 前缀；0 为 minecraft:air） */
  paletteJava: string[];
  /** 本地调色板基岩输出名（含 minecraft: 前缀；snow→snow_block 等修正） */
  paletteBedrock: string[];
  /** 本地调色板方块平均色（用于匹配方块视图） */
  paletteColors: Uint8Array;
  /** 本地调色板每个索引出现次数（0 不计） */
  paletteUsage: number[];
}

/** 聚合统计里的一种匹配方块。 */
export interface MatchedBlockStat {
  /** Java 短 id（无 minecraft: 前缀） */
  id: string;
  javaName: string;
  bedrockName: string;
  count: number;
  rgb: [number, number, number];
}

/** 体素化管线结果（IR + 每个唯一方块的模型 + 全局统计）。 */
export interface GiantizeResult {
  grid: StructureGrid;
  /** 源结构尺寸 */
  sourceSize: [number, number, number];
  /** 巨型化后的尺寸（每轴 ×16） */
  giantSize: [number, number, number];
  /** 源网格每个位置的模型下标（-1 = 空气）；顺序同 grid.blocks */
  cellModelIndex: Int32Array;
  /** 按首次出现顺序排列的唯一模型（每个对应一种规范文本） */
  models: GiantBlockModel[];
  /** 每个模型在源结构中的方块数量 */
  modelCellCounts: number[];
  /** 走均匀填充回退的方块规范文本 */
  fallbackBlocks: string[];
  /** 非空体素总数（= 巨型结构非空气方块总数，回退占 4096） */
  occupiedVoxels: number;
  /** 匹配到的方块种类统计（按数量降序） */
  matchedStats: MatchedBlockStat[];
  /** 源 IR 调色板使用（规范文本 → 数量） */
  sourceUsage: Record<string, number>;
}

export interface GiantizeOptions {
  /** 读取体素 JSON（`[[x,y,z,"RRGGBB"],...]`）；返回 null 表示无模型/空模型 */
  loadVoxelJson: (shortId: string, safeName: string) => Promise<unknown | null>;
  candidates?: readonly ColorCandidate[];
  variants?: Record<string, string[]>;
  /** 每完成一个唯一方块的进度回调 */
  onProgress?: (done: number, total: number, blockText: string) => void;
  /** 让出主线程（UI 更新） */
  onYield?: () => Promise<void>;
}

/** 默认候选方块（block_colors ∩ full_blocks ∖ ban_blocks，301 个）。 */
export const DEFAULT_GIANT_CANDIDATES: readonly ColorCandidate[] = buildColorCandidates(
  BLOCK_COLORS,
  FULL_BLOCKS,
  BAN_BLOCKS,
);

const FALLBACK_COLOR_HEX = '#94a3b8';

function normalizeStates(states: BlockStates): BlockStates {
  const wanted: BlockStates = {};
  for (const [key, value] of Object.entries(states)) {
    wanted[String(key).toLowerCase()] = String(value).toLowerCase();
  }
  return wanted;
}

/** 变体键 → 状态字典（同 adapters.variantKeyToStates）。 */
function parseVariantKey(variantKey: string): BlockStates {
  const states: BlockStates = {};
  if (!variantKey) {
    return states;
  }
  for (const part of variantKey.split(',')) {
    const eq = part.indexOf('=');
    if (eq >= 0) {
      states[part.slice(0, eq).trim()] = part.slice(eq + 1).trim();
    }
  }
  return states;
}

/** 在 Java 变体键列表中找到与 states 最匹配的变体（额外属性忽略；同匹配数取先出现）。 */
export function matchVariantKey(
  variantKeys: readonly string[],
  states: BlockStates,
): string | null {
  const wanted = normalizeStates(states);
  let bestKey: string | null = null;
  let bestCount = -1;
  for (const key of variantKeys) {
    const props = parseVariantKey(key);
    let matches = true;
    let count = 0;
    for (const [prop, value] of Object.entries(props)) {
      count += 1;
      if (wanted[prop] !== value) {
        matches = false;
        break;
      }
    }
    if (matches && count > bestCount) {
      bestKey = key;
      bestCount = count;
    }
  }
  return bestKey;
}

function variantKeyToSafeName(variantKey: string): string {
  if (!variantKey) {
    return 'default';
  }
  return variantKey.replace(/=/g, '_').replace(/,/g, '__');
}

/** 数量化 RGB 浮点数组（4096×3）为 Uint8 预览颜色。 */
function quantizeRgb(raw: Float32Array): Uint8Array {
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) {
    const value = raw[i];
    out[i] = value <= 0 ? 0 : value >= 255 ? 255 : Math.round(value);
  }
  return out;
}

function countOccupied(rgb: Float32Array): number {
  let count = 0;
  for (let i = 0; i < GIANT_VOXELS; i += 1) {
    const offset = i * 3;
    if (rgb[offset] > 0 || rgb[offset + 1] > 0 || rgb[offset + 2] > 0) {
      count += 1;
    }
  }
  return count;
}

/** 解析体素 JSON 为浮点 RGB（4096×3）；空/无效返回 null。 */
export function parseVoxelJsonToFloats(data: unknown): Float32Array | null {
  if (!Array.isArray(data) || data.length === 0) {
    return null;
  }
  const rgb = voxelJsonToRgb(data, GIANT_EDGE);
  return countOccupied(rgb) > 0 ? rgb : null;
}

/** 回退：整块 16³ 填充源方块（显示为其平均色或占位灰）。 */
export function buildFallbackModel(block: CanonicalBlock): GiantBlockModel {
  const shortId = block.shortId;
  const colorHex = BLOCK_COLORS[shortId] ?? FALLBACK_COLOR_HEX;
  const [r, g, b] = hexToRgb(colorHex);
  const rgb = new Uint8Array(GIANT_VOXELS * 3);
  for (let i = 0; i < GIANT_VOXELS; i += 1) {
    rgb[i * 3] = r;
    rgb[i * 3 + 1] = g;
    rgb[i * 3 + 2] = b;
  }
  const matched = new Uint16Array(GIANT_VOXELS).fill(1);
  const bedrockShort = JAVA_TO_BEDROCK_NAME[shortId] ?? shortId;
  const paletteColors = new Uint8Array(6);
  paletteColors[3] = r;
  paletteColors[4] = g;
  paletteColors[5] = b;
  return {
    key: formatBlockState(block),
    shortId,
    safeName: 'uniform',
    source: 'fallback',
    fallback: true,
    rgb,
    occupied: GIANT_VOXELS,
    matched,
    paletteJava: ['minecraft:air', `minecraft:${shortId}`],
    paletteBedrock: ['minecraft:air', `minecraft:${bedrockShort}`],
    paletteColors,
    paletteUsage: [0, GIANT_VOXELS],
  };
}

/**
 * 最近色匹配一个 16³ RGB 模型。
 *
 * 逐体素按 `rgb` 的 x→y→z 顺序扫描；候选按 block_colors 顺序，严格更小才替换
 * （与 numpy argmin 取首个最小值一致）。本地调色板按首次命中顺序建立，
 * 对应 Python `_match_colors_to_palette` 中 `palette_index(name)` 的添加顺序。
 */
export function matchGiantModel(
  block: CanonicalBlock,
  source: GiantSourceKind,
  safeName: string,
  rawRgb: Float32Array,
  candidates: readonly ColorCandidate[],
): GiantBlockModel {
  const rgb = quantizeRgb(rawRgb);
  const matched = new Uint16Array(GIANT_VOXELS);
  const paletteJava: string[] = ['minecraft:air'];
  const paletteBedrock: string[] = ['minecraft:air'];
  const paletteColorList: number[] = [0, 0, 0];
  const candidateToLocal = new Map<number, number>();
  const paletteUsage: number[] = [0];
  let occupied = 0;

  for (let i = 0; i < GIANT_VOXELS; i += 1) {
    const offset = i * 3;
    const r = rawRgb[offset];
    const g = rawRgb[offset + 1];
    const b = rawRgb[offset + 2];
    if (!(r > 0 || g > 0 || b > 0)) {
      continue;
    }
    occupied += 1;
    let bestIndex = 0;
    let bestDist = Number.POSITIVE_INFINITY;
    for (let c = 0; c < candidates.length; c += 1) {
      const cr = candidates[c].rgb[0];
      const cg = candidates[c].rgb[1];
      const cb = candidates[c].rgb[2];
      const dr = r - cr;
      const dg = g - cg;
      const db = b - cb;
      const dist = dr * dr + dg * dg + db * db;
      if (dist < bestDist) {
        bestDist = dist;
        bestIndex = c;
      }
    }
    let local = candidateToLocal.get(bestIndex);
    if (local === undefined) {
      local = paletteJava.length;
      candidateToLocal.set(bestIndex, local);
      const candidate = candidates[bestIndex];
      const bedrockShort = JAVA_TO_BEDROCK_NAME[candidate.id] ?? candidate.id;
      paletteJava.push(`minecraft:${candidate.id}`);
      paletteBedrock.push(`minecraft:${bedrockShort}`);
      paletteColorList.push(candidate.rgb[0], candidate.rgb[1], candidate.rgb[2]);
      paletteUsage.push(0);
    }
    matched[i] = local;
    paletteUsage[local] += 1;
  }

  return {
    key: formatBlockState(block),
    shortId: block.shortId,
    safeName,
    source,
    fallback: false,
    rgb,
    occupied,
    matched,
    paletteJava,
    paletteBedrock,
    paletteColors: Uint8Array.from(paletteColorList),
    paletteUsage,
  };
}

/**
 * 收集一个 IR 网格需要哪些体素变体（供 Web 端按需批量生成）。
 *
 * 与 loadModelForBlock 的变体选择规则一致：硬编码方块使用状态下标 `state_<n>`；
 * 其余按 `JAVA_VARIANTS` + `matchVariantKey` 得到 safe_name。
 */
export function collectVoxelRequests(
  grid: StructureGrid,
  variants: Record<string, string[]> = JAVA_VARIANTS,
): Array<{ id: string; safe: string }> {
  const seen = new Set<string>();
  const requests: Array<{ id: string; safe: string }> = [];
  for (const block of grid.blocks) {
    if (block === null) {
      continue;
    }
    const shortId = block.shortId;
    const hardcodedSafe = getHardcodedSafeName(shortId, block.states);
    if (hardcodedSafe !== null) {
      const key = `${shortId}\u0000${hardcodedSafe}`;
      if (!seen.has(key)) {
        seen.add(key);
        requests.push({ id: shortId, safe: hardcodedSafe });
      }
      continue;
    }
    const variantKeys = variants[shortId];
    if (!variantKeys || variantKeys.length === 0) {
      continue;
    }
    const variantKey = matchVariantKey(variantKeys, block.states);
    if (variantKey === null) {
      continue;
    }
    const safe = variantKeyToSafeName(variantKey);
    const key = `${shortId}\u0000${safe}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    requests.push({ id: shortId, safe });
  }
  return requests;
}

async function loadModelForBlock(
  block: CanonicalBlock,
  options: GiantizeOptions,
  candidates: readonly ColorCandidate[],
  variants: Record<string, string[]>,
): Promise<GiantBlockModel> {
  const shortId = block.shortId;

  // 原版硬编码方块（无模型 JSON）：按状态下标取烘焙几何体素化结果 state_<n>。
  const hardcodedSafe = getHardcodedSafeName(shortId, block.states);
  if (hardcodedSafe !== null) {
    const data = await options.loadVoxelJson(shortId, hardcodedSafe);
    if (data !== null) {
      const rgb = parseVoxelJsonToFloats(data);
      if (rgb !== null) {
        return matchGiantModel(block, 'voxel', hardcodedSafe, rgb, candidates);
      }
    }
    return buildFallbackModel(block);
  }

  const variantKeys = variants[shortId];
  if (variantKeys && variantKeys.length > 0) {
    const variantKey = matchVariantKey(variantKeys, block.states);
    if (variantKey !== null) {
      const safeName = variantKeyToSafeName(variantKey);
      const data = await options.loadVoxelJson(shortId, safeName);
      if (data !== null) {
        const rgb = parseVoxelJsonToFloats(data);
        if (rgb !== null) {
          return matchGiantModel(block, 'voxel', safeName, rgb, candidates);
        }
      }
    }
  }
  return buildFallbackModel(block);
}

/**
 * 执行完整管线：源结构 IR → 每个唯一方块体素化 → 最近色方块匹配 → 统计。
 *
 * 与 Python `main.py mcstructure --save` 使用同一套方块模型与回退规则。
 */
export async function giantizeStructure(
  grid: StructureGrid,
  options: GiantizeOptions,
): Promise<GiantizeResult> {
  const candidates = options.candidates ?? DEFAULT_GIANT_CANDIDATES;
  const variants = options.variants ?? JAVA_VARIANTS;
  const [sizeX, sizeY, sizeZ] = grid.size;
  const volume = sizeX * sizeY * sizeZ;

  // 1. 扫描源网格，按首次出现顺序收集唯一方块，记录每格模型下标。
  const modelByKey = new Map<string, number>();
  const uniqueBlocks: CanonicalBlock[] = [];
  const cellModelIndex = new Int32Array(volume).fill(-1);
  for (let index = 0; index < volume; index += 1) {
    const block = grid.blocks[index];
    if (block === null) {
      continue;
    }
    const text = formatBlockState(block);
    let modelIndex = modelByKey.get(text);
    if (modelIndex === undefined) {
      modelIndex = uniqueBlocks.length;
      modelByKey.set(text, modelIndex);
      uniqueBlocks.push(block);
    }
    cellModelIndex[index] = modelIndex;
  }

  // 2. 逐个唯一方块加载体素 JSON 并匹配。
  const models: GiantBlockModel[] = [];
  const modelCellCounts: number[] = new Array(uniqueBlocks.length).fill(0);
  for (const modelIndex of cellModelIndex) {
    if (modelIndex >= 0) {
      modelCellCounts[modelIndex] += 1;
    }
  }

  for (let i = 0; i < uniqueBlocks.length; i += 1) {
    const block = uniqueBlocks[i];
    const model = await loadModelForBlock(block, options, candidates, variants);
    models.push(model);
    options.onProgress?.(i + 1, uniqueBlocks.length, formatBlockState(block));
    if (options.onYield) {
      await options.onYield();
    }
  }

  // 3. 全局统计。
  const fallbackBlocks = models.filter((m) => m.fallback).map((m) => m.key);
  let occupiedVoxels = 0;
  const matchedMap = new Map<string, MatchedBlockStat>();
  for (let modelIndex = 0; modelIndex < models.length; modelIndex += 1) {
    const model = models[modelIndex];
    const cellCount = modelCellCounts[modelIndex];
    occupiedVoxels += cellCount * model.occupied;
    for (let local = 1; local < model.paletteJava.length; local += 1) {
      const usage = model.paletteUsage[local];
      if (usage <= 0) {
        continue;
      }
      const count = usage * cellCount;
      const javaName = model.paletteJava[local];
      const bedrockName = model.paletteBedrock[local];
      const existing = matchedMap.get(javaName);
      const color: [number, number, number] = [
        model.paletteColors[local * 3],
        model.paletteColors[local * 3 + 1],
        model.paletteColors[local * 3 + 2],
      ];
      if (existing) {
        existing.count += count;
      } else {
        matchedMap.set(javaName, {
          id: javaName.replace(/^minecraft:/, ''),
          javaName,
          bedrockName,
          count,
          rgb: color,
        });
      }
    }
  }
  const matchedStats = Array.from(matchedMap.values()).sort(
    (a, b) => b.count - a.count || a.javaName.localeCompare(b.javaName),
  );

  const giantSize: [number, number, number] = [sizeX * GIANT_EDGE, sizeY * GIANT_EDGE, sizeZ * GIANT_EDGE];
  return {
    grid,
    sourceSize: [sizeX, sizeY, sizeZ],
    giantSize,
    cellModelIndex,
    models,
    modelCellCounts,
    fallbackBlocks,
    occupiedVoxels,
    matchedStats,
    sourceUsage: grid.paletteUsage,
  };
}

// ---------------------------------------------------------------------------
// 3D 预览数据
// ---------------------------------------------------------------------------

export type PreviewMode = 'source' | 'voxel' | 'matched';

export interface PreviewData {
  mode: PreviewMode;
  /** 点中心坐标（方块坐标系，单位=1 个体素，y 向上） */
  positions: Float32Array;
  /** RGB 0..1 */
  colors: Float32Array;
  count: number;
  /** 该模式实际总点数（抽样前） */
  totalPoints: number;
  sampled: boolean;
  /** 场景包围盒（[0, size]） */
  boundsSize: [number, number, number];
  /** 点的世界尺寸（用于点着色器） */
  voxelSize: number;
}

const MAX_PREVIEW_POINTS = 650_000;

/**
 * 贴图立方体（匹配方块 / 源结构）默认预览上限。
 * 每个方块是 6 面立方体（12 三角形），远重于 1 个点，默认抽样保证交互流畅；
 * 用户可点击「完整展示」渲染全部（上限 MAX_FULL_TEXTURED_PREVIEW）。
 */
export const TEXTURED_PREVIEW_POINTS = 100_000;

/** 完整贴图渲染的安全上限（超过时禁止完整展示，避免浏览器卡死）。 */
export const MAX_FULL_TEXTURED_PREVIEW = 2_000_000;

/**
 * 生成三维预览点数据。
 *
 * - source：源结构每个非空气方块一个点（按方块平均色着色）；
 * - voxel：每个源方块展开为 16³ 的原始 RGB 体素颜色；
 * - matched：每个源方块展开为 16³ 的最近色匹配方块颜色。
 *
 * 点数超过上限时按固定步长均匀抽样，保证浏览器流畅。
 */
export function buildPreviewData(
  result: GiantizeResult,
  mode: PreviewMode,
  maxPoints: number = MAX_PREVIEW_POINTS,
): PreviewData {
  const [sx, sy, sz] = result.sourceSize;
  const [gx, gy, gz] = result.giantSize;

  if (mode === 'source') {
    const total = result.grid.voxelCount;
    const positions = new Float32Array(total * 3);
    const colors = new Float32Array(total * 3);
    let out = 0;
    for (let index = 0; index < result.grid.blocks.length; index += 1) {
      const block = result.grid.blocks[index];
      if (block === null) {
        continue;
      }
      const z = index % sz;
      const rest = (index - z) / sz;
      const y = rest % sy;
      const x = (rest - y) / sy;
      positions[out * 3] = x + 0.5;
      positions[out * 3 + 1] = y + 0.5;
      positions[out * 3 + 2] = z + 0.5;
      const hex = BLOCK_COLORS[block.shortId] ?? FALLBACK_COLOR_HEX;
      const [r, g, b] = hexToRgb(hex);
      colors[out * 3] = r / 255;
      colors[out * 3 + 1] = g / 255;
      colors[out * 3 + 2] = b / 255;
      out += 1;
    }
    return {
      mode,
      positions,
      colors,
      count: total,
      totalPoints: total,
      sampled: false,
      boundsSize: [sx, sy, sz],
      voxelSize: 1,
    };
  }

  const total = result.occupiedVoxels;
  const stride = total > maxPoints ? Math.ceil(total / maxPoints) : 1;
  const expected = Math.ceil(total / stride);
  const positions = new Float32Array(expected * 3);
  const colors = new Float32Array(expected * 3);
  let emitted = 0;
  let occIndex = 0;

  for (let index = 0; index < result.grid.blocks.length; index += 1) {
    const modelIndex = result.cellModelIndex[index];
    if (modelIndex < 0) {
      continue;
    }
    const model = result.models[modelIndex];
    const z = index % sz;
    const rest = (index - z) / sz;
    const y = rest % sy;
    const x = (rest - y) / sy;
    const baseX = x * GIANT_EDGE;
    const baseY = y * GIANT_EDGE;
    const baseZ = z * GIANT_EDGE;
    const { matched, rgb, paletteColors } = model;
    for (let i = 0; i < GIANT_VOXELS; i += 1) {
      const local = matched[i];
      if (local === 0) {
        continue;
      }
      if (occIndex % stride === 0 && emitted < expected) {
        const lx = i >> 8;
        const ly = (i >> 4) & 15;
        const lz = i & 15;
        positions[emitted * 3] = baseX + lx + 0.5;
        positions[emitted * 3 + 1] = baseY + ly + 0.5;
        positions[emitted * 3 + 2] = baseZ + lz + 0.5;
        if (mode === 'voxel') {
          colors[emitted * 3] = rgb[i * 3] / 255;
          colors[emitted * 3 + 1] = rgb[i * 3 + 1] / 255;
          colors[emitted * 3 + 2] = rgb[i * 3 + 2] / 255;
        } else {
          colors[emitted * 3] = paletteColors[local * 3] / 255;
          colors[emitted * 3 + 1] = paletteColors[local * 3 + 1] / 255;
          colors[emitted * 3 + 2] = paletteColors[local * 3 + 2] / 255;
        }
        emitted += 1;
      }
      occIndex += 1;
    }
  }

  return {
    mode,
    positions: positions.subarray(0, emitted * 3),
    colors: colors.subarray(0, emitted * 3),
    count: emitted,
    totalPoints: total,
    sampled: stride > 1,
    boundsSize: [gx, gy, gz],
    voxelSize: 1,
  };
}
// ---------------------------------------------------------------------------
// 匹配方块：Minecraft 贴图实例数据（三维预览）
// ---------------------------------------------------------------------------

/** 方块短 id → 六面 tile 索引（顺序 east, west, up, down, south, north） */
export type FaceTileLookup = (shortId: string) => readonly [number, number, number, number, number, number];

export interface MatchedTextureData {
  /** 每个匹配方块的体素中心坐标 */
  positions: Float32Array;
  /** 前三面 tile：east(+X), west(-X), up(+Y) */
  tileA: Float32Array;
  /** 后三面 tile：down(-Y), south(+Z), north(-Z) */
  tileB: Float32Array;
  count: number;
  totalPoints: number;
  sampled: boolean;
  boundsSize: [number, number, number];
}

/**
 * 生成「匹配方块」三维预览的贴图实例数据（每个匹配后的方块一个立方体）。
 *
 * 坐标与体素 RGB 视图一一对应（同一个匹配结果的位置），点数为匹配后的方块数
 * （回退模型为 4096 格/源方块）；超过上限时按固定步长均匀抽样。
 */
export function buildMatchedTextureData(
  result: GiantizeResult,
  lookupTiles: FaceTileLookup,
  maxPoints: number = TEXTURED_PREVIEW_POINTS,
): MatchedTextureData {
  const [, sy, sz] = result.sourceSize;
  const [gx, gy, gz] = result.giantSize;
  const total = result.occupiedVoxels;
  const stride = total > maxPoints ? Math.ceil(total / maxPoints) : 1;
  const expected = Math.ceil(total / stride);
  const positions = new Float32Array(expected * 3);
  const tileA = new Float32Array(expected * 3);
  const tileB = new Float32Array(expected * 3);

  const modelTiles: Array<Array<readonly [number, number, number, number, number, number]>> =
    result.models.map((model) => {
      const tiles: Array<readonly [number, number, number, number, number, number]> = [];
      for (let local = 0; local < model.paletteJava.length; local += 1) {
        const short = model.paletteJava[local].replace(/^minecraft:/, '');
        tiles.push(lookupTiles(short));
      }
      return tiles;
    });

  let emitted = 0;
  let occIndex = 0;
  for (let index = 0; index < result.grid.blocks.length; index += 1) {
    const modelIndex = result.cellModelIndex[index];
    if (modelIndex < 0) {
      continue;
    }
    const model = result.models[modelIndex];
    const tiles = modelTiles[modelIndex];
    const z = index % sz;
    const rest = (index - z) / sz;
    const y = rest % sy;
    const x = (rest - y) / sy;
    const baseX = x * GIANT_EDGE;
    const baseY = y * GIANT_EDGE;
    const baseZ = z * GIANT_EDGE;
    const { matched } = model;
    for (let i = 0; i < GIANT_VOXELS; i += 1) {
      const local = matched[i];
      if (local === 0) {
        continue;
      }
      if (occIndex % stride === 0 && emitted < expected) {
        const lx = i >> 8;
        const ly = (i >> 4) & 15;
        const lz = i & 15;
        positions[emitted * 3] = baseX + lx + 0.5;
        positions[emitted * 3 + 1] = baseY + ly + 0.5;
        positions[emitted * 3 + 2] = baseZ + lz + 0.5;
        const tile = tiles[local];
        tileA[emitted * 3] = tile[0];
        tileA[emitted * 3 + 1] = tile[1];
        tileA[emitted * 3 + 2] = tile[2];
        tileB[emitted * 3] = tile[3];
        tileB[emitted * 3 + 1] = tile[4];
        tileB[emitted * 3 + 2] = tile[5];
        emitted += 1;
      }
      occIndex += 1;
    }
  }

  return {
    positions: positions.subarray(0, emitted * 3),
    tileA: tileA.subarray(0, emitted * 3),
    tileB: tileB.subarray(0, emitted * 3),
    count: emitted,
    totalPoints: total,
    sampled: stride > 1,
    boundsSize: [gx, gy, gz],
  };
}

/** 源结构方块（带状态）→ 六面 tile 索引（顺序 east, west, up, down, south, north） */
export type StatefulFaceTileLookup = (
  shortId: string,
  states: BlockStates,
) => readonly [number, number, number, number, number, number];

/**
 * 生成「源结构」三维预览的贴图实例数据（每个源结构方块一个 Minecraft 贴图立方体）。
 *
 * 与 `buildPreviewData(result, 'source')` 位置一致（源网格方块中心），按方块状态选择贴图，
 * 超过默认上限时按固定步长均匀抽样；传入 `Infinity` 可生成完整数据。
 */
export function buildSourceTextureData(
  result: GiantizeResult,
  lookupTiles: StatefulFaceTileLookup,
  maxPoints: number = TEXTURED_PREVIEW_POINTS,
): MatchedTextureData {
  const [sx, sy, sz] = result.sourceSize;
  const total = result.grid.voxelCount;
  const stride = total > maxPoints ? Math.ceil(total / maxPoints) : 1;
  const expected = Math.ceil(total / stride);
  const positions = new Float32Array(expected * 3);
  const tileA = new Float32Array(expected * 3);
  const tileB = new Float32Array(expected * 3);

  let emitted = 0;
  let occIndex = 0;
  for (let index = 0; index < result.grid.blocks.length; index += 1) {
    const block = result.grid.blocks[index];
    if (block === null) {
      continue;
    }
    if (occIndex % stride === 0 && emitted < expected) {
      const z = index % sz;
      const rest = (index - z) / sz;
      const y = rest % sy;
      const x = (rest - y) / sy;
      positions[emitted * 3] = x + 0.5;
      positions[emitted * 3 + 1] = y + 0.5;
      positions[emitted * 3 + 2] = z + 0.5;
      const tile = lookupTiles(block.shortId, block.states);
      tileA[emitted * 3] = tile[0];
      tileA[emitted * 3 + 1] = tile[1];
      tileA[emitted * 3 + 2] = tile[2];
      tileB[emitted * 3] = tile[3];
      tileB[emitted * 3 + 1] = tile[4];
      tileB[emitted * 3 + 2] = tile[5];
      emitted += 1;
    }
    occIndex += 1;
  }

  return {
    positions: positions.subarray(0, emitted * 3),
    tileA: tileA.subarray(0, emitted * 3),
    tileB: tileB.subarray(0, emitted * 3),
    count: emitted,
    totalPoints: total,
    sampled: stride > 1,
    boundsSize: [sx, sy, sz],
  };
}
