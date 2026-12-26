/**
 * Java 版 26.3（DataVersion 5023）世界存档生成：巨型结构 → Anvil 区域文件 + level.dat。
 *
 * 对照 26.1+ 世界目录新布局（26.3 沿用）：
 * - `level.dat`（gzip NBT，根 `Data` + `DataVersion`）：Version{Id:5023,Name:"26.3"}、
 *   `spawn.dimension/pos/yaw/pitch`、`difficulty_settings`、`DataPacks` 等；
 * - `dimensions/minecraft/overworld/region/r.X.Z.mca`：Anvil 区域文件（8KiB 头 + 4KiB 扇区，
 *   区块 payload = 大端长度 + zlib 压缩的区块 NBT）；
 * - `data/minecraft/world_gen_settings.dat`（gzip NBT：seed + 三个维度定义；
 *   主世界为 `minecraft:flat` 原版超平坦：bedrock×1 + dirt×2 + grass_block×1，无特征/湖泊/结构）；
 * - `session.lock`（E2 98 83）。
 *
 * 区块生成与超平坦对齐：
 * - 巨型结构基座位于 y=-60（原版 4 层超平坦地面 y=-64..-61 之上，脚踩 y=-60），
 *   每个源方块层 16 格高会跨两个 section（高 12 行在下层 section、顶 4 行落到上一层）；
 * - 最底层 section（Y=-4）局部 y=0..3 固定铺 4 层超平坦地面，模型从局部 y=4 开始；
 *   模型 voxel 优先于地面，生成的超平坦只作用于未写入区块，且层定义与这里完全一致；
 * - 导出的区块全部写满 24 个 section 且 `Status="minecraft:full"`（含缺失 section 用空气补齐），
 *   补齐 26.3 区块字段（PostProcessing / structures / block_ticks / fluid_ticks / 四张 Heightmaps），
 *   调色板无属性方块按原版写字符串，避免客户端/生成器把区块当作未完成而重生成覆盖模型；
 * - 区块 NBT（26.3）：DataVersion、xPos/zPos/yPos、Status="minecraft:full"、sections
 *   （Y byte、block_states{palette,data}、biomes{palette}）、Heightmaps（9bit × 256，37 longs）。
 *   `block_states.data` 按 YZX（x 最快）位打包，最小 4 bit，每个 long 内不跨项；单元素调色板省略 data。
 */

import { zipSync, zlibSync } from 'fflate';
import type { GiantBlockModel, GiantizeResult } from './giantize';
import {
  TAG_COMPOUND,
  TAG_END,
  TAG_INT,
  TAG_INT_ARRAY,
  TAG_LIST,
  TAG_LONG_ARRAY,
  TAG_STRING,
  gzipBytes,
  serializeNbt,
  tagByte,
  tagCompound,
  tagFloat,
  tagInt,
  tagList,
  tagLong,
  tagString,
  type NbtCompound,
  type NbtTag,
} from './nbt';

export const JAVA_WORLD_DATA_VERSION = 5023;
export const JAVA_WORLD_VERSION_NAME = '26.3';
export const JAVA_WORLD_SERIES = 'main';
export const JAVA_WORLD_FORMAT_VERSION = 19133;
export const JAVA_WORLD_MIN_Y = -64;
export const JAVA_WORLD_MIN_SECTION_Y = -4;
export const JAVA_WORLD_SECTION_COUNT = 24;
export const JAVA_WORLD_CHUNK_SIZE = 16;
export const JAVA_WORLD_SECTION_SIZE = 4096;

/** 主世界最底层 4 层超平坦地面（与基岩版存档 FLAT_GROUND_BLOCKS 一致）。 */
export const FLAT_GROUND_LAYERS: readonly string[] = [
  'minecraft:bedrock',
  'minecraft:dirt',
  'minecraft:dirt',
  'minecraft:grass_block',
];

/** 结构基座世界 Y：经典 4 层超平坦地面之上（y=-64..-61 为地面，模型从 y=-60 起）。 */
export const JAVA_WORLD_STRUCTURE_BASE_Y =
  JAVA_WORLD_MIN_Y + FLAT_GROUND_LAYERS.length;

