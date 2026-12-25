/**
 * 原版硬编码方块：状态选择 / 基岩状态恢复 / 内置示例完整管线回归。
 *
 * - 6 个内置示例（public/examples/*.nbt）经按需体素化 → 最近色匹配：无均匀回退，
 *   占用体素数与页面显示一致（不再出现整块回退的硬编码方块）；
 * - `hardcodedState` 的混合进制下标与 Python `hardcoded_spec.py` 对齐；
 * - 基岩结构输入把 cardina_direction / aux 等还原为 Java 状态。
 */

import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  canonicalFromBedrockBlock,
  parseStructure,
} from '../src/core/adapters';
import { collectVoxelRequests, giantizeStructure } from '../src/core/giantize';
import {
  getHardcodedListId,
  getHardcodedSafeName,
  getHardcodedStateIndex,
  getHardcodedStateKeys,
} from '../src/core/hardcodedState';
import { createSourceStructure } from '../src/core/source';
import { ensureVoxelVariants, readCachedVoxelJson } from './helpers/voxelCache';

const WEB_DIR = resolve(__dirname, '..');
const PROJECT_DIR = resolve(WEB_DIR, '..');
const EXAMPLES_DIR = resolve(PROJECT_DIR, 'web', 'public', 'examples');

const nodeLoader = {
  async loadVoxelJson(shortId: string, safeName: string) {
    return readCachedVoxelJson(shortId, safeName);
  },
};

describe('硬编码方块状态表（与 Python hardcoded_spec 一致）', () => {
  it('88 个硬编码方块：状态键与安全名', () => {
    expect(getHardcodedStateKeys('chest')).toEqual(['type', 'facing']);
    expect(getHardcodedStateKeys('copper_golem_statue')).toEqual(['facing', 'copper_golem_pose']);
    expect(getHardcodedStateKeys('shulker_box')).toEqual(['facing']);
    expect(getHardcodedStateKeys('red_banner')).toEqual(['rotation']);
    expect(getHardcodedStateKeys('red_wall_banner')).toEqual(['facing']);
    expect(getHardcodedStateKeys('water')).toEqual(['level']);
    expect(getHardcodedStateKeys('conduit')).toEqual([]);
    expect(getHardcodedStateKeys('oak_stairs')).toBeNull();
    expect(getHardcodedStateKeys('not_a_block')).toBeNull();

    // 箱子取值顺序：type(single/left/right) 高位、facing(south/north/east/west) 低位
    expect(getHardcodedStateIndex('chest', {})).toBe(0);
    expect(getHardcodedStateIndex('chest', { facing: 'north', type: 'single' })).toBe(1);
    expect(getHardcodedStateIndex('chest', { facing: 'east', type: 'left' })).toBe(6);
    expect(getHardcodedSafeName('chest', { type: 'single', facing: 'north' })).toBe('state_1');
    expect(getHardcodedListId('chest', 1)).not.toBeNull();
    // 铜傀儡：facing 高位、pose 低位
    expect(getHardcodedSafeName('copper_golem_statue', {
      facing: 'south', copper_golem_pose: 'running',
    })).toBe('state_6');
    // 未知值回退默认 0
    expect(getHardcodedStateIndex('shulker_box', { facing: 'bogus' })).toBe(0);
    expect(getHardcodedStateIndex('shulker_box', { Facing: 'WEST' })).toBe(5);
    // 非硬编码
    expect(getHardcodedSafeName('oak_stairs', { facing: 'east' })).toBeNull();
    expect(getHardcodedListId('oak_stairs', 0)).toBeNull();
  });

  it('基岩方块状态恢复为 Java 朝向/姿态/液面', () => {
    const raw = createSourceStructure([1, 1, 4], [
      { name: 'minecraft:chest', states: { 'minecraft:cardinal_direction': 'north' }, aux: 2 },
      { name: 'minecraft:copper_golem_statue', states: { 'minecraft:cardinal_direction': 'east' }, aux: 3 },
      { name: 'minecraft:water', states: { liquid_depth: 4 }, aux: 0 },
      { name: 'minecraft:standing_banner', states: { ground_sign_direction: 8 }, aux: 0 },
    ]);
    const chest = canonicalFromBedrockBlock(raw.getBlock(0, 0, 0)!, raw, [0, 0, 0]);
    expect(chest.blockId).toBe('minecraft:chest');
    expect(chest.states).toEqual({ type: 'single', facing: 'north' });
    const golem = canonicalFromBedrockBlock(raw.getBlock(0, 0, 1)!, raw, [0, 0, 1]);
    expect(golem.states).toEqual({ facing: 'east', copper_golem_pose: 'standing' });
    const water = canonicalFromBedrockBlock(raw.getBlock(0, 0, 2)!, raw, [0, 0, 2]);
    expect(water.states).toEqual({ level: '4' });
    // 无 cardinal_direction 时用旧 aux 低两位：0=南 1=西 2=北 3=东
    const legacy = canonicalFromBedrockBlock(
      { name: 'minecraft:chest', states: {}, aux: 3 }, raw, [0, 0, 0],
    );
    expect(legacy.states.facing).toBe('east');
    // standalone id 差异修正
    expect(canonicalFromBedrockBlock({
      name: 'minecraft:undyed_shulker_box', states: {}, aux: 0,
    }).blockId).toBe('minecraft:shulker_box');
  });
});

describe('硬编码示例完整管线（源结构 .nbt → 体素 → 匹配）', () => {
  const cases: Array<[string, number, number]> = [
    // 示例名, 源方块数, 占用巨型方块数（= 硬编码体素化后非空体素总数）
    ['hardcoded_chests', 16, 18544],
    ['hardcoded_shulker_boxes', 12, 16224],
    ['hardcoded_banners', 16, 6688],
    ['hardcoded_heads', 14, 5516],
    ['hardcoded_golem_statues', 8, 6807],
    ['hardcoded_misc', 8, 7584],
  ];

  for (const [name, blockCount, occupied] of cases) {
    it(`${name}：无回退，占用 ${occupied} 体素`, async () => {
      const file = resolve(EXAMPLES_DIR, `${name}.nbt`);
      expect(existsSync(file), `${name}.nbt 应由 build_web_data.py 生成`).toBe(true);
      const grid = parseStructure(new Uint8Array(readFileSync(file)), 'java');
      expect(grid.voxelCount).toBe(blockCount);
      ensureVoxelVariants(collectVoxelRequests(grid));
      const result = await giantizeStructure(grid, nodeLoader);
      expect(result.fallbackBlocks).toEqual([]);
      expect(result.occupiedVoxels).toBe(occupied);
      expect(result.matchedStats.length).toBeGreaterThan(0);
      // 所有源方块都是硬编码方块 → 全部使用 state_<n> 变体且无均匀回退
      expect(result.models.every((m) => !m.fallback && m.source === 'voxel')).toBe(true);
      expect(result.models.every((m) => /^state_\d+$/.test(m.safeName))).toBe(true);
      if (name === 'hardcoded_chests') {
        expect(result.models.filter((m) => m.shortId === 'chest')).toHaveLength(6);
      }
    });
  }
});
