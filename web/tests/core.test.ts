/**
 * 核心逻辑单元测试：与 Python 参考实现（tests/test_ir.py 等）对齐，
 * 并对参考结构 fish1 / jxfk_ck1 的全网格 IR 指纹做回归。
 */

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { gunzipSync } from 'fflate';
import { beforeAll, describe, expect, it } from 'vitest';
import { ensureVoxelVariants, readCachedVoxelJson } from './helpers/voxelCache';

import {
  bedrockIdToJavaId,
  bedrockStructureToIr,
  blockIdToCanonical,
  canonicalFromBedrockBlock,
  canonicalToBedrockSource,
  detectEdition,
  irToBedrockStructure,
  normalizeEdition,
  parseStructure,
  serializeStructure,
} from '../src/core/adapters';
import {
  CanonicalBlock,
  StructureGrid,
  formatBlockState,
  parseBlockState,
} from '../src/core/ir';
import {
  buildColorCandidates,
  matchVoxelsToGrid,
  serializeVoxelMcstructure,
} from '../src/core/colorMatch';
import { parseJavaStructure, serializeJavaStructure, writeJavaStructure } from '../src/core/javaStructure';
import { asCompound, asListItems, asNumber, asString, parseNbt } from '../src/core/nbt';
import { parseMcstructure, serializeMcstructure } from '../src/core/mcstructure';
import { createSourceStructure, type SourceBlock } from '../src/core/source';
import { BAN_BLOCKS, BLOCK_COLORS, FULL_BLOCKS } from '../src/data';

const PROJECT_DIR = resolve(__dirname, '..', '..');
const REFERENCE_DIR = resolve(PROJECT_DIR, '..', '参考信息', '结构方块参考');

function hashGrid(grid: StructureGrid): string {
  const lines = grid.blocks.map((block) => (block === null ? '' : formatBlockState(block)));
  return createHash('sha256').update(lines.join('\n'), 'utf8').digest('hex');
}

beforeAll(() => {
  ensureVoxelVariants([{ id: 'bricks', safe: 'default' }]);
});

describe('CanonicalBlock 规范文本', () => {
  it('纯 id 默认补命名空间', () => {
    const block = parseBlockState('Stone');
    expect(block.blockId).toBe('minecraft:stone');
    expect(block.states).toEqual({});
    expect(formatBlockState(block)).toBe('minecraft:stone');
  });

  it('状态按字母序排序并可回环', () => {
    const block = parseBlockState(
      'minecraft:oak_stairs[waterlogged=false,half=bottom,facing=east,shape=straight]',
    );
    expect(formatBlockState(block)).toBe(
      'minecraft:oak_stairs[facing=east,half=bottom,shape=straight,waterlogged=false]',
    );
    expect(block.states.half).toBe('bottom');
  });

  it('布尔与数值状态归一化为字符串', () => {
    const block = new CanonicalBlock('Oak_Door', { OPEN: true, facing: 'West' });
    expect(block.states).toEqual({ facing: 'west', open: 'true' });
  });

  it('非法属性文本抛错', () => {
    expect(() => parseBlockState('minecraft:oak_door[facing]')).toThrow();
  });
});

describe('单个方块 id 解析', () => {
  it('Java id 可带状态', () => {
    const block = blockIdToCanonical(
      'minecraft:oak_stairs[facing=east,half=bottom,shape=straight]',
      'java',
    );
    expect(block.blockId).toBe('minecraft:oak_stairs');
    expect(block.states.facing).toBe('east');
  });

  it('基岩 id 归一为 Java id', () => {
    expect(bedrockIdToJavaId('brick_block')).toBe('minecraft:bricks');
    expect(bedrockIdToJavaId('lit_pumpkin')).toBe('minecraft:jack_o_lantern');
    expect(bedrockIdToJavaId('grass_path')).toBe('minecraft:dirt_path');
    expect(bedrockIdToJavaId('minecraft:wooden_door')).toBe('minecraft:oak_door');
  });

  it('版本归一化', () => {
    expect(normalizeEdition('JE')).toBe('java');
    expect(normalizeEdition('Bedrock')).toBe('bedrock');
    expect(() => normalizeEdition('unknown')).toThrow();
  });

  it('扩展名识别', () => {
    expect(detectEdition('fish1.mcstructure')).toBe('bedrock');
    expect(detectEdition('sample.NBT')).toBe('java');
    expect(detectEdition('voxel.json')).toBeNull();
  });
});