/** 基座上移 4 格后，源结构最高可占的 section 数（世界高度 24 个 section 减地面占位）。 */
export const JAVA_WORLD_MAX_SOURCE_SECTIONS = JAVA_WORLD_SECTION_COUNT - 1;

/** 浏览器内 Java 存档源结构格数上限（与基岩版存档一致）。 */
export const MAX_JAVA_SAVE_SOURCE_VOLUME = 20_000;
/** 浏览器内 Java 存档巨型体积上限（覆盖 jxfk_ck1 的 10.09M 格）。 */
export const MAX_JAVA_SAVE_GIANT_VOLUME = 12_000_000;

const REGION_HEADER_BYTES = 8192;
const SECTOR_BYTES = 4096;
const CHUNK_SECTION_EDGE = 16;

export interface JavaWorldBuildOptions {
  /** level.dat 的 LevelName（如「巨大化fish1」） */
  levelName: string;
  /** zip 内世界文件夹名（解压到 .minecraft/saves 后的目录名） */
  folderName: string;
  /** 世界种子（默认 0） */
  seed?: bigint | number;
  /** 生成进度回调（按区块） */
  onProgress?: (doneChunks: number, totalChunks: number) => void;
  /** 让出主线程 */
  onYield?: () => Promise<void>;
  /** 时间戳毫秒（测试固定用；默认 Date.now） */
  nowMs?: number;
}

export interface BuiltJavaWorld {
  /** 世界目录内文件（相对路径 → 字节，不含 zip 外层文件夹） */
  files: Record<string, Uint8Array>;
  /** 可直接解压到 .minecraft/saves 的 zip（含外层世界文件夹） */
  zipBytes: Uint8Array;
  levelDatBytes: Uint8Array;
  chunkCount: number;
  regionCount: number;
  sectionCount: number;
  spawn: [number, number, number];
}

/** YZX 顺序的 section 数据与调色板（供单个 section 写出）。 */
interface SectionTemplate {
  /** section 调色板方块名（0 为 minecraft:air） */
  palette: string[];
  /** YZX 顺序 4096 索引的位打包 long 数组（单元素调色板省略） */
  data?: bigint[];
  /** 每列（x + 16z）最高非空气局部 y+1；0 表示整列空气 */
  topByColumn: Uint16Array;
}

function tagLongArray(values: bigint[]): NbtTag {
  return { type: TAG_LONG_ARRAY, value: values };
}

function tagIntArray(values: number[]): NbtTag {
  return { type: TAG_INT_ARRAY, value: values };
}

/**
 * 按 YZX 顺序（x 最快）打包 4096 个调色板索引，规则同 Java 区块 section：
 * bpe = max(4, ceil(log2(paletteSize)))，每 long 容纳 floor(64/bpe) 项，不跨 long。
 */
export function packBlockStateIndices(values: Uint16Array, paletteSize: number): bigint[] {
  if (paletteSize <= 1) {
    return [];
  }
  const bpe = Math.max(4, 32 - Math.clz32(paletteSize - 1));
  const perLong = Math.floor(64 / bpe);
  const longCount = Math.ceil(JAVA_WORLD_SECTION_SIZE / perLong);
  const words = new Uint32Array(longCount * 2);
  for (let i = 0; i < JAVA_WORLD_SECTION_SIZE; i += 1) {
    const value = values[i];
    if (value === 0) {
      continue;
    }
    const wordIndex = Math.floor(i / perLong);
    const bitOffset = (i % perLong) * bpe;
    const base = wordIndex * 2;
    if (bitOffset < 32) {
      words[base] = (words[base] | (value << bitOffset)) >>> 0;
      if (bitOffset + bpe > 32) {
        words[base + 1] = (words[base + 1] | (value >>> (32 - bitOffset))) >>> 0;
      }
    } else {
      words[base + 1] = (words[base + 1] | (value << (bitOffset - 32))) >>> 0;
    }
  }
  const longs: bigint[] = new Array(longCount);
  for (let i = 0; i < longCount; i += 1) {
    const combined = (BigInt(words[i * 2 + 1]) << 32n) | BigInt(words[i * 2]);
    longs[i] = BigInt.asIntN(64, combined);
  }
  return longs;
}

