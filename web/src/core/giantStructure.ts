/**
 * 巨型结构输出：把体素化/匹配结果写成完整方块结构文件。
 *
 * - 基岩 `.mcstructure`（小端 NBT）：size = 源尺寸 ×16，palette 为匹配后的完整方块
 *   （基岩输出名，无 states），block_indices 两层 Int（layer0 调色板索引，air=0；
 *   layer1 全 -1）；索引顺序 x→y→z：`(X*sizeY + Y)*sizeZ + Z`。
 * - Java `.nbt`（gzip 大端 NBT，Java 26.3 结构格式）：DataVersion=5023，
 *   palette [{id}]，blocks 仅列出非空气方块 {pos:[x,y,z], state:int}。
 *
 * 巨型结构体积较大（fish1 为 160×160×112 = 2.87M 格），因此这里手工流式写 NBT，
 * 避免为每个整数创建对象；同时设置浏览器内存上限 MAX_GIANT_STRUCTURE_VOLUME。
 */

import { gzipBytes } from './nbt';
import { JAVA_STRUCTURE_DATA_VERSION } from './javaStructure';
import { GIANT_EDGE, type GiantBlockModel, type GiantizeResult } from './giantize';
import { BLOCK_PALETTE_VERSION } from './source';

/** 浏览器内结构文件导出的最大巨型体积（12,000,000 格 ≈ 基岩结构 96MB；覆盖 jxfk_ck1 的 10.09M 格）。 */
export const MAX_GIANT_STRUCTURE_VOLUME = 12_000_000;

/** Java 版结构方块可保存 / 加载的最大尺寸（48×48×48，来源：Minecraft Wiki 结构方块）。 */
export const JAVA_STRUCTURE_BLOCK_LIMIT: readonly [number, number, number] = [48, 48, 48];

/** 基岩版结构方块可保存 / 加载的最大尺寸（64×384×64，来源：Minecraft Wiki 结构方块）。 */
export const BEDROCK_STRUCTURE_BLOCK_LIMIT: readonly [number, number, number] = [64, 384, 64];

/**
 * 结构文件超出对应版本结构方块尺寸上限时返回警告文案（文件仍可写出，但可能无法在游戏内加载）。
 * 未超出返回 null。
 */
export function structureBlockLimitWarning(
  size: readonly [number, number, number],
  format: GiantStructureFormat,
): string | null {
  const limit = format === 'java' ? JAVA_STRUCTURE_BLOCK_LIMIT : BEDROCK_STRUCTURE_BLOCK_LIMIT;
  const label = format === 'java' ? 'Java 版' : '基岩版';
  const over: string[] = [];
  if (size[0] > limit[0]) {
    over.push(`X ${size[0]} > ${limit[0]}`);
  }
  if (size[1] > limit[1]) {
    over.push(`Y ${size[1]} > ${limit[1]}`);
  }
  if (size[2] > limit[2]) {
    over.push(`Z ${size[2]} > ${limit[2]}`);
  }
  if (over.length === 0) {
    return null;
  }
  return (
    `超出${label}结构方块上限 ${limit[0]}×${limit[1]}×${limit[2]}（${over.join('、')}）；` +
    '文件仍可导出，但可能无法在游戏内结构方块加载'
  );
}

/** Java 结构文件 DataVersion（26.3；与 javaStructure.JAVA_STRUCTURE_DATA_VERSION 一致）。 */
export const JAVA_DATA_VERSION = JAVA_STRUCTURE_DATA_VERSION;

export type GiantStructureFormat = 'bedrock' | 'java';

class ByteSink {
  private buffer: Uint8Array;
  private view: DataView;
  private length = 0;
  private readonly encoder = new TextEncoder();

  constructor(
    private readonly little: boolean,
    initialCapacity = 4096,
  ) {
    this.buffer = new Uint8Array(Math.max(64, initialCapacity));
    this.view = new DataView(this.buffer.buffer);
  }

  private ensure(extra: number): void {
    const needed = this.length + extra;
    if (needed <= this.buffer.length) {
      return;
    }
    let capacity = this.buffer.length * 2;
    while (capacity < needed) {
      capacity *= 2;
    }
    const next = new Uint8Array(capacity);
    next.set(this.buffer.subarray(0, this.length));
    this.buffer = next;
    this.view = new DataView(next.buffer);
  }

  u8(value: number): void {
    this.ensure(1);
    this.buffer[this.length] = value & 0xff;
    this.length += 1;
  }

  i16(value: number): void {
    this.ensure(2);
    this.view.setInt16(this.length, value, this.little);
    this.length += 2;
  }

  u16(value: number): void {
    this.ensure(2);
    this.view.setUint16(this.length, value, this.little);
    this.length += 2;
  }

