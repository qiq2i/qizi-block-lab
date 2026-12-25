/**
 * 统一中间表示（IR）与命名规范（以 Java 版为主）。
 *
 * 移植自 Python `giant_block/ir.py`，规范见 `docs/IR_SPEC.md`：
 * - 方块 id：Java 资源位置，小写、始终带命名空间（默认 ``minecraft:``）；
 * - 状态：Java blockstate 属性字典，键值小写字符串，属性按字母序；
 * - 规范文本：``minecraft:oak_stairs[facing=east,half=bottom,shape=straight]``；
 * - 结构网格 StructureGrid：``index = (x * size_y + y) * size_z + z``，None 表示空气/结构外。
 */

/** 世界高度范围 -64..320（384 格）= 24 个 16³ 巨型方块。 */
export const MAX_SOURCE_SIZE_Y = 24;

export type BlockStates = Record<string, string>;

export type BlockStateInputValue = string | number | boolean;

/** 把方块 id 归一化为小写并补全 ``minecraft:`` 命名空间。 */
export function normalizeBlockId(blockId: string): string {
  const id = blockId.trim().toLowerCase();
  return id.includes(':') ? id : `minecraft:${id}`;
}

/** 把 Java blockstate 属性值转成规范字符串（布尔 → "true"/"false"）。 */
export function normalizeStateValue(value: BlockStateInputValue): string {
  if (typeof value === 'boolean') {
    return value ? 'true' : 'false';
  }
  return String(value).trim().toLowerCase();
}

/** IR 方块：Java 方块 id + Java blockstate 属性。 */
export class CanonicalBlock {
  readonly blockId: string;
  readonly states: BlockStates;

  constructor(blockId: string, states: Record<string, BlockStateInputValue> = {}) {
    this.blockId = normalizeBlockId(blockId);
    const normalized: BlockStates = {};
    for (const key of Object.keys(states).sort()) {
      normalized[String(key).trim().toLowerCase()] = normalizeStateValue(states[key]);
    }
    this.states = normalized;
  }

  /** 不带 ``minecraft:`` 命名空间的短 id。 */
  get shortId(): string {
    const index = this.blockId.indexOf(':');
    return index >= 0 ? this.blockId.slice(index + 1) : this.blockId;
  }

  get hasStates(): boolean {
    return Object.keys(this.states).length > 0;
  }

  toString(): string {
    return formatBlockState(this);
  }
}

/** 规范文本：``id[prop=val,...]``，属性按字母序；无状态时仅 id。 */
export function formatBlockState(block: CanonicalBlock): string {
  const keys = Object.keys(block.states).sort();
  if (keys.length === 0) {
    return block.blockId;
  }
  const inner = keys.map((key) => `${key}=${block.states[key]}`).join(',');
  return `${block.blockId}[${inner}]`;
}

/** 解析 ``id[prop=val,...]``（或纯 id）为 CanonicalBlock；id 可省略命名空间。 */
export function parseBlockState(text: string): CanonicalBlock {
  const rawText = text.trim();
  if (!rawText) {
    throw new Error('方块状态文本为空');
  }
  let raw = rawText;
  const states: BlockStates = {};
  if (rawText.includes('[')) {
    if (!rawText.endsWith(']')) {
      throw new Error(`非法的方块状态文本: ${text}`);
    }
    const bracketIndex = rawText.indexOf('[');
    raw = rawText.slice(0, bracketIndex);
    const inner = rawText.slice(bracketIndex + 1, -1);
    for (const piece of inner.split(',')) {
      const part = piece.trim();
      if (!part) {
        continue;
      }
      if (!part.includes('=')) {
        throw new Error(`非法属性: ${part} (in ${text})`);
      }
      const eq = part.indexOf('=');
      const key = part.slice(0, eq).trim();
      const value = part.slice(eq + 1).trim();
      states[key] = value;
    }
  }
  if (!raw.trim()) {
    throw new Error(`非法的方块状态文本: ${text}`);
  }
  return new CanonicalBlock(raw, states);
}

/** 结构网格：尺寸 + 按 x→y→z 扁平存储的方块网格（null = 空气/结构外）。 */
export class StructureGrid {
  readonly size: readonly [number, number, number];
  readonly blocks: (CanonicalBlock | null)[];

  constructor(size: readonly [number, number, number], blocks: (CanonicalBlock | null)[]) {
    const [sizeX, sizeY, sizeZ] = size;
    if (sizeX < 1 || sizeY < 1 || sizeZ < 1) {
      throw new Error(`非法尺寸: (${sizeX}, ${sizeY}, ${sizeZ})`);
    }
    const expected = sizeX * sizeY * sizeZ;
    if (blocks.length !== expected) {
      throw new Error(`网格长度 ${blocks.length} 与尺寸体积 ${expected} 不符`);
    }
    this.size = [sizeX, sizeY, sizeZ];
    this.blocks = blocks;
  }

  /** 返回 (x, y, z) 对应的扁平索引；越界抛错。 */
  indexOf(x: number, y: number, z: number): number {
    const [sizeX, sizeY, sizeZ] = this.size;
    if (x < 0 || x >= sizeX || y < 0 || y >= sizeY || z < 0 || z >= sizeZ) {
      throw new RangeError(`坐标越界: (${x}, ${y}, ${z}), size=(${sizeX}, ${sizeY}, ${sizeZ})`);
    }
    return (x * sizeY + y) * sizeZ + z;
  }

  getBlock(x: number, y: number, z: number): CanonicalBlock | null {
    return this.blocks[this.indexOf(x, y, z)];
  }

  setBlock(x: number, y: number, z: number, block: CanonicalBlock | null): void {
    this.blocks[this.indexOf(x, y, z)] = block;
  }

  /** 非空气方块数量。 */
  get voxelCount(): number {
    let count = 0;
    for (const block of this.blocks) {
      if (block !== null) {
        count += 1;
      }
    }
    return count;
  }

  /** 规范文本 → 方块数量（用于报告）。 */
  get paletteUsage(): Record<string, number> {
    const usage: Record<string, number> = {};
    for (const block of this.blocks) {
      if (block !== null) {
        const text = formatBlockState(block);
        usage[text] = (usage[text] ?? 0) + 1;
      }
    }
    return usage;
  }
}