/** 高度图打包：256 项 × 9 bit，每 long 7 项，共 37 longs（i = x + 16z，x 最快）。 */
export function packHeightmap(values: Uint16Array): bigint[] {
  const longs: bigint[] = [];
  for (let word = 0; word < 37; word += 1) {
    let acc = 0n;
    for (let slot = 0; slot < 7; slot += 1) {
      const index = word * 7 + slot;
      if (index >= 256) {
        break;
      }
      acc |= BigInt(values[index] & 0x1ff) << BigInt(slot * 9);
    }
    longs.push(BigInt.asIntN(64, acc));
  }
  return longs;
}

/** 全空气 section 模板（24 个 section 全写出时复用于未占用的高层）。 */
const EMPTY_SECTION_TEMPLATE: SectionTemplate = {
  palette: ['minecraft:air'],
  topByColumn: new Uint16Array(256),
};

/**
 * 组装一个区块 section（按世界 Y 对齐）：
 * - `ground`：最底层 section 的本地 y=0..3 铺 4 层超平坦地面（y=-64..-61）；
 * - `lowerModel`：源层 s 的模型，占本地 y=4..15（模型 my=0..11，世界 y=-60 起）；
 * - `upperModel`：源层 s-1 的模型顶部，占本地 y=0..3（模型 my=12..15）。
 * 模型 voxel 始终覆盖地面；调色板 0 固定为空气，其余按首次出现顺序合并。
 */
function buildChunkSection(
  result: GiantizeResult,
  lowerModelIndex: number,
  upperModelIndex: number,
  ground: boolean,
): SectionTemplate {
  const palette: string[] = ['minecraft:air'];
  const nameToIndex = new Map<string, number>([['minecraft:air', 0]]);
  const ensureName = (name: string): number => {
    const existing = nameToIndex.get(name);
    if (existing !== undefined) {
      return existing;
    }
    const index = palette.length;
    palette.push(name);
    nameToIndex.set(name, index);
    return index;
  };

  const groundIndices: number[] | null = ground
    ? FLAT_GROUND_LAYERS.map((name) => ensureName(name))
    : null;

  const addModelMapping = (modelIndex: number): Uint16Array | null => {
    if (modelIndex < 0) {
      return null;
    }
    const model: GiantBlockModel | undefined = result.models[modelIndex];
    if (!model) {
      return null;
    }
    if (model.paletteJava[0] !== 'minecraft:air') {
      throw new Error('模型调色板第 0 项必须是 minecraft:air');
    }
    const map = new Uint16Array(model.paletteJava.length);
    for (let local = 1; local < model.paletteJava.length; local += 1) {
      map[local] = ensureName(model.paletteJava[local]);
    }
    return map;
  };

  const upperMap = addModelMapping(upperModelIndex);
  const lowerMap = addModelMapping(lowerModelIndex);
  const topByColumn = new Uint16Array(256);
  if (palette.length === 1) {
    return { palette, topByColumn };
  }

  // Java section 索引顺序 YZX：i = ly*256 + lz*16 + lx
  const values = new Uint16Array(JAVA_WORLD_SECTION_SIZE);
  if (groundIndices) {
    for (let ly = 0; ly < groundIndices.length; ly += 1) {
      values.fill(groundIndices[ly], ly << 8, (ly + 1) << 8);
    }
  }

  const fillModelRows = (
    modelIndex: number,
    map: Uint16Array | null,
    modelStartY: number,
    localStartY: number,
    rows: number,
  ): void => {
    if (modelIndex < 0 || !map) {
      return;
    }
    const model = result.models[modelIndex] as GiantBlockModel | undefined;
    if (!model) {
      return;
    }
    const matched = model.matched;
    for (let row = 0; row < rows; row += 1) {
      const my = modelStartY + row;
      const ly = localStartY + row;
      const outRow = ly << 8;
      for (let lz = 0; lz < CHUNK_SECTION_EDGE; lz += 1) {
        const outBase = outRow | (lz << 4);
        for (let lx = 0; lx < CHUNK_SECTION_EDGE; lx += 1) {
          // 模型 matched 索引顺序 x→y→z：(x*16 + y)*16 + z
          const local = matched[(lx << 8) | (my << 4) | lz];
          values[outBase | lx] = map[local];
        }
      }
    }
  };

  fillModelRows(upperModelIndex, upperMap, 12, 0, 4);
  fillModelRows(lowerModelIndex, lowerMap, 0, 4, 12);

  for (let column = 0; column < 256; column += 1) {
    const lx = column & 15;
    const lz = column >> 4;
    for (let ly = CHUNK_SECTION_EDGE - 1; ly >= 0; ly -= 1) {
      if (values[(ly << 8) | (lz << 4) | lx] !== 0) {
        topByColumn[column] = ly + 1;
        break;
      }
    }
  }

  return {
    palette,
    data: palette.length > 1 ? packBlockStateIndices(values, palette.length) : undefined,
    topByColumn,
  };
}

