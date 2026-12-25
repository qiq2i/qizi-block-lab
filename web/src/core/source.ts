/**
 * 结构文件解析的中间原始类型（基岩 .mcstructure 的调色板条目与网格）。
 *
 * 对应 Python `giant_block/structure/mcstructure.py` 的 `SourceBlock` /
 * `SourceStructure`，供 `mcstructure.ts` 与 `stateMapping.ts` 共用（避免循环依赖）。
 */

/** 调色板状态值（来自 NBT 的普通值：数字、字符串或布尔）。 */
export type StateValue = string | number | boolean;

/** .mcstructure 调色板条目解析出的原始方块（基岩/网易命名，未进 IR）。 */
export interface SourceBlock {
  /** 完整方块名，如 ``minecraft:lime_wool``。 */
  name: string;
  /** 基岩 blockstate 状态（NBT 普通值）。 */
  states: Record<string, StateValue>;
  /**
   * 调色板 ``val`` 字段（legacy aux）。外观不能完全由 states 描述的方块
   * （如床）会用它：床 aux = color * 16 + direction + head_piece_bit * 8。
   */
  aux: number;
}

/** .mcstructure 解析后的结构：尺寸 + x→y→z 扁平方块网格。 */
export interface SourceStructure {
  size: [number, number, number];
  blocks: (SourceBlock | null)[];
  indexOf(x: number, y: number, z: number): number;
  getBlock(x: number, y: number, z: number): SourceBlock | null;
  readonly voxelCount: number;
  readonly paletteUsage: Record<string, number>;
}

/** .mcstructure 中表示“结构外”的调色板索引。 */
export const STRUCTURE_VOID_INDEX = -1;

/** 写入 .mcstructure 调色板条目的版本号（BE 1.21.130）。 */
export const BLOCK_PALETTE_VERSION = 18168865;

/** 创建 SourceStructure（带便捷方法）。 */
export function createSourceStructure(
  size: [number, number, number],
  blocks: (SourceBlock | null)[],
): SourceStructure {
  const [sizeX, sizeY, sizeZ] = size;
  return {
    size,
    blocks,
    indexOf(x: number, y: number, z: number): number {
      if (x < 0 || x >= sizeX || y < 0 || y >= sizeY || z < 0 || z >= sizeZ) {
        throw new RangeError(`坐标越界: (${x}, ${y}, ${z}), size=(${sizeX}, ${sizeY}, ${sizeZ})`);
      }
      return (x * sizeY + y) * sizeZ + z;
    },
    getBlock(x: number, y: number, z: number): SourceBlock | null {
      return blocks[this.indexOf(x, y, z)];
    },
    get voxelCount(): number {
      let count = 0;
      for (const block of blocks) {
        if (block !== null) {
          count += 1;
        }
      }
      return count;
    },
    get paletteUsage(): Record<string, number> {
      const usage: Record<string, number> = {};
      for (const block of blocks) {
        if (block !== null) {
          usage[block.name] = (usage[block.name] ?? 0) + 1;
        }
      }
      return usage;
    },
  };
}
