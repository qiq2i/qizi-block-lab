/**
 * 基岩版 1.21.130 存档生成（LevelDB WAL + level.dat → .mcworld zip）。
 *
 * 移植自 Python `giant_block/bedrock/save_builder.py`：
 * - 以 `public/save-template`（空存档模板，BE 1.21.130）为基础；
 * - 每个源结构方块 → 16³ 巨型方块（已颜色匹配的完整方块），在 `db/000005.log`
 *   末尾追加 WriteBatch：
 *   - 每区块 7 条小区块键：版本(44)=42、完成态(54)=2、混合(63)、维护(112/113)、
 *     Data3D(43)、ActorDigest(`digp`)（43/63/112/113 值复制模板）；
 *   - 每个源方块 1 条 SubChunkPrefix(47) 记录（子区块格式 v9，XZY 顺序 y 最快、
 *     索引 = x*256 + z*16 + y，调色板裁剪到实际引用项，version=18168865）；
 * - 模型从世界 (0, -64, 0) 开始；最底层子区块（j=0）合并超平坦地面
 *   （bedrock/dirt/dirt/grass_block，模型非空处优先）；
 * - 删除模板自带的玩家数据 `~local_player`（让玩家按 level.dat 的 SpawnX/Y/Z 出生）；
 * - 更新 level.dat（LevelName/SpawnX/Y/Z）与 levelname.txt；
 * - 最终把全部文件打包为 `.mcworld`（zip 根目录即世界目录内容）。
 */

import { zipSync } from 'fflate';
import SAVE_TEMPLATE_FILES from '../data/save_template_files.json';
import { GIANT_EDGE, type GiantizeResult } from './giantize';
import {
  LogWriter,
  parseLog,
  serializeBatch,
  type LogSnapshot,
} from './leveldb';
import {
  parseNbt,
  serializeNbt,
  tagCompound,
  tagInt,
  tagShort,
  tagString,
  type NbtCompound,
} from './nbt';

export const KEY_DATA_3D = 43;
export const KEY_CHUNK_VERSION = 44;
export const KEY_SUBCHUNK_PREFIX = 47;
export const KEY_FINALIZED_STATE = 54;
export const KEY_BLENDING = 63;
export const KEY_MAINTENANCE_1 = 112;
export const KEY_MAINTENANCE_2 = 113;
export const KEY_ACTOR_DIGEST_PREFIX = 'digp';

export const CHUNK_VERSION_VALUE = 42;
export const SUBCHUNK_FORMAT_VERSION = 9;
export const BLOCK_PALETTE_VERSION = 18168865;
export const FINALIZED_STATE_DONE = 2;
export const SUBCHUNK_MIN_Y_INDEX = -4;
export const BLOCKS_PER_SUBCHUNK = 4096;
export const FLAT_GROUND_BLOCKS = [
  'minecraft:bedrock',
  'minecraft:dirt',
  'minecraft:dirt',
  'minecraft:grass_block',
] as const;
export const SUPPORTED_BITS = [1, 2, 3, 4, 5, 6, 8, 16] as const;
export const PADDED_BITS = [3, 5, 6] as const;

const SUBCHUNK_EDGE = 16;

export interface TemplateChunkBytes {
  data3d: Uint8Array;
  blending: Uint8Array;
  maintenance1: Uint8Array;
  maintenance2: Uint8Array;
}

export interface BuildSaveOptions {
  levelName: string;
  spawnX: number;
  spawnY: number;
  spawnZ: number;
  /** 读取模板文件（相对 `public/save-template` 的路径） */
  loadTemplateFile: (relativePath: string) => Promise<Uint8Array>;
  onProgress?: (doneChunks: number, totalChunks: number) => void;
  onYield?: () => Promise<void>;
}

export interface BuiltSave {
  /** 世界目录内全部文件（相对路径 → 字节） */
  files: Record<string, Uint8Array>;
  logBytes: Uint8Array;
  /** 可直接导入基岩版的 .mcworld（zip） */
  zipBytes: Uint8Array;
  appendedBytes: number;
  templateChunkCount: number;
}

function chunkKey(cx: number, cz: number, keyType: number): Uint8Array {
  const out = new Uint8Array(9);
  const view = new DataView(out.buffer);
  view.setInt32(0, cx, true);
  view.setInt32(4, cz, true);
  out[8] = keyType;
  return out;
}

function subchunkKey(cx: number, cz: number, yIndex: number): Uint8Array {
  const out = new Uint8Array(10);
  const view = new DataView(out.buffer);
  view.setInt32(0, cx, true);
  view.setInt32(4, cz, true);
  out[8] = KEY_SUBCHUNK_PREFIX;
  view.setInt8(9, yIndex);
  return out;
}