  i32(value: number): void {
    this.ensure(4);
    this.view.setInt32(this.length, value, this.little);
    this.length += 4;
  }

  raw(bytes: Uint8Array): void {
    this.ensure(bytes.length);
    this.buffer.set(bytes, this.length);
    this.length += bytes.length;
  }

  string(value: string): void {
    const encoded = this.encoder.encode(value);
    if (encoded.length > 0xffff) {
      throw new Error('NBT 字符串过长');
    }
    this.u16(encoded.length);
    this.raw(encoded);
  }

  /** 写入 tag 类型 + 名字（compound 成员用）。 */
  tagHeader(type: number, name: string): void {
    this.u8(type);
    this.string(name);
  }

  repeatI32(count: number, value: number): void {
    this.ensure(count * 4);
    for (let i = 0; i < count; i += 1) {
      this.view.setInt32(this.length, value, this.little);
      this.length += 4;
    }
  }

  finish(): Uint8Array {
    return this.buffer.slice(0, this.length);
  }
}

/** 巨型化后的三轴尺寸与体积。 */
export function giantDimensions(result: GiantizeResult): {
  size: [number, number, number];
  volume: number;
} {
  const [gx, gy, gz] = result.giantSize;
  return { size: [gx, gy, gz], volume: gx * gy * gz };
}

function assertVolumeLimit(result: GiantizeResult): [number, number, number] {
  const { size, volume } = giantDimensions(result);
  if (volume > MAX_GIANT_STRUCTURE_VOLUME) {
    throw new Error(
      `巨型结构体积 ${volume.toLocaleString('zh-CN')} 格超过浏览器内结构文件导出上限 ` +
        `${MAX_GIANT_STRUCTURE_VOLUME.toLocaleString('zh-CN')} 格；请改用「游戏存档」输出（或选择更小的结构）`,
    );
  }
  return size;
}

/** 遍历巨型网格并回调非空气方块（全局坐标 X,Y,Z + 所属模型 + 本地调色板索引）。 */
function forEachGiantBlock(
  result: GiantizeResult,
  visitor: (x: number, y: number, z: number, model: GiantBlockModel, local: number) => void,
): void {
  const [, sy, sz] = result.sourceSize;
  const [gx, gy, gz] = result.giantSize;
  const models = result.models;
  for (let x = 0; x < gx; x += 1) {
    const srcX = x >> 4;
    const lx = x & 15;
    for (let y = 0; y < gy; y += 1) {
      const srcY = y >> 4;
      const ly = y & 15;
      for (let z = 0; z < gz; z += 1) {
        const srcZ = z >> 4;
        const sourceIndex = (srcX * sy + srcY) * sz + srcZ;
        const modelIndex = result.cellModelIndex[sourceIndex];
        if (modelIndex < 0) {
          continue;
        }
        const lz = z & 15;
        const model = models[modelIndex];
        const localFlat = (lx * GIANT_EDGE + ly) * GIANT_EDGE + lz;
        const local = model.matched[localFlat];
        if (local === 0) {
          continue;
        }
        visitor(x, y, z, model, local);
      }
    }
  }
}

interface GiantPalette {
  /** palette index 0 = air；其余为方块名 */
  names: string[];
  indexByName: Map<string, number>;
}

function buildGiantPalette(result: GiantizeResult): GiantPalette {
  const names = ['minecraft:air'];
  const indexByName = new Map<string, number>([['minecraft:air', 0]]);
  for (const model of result.models) {
    for (let local = 1; local < model.paletteBedrock.length; local += 1) {
      const name = model.paletteBedrock[local];
      if (name !== 'minecraft:air' && !indexByName.has(name)) {
        indexByName.set(name, names.length);
        names.push(name);
      }
    }
  }
  return { names, indexByName };
}

/**
 * 序列化巨型结构为基岩 `.mcstructure`（小端 NBT，未压缩）。
 */