describe('基岩方块 → IR', () => {
  it('墙火把方向取反', () => {
    const torch: SourceBlock = { name: 'minecraft:torch', states: { torch_facing_direction: 'south' }, aux: 0 };
    const canonical = canonicalFromBedrockBlock(torch);
    expect(canonical.blockId).toBe('minecraft:wall_torch');
    expect(canonical.states).toEqual({ facing: 'north' });
  });

  it('床颜色来自 aux', () => {
    const bed: SourceBlock = {
      name: 'minecraft:bed',
      states: { direction: 2, head_piece_bit: 1, occupied_bit: 0 },
      aux: 14 * 16,
    };
    const canonical = canonicalFromBedrockBlock(bed);
    expect(canonical.blockId).toBe('minecraft:red_bed');
    expect(canonical.states).toEqual({ facing: 'north', part: 'head' });
  });

  it('栅栏连接相邻完整方块', () => {
    const fence: SourceBlock = { name: 'minecraft:oak_fence', states: {}, aux: 0 };
    const stone: SourceBlock = { name: 'minecraft:stone', states: {}, aux: 0 };
    const structure = createSourceStructure([2, 1, 1], [fence, stone]);
    const canonical = canonicalFromBedrockBlock(fence, structure, [0, 0, 0]);
    expect(canonical.blockId).toBe('minecraft:oak_fence');
    expect(canonical.states.east).toBe('true');
    expect(canonical.states.west).toBe('false');
  });

  it('门上半取 y-1 下半状态', () => {
    const lower: SourceBlock = {
      name: 'minecraft:spruce_door',
      states: { door_hinge_bit: 0, 'minecraft:cardinal_direction': 'west', open_bit: 1, upper_block_bit: 0 },
      aux: 0,
    };
    const upper: SourceBlock = {
      name: 'minecraft:spruce_door',
      states: { door_hinge_bit: 0, 'minecraft:cardinal_direction': 'west', open_bit: 0, upper_block_bit: 1 },
      aux: 0,
    };
    const structure = createSourceStructure([1, 2, 1], [lower, upper]);
    const canonical = canonicalFromBedrockBlock(upper, structure, [0, 1, 0]);
    expect(canonical.blockId).toBe('minecraft:spruce_door');
    expect(canonical.states.half).toBe('upper');
    expect(canonical.states.open).toBe('true');
  });
});

describe('参考结构 → IR 全网格回归（与 Python 参考实现一致）', () => {
  it('fish1', () => {
    const bytes = new Uint8Array(readFileSync(resolve(REFERENCE_DIR, 'fish1.mcstructure')));
    const raw = parseMcstructure(bytes);
    const grid = bedrockStructureToIr(raw);
    expect(grid.size).toEqual([10, 10, 7]);
    expect(grid.voxelCount).toBe(raw.voxelCount);
    expect(grid.voxelCount).toBe(138);
    expect(grid.paletteUsage).toEqual({
      'minecraft:black_wool': 2,
      'minecraft:cyan_concrete': 16,
      'minecraft:cyan_wool': 39,
      'minecraft:lime_concrete': 27,
      'minecraft:lime_wool': 54,
    });
    expect(hashGrid(grid)).toBe('51e8c803ceeb11e0e0c7f61fdb41fbc99872821994bbde8a2e722ce532974d8d');
  });

  it('jxfk_ck1', () => {
    const bytes = new Uint8Array(readFileSync(resolve(REFERENCE_DIR, 'jxfk_ck1.mcstructure')));
    const grid = parseStructure(bytes, 'bedrock');
    expect(grid.size).toEqual([32, 11, 7]);
    expect(grid.voxelCount).toBe(530);
    expect(Object.keys(grid.paletteUsage).length).toBe(146);
    // 硬编码方块（箱子/铜傀儡雕像）保留基岩朝向与默认姿态后新增 2 个状态键
    expect(hashGrid(grid)).toBe('8a16a4a60660fb085efd6846aefd9f0b56c636e8a45fa10c56e0de6f474ab555');
  });

  it('Java .nbt（含门/床/栅栏/墙等状态属性）与基岩输入结果一致', () => {
    const bytes = new Uint8Array(readFileSync(resolve(__dirname, 'fixtures', 'jxfk_ck1.nbt')));
    const grid = parseStructure(bytes, 'java');
    expect(grid.size).toEqual([32, 11, 7]);
    expect(grid.voxelCount).toBe(530);
    expect(Object.keys(grid.paletteUsage).length).toBe(146);
    expect(hashGrid(grid)).toBe('8a16a4a60660fb085efd6846aefd9f0b56c636e8a45fa10c56e0de6f474ab555');
  });
});

