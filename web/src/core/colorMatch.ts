/**
 * 体素 RGB → 最近色完整方块 → 结构文件（颜色匹配与体素化转方块）。
 *
 * 移植自 Python `giant_block/structure/structure_builder.py` 与
 * `java_structure.build_java_structure_from_rgb`：
 * - 候选集 = block_colors.json ∩ full_blocks.json ∖ ban_blocks.json；
 * - 距离为 RGB 平方欧氏距离，按 block_colors 键顺序取严格更小者（平局取先出现）；
 * - 体素 JSON 支持两种格式：dict（x/y/z/r/g/b）与 [x,y,z,"RRGGBB"] / [x,y,z,r,g,b]；
 * - 非空判定 ``r>0 || g>0 || b>0``（与 Python any(rgb > 0) 一致，纯黑视作空）。
 */

import { CanonicalBlock, StructureGrid } from './ir';
import {
  TAG_COMPOUND,
  TAG_LIST,
  serializeNbt,
  tagCompound,
  tagInt,
  tagIntList,
  tagList,
  tagShort,
  tagString,
  type NbtCompound,
  type NbtTag,
} from './nbt';
import { BLOCK_PALETTE_VERSION } from './source';

/** 体素网格默认边长（16³ 巨型方块）。 */
export const VOXEL_SIZE = 16;

export type Rgb = [number, number, number];

export interface ColorCandidate {
  /** 短 id（无 minecraft: 前缀），与 block_colors.json 一致。 */
  id: string;
  rgb: Rgb;
}

export interface VoxelMatchResult {
  grid: StructureGrid;
  /** 占用体素数 */
  occupied: number;
  /** 规范文本 → 数量 */
  usage: Record<string, number>;
}

/** 「#RRGGBB」→ [r, g, b]。 */
export function hexToRgb(hexStr: string): Rgb {
  const h = hexStr.replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(h)) {
    throw new Error(`非法颜色值: ${hexStr}`);
  }
  return [
    Number.parseInt(h.slice(0, 2), 16),
    Number.parseInt(h.slice(2, 4), 16),
    Number.parseInt(h.slice(4, 6), 16),
  ];
}

/** 构建候选方块列表：block_colors ∩ full_blocks ∖ ban_blocks，保持 block_colors 顺序。 */
export function buildColorCandidates(
  blockColors: Record<string, string>,
  fullBlocks: ReadonlySet<string>,
  banBlocks: ReadonlySet<string>,
): ColorCandidate[] {
  const candidates: ColorCandidate[] = [];
  for (const [id, colorHex] of Object.entries(blockColors)) {
    if (fullBlocks.has(id) && !banBlocks.has(id)) {
      candidates.push({ id, rgb: hexToRgb(colorHex) });
    }
  }
  return candidates;
}

/** 两个 RGB 颜色的平方欧氏距离。 */
export function colorDistance(a: Rgb, b: Rgb): number {
  const dr = a[0] - b[0];
  const dg = a[1] - b[1];
  const db = a[2] - b[2];
  return dr * dr + dg * dg + db * db;
}

/** 找到平均色最接近 voxelRgb 的方块 id（带 minecraft: 前缀）。 */
export function closestBlock(voxelRgb: Rgb, candidates: readonly ColorCandidate[]): string {
  let bestBlock = 'minecraft:air';
  let bestDist = Number.POSITIVE_INFINITY;
  for (const candidate of candidates) {
    const dist = colorDistance(voxelRgb, candidate.rgb);
    if (dist < bestDist) {
      bestDist = dist;
      bestBlock = `minecraft:${candidate.id}`;
    }
  }
  return bestBlock;
}

function toCoordinate(value: unknown, axis: string, max: number): number {
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0 || num > max) {
    throw new Error(`体素坐标越界: ${axis}=${String(value)}（允许 0..${max}）`);
  }
  return Math.trunc(num);
}

