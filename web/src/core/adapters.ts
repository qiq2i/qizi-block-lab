/**
 * Java / 基岩版 ↔ 统一 IR（以 Java 版命名为主）适配层。
 *
 * 移植自 Python `giant_block/adapters.py`：
 * - 单个方块 id：`blockIdToCanonical(id, edition)`（Java / 基岩/网易旧名均可）
 * - 结构文件：`parseStructure` / `serializeStructure`，支持 Java .nbt 与基岩 .mcstructure
 * - 基岩方块（name+states+aux）→ CanonicalBlock（Java id + Java 状态），
 *   以及反向（当前仅无状态方块与 <color>_bed，带状态的 Java→基岩映射尚未实现）
 */

import {
  BED_COLOR_NAMES,
  BEDROCK_TO_JAVA_LOOKUP,
  JAVA_TO_BEDROCK_NAME,
  computeSafeName,
  renameForLookup,
  resolveSourceName,
  type Position,
} from './stateMapping';
import {
  CanonicalBlock,
  StructureGrid,
  formatBlockState,
  normalizeBlockId,
  parseBlockState,
  type BlockStates,
} from './ir';
import { bedrockStatesToJava, getHardcodedStateKeys } from './hardcodedState';
import { parseJavaStructure, writeJavaStructure } from './javaStructure';
import { parseMcstructure, serializeMcstructure } from './mcstructure';
import { createSourceStructure, type SourceBlock, type SourceStructure } from './source';
import { BAN_BLOCKS, BLOCK_COLORS, FULL_BLOCKS, JAVA_VARIANTS } from '../data';

export const EDITION_JAVA = 'java';
export const EDITION_BEDROCK = 'bedrock';
export type Edition = typeof EDITION_JAVA | typeof EDITION_BEDROCK;

/** 文件扩展名约定。 */
export const JAVA_STRUCTURE_SUFFIX = '.nbt';
export const BEDROCK_STRUCTURE_SUFFIX = '.mcstructure';

/** 适配层上下文：完整方块集合 + Java 变体键数据。 */
export interface IrContext {
  fullBlocks: ReadonlySet<string>;
  variants: Record<string, string[]>;
}

/** 基岩硬编码方块名 → Java 规范名（仅名称不同的情况，与 Python 一致）。 */
const BEDROCK_HARDCODED_JAVA_NAMES: Record<string, string> = {
  'minecraft:undyed_shulker_box': 'minecraft:shulker_box',
  'minecraft:flowing_water': 'minecraft:water',
  'minecraft:flowing_lava': 'minecraft:lava',
};

/** 默认上下文（使用 Web 内置数据包）。 */
export const DEFAULT_IR_CONTEXT: IrContext = {
  fullBlocks: FULL_BLOCKS,
  variants: JAVA_VARIANTS,
};

/** 把版本字符串归一为 ``java`` / ``bedrock``。 */
export function normalizeEdition(edition: string): Edition {
  const value = edition.trim().toLowerCase();
  if (value === EDITION_JAVA || value === 'je') {
    return EDITION_JAVA;
  }
  if (value === EDITION_BEDROCK || value === 'be') {
    return EDITION_BEDROCK;
  }
  throw new Error(`未知版本: ${edition}（可选 java / bedrock）`);
}

/** 按文件名后缀识别结构版本；无法识别返回 null。 */
export function detectEdition(fileName: string): Edition | null {
  const lower = fileName.trim().toLowerCase();
  if (lower.endsWith(BEDROCK_STRUCTURE_SUFFIX)) {
    return EDITION_BEDROCK;
  }
  if (lower.endsWith(JAVA_STRUCTURE_SUFFIX)) {
    return EDITION_JAVA;
  }
  return null;
}

// ---------------------------------------------------------------------------
// 单个方块 id
// ---------------------------------------------------------------------------

