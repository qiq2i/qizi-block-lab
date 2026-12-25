/**
 * Java 版结构方块文件（.nbt）读写。
 *
 * 移植自 Python `giant_block/structure/java_structure.py`：
 * - gzip 压缩的大端 NBT，根键：DataVersion(int)、size([x,y,z])、
 *   palette([{id, properties?}])、blocks([{pos:[x,y,z], state:int, nbt?}])、entities([])；
 * - **Java 26.3 起**调色板条目用 `id` / `properties`（旧版本为 `Name` / `Properties`），
 *   解析时两种都兼容（按条目字段自动识别）；写出统一为 26.3 格式（DataVersion=5023）；
 * - palette 条目即 Java 方块 id + blockstate 属性，与统一 IR 一一对应；
 * - 空气不写入 blocks（加载时未列出的位置保持原方块）；方块实体 `nbt` 不在 IR 中保留；
 *   调色板按 x→y→z 首次出现顺序去重。
 */

import {
  CanonicalBlock,
  StructureGrid,
  formatBlockState,
  type BlockStates,
} from './ir';
import {
  TAG_BYTE,
  TAG_COMPOUND,
  TAG_INT,
  TAG_INT_ARRAY,
  TAG_LIST,
  TAG_SHORT,
  TAG_STRING,
  asCompound,
  asListItems,
  asNumber,
  asString,
  gzipBytes,
  maybeGunzip,
  parseNbt,
  serializeNbt,
  tagCompound,
  tagInt,
  tagIntList,
  tagList,
  tagString,
  type NbtCompound,
  type NbtTag,
} from './nbt';

/** Java 26.3 结构方块 DataVersion（参考结构 `JAVA版26.3结构方块/26.3.nbt`）。 */
export const JAVA_STRUCTURE_DATA_VERSION = 5023;

/** 旧名兼容：默认写出 / 解析兜底使用 26.3 DataVersion。 */
export const JAVA_DATA_VERSION_FALLBACK = JAVA_STRUCTURE_DATA_VERSION;

/** 读取 [x,y,z] 三元坐标：兼容 TAG_LIST<Int> 与 TAG_Int_Array。 */
function readIntTriple(tag: NbtTag | undefined, label: string): [number, number, number] {
  let values: number[];
  if (tag !== undefined && tag.type === TAG_LIST) {
    values = asListItems(tag, label).map((item) => asNumber(item, label));
  } else if (tag !== undefined && tag.type === TAG_INT_ARRAY) {
    values = (tag.value as Array<number | bigint>).map((value) => Number(value));
  } else {
    throw new Error(`NBT ${label} 缺失或不是整数列表`);
  }
  if (values.length !== 3) {
    throw new Error(`非法 ${label}: (${values.join(', ')})`);
  }
  return [values[0], values[1], values[2]];
}

/** 读取 blockstate 属性值（26.3 为字符串；旧格式/其他工具可能写数字/布尔）。 */
function readPropertyValue(tag: NbtTag | undefined, label: string): string {
  if (tag === undefined) {
    throw new Error(`NBT ${label} 缺失`);
  }
  if (tag.type === TAG_STRING) {
    return String(tag.value);
  }
  if (tag.type === TAG_BYTE) {
    const value = Number(tag.value);
    // Java byte 布尔约定：0/1；其他值保留数值字符串
    return value === 0 ? 'false' : value === 1 ? 'true' : String(value);
  }
  if (tag.type === TAG_INT || tag.type === TAG_SHORT) {
    return String(Number(tag.value));
  }
  throw new Error(`NBT ${label} 不是字符串/数值属性`);
}

/** 读取结构调色板列表：兼容 `palette`（主调色板）与 `palettes`（取第一个）。 */
function readPaletteList(root: NbtCompound): NbtTag[] {
  if (root.palette !== undefined) {
    return asListItems(root.palette, 'palette');
  }
  if (root.palettes !== undefined) {
    const palettes = asListItems(root.palettes, 'palettes');
    if (palettes.length === 0) {
      throw new Error('palettes 为空');
    }
    return asListItems(palettes[0], 'palettes[0]');
  }
  throw new Error('缺少 palette 键');
}