function sectionTag(template: SectionTemplate, yIndex: number): NbtTag {
  const blockStates: NbtCompound = {
    // 26.3 原版区块调色板：无属性方块直接写字符串（不写 Name/id 包装）
    palette: tagList(
      TAG_STRING,
      template.palette.map((name) => tagString(name)),
    ),
  };
  if (template.data) {
    blockStates.data = tagLongArray(template.data);
  }
  return tagCompound({
    Y: tagByte(yIndex),
    block_states: tagCompound(blockStates),
    biomes: tagCompound({
      palette: tagList(TAG_STRING, [tagString('minecraft:plains')]),
    }),
  });
}

function chunkNbtBytes(
  cx: number,
  cz: number,
  sections: NbtTag[],
  heightTop: Uint16Array,
): Uint8Array {
  const heightLongs = packHeightmap(heightTop);
  const emptyPostProcessing = tagList(
    TAG_LIST,
    Array.from({ length: JAVA_WORLD_SECTION_COUNT }, () => tagList(TAG_END, [])),
  );
  const chunk: NbtCompound = {
    DataVersion: tagInt(JAVA_WORLD_DATA_VERSION),
    xPos: tagInt(cx),
    zPos: tagInt(cz),
    yPos: tagInt(JAVA_WORLD_MIN_SECTION_Y),
    Status: tagString('minecraft:full'),
    LastUpdate: tagLong(0n),
    InhabitedTime: tagLong(0n),
    isLightOn: tagByte(0),
    sections: tagList(TAG_COMPOUND, sections),
    Heightmaps: tagCompound({
      OCEAN_FLOOR: tagLongArray(heightLongs),
      MOTION_BLOCKING_NO_LEAVES: tagLongArray(heightLongs),
      MOTION_BLOCKING: tagLongArray(heightLongs),
      WORLD_SURFACE: tagLongArray(heightLongs),
    }),
    structures: tagCompound({
      starts: tagCompound({}),
      References: tagCompound({}),
    }),
    PostProcessing: emptyPostProcessing,
    block_ticks: tagList(TAG_COMPOUND, []),
    fluid_ticks: tagList(TAG_COMPOUND, []),
    block_entities: tagList(TAG_COMPOUND, []),
  };
  return serializeNbt(chunk, false);
}

interface ChunkPayload {
  cx: number;
  cz: number;
  /** 4 字节长度 + 1 字节压缩方式 + zlib 数据 */
  payload: Uint8Array;
}