/** 基岩（含网易旧命名）方块 id → Java id。 */
export function bedrockIdToJavaId(blockId: string): string {
  const name = normalizeBlockId(blockId);
  const official = resolveSourceName(name);
  let renamed = renameForLookup(official, '');
  renamed = BEDROCK_TO_JAVA_LOOKUP[renamed] ?? renamed;
  renamed = BEDROCK_HARDCODED_JAVA_NAMES[renamed] ?? renamed;
  return normalizeBlockId(renamed);
}

/** Java 方块 id → 官方基岩方块 id（仅名称）。 */
export function javaIdToBedrockId(blockId: string): string {
  const javaName = normalizeBlockId(blockId).replace(/^minecraft:/, '');
  return `minecraft:${JAVA_TO_BEDROCK_NAME[javaName] ?? javaName}`;
}

/** 单个方块 id（Java 可带 [prop=val,...]；基岩无属性）→ IR。 */
export function blockIdToCanonical(blockId: string, edition: string = EDITION_JAVA): CanonicalBlock {
  const kind = normalizeEdition(edition);
  if (kind === EDITION_JAVA) {
    return parseBlockState(blockId);
  }
  return new CanonicalBlock(bedrockIdToJavaId(blockId));
}

// ---------------------------------------------------------------------------
// Java blockstate 变体反查（对应 adapters._states_for_java_variant）
// ---------------------------------------------------------------------------

const variantMapCache = new WeakMap<object, Map<string, Map<string, BlockStates>>>();

/** 变体键 → safe_name（`=`→`_`，`,`→`__`；空键为 default）。 */
export function variantKeyToSafeName(variantKey: string): string {
  if (!variantKey) {
    return 'default';
  }
  return variantKey.replace(/=/g, '_').replace(/,/g, '__');
}