/** 解析 Java 结构方块 .nbt（gzip 大端 NBT）为统一 IR 网格。 */
export function parseJavaStructure(bytes: Uint8Array): StructureGrid {
  const root = parseNbt(maybeGunzip(bytes), false);

  for (const key of ['size', 'blocks']) {
    if (root[key] === undefined) {
      throw new Error(`缺少 ${key} 键`);
    }
  }

  const size = asListItems(root.size, 'size').map((item) => asNumber(item, 'size'));
  if (size.length !== 3 || Math.min(...size) < 1) {
    throw new Error(`非法 size: (${size.join(', ')})`);
  }

  const palette: CanonicalBlock[] = [];
  for (const entryTag of readPaletteList(root)) {
    const entry = asCompound(entryTag, 'palette 条目');
    // Java 26.3: {id, properties?}；旧格式: {Name, Properties?}
    const nameTag = entry.id ?? entry.Name;
    if (nameTag === undefined) {
      throw new Error('palette 条目缺少 id / Name');
    }
    const name = asString(nameTag, 'palette.id');
    const states: BlockStates = {};
    const propsTag = entry.properties ?? entry.Properties;
    if (propsTag !== undefined) {
      const props = asCompound(propsTag, 'palette.properties');
      for (const [key, value] of Object.entries(props)) {
        states[String(key)] = readPropertyValue(value, `palette.properties.${key}`);
      }
    }
    palette.push(new CanonicalBlock(name, states));
  }

  const [sizeX, sizeY, sizeZ] = size;
  const blocks: (CanonicalBlock | null)[] = new Array(sizeX * sizeY * sizeZ).fill(null);
  for (const entryTag of asListItems(root.blocks, 'blocks')) {
    const entry = asCompound(entryTag, 'blocks 条目');
    const [x, y, z] = readIntTriple(entry.pos, 'blocks.pos');
    if (x < 0 || x >= sizeX || y < 0 || y >= sizeY || z < 0 || z >= sizeZ) {
      throw new Error(`方块坐标越界: (${x}, ${y}, ${z}), size=(${sizeX}, ${sizeY}, ${sizeZ})`);
    }
    const stateIndex = Math.trunc(asNumber(entry.state, 'blocks.state'));
    if (stateIndex < 0 || stateIndex >= palette.length) {
      throw new Error(`非法 state 索引: ${stateIndex}`);
    }
    const block = palette[stateIndex];
    if (block.blockId === 'minecraft:air') {
      continue;
    }
    blocks[(x * sizeY + y) * sizeZ + z] = block;
  }

  return new StructureGrid([sizeX, sizeY, sizeZ], blocks);
}

/** 把 IR 网格序列化为 Java 结构方块大端 NBT 字节（未压缩）。 */
export function serializeJavaStructure(
  grid: StructureGrid,
  dataVersion: number = JAVA_DATA_VERSION_FALLBACK,
): Uint8Array {
  const palette: CanonicalBlock[] = [];
  const paletteIndex = new Map<string, number>();
  const blockEntries: NbtTag[] = [];

  const [sizeX, sizeY, sizeZ] = grid.size;
  for (let x = 0; x < sizeX; x += 1) {
    for (let y = 0; y < sizeY; y += 1) {
      for (let z = 0; z < sizeZ; z += 1) {
        const block = grid.getBlock(x, y, z);
        if (block === null || block.blockId === 'minecraft:air') {
          continue;
        }
        const text = formatBlockState(block);
        let index = paletteIndex.get(text);
        if (index === undefined) {
          index = palette.length;
          paletteIndex.set(text, index);
          palette.push(block);
        }
        blockEntries.push(
          tagCompound({
            pos: tagIntList([x, y, z]),
            state: tagInt(index),
          }),
        );
      }
    }
  }

  const paletteEntries: NbtTag[] = palette.map((block) => {
    // Java 26.3 结构格式：调色板条目为 {id, properties?}
    const entry: NbtCompound = { id: tagString(block.blockId) };
    if (Object.keys(block.states).length > 0) {
      const props: NbtCompound = {};
      for (const key of Object.keys(block.states).sort()) {
        props[key] = tagString(block.states[key]);
      }
      entry.properties = tagCompound(props);
    }
    return tagCompound(entry);
  });

  const root: NbtCompound = {
    DataVersion: tagInt(dataVersion),
    size: tagIntList([sizeX, sizeY, sizeZ]),
    palette: tagList(TAG_COMPOUND, paletteEntries),
    blocks: tagList(TAG_COMPOUND, blockEntries),
    entities: tagList(TAG_COMPOUND, []),
  };
  return serializeNbt(root, false);
}

/** 把 IR 网格写出为 Java 结构方块 .nbt（gzip 大端 NBT）。 */
export function writeJavaStructure(
  grid: StructureGrid,
  dataVersion: number = JAVA_DATA_VERSION_FALLBACK,
): Uint8Array {
  return gzipBytes(serializeJavaStructure(grid, dataVersion));
}
