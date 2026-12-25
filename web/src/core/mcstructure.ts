/**
 * 基岩版结构文件 .mcstructure 读写。
 *
 * 移植自 Python `giant_block/structure/mcstructure.py`：
 * - 小端 NBT：根键 format_version、size [x,y,z]、structure_world_origin、
 *   structure.block_indices（两层 Int，layer0 为调色板索引，按 x→y→z 展开，-1=结构外）、
 *   structure.palette.default.block_palette（[{name, states, val, version}]）。
 * - layer1 为含水层，解析时忽略；``minecraft:air`` 视为空气（null）。
 * - size[1] > MAX_SOURCE_SIZE_Y（24）报错（世界 y -64..320 共 384 格）。
 * - 写出时调色板索引 0 固定为 minecraft:air，layer1 全 -1。
 */

import { MAX_SOURCE_SIZE_Y } from './ir';
import {
  TAG_COMPOUND,
  TAG_INT,
  TAG_LIST,
  asCompound,
  asListItems,
  asNumber,
  asString,
  maybeGunzip,
  parseNbt,
  plainToStateTag,
  plainValue,
  serializeNbt,
  tagCompound,
  tagInt,
  tagIntList,
  tagList,
  tagShort,
  tagString,
  type NbtCompound,
  type NbtPlain,
  type NbtTag,
} from './nbt';
import {
  BLOCK_PALETTE_VERSION,
  STRUCTURE_VOID_INDEX,
  createSourceStructure,
  type SourceBlock,
  type SourceStructure,
  type StateValue,
} from './source';

function normalizeStates(plain: NbtPlain | undefined): Record<string, StateValue> {
  const states: Record<string, StateValue> = {};
  if (plain === undefined || plain === null || typeof plain !== 'object' || Array.isArray(plain)) {
    return states;
  }
  for (const [key, value] of Object.entries(plain)) {
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      states[key] = value;
    } else {
      states[key] = String(value);
    }
  }
  return states;
}

/**
 * 解析 .mcstructure 字节流（小端 NBT，可带 gzip）为 SourceStructure。
 * @param maxSizeY 纵向体素上限（默认 MAX_SOURCE_SIZE_Y=24，与 Python 参考实现一致）
 */
export function parseMcstructure(
  bytes: Uint8Array,
  maxSizeY: number = MAX_SOURCE_SIZE_Y,
): SourceStructure {
  const root = parseNbt(maybeGunzip(bytes), true);

  if (root.size === undefined || root.structure === undefined) {
    throw new Error('缺少 size 或 structure 键');
  }
  const size = asListItems(root.size, 'size').map((item) => asNumber(item, 'size'));
  if (size.length !== 3 || Math.min(...size) < 1) {
    throw new Error(`非法 size: (${size.join(', ')})`);
  }
  if (size[1] > maxSizeY) {
    throw new Error(
      `模型纵向 ${size[1]} 体素超过上限 ${maxSizeY}` +
        `（世界 y 范围 -64..320 共 ${maxSizeY * 16} 格）`,
    );
  }

  const structure = asCompound(root.structure, 'structure');
  const paletteRootTag = structure.palette;
  const paletteRoot = paletteRootTag ? asCompound(paletteRootTag, 'structure.palette') : {};
  if (paletteRoot.default === undefined) {
    throw new Error('缺少 structure.palette.default 键');
  }
  const defaultPalette = asCompound(paletteRoot.default, 'structure.palette.default');
  const blockPaletteTags = defaultPalette.block_palette
    ? asListItems(defaultPalette.block_palette, 'block_palette')
    : [];

  const palette: SourceBlock[] = [];
  for (const entryTag of blockPaletteTags) {
    const entry = asCompound(entryTag, 'block_palette 条目');
    const name = entry.name !== undefined ? asString(entry.name, 'name') : 'minecraft:air';
    const states = normalizeStates(entry.states !== undefined ? plainValue(entry.states) : undefined);
    const aux = entry.val !== undefined ? Math.trunc(asNumber(entry.val, 'val')) : 0;
    palette.push({ name, states, aux });
  }

  const indicesTags = structure.block_indices
    ? asListItems(structure.block_indices, 'block_indices')
    : [];
  if (indicesTags.length === 0) {
    throw new Error('缺少 block_indices 键');
  }
  const primary = asListItems(indicesTags[0], 'block_indices[0]');
  const [sizeX, sizeY, sizeZ] = size;
  const expected = sizeX * sizeY * sizeZ;
  if (primary.length !== expected) {
    throw new Error(`block_indices 长度 ${primary.length} 与 size 体积 ${expected} 不符`);
  }

  const blocks: (SourceBlock | null)[] = [];
  for (const rawIndex of primary) {
    const index = asNumber(rawIndex, 'block_indices 项');
    if (
      index === STRUCTURE_VOID_INDEX ||
      index < 0 ||
      index >= palette.length ||
      !Number.isInteger(index)
    ) {
      blocks.push(null);
    } else {
      const block = palette[index];
      blocks.push(block.name === 'minecraft:air' ? null : block);
    }
  }

  return createSourceStructure([sizeX, sizeY, sizeZ], blocks);
}