/** 变体键 → 状态字典（如 `facing=east,half=bottom`）。 */
export function variantKeyToStates(variantKey: string): BlockStates {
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

function variantStatesForBlock(
  variants: Record<string, string[]>,
  shortId: string,
): Map<string, BlockStates> {
  let byBlock = variantMapCache.get(variants);
  if (!byBlock) {
    byBlock = new Map();
    variantMapCache.set(variants, byBlock);
  }
  let safeMap = byBlock.get(shortId);
  if (!safeMap) {
    safeMap = new Map();
    for (const key of variants[shortId] ?? []) {
      const safeName = variantKeyToSafeName(key);
      // Python 按变体键顺序取第一个匹配项
      if (!safeMap.has(safeName)) {
        safeMap.set(safeName, variantKeyToStates(key));
      }
    }
    byBlock.set(shortId, safeMap);
  }
  return safeMap;
}

/** 由 (java_id, safe_name) 反查规范 Java 状态（对应 Python `_states_for_java_variant`）。 */
export function statesForJavaVariant(
  javaId: string,
  safeName: string,
  variants: Record<string, string[]> = JAVA_VARIANTS,
): BlockStates {
  const shortId = javaId.replace(/^minecraft:/, '');
  const found = variantStatesForBlock(variants, shortId).get(safeName);
  return found ? { ...found } : {};
}

// ---------------------------------------------------------------------------
// 基岩方块 → IR
// ---------------------------------------------------------------------------

/** 把基岩原始方块（name+states+aux）转为 IR 方块（Java id + Java 状态）。 */
export function canonicalFromBedrockBlock(
  block: SourceBlock,
  structure?: SourceStructure | null,
  position?: Position | null,
  ctx: IrContext = DEFAULT_IR_CONTEXT,
): CanonicalBlock {
  const official = resolveSourceName(block.name);
  const safeName = computeSafeName(
    official,
    block.states,
    structure,
    position,
    ctx.fullBlocks,
    block.aux,
  );
  let javaId = renameForLookup(official, safeName, block.states, block.aux);
  javaId = BEDROCK_TO_JAVA_LOOKUP[javaId] ?? javaId;
  javaId = BEDROCK_HARDCODED_JAVA_NAMES[javaId] ?? javaId;
  javaId = normalizeBlockId(javaId);
  const shortId = javaId.replace(/^minecraft:/, '');
  let states: BlockStates;
  if (getHardcodedStateKeys(shortId) !== null) {
    // 基岩硬编码方块（blockstate 只有单个 "" 变体）直接按基岩状态恢复 Java 朝向/姿态/液面
    states = bedrockStatesToJava(shortId, block.states, block.aux);
  } else {
    states = statesForJavaVariant(javaId, safeName, ctx.variants);
  }
  return new CanonicalBlock(javaId, states);
}

/** 把解析后的基岩结构网格转为统一 IR 网格（连接判定使用真实邻接）。 */
export function bedrockStructureToIr(
  raw: SourceStructure,
  ctx: IrContext = DEFAULT_IR_CONTEXT,
): StructureGrid {
  const [sizeX, sizeY, sizeZ] = raw.size;
  const blocks: (CanonicalBlock | null)[] = [];
  for (let x = 0; x < sizeX; x += 1) {
    for (let y = 0; y < sizeY; y += 1) {
      for (let z = 0; z < sizeZ; z += 1) {
        const source = raw.getBlock(x, y, z);
        if (source === null) {
          blocks.push(null);
        } else {
          blocks.push(canonicalFromBedrockBlock(source, raw, [x, y, z], ctx));
        }
      }
    }
  }
  return new StructureGrid([sizeX, sizeY, sizeZ], blocks);
}

// ---------------------------------------------------------------------------
// IR → 基岩方块
// ---------------------------------------------------------------------------

/**
 * 把 IR 方块转为基岩原始方块。
 *
 * 目前支持无状态方块（含 `snow→snow_block` 名称修正）与无状态的
 * `<color>_bed` → `bed` + 颜色 aux；带 Java 状态的方块抛错（反向状态映射未实现，
 * 与 Python 参考实现保持一致）。
 */
export function canonicalToBedrockSource(block: CanonicalBlock): SourceBlock {
  if (Object.keys(block.states).length > 0) {
    throw new Error(`带有方块状态的 Java→基岩版映射尚未实现: ${formatBlockState(block)}`);
  }
  const short = block.shortId;
  if (short.endsWith('_bed')) {
    const color = short.slice(0, -'_bed'.length);
    const colorIndex = BED_COLOR_NAMES.indexOf(color);
    if (colorIndex >= 0) {
      return { name: 'minecraft:bed', states: {}, aux: colorIndex * 16 };
    }
  }
  return { name: javaIdToBedrockId(block.blockId), states: {}, aux: 0 };
}

/** 把 IR 网格转为基岩原始结构网格（带状态的方块会抛错）。 */
export function irToBedrockStructure(grid: StructureGrid): SourceStructure {
  const blocks = grid.blocks.map((block) =>
    block === null ? null : canonicalToBedrockSource(block),
  );
  return createSourceStructure([grid.size[0], grid.size[1], grid.size[2]], blocks);
}

// ---------------------------------------------------------------------------
// 结构文件读写
// ---------------------------------------------------------------------------

/** 解析结构文件字节为 IR 网格。 */
export function parseStructure(
  bytes: Uint8Array,
  edition: Edition,
  ctx: IrContext = DEFAULT_IR_CONTEXT,
): StructureGrid {
  if (edition === EDITION_JAVA) {
    return parseJavaStructure(bytes);
  }
  return bedrockStructureToIr(parseMcstructure(bytes), ctx);
}

/** 把 IR 网格序列化为结构文件字节（Java 为 gzip 大端 NBT，基岩为小端 NBT）。 */
export function serializeStructure(grid: StructureGrid, edition: Edition): Uint8Array {
  if (edition === EDITION_JAVA) {
    return writeJavaStructure(grid);
  }
  return serializeMcstructure(irToBedrockStructure(grid));
}

/** 颜色匹配所需数据 + 完整方块集合（供 UI 构建调色板）。 */
export interface PaletteSource {
  blockColors: Record<string, string>;
  fullBlocks: ReadonlySet<string>;
  banBlocks: ReadonlySet<string>;
}

export const DEFAULT_PALETTE_SOURCE: PaletteSource = {
  blockColors: BLOCK_COLORS,
  fullBlocks: FULL_BLOCKS,
  banBlocks: BAN_BLOCKS,
};