describe('Java 26.3 结构格式（palette id/properties、DataVersion 5023）', () => {
  const samplePath = resolve(PROJECT_DIR, '..', '参考信息', 'JAVA版26.3结构方块', '26.3.nbt');

  it('解析 26.3.nbt 样例（新格式调色板 + 忽略方块实体 nbt）', () => {
    const grid = parseStructure(new Uint8Array(readFileSync(samplePath)), 'java');
    expect(grid.size).toEqual([4, 4, 4]);
    expect(grid.voxelCount).toBe(22);
    expect(Object.keys(grid.paletteUsage).length).toBe(17);
    expect(grid.blocks.filter((b) => b === null).length).toBe(42);
    expect(hashGrid(grid)).toBe('47d5e2e83a16836c1cf94bd8500d4da50b9fe79e967bc6ca2c83ba378adf3f0d');
    expect(formatBlockState(grid.getBlock(0, 0, 0)!)).toBe('minecraft:structure_block[mode=save]');
    expect(formatBlockState(grid.getBlock(3, 0, 2)!)).toBe(
      'minecraft:leaf_litter[facing=east,segment_amount=2]',
    );
    expect(formatBlockState(grid.getBlock(3, 1, 0)!)).toBe(
      'minecraft:spruce_door[facing=south,half=lower,hinge=right,open=false,powered=false]',
    );
    expect(formatBlockState(grid.getBlock(3, 2, 0)!)).toBe(
      'minecraft:spruce_door[facing=south,half=upper,hinge=right,open=false,powered=false]',
    );
    expect(formatBlockState(grid.getBlock(1, 0, 2)!)).toBe(
      'minecraft:spruce_trapdoor[facing=north,half=bottom,open=false,powered=false,waterlogged=false]',
    );
  });

  it('写出为 26.3 格式（id/properties、DataVersion 5023），旧格式 Name/Properties 仍可解析', () => {
    const grid = new StructureGrid([2, 1, 1], [
      new CanonicalBlock('minecraft:oak_stairs', { facing: 'east', half: 'bottom', shape: 'straight' }),
      new CanonicalBlock('minecraft:stone'),
    ]);
    const bytes = writeJavaStructure(grid);
    const root = parseNbt(gunzipSync(bytes), false);
    expect(asNumber(root.DataVersion)).toBe(5023);
    const palette = asListItems(root.palette, 'palette').map((item) => asCompound(item, 'entry'));
    expect(palette.length).toBe(2);
    expect(asString(palette[0].id)).toBe('minecraft:oak_stairs');
    expect(palette[0].Name).toBeUndefined();
    const props = asCompound(palette[0].properties, 'properties');
    expect(asString(props.facing)).toBe('east');
    expect(asString(props.half)).toBe('bottom');
    expect(asString(props.shape)).toBe('straight');
    expect(asString(palette[1].id)).toBe('minecraft:stone');
    expect(palette[1].properties).toBeUndefined();
    const blockEntries = asListItems(root.blocks, 'blocks');
    expect(blockEntries.length).toBe(2);
    const restored = parseJavaStructure(bytes);
    expect(restored.blocks.map((b) => (b === null ? null : formatBlockState(b)))).toEqual(
      grid.blocks.map((b) => (b === null ? null : formatBlockState(b))),
    );

    // 旧版（Java 26.2 及以前 Name/Properties）夹具仍可读取
    const legacy = new Uint8Array(
      readFileSync(resolve(__dirname, 'fixtures', 'jxfk_ck1.nbt')),
    );
    const legacyGrid = parseJavaStructure(legacy);
    expect(legacyGrid.size).toEqual([32, 11, 7]);
    expect(legacyGrid.voxelCount).toBe(530);
  });
});