function buildRegionFile(chunks: ChunkPayload[], timestampSeconds: number): Uint8Array {
  let totalBytes = REGION_HEADER_BYTES;
  const placed = chunks.map((chunk) => {
    const sectors = Math.max(1, Math.ceil(chunk.payload.length / SECTOR_BYTES));
    if (sectors > 255) {
      throw new Error(
        `区块 (${chunk.cx}, ${chunk.cz}) 数据过大（${chunk.payload.length} 字节），超过 Anvil 单区块 255 扇区上限`,
      );
    }
    const startSector = totalBytes / SECTOR_BYTES;
    totalBytes += sectors * SECTOR_BYTES;
    return { ...chunk, sectors, startSector };
  });

  const out = new Uint8Array(totalBytes);
  const view = new DataView(out.buffer);
  for (const chunk of placed) {
    const localX = chunk.cx & 31;
    const localZ = chunk.cz & 31;
    const index = localX + 32 * localZ;
    // 位置表项：高 3 字节起始扇区号，低 1 字节扇区数（大端）
    view.setUint32(index * 4, ((chunk.startSector << 8) | chunk.sectors) >>> 0, false);
    // 时间戳表项：秒级 Unix 时间（大端）
    view.setUint32(4096 + index * 4, timestampSeconds >>> 0, false);
    const start = chunk.startSector * SECTOR_BYTES;
    out.set(chunk.payload, start);
  }
  return out;
}

function makeChunkPayload(compressed: Uint8Array): Uint8Array {
  const payload = new Uint8Array(5 + compressed.length);
  const view = new DataView(payload.buffer);
  view.setUint32(0, 1 + compressed.length, false);
  payload[4] = 2; // zlib
  payload.set(compressed, 5);
  return payload;
}

function buildLevelDat(
  levelName: string,
  spawn: [number, number, number],
  nowMs: number,
): Uint8Array {
  const data: NbtCompound = {
    DataVersion: tagInt(JAVA_WORLD_DATA_VERSION),
    Version: tagCompound({
      Id: tagInt(JAVA_WORLD_DATA_VERSION),
      Name: tagString(JAVA_WORLD_VERSION_NAME),
      Series: tagString(JAVA_WORLD_SERIES),
      Snapshot: tagByte(0),
    }),
    version_history: tagList(TAG_INT, [tagInt(JAVA_WORLD_DATA_VERSION)]),
    LevelName: tagString(levelName),
    GameType: tagInt(1), // 创造模式
    allowCommands: tagByte(1),
    initialized: tagByte(1),
    LastPlayed: tagLong(BigInt(nowMs)),
    Time: tagLong(0n),
    difficulty_settings: tagCompound({
      difficulty: tagString('normal'),
      hardcore: tagByte(0),
      locked: tagByte(0),
    }),
    spawn: tagCompound({
      dimension: tagString('minecraft:overworld'),
      pos: tagIntArray([spawn[0], spawn[1], spawn[2]]),
      yaw: tagFloat(0),
      pitch: tagFloat(0),
    }),
    DataPacks: tagCompound({
      Enabled: tagList(TAG_STRING, [tagString('vanilla')]),
      Disabled: tagList(TAG_STRING, []),
    }),
    ServerBrands: tagList(TAG_STRING, [tagString('vanilla')]),
    version: tagInt(JAVA_WORLD_FORMAT_VERSION),
  };
  const root: NbtCompound = {
    Data: tagCompound(data),
    DataVersion: tagInt(JAVA_WORLD_DATA_VERSION),
  };
  return gzipBytes(serializeNbt(root, false));
}

/** 将 `FLAT_GROUND_LAYERS` 合并为 flat 生成器的 `layers`（同方块连续层合并高度）。 */
function flatGeneratorLayers(): Array<{ block: string; height: number }> {
  const layers: Array<{ block: string; height: number }> = [];
  for (const block of FLAT_GROUND_LAYERS) {
    const last = layers[layers.length - 1];
    if (last && last.block === block) {
      last.height += 1;
    } else {
      layers.push({ block, height: 1 });
    }
  }
  return layers;
}