export function buildGiantMcstructure(result: GiantizeResult): Uint8Array {
  const [gx, gy, gz] = assertVolumeLimit(result);
  const volume = gx * gy * gz;
  const palette = buildGiantPalette(result);

  // layer0：x→y→z 顺序的调色板索引（0=air）
  const indices = new Int32Array(volume);
  forEachGiantBlock(result, (x, y, z, model, local) => {
    const name = model.paletteBedrock[local];
    const paletteIndex = palette.indexByName.get(name);
    if (paletteIndex !== undefined) {
      indices[(x * gy + y) * gz + z] = paletteIndex;
    }
  });

  const sink = new ByteSink(true, volume * 8 + palette.names.length * 192 + 16384);
  sink.u8(10); // root compound
  sink.string('');

  sink.tagHeader(3, 'format_version');
  sink.i32(1);

  sink.tagHeader(9, 'size');
  sink.u8(3);
  sink.i32(3);
  sink.i32(gx);
  sink.i32(gy);
  sink.i32(gz);

  sink.tagHeader(10, 'structure');

  // block_indices: List[List[Int]]，2 层
  sink.tagHeader(9, 'block_indices');
  sink.u8(9);
  sink.i32(2);
  // layer0
  sink.u8(3);
  sink.i32(volume);
  for (let i = 0; i < volume; i += 1) {
    sink.i32(indices[i]);
  }
  // layer1 全 -1（结构外/水体层忽略）
  sink.u8(3);
  sink.i32(volume);
  sink.repeatI32(volume, -1);

  // entities: 空 List[Compound]
  sink.tagHeader(9, 'entities');
  sink.u8(10);
  sink.i32(0);

  // palette.default.block_palette
  sink.tagHeader(10, 'palette');
  sink.tagHeader(10, 'default');
  sink.tagHeader(9, 'block_palette');
  sink.u8(10);
  sink.i32(palette.names.length);
  for (const name of palette.names) {
    // 每个 compound 条目只是 payload（无 tag/name）
    sink.tagHeader(8, 'name');
    sink.string(name);
    sink.tagHeader(10, 'states');
    sink.u8(0);
    sink.tagHeader(2, 'val');
    sink.i16(0);
    sink.tagHeader(3, 'version');
    sink.i32(BLOCK_PALETTE_VERSION);
    sink.u8(0); // end compound entry
  }
  sink.tagHeader(10, 'block_position_data');
  sink.u8(0); // end block_position_data
  sink.u8(0); // end default
  sink.u8(0); // end palette
  sink.u8(0); // end structure

  // structure_world_origin [0,0,0]
  sink.tagHeader(9, 'structure_world_origin');
  sink.u8(3);
  sink.i32(3);
  sink.i32(0);
  sink.i32(0);
  sink.i32(0);

  sink.u8(0); // end root compound
  return sink.finish();
}

/**
 * 序列化巨型结构为 Java `.nbt`（gzip 压缩的大端 NBT）。
 */
export function buildGiantJavaStructure(result: GiantizeResult): Uint8Array {
  const [gx, gy, gz] = assertVolumeLimit(result);
  // 调色板：各模型 paletteJava（不含 air），按模型/本地索引顺序收集
  const paletteNames: string[] = [];
  const paletteIndexByName = new Map<string, number>();
  for (const model of result.models) {
    for (let local = 1; local < model.paletteJava.length; local += 1) {
      const name = model.paletteJava[local];
      if (name !== 'minecraft:air' && !paletteIndexByName.has(name)) {
        paletteIndexByName.set(name, paletteNames.length);
        paletteNames.push(name);
      }
    }
  }

  const blockCount = result.occupiedVoxels;
  const estimated = 512 + blockCount * 40 + paletteNames.length * 48;
  const sink = new ByteSink(false, Math.max(4096, estimated));
  sink.u8(10);
  sink.string('');

  sink.tagHeader(3, 'DataVersion');
  sink.i32(JAVA_DATA_VERSION);

  sink.tagHeader(9, 'size');
  sink.u8(3);
  sink.i32(3);
  sink.i32(gx);
  sink.i32(gy);
  sink.i32(gz);

  sink.tagHeader(9, 'palette');
  sink.u8(10);
  sink.i32(paletteNames.length);
  for (const name of paletteNames) {
    // Java 26.3 调色板字段为 id（旧版为 Name）
    sink.tagHeader(8, 'id');
    sink.string(name);
    sink.u8(0);
  }

  sink.tagHeader(9, 'blocks');
  sink.u8(10);
  sink.i32(blockCount);
  forEachGiantBlock(result, (x, y, z, model, local) => {
    // Java 结构直接使用 Java 方块名（无状态完整方块）
    const paletteIndex = paletteIndexByName.get(model.paletteJava[local]) ?? 0;
    sink.tagHeader(9, 'pos');
    sink.u8(3);
    sink.i32(3);
    sink.i32(x);
    sink.i32(y);
    sink.i32(z);
    sink.tagHeader(3, 'state');
    sink.i32(paletteIndex);
    sink.u8(0);
  });

  sink.tagHeader(9, 'entities');
  sink.u8(10);
  sink.i32(0);

  sink.u8(0);
  return gzipBytes(sink.finish());
}


/** 统一入口：按格式生成巨型结构文件字节。 */
export function buildGiantStructure(
  result: GiantizeResult,
  format: GiantStructureFormat,
): Uint8Array {
  return format === 'bedrock' ? buildGiantMcstructure(result) : buildGiantJavaStructure(result);
}