function actorDigestKey(cx: number, cz: number): Uint8Array {
  const out = new Uint8Array(12);
  out.set([0x64, 0x69, 0x67, 0x70], 0); // "digp"
  const view = new DataView(out.buffer);
  view.setInt32(4, cx, true);
  view.setInt32(8, cz, true);
  return out;
}

function int32LE(value: number): Uint8Array {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setInt32(0, value, true);
  return out;
}

function extractTemplateChunkBytes(snapshot: LogSnapshot): TemplateChunkBytes {
  const values = new Map<number, Uint8Array>();
  for (const entry of snapshot.entries) {
    if (entry.key.length === 9 && entry.value.length > 0) {
      const keyType = entry.key[8];
      if (
        (keyType === KEY_DATA_3D ||
          keyType === KEY_BLENDING ||
          keyType === KEY_MAINTENANCE_1 ||
          keyType === KEY_MAINTENANCE_2) &&
        !values.has(keyType)
      ) {
        values.set(keyType, entry.value);
      }
    }
  }
  const missing = [KEY_DATA_3D, KEY_BLENDING, KEY_MAINTENANCE_1, KEY_MAINTENANCE_2].filter(
    (keyType) => !values.has(keyType),
  );
  if (missing.length > 0) {
    throw new Error(`模板日志缺少键类型: ${missing.sort((a, b) => a - b).join(', ')}`);
  }
  return {
    data3d: values.get(KEY_DATA_3D)!,
    blending: values.get(KEY_BLENDING)!,
    maintenance1: values.get(KEY_MAINTENANCE_1)!,
    maintenance2: values.get(KEY_MAINTENANCE_2)!,
  };
}

function bitsForPaletteSize(paletteSize: number): number {
  const needed = Math.max(1, Math.ceil(Math.log2(Math.max(paletteSize, 2))));
  for (const bits of SUPPORTED_BITS) {
    if (bits >= needed) {
      return bits;
    }
  }
  return 16;
}

/** 打包 4096 个调色板索引（XZY 顺序，y 最快；bits=3/5/6 每 32 位词顶部 2 位填充）。 */
export function packBlockIndices(indices: Uint16Array, bits: number): Uint8Array {
  const padded = (PADDED_BITS as readonly number[]).includes(bits);
  const perWord = padded ? Math.floor((32 - 2) / bits) : Math.floor(32 / bits);
  const wordCount = Math.ceil(indices.length / perWord);
  const out = new Uint8Array(wordCount * 4);
  const view = new DataView(out.buffer);
  const mask = (1 << bits) - 1;
  for (let wordIndex = 0; wordIndex < wordCount; wordIndex += 1) {
    const start = wordIndex * perWord;
    let word = 0;
    for (let slot = 0; slot < perWord; slot += 1) {
      const pos = start + slot;
      const index = pos < indices.length ? indices[pos] & mask : 0;
      word = (word | (index << (slot * bits))) >>> 0;
    }
    view.setUint32(wordIndex * 4, word, true);
  }
  return out;
}