function buildWorldGenSettings(seed: bigint): Uint8Array {
  const root: NbtCompound = {
    data: tagCompound({
      seed: tagLong(seed),
      // 不生成任何结构（村庄/要塞等），避免跨区块改写巨型结构
      generate_structures: tagByte(0),
      bonus_chest: tagByte(0),
      dimensions: tagCompound({
        'minecraft:overworld': tagCompound({
          type: tagString('minecraft:overworld'),
          generator: tagCompound({
            type: tagString('minecraft:flat'),
            settings: tagCompound({
              biome: tagString('minecraft:plains'),
              features: tagByte(0),
              lakes: tagByte(0),
              // 与存档底层 4 层地面完全一致：未写入区块生成的超平坦与导出的地面无缝衔接
              layers: tagList(
                TAG_COMPOUND,
                flatGeneratorLayers().map((layer) =>
                  tagCompound({
                    block: tagString(layer.block),
                    height: tagInt(layer.height),
                  }),
                ),
              ),
              structure_overrides: tagList(TAG_STRING, []),
            }),
          }),
        }),
        'minecraft:the_nether': tagCompound({
          type: tagString('minecraft:the_nether'),
          generator: tagCompound({
            type: tagString('minecraft:noise'),
            settings: tagString('minecraft:nether'),
            biome_source: tagCompound({
              type: tagString('minecraft:multi_noise'),
              preset: tagString('minecraft:nether'),
            }),
          }),
        }),
        'minecraft:the_end': tagCompound({
          type: tagString('minecraft:the_end'),
          generator: tagCompound({
            type: tagString('minecraft:noise'),
            settings: tagString('minecraft:end'),
            biome_source: tagCompound({
              type: tagString('minecraft:the_end'),
            }),
          }),
        }),
      }),
    }),
    DataVersion: tagInt(JAVA_WORLD_DATA_VERSION),
  };
  return gzipBytes(serializeNbt(root, false));
}

/**
 * 校验 Java 存档限制（供输出选项提前判断）。
 */
export function checkJavaWorldLimits(result: GiantizeResult): string | null {
  const [sx, sy, sz] = result.sourceSize;
  const sourceVolume = sx * sy * sz;
  if (sy > JAVA_WORLD_MAX_SOURCE_SECTIONS) {
    return (
      `源结构高度 ${sy} 超过 Java 超平坦存档上限 ${JAVA_WORLD_MAX_SOURCE_SECTIONS} 个 section` +
      `（${JAVA_WORLD_MAX_SOURCE_SECTIONS * 16} 格；基座 y=${JAVA_WORLD_STRUCTURE_BASE_Y} 起）`
    );
  }
  if (sourceVolume > MAX_JAVA_SAVE_SOURCE_VOLUME) {
    return (
      `源结构 ${sx}×${sy}×${sz}（${sourceVolume.toLocaleString('zh-CN')} 源格）` +
      `超过浏览器内 Java 存档生成上限 ${MAX_JAVA_SAVE_SOURCE_VOLUME.toLocaleString('zh-CN')} 源格`
    );
  }
  const [gx, gy, gz] = result.giantSize;
  const giantVolume = gx * gy * gz;
  if (giantVolume > MAX_JAVA_SAVE_GIANT_VOLUME) {
    return (
      `巨型结构体积 ${giantVolume.toLocaleString('zh-CN')} 格` +
      `超过浏览器内 Java 存档生成上限 ${MAX_JAVA_SAVE_GIANT_VOLUME.toLocaleString('zh-CN')} 格`
    );
  }
  return null;
}

/**
 * 生成 Java 26.3 世界存档（世界目录文件 + zip）。
 */