/** 把体素 JSON（已解析的对象）填入 (size,size,size,3) RGB 浮点数组。 */
export function voxelJsonToRgb(data: unknown, size: number = VOXEL_SIZE): Float32Array {
  if (!Array.isArray(data)) {
    throw new Error('体素 JSON 应为数组（[{x,y,z,r,g,b}, ...] 或 [[x,y,z,"RRGGBB"], ...]）');
  }
  const rgb = new Float32Array(size * size * size * 3);
  const setVoxel = (x: number, y: number, z: number, r: number, g: number, b: number): void => {
    const offset = ((x * size + y) * size + z) * 3;
    rgb[offset] = r;
    rgb[offset + 1] = g;
    rgb[offset + 2] = b;
  };

  for (const entry of data) {
    if (entry !== null && typeof entry === 'object' && !Array.isArray(entry)) {
      const record = entry as Record<string, unknown>;
      const x = toCoordinate(record.x, 'x', size - 1);
      const y = toCoordinate(record.y, 'y', size - 1);
      const z = toCoordinate(record.z, 'z', size - 1);
      setVoxel(x, y, z, Number(record.r), Number(record.g), Number(record.b));
    } else if (Array.isArray(entry)) {
      if (entry.length === 6) {
        const x = toCoordinate(entry[0], 'x', size - 1);
        const y = toCoordinate(entry[1], 'y', size - 1);
        const z = toCoordinate(entry[2], 'z', size - 1);
        setVoxel(x, y, z, Number(entry[3]), Number(entry[4]), Number(entry[5]));
      } else if (entry.length === 4 && typeof entry[3] === 'string') {
        const x = toCoordinate(entry[0], 'x', size - 1);
        const y = toCoordinate(entry[1], 'y', size - 1);
        const z = toCoordinate(entry[2], 'z', size - 1);
        const [r, g, b] = hexToRgb(entry[3]);
        setVoxel(x, y, z, r, g, b);
      }
    }
  }
  return rgb;
}

/**
 * 体素 JSON → 最近色匹配 → IR 结构网格（16³）。
 *
 * 网格按 x→y→z 存储：先 x 外层，再 y，再 z（与 Python numpy 循环 i,j,k 一致）。
 */
export function matchVoxelsToGrid(
  voxelData: unknown,
  candidates: readonly ColorCandidate[],
  size: number = VOXEL_SIZE,
): VoxelMatchResult {
  const rgb = voxelJsonToRgb(voxelData, size);
  const blocks: (CanonicalBlock | null)[] = [];
  let occupied = 0;
  for (let x = 0; x < size; x += 1) {
    for (let y = 0; y < size; y += 1) {
      for (let z = 0; z < size; z += 1) {
        const offset = ((x * size + y) * size + z) * 3;
        const r = rgb[offset];
        const g = rgb[offset + 1];
        const b = rgb[offset + 2];
        if (!(r > 0 || g > 0 || b > 0)) {
          blocks.push(null);
          continue;
        }
        occupied += 1;
        const best = closestBlock([Math.round(r), Math.round(g), Math.round(b)], candidates);
        blocks.push(new CanonicalBlock(best));
      }
    }
  }
  const grid = new StructureGrid([size, size, size], blocks);
  return { grid, occupied, usage: grid.paletteUsage };
}

/**
 * 体素匹配结果 → 基岩 .mcstructure 字节。
 *
 * 严格复刻 Python `structure_builder.build_structure` 的调色板编码
 * （调色板前两项均为 minecraft:air，空气用索引 1），以便与 Python 产物字节对比。
 */
export function serializeVoxelMcstructure(grid: StructureGrid): Uint8Array {
  const [size] = grid.size;
  const paletteBlocks: string[] = ['minecraft:air', 'minecraft:air'];
  const paletteUsed = new Set<string>(['minecraft:air']);
  const blockIndices: number[] = [];

  for (const block of grid.blocks) {
    if (block === null || block.blockId === 'minecraft:air') {
      blockIndices.push(1);
      continue;
    }
    const best = block.blockId;
    if (!paletteUsed.has(best)) {
      paletteUsed.add(best);
      paletteBlocks.push(best);
    }
    blockIndices.push(paletteBlocks.indexOf(best));
  }

  const paletteTags: NbtTag[] = paletteBlocks.map((name) =>
    tagCompound({
      name: tagString(name),
      states: tagCompound({}),
      val: tagShort(0),
      version: tagInt(BLOCK_PALETTE_VERSION),
    }),
  );

  const secondary: number[] = [];
  for (let i = 0; i < blockIndices.length; i += 1) {
    secondary.push(-1);
  }

  const root: NbtCompound = {
    format_version: tagInt(1),
    size: tagIntList([size, size, size]),
    structure: tagCompound({
      block_indices: tagList(TAG_LIST, [tagIntList(blockIndices), tagIntList(secondary)]),
      entities: tagList(TAG_COMPOUND, []),
      palette: tagCompound({
        default: tagCompound({
          block_palette: tagList(TAG_COMPOUND, paletteTags),
          block_position_data: tagCompound({}),
        }),
      }),
    }),
    structure_world_origin: tagIntList([0, 0, 0]),
  };
  return serializeNbt(root, true);
}

/** 调色板来源（可由 UI 传入内置数据）。 */
export interface VoxelPaletteInput {
  blockColors: Record<string, string>;
  fullBlocks: ReadonlySet<string>;
  banBlocks: ReadonlySet<string>;
}