function stateRecordToNbt(states: Record<string, StateValue>): NbtTag {
  const entries: NbtCompound = {};
  for (const [key, value] of Object.entries(states)) {
    entries[String(key)] = plainToStateTag(value as NbtPlain);
  }
  return tagCompound(entries);
}

/** 把 SourceStructure 序列化为 .mcstructure 字节（未压缩小端 NBT）。 */
export function serializeMcstructure(structure: SourceStructure): Uint8Array {
  const palette: SourceBlock[] = [{ name: 'minecraft:air', states: {}, aux: 0 }];
  const paletteIndex = new Map<string, number>();
  paletteIndex.set('minecraft:air\u0001[]\u00010', 0);

  const primary: number[] = [];
  for (const block of structure.blocks) {
    if (block === null || block.name === 'minecraft:air') {
      primary.push(0);
      continue;
    }
    const sortedStates = Object.keys(block.states)
      .sort()
      .map((key) => [key, block.states[key]]);
    const key = `${block.name}\u0001${JSON.stringify(sortedStates)}\u0001${block.aux}`;
    let index = paletteIndex.get(key);
    if (index === undefined) {
      index = palette.length;
      paletteIndex.set(key, index);
      palette.push(block);
    }
    primary.push(index);
  }

  const blockPaletteTags: NbtTag[] = palette.map((entry) =>
    tagCompound({
      name: tagString(entry.name),
      states: stateRecordToNbt(entry.states),
      val: tagShort(entry.aux),
      version: tagInt(BLOCK_PALETTE_VERSION),
    }),
  );

  const [sizeX, sizeY, sizeZ] = structure.size;
  const secondary: number[] = [];
  for (let i = 0; i < primary.length; i += 1) {
    secondary.push(-1);
  }

  const root: NbtCompound = {
    format_version: tagInt(1),
    size: tagIntList([sizeX, sizeY, sizeZ]),
    structure: tagCompound({
      block_indices: tagList(TAG_LIST, [tagIntList(primary), tagIntList(secondary)]),
      entities: tagList(TAG_COMPOUND, []),
      palette: tagCompound({
        default: tagCompound({
          block_palette: tagList(TAG_COMPOUND, blockPaletteTags),
          block_position_data: tagCompound({}),
        }),
      }),
    }),
    structure_world_origin: tagIntList([0, 0, 0]),
  };
  return serializeNbt(root, true);
}

/** 判断 NBT 列表是否以 Int 列表为元素（供调试/校验使用）。 */
export function isIntListTag(tag: NbtTag): boolean {
  if (tag.type !== TAG_LIST) {
    return false;
  }
  const { items } = tag.value as { elementType: number; items: NbtTag[] };
  return items.every((item) => item.type === TAG_INT);
}