export async function buildJavaWorldSave(
  result: GiantizeResult,
  options: JavaWorldBuildOptions,
): Promise<BuiltJavaWorld> {
  const limitError = checkJavaWorldLimits(result);
  if (limitError) {
    throw new Error(limitError);
  }

  const [sx, sy, sz] = result.sourceSize;
  const [gx, gy, gz] = result.giantSize;
  const nowMs = options.nowMs ?? Date.now();
  const timestampSeconds = Math.floor(nowMs / 1000);
  const seed = typeof options.seed === 'bigint' ? options.seed : BigInt(options.seed ?? 0);

  const totalChunks = sx * sz;
  const regionMap = new Map<string, { rx: number; rz: number; chunks: ChunkPayload[] }>();
  let doneChunks = 0;
  let sectionCount = 0;
  // 每个区块各源层对应的模型下标（-1 表示空气格）
  const layerModelIndices = new Int32Array(sy);

  for (let cx = 0; cx < sx; cx += 1) {
    for (let cz = 0; cz < sz; cz += 1) {
      for (let srcY = 0; srcY < sy; srcY += 1) {
        layerModelIndices[srcY] = result.cellModelIndex[(cx * sy + srcY) * sz + cz];
      }
      const sections: NbtTag[] = [];
      const heightTop = new Uint16Array(256);
      // 写满 24 个 section（Y=-4..19）：未占用层用空气补齐，避免加载器把缺失 section 当作未生成而补地形
      for (let sectionOffset = 0; sectionOffset < JAVA_WORLD_SECTION_COUNT; sectionOffset += 1) {
        const active = sectionOffset <= sy; // 0 = 底层地面+源层0下半；1..sy = 相邻两源层的上/下半
        let template: SectionTemplate;
        if (active) {
          const lowerModelIndex = sectionOffset < sy ? layerModelIndices[sectionOffset] : -1;
          const upperModelIndex = sectionOffset > 0 ? layerModelIndices[sectionOffset - 1] : -1;
          template = buildChunkSection(
            result,
            lowerModelIndex,
            upperModelIndex,
            sectionOffset === 0,
          );
        } else {
          template = EMPTY_SECTION_TEMPLATE;
        }
        const yIndex = JAVA_WORLD_MIN_SECTION_Y + sectionOffset;
        sections.push(sectionTag(template, yIndex));
        sectionCount += 1;
        if (active) {
          const baseHeight = sectionOffset * CHUNK_SECTION_EDGE;
          for (let column = 0; column < 256; column += 1) {
            const height = baseHeight + template.topByColumn[column];
            if (height > heightTop[column]) {
              heightTop[column] = height;
            }
          }
        }
      }

      // 每个区块都写出（最底层必有超平坦地面）
      const nbt = chunkNbtBytes(cx, cz, sections, heightTop);
      const compressed = zlibSync(nbt, { level: 4 });
      const payload = makeChunkPayload(compressed);
      const rx = cx >> 5;
      const rz = cz >> 5;
      const regionKey = `${rx},${rz}`;
      let region = regionMap.get(regionKey);
      if (!region) {
        region = { rx, rz, chunks: [] };
        regionMap.set(regionKey, region);
      }
      region.chunks.push({ cx, cz, payload });

      doneChunks += 1;
      options.onProgress?.(doneChunks, totalChunks);
      if (options.onYield) {
        await options.onYield();
      }
    }
  }

  const files: Record<string, Uint8Array> = {};
  const regionDir = 'dimensions/minecraft/overworld/region';
  for (const region of regionMap.values()) {
    const bytes = buildRegionFile(region.chunks, timestampSeconds);
    files[`${regionDir}/r.${region.rx}.${region.rz}.mca`] = bytes;
  }

  const spawnX = Math.floor(gx / 2);
  const spawnZ = Math.floor(gz / 2);
  const spawnY = Math.min(319, JAVA_WORLD_STRUCTURE_BASE_Y + gy + 2);
  const spawn: [number, number, number] = [spawnX, spawnY, spawnZ];

  const levelDat = buildLevelDat(options.levelName, spawn, nowMs);
  files['level.dat'] = levelDat;
  files['level.dat_old'] = levelDat;
  files['session.lock'] = new Uint8Array([0xe2, 0x98, 0x83]);
  files['data/minecraft/world_gen_settings.dat'] = buildWorldGenSettings(seed);

  const zippable: Record<string, [Uint8Array, { level: 0 | 4 }]> = {};
  const prefix = options.folderName.replace(/^\/+|\/+$/g, '') || 'world';
  for (const [relativePath, bytes] of Object.entries(files)) {
    // 区域文件已 zlib 压缩，ZIP 内直接存储（level 0）避免二次压缩耗时
    const storeOnly = relativePath.endsWith('.mca');
    zippable[`${prefix}/${relativePath}`] = [bytes, { level: storeOnly ? 0 : 4 }];
  }
  const zipBytes = zipSync(zippable);

  return {
    files,
    zipBytes,
    levelDatBytes: levelDat,
    chunkCount: doneChunks,
    regionCount: regionMap.size,
    sectionCount,
    spawn,
  };
}