function concatBytes(chunks: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const chunk of chunks) {
    total += chunk.length;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

function paletteEntryBytes(name: string, cache: Map<string, Uint8Array>): Uint8Array {
  const cached = cache.get(name);
  if (cached) {
    return cached;
  }
  const data = serializeNbt(
    {
      name: tagString(name),
      states: tagCompound({}),
      val: tagShort(0),
      version: tagInt(BLOCK_PALETTE_VERSION),
    },
    true,
  );
  cache.set(name, data);
  return data;
}

/**
 * 构造一个子区块值（格式版本 9）：调色板裁剪到本子区块实际引用项。
 * indices 为 4096 个全局调色板索引（XZY 顺序）。
 */
export function buildSubchunkValue(
  yIndex: number,
  indices: Uint16Array,
  paletteNames: string[],
  entryCache: Map<string, Uint8Array>,
): Uint8Array {
  const usedSet = new Set<number>();
  for (const index of indices) {
    usedSet.add(index);
  }
  const used = Array.from(usedSet).sort((a, b) => a - b);
  const localOf = new Map<number, number>();
  used.forEach((globalIndex, local) => localOf.set(globalIndex, local));
  const localIndices = new Uint16Array(BLOCKS_PER_SUBCHUNK);
  for (let i = 0; i < BLOCKS_PER_SUBCHUNK; i += 1) {
    localIndices[i] = localOf.get(indices[i]) ?? 0;
  }
  const bits = bitsForPaletteSize(used.length);
  const packed = packBlockIndices(localIndices, bits);

  const header = new Uint8Array(4);
  header[0] = SUBCHUNK_FORMAT_VERSION;
  header[1] = 1; // layers
  header[2] = yIndex & 0xff;
  header[3] = (bits << 1) | 0; // persistence flag 0

  const count = int32LE(used.length);
  const paletteChunks: Uint8Array[] = [];
  for (const globalIndex of used) {
    paletteChunks.push(paletteEntryBytes(paletteNames[globalIndex], entryCache));
  }
  return concatBytes([header, packed, count, ...paletteChunks]);
}

/** 更新模板 level.dat（小端 NBT，保留 8 字节文件头）。 */
export function updateLevelDat(
  templateLevelDat: Uint8Array,
  options: Pick<BuildSaveOptions, 'levelName' | 'spawnX' | 'spawnY' | 'spawnZ'>,
): Uint8Array {
  const view = new DataView(templateLevelDat.buffer, templateLevelDat.byteOffset, templateLevelDat.byteLength);
  const headerVersion = view.getInt32(0, true);
  const root = parseNbt(templateLevelDat.subarray(8), true);
  const updated: NbtCompound = { ...root };
  updated.LevelName = tagString(options.levelName);
  updated.SpawnX = tagInt(options.spawnX);
  updated.SpawnY = tagInt(options.spawnY);
  updated.SpawnZ = tagInt(options.spawnZ);
  const payload = serializeNbt(updated, true);
  const out = new Uint8Array(8 + payload.length);
  const headerView = new DataView(out.buffer);
  headerView.setInt32(0, headerVersion, true);
  headerView.setInt32(4, payload.length, true);
  out.set(payload, 8);
  return out;
}

/**
 * 生成基岩版存档（世界文件 + .mcworld）。
 *
 * @param result 已完成体素化/匹配的管线结果
 * @param options 世界名、出生点、模板读取回调、进度回调
 */
export async function buildBedrockSave(
  result: GiantizeResult,
  options: BuildSaveOptions,
): Promise<BuiltSave> {
  const templateFiles: Record<string, Uint8Array> = {};
  const loaded = await Promise.all(
    (SAVE_TEMPLATE_FILES as string[]).map(async (relativePath) => ({
      relativePath,
      bytes: await options.loadTemplateFile(relativePath),
    })),
  );
  for (const item of loaded) {
    templateFiles[item.relativePath] = item.bytes;
  }
  const logPath = 'db/000005.log';
  if (!templateFiles[logPath]) {
    throw new Error(`存档模板缺少 ${logPath}`);
  }
  const templateLog = templateFiles[logPath];
  const snapshot = parseLog(templateLog);
  const template = extractTemplateChunkBytes(snapshot);

  // ---- 全局调色板（顺序与 Python 参考实现一致） ----
  const paletteNames: string[] = ['minecraft:air'];
  const paletteIndexByName = new Map<string, number>([['minecraft:air', 0]]);
  const paletteIndex = (name: string): number => {
    const existing = paletteIndexByName.get(name);
    if (existing !== undefined) {
      return existing;
    }
    const next = paletteNames.length;
    paletteNames.push(name);
    paletteIndexByName.set(name, next);
    return next;
  };

  // 1) 模型按源结构首次出现顺序登记其匹配方块名
  const localToGlobalPerModel: Uint16Array[] = result.models.map((model) => {
    const mapping = new Uint16Array(model.paletteBedrock.length);
    for (let local = 1; local < model.paletteBedrock.length; local += 1) {
      mapping[local] = paletteIndex(model.paletteBedrock[local]);
    }
    return mapping;
  });

  // 2) 地面方块在模型之后登记（对应 build_save 中 build_flat_ground_indices）
  const groundBlockIndices = FLAT_GROUND_BLOCKS.map((name) => paletteIndex(name));
  const groundIndices = new Uint16Array(BLOCKS_PER_SUBCHUNK);
  for (let i = 0; i < BLOCKS_PER_SUBCHUNK; i += 1) {
    const y = i & (SUBCHUNK_EDGE - 1);
    groundIndices[i] = y < groundBlockIndices.length ? groundBlockIndices[y] : 0;
  }

  // 每个模型 4096 个体素的全局调色板索引（XZY 顺序：x*256 + z*16 + y）
  const flatModelGlobal: Uint16Array[] = result.models.map((model, modelIndex) => {
    const mapping = localToGlobalPerModel[modelIndex];
    const flat = new Uint16Array(BLOCKS_PER_SUBCHUNK);
    for (let x = 0; x < GIANT_EDGE; x += 1) {
      for (let z = 0; z < GIANT_EDGE; z += 1) {
        for (let y = 0; y < GIANT_EDGE; y += 1) {
          const localFlat = (x * SUBCHUNK_EDGE + y) * SUBCHUNK_EDGE + z;
          flat[x * 256 + z * 16 + y] = mapping[model.matched[localFlat]];
        }
      }
    }
    return flat;
  });
  const zerosFlat = new Uint16Array(BLOCKS_PER_SUBCHUNK);

  const entryCache = new Map<string, Uint8Array>();
  const valueCache = new Map<string, Uint8Array>();
  const getSubchunkValue = (modelIndex: number, j: number): Uint8Array => {
    const yIndex = SUBCHUNK_MIN_Y_INDEX + j;
    const cacheKey = `${modelIndex}:${yIndex}`;
    const cached = valueCache.get(cacheKey);
    if (cached) {
      return cached;
    }
    let flat: Uint16Array;
    if (modelIndex < 0) {
      flat = j === 0 ? groundIndices : zerosFlat;
    } else {
      const modelFlat = flatModelGlobal[modelIndex];
      if (j === 0) {
        flat = new Uint16Array(BLOCKS_PER_SUBCHUNK);
        for (let i = 0; i < BLOCKS_PER_SUBCHUNK; i += 1) {
          const modelValue = modelFlat[i];
          flat[i] = modelValue !== 0 ? modelValue : groundIndices[i];
        }
      } else {
        flat = modelFlat;
      }
    }
    const value = buildSubchunkValue(yIndex, flat, paletteNames, entryCache);
    valueCache.set(cacheKey, value);
    return value;
  };

  // ---- 生成 WAL ----
  const writer = new LogWriter(templateLog, snapshot.appendOffset);
  let sequence = snapshot.maxSequence + 1;
  const [sizeX, sizeY, sizeZ] = result.sourceSize;
  const totalChunks = sizeX * sizeZ;
  let doneChunks = 0;

  for (let cx = 0; cx < sizeX; cx += 1) {
    for (let cz = 0; cz < sizeZ; cz += 1) {
      const operations: Array<[Uint8Array, Uint8Array]> = [];
      operations.push([chunkKey(cx, cz, KEY_CHUNK_VERSION), Uint8Array.of(CHUNK_VERSION_VALUE)]);
      operations.push([chunkKey(cx, cz, KEY_FINALIZED_STATE), int32LE(FINALIZED_STATE_DONE)]);
      operations.push([chunkKey(cx, cz, KEY_BLENDING), template.blending]);
      operations.push([chunkKey(cx, cz, KEY_MAINTENANCE_1), template.maintenance1]);
      operations.push([chunkKey(cx, cz, KEY_MAINTENANCE_2), template.maintenance2]);
      operations.push([chunkKey(cx, cz, KEY_DATA_3D), template.data3d]);
      operations.push([actorDigestKey(cx, cz), new Uint8Array(8)]);
      for (let j = 0; j < sizeY; j += 1) {
        const sourceIndex = (cx * sizeY + j) * sizeZ + cz;
        const modelIndex = result.cellModelIndex[sourceIndex];
        operations.push([
          subchunkKey(cx, cz, SUBCHUNK_MIN_Y_INDEX + j),
          getSubchunkValue(modelIndex, j),
        ]);
      }
      const batch = serializeBatch(sequence, operations);
      writer.appendBatch(batch);
      sequence += operations.length;
      doneChunks += 1;
      options.onProgress?.(doneChunks, totalChunks);
      if (options.onYield && doneChunks % 8 === 0) {
        await options.onYield();
      }
    }
  }
  // 清除模板存档自带的玩家数据（~local_player）：否则进入世界会沿用模板旧位置/背包，
  // 而不是 level.dat 里设置的 SpawnX/Y/Z（mcdk 实测确认）。
  const playerKey = new TextEncoder().encode('~local_player');
  writer.appendBatch(serializeBatch(sequence, [[playerKey, null]]));
  const logBytes = writer.finish();

  // ---- 更新 level.dat / levelname.txt，打包 .mcworld ----
  const levelDat = updateLevelDat(templateFiles['level.dat'], options);
  const files: Record<string, Uint8Array> = { ...templateFiles };
  files['level.dat'] = levelDat;
  files['levelname.txt'] = new TextEncoder().encode(options.levelName);
  files[logPath] = logBytes;

  const zipBytes = zipSync(files, { level: 6 });
  return {
    files,
    logBytes,
    zipBytes,
    appendedBytes: logBytes.length - templateLog.length,
    templateChunkCount: totalChunks,
  };
}