describe('结构文件读写', () => {
  it('Java .nbt 回环', () => {
    const grid = new StructureGrid([2, 2, 2], [
      new CanonicalBlock('minecraft:stone'),
      null,
      new CanonicalBlock('minecraft:oak_stairs', { facing: 'east', half: 'bottom', shape: 'straight' }),
      new CanonicalBlock('minecraft:dirt'),
      null,
      new CanonicalBlock('minecraft:stone'),
      null,
      new CanonicalBlock('minecraft:oak_stairs', { facing: 'east' }),
    ]);
    const bytes = writeJavaStructure(grid);
    const restored = parseJavaStructure(bytes);
    expect(restored.size).toEqual(grid.size);
    expect(restored.blocks.map((b) => (b === null ? null : formatBlockState(b)))).toEqual(
      grid.blocks.map((b) => (b === null ? null : formatBlockState(b))),
    );
  });

  it('按版本分发读写：无状态方块可无损往返两种格式', () => {
    const grid = new StructureGrid([2, 1, 1], [
      new CanonicalBlock('minecraft:stone'),
      new CanonicalBlock('minecraft:bricks'),
    ]);
    const javaBytes = serializeStructure(grid, 'java');
    expect(parseStructure(javaBytes, 'java').blocks.map((b) => formatBlockState(b!))).toEqual([
      'minecraft:stone',
      'minecraft:bricks',
    ]);
    const bedrockBytes = serializeStructure(grid, 'bedrock');
    expect(parseStructure(bedrockBytes, 'bedrock').blocks.map((b) => formatBlockState(b!))).toEqual([
      'minecraft:stone',
      'minecraft:bricks',
    ]);
  });

  it('带状态方块输出基岩结构抛错（与 Python 现状一致）', () => {
    const grid = new StructureGrid([1, 1, 1], [
      new CanonicalBlock('minecraft:oak_stairs', { facing: 'east' }),
    ]);
    expect(() => irToBedrockStructure(grid)).toThrow(/尚未实现/);
    expect(() => serializeStructure(grid, 'bedrock')).toThrow();
  });

  it('无色床 → 基岩 bed + 颜色 aux；有状态抛错', () => {
    expect(canonicalToBedrockSource(new CanonicalBlock('minecraft:red_bed'))).toEqual({
      name: 'minecraft:bed',
      states: {},
      aux: 14 * 16,
    });
    expect(() =>
      canonicalToBedrockSource(new CanonicalBlock('minecraft:red_bed', { part: 'head' })),
    ).toThrow();
  });

  it('mcstructure 写出可被自身解析且保留状态与 aux', () => {
    const raw = createSourceStructure([1, 1, 2], [
      { name: 'minecraft:oak_stairs', states: { weirdo_direction: 2, upside_down_bit: 0 }, aux: 0 },
      { name: 'minecraft:bed', states: { direction: 2, head_piece_bit: 1 }, aux: 224 },
    ]);
    const bytes = serializeMcstructure(raw);
    const restored = parseMcstructure(bytes);
    expect(restored.size).toEqual([1, 1, 2]);
    expect(restored.blocks[0]).toEqual(raw.blocks[0]);
    expect(restored.blocks[1]).toEqual(raw.blocks[1]);
  });
});

describe('体素 → 最近色方块 → 结构产物（与 Python 产物逐字节对比）', () => {
  const candidates = buildColorCandidates(BLOCK_COLORS, FULL_BLOCKS, BAN_BLOCKS);

  it('候选集规模与 ban 生效', () => {
    const allowed = candidates.filter((c) => c.id === 'sand');
    const banned = BAN_BLOCKS.has('sand');
    expect(allowed.length === 0).toBe(banned);
    expect(candidates.length).toBeGreaterThan(100);
  });

  it('bricks 体素：基岩 .mcstructure 与 Python 产物字节一致', () => {
    const voxelData = readCachedVoxelJson('bricks', 'default');
    const result = matchVoxelsToGrid(voxelData, candidates);
    expect(result.grid.size).toEqual([16, 16, 16]);
    expect(result.grid.voxelCount).toBe(1352);
    const tsBytes = serializeVoxelMcstructure(result.grid);
    const pyBytes = new Uint8Array(
      readFileSync(resolve(PROJECT_DIR, 'output', 'structures', 'bricks', 'default.mcstructure')),
    );
    expect(tsBytes.length).toBe(pyBytes.length);
    expect(Buffer.from(tsBytes).equals(Buffer.from(pyBytes))).toBe(true);
  });

  it('bricks 体素：Java .nbt（解压后 NBT）与 Python 产物字节一致', () => {
    const voxelData = readCachedVoxelJson('bricks', 'default');
    const { grid } = matchVoxelsToGrid(voxelData, candidates);
    const tsRaw = serializeJavaStructure(grid);
    const tsGz = writeJavaStructure(grid);
    const pyGz = new Uint8Array(
      readFileSync(resolve(PROJECT_DIR, 'output', 'structures', 'bricks', 'default.nbt')),
    );
    const pyRaw = gunzipSync(pyGz);
    expect(Buffer.from(tsRaw).equals(Buffer.from(pyRaw))).toBe(true);
    expect(Buffer.from(gunzipSync(tsGz)).equals(Buffer.from(pyRaw))).toBe(true);
  });

  it('支持 hex 数组格式体素 JSON', () => {
    const result = matchVoxelsToGrid([[0, 0, 0, 'FFFFFF']], candidates);
    expect(result.grid.voxelCount).toBe(1);
    // 候选集中与纯白最近的是 stripped_pale_oak_wood（与 Python closest_block 一致）
    expect(result.grid.getBlock(0, 0, 0)?.blockId).toBe('minecraft:stripped_pale_oak_wood');
  });
});
