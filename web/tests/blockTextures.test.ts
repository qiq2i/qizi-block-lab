import { describe, expect, it } from 'vitest';
import { getBlockFaceTiles, getSourceFaceTiles } from '../src/blockTextures';
import { BAN_BLOCKS, BLOCK_COLORS, FULL_BLOCKS } from '../src/data';
import textureMeta from '../src/data/block_textures.json';

const TILE_COUNT = textureMeta.tileCount;

describe('方块贴图映射（源结构状态贴图）', () => {
  it('全部方块默认贴图均有效（含箱子等无几何模型方块的 particle 兜底）', () => {
    const chest = getBlockFaceTiles('chest');
    expect(chest.length).toBe(6);
    for (const tile of chest) {
      expect(tile).toBeGreaterThan(0);
      expect(tile).toBeLessThan(TILE_COUNT);
    }
    expect(new Set(chest).size).toBe(1);
    const unknown = getBlockFaceTiles('not_a_real_block');
    expect(unknown).toEqual([0, 0, 0, 0, 0, 0]);

    // 匹配方块构成表的图标必须全部有原版贴图（301 个默认候选，不能用纯色 tile 兜底）
    const candidates = Object.keys(BLOCK_COLORS).filter(
      (id) => FULL_BLOCKS.has(id) && !BAN_BLOCKS.has(id),
    );
    expect(candidates.length).toBe(301);
    const missing = candidates.filter((id) => {
      const tiles = getBlockFaceTiles(id);
      return tiles.some((tile) => tile <= 0 || tile >= TILE_COUNT);
    });
    expect(missing).toEqual([]);
  });

  it('原木 axis 状态映射到不同六面贴图（轴=y 为默认）', () => {
    const yTiles = getSourceFaceTiles('cherry_log', { axis: 'y' });
    const xTiles = getSourceFaceTiles('cherry_log', { axis: 'x' });
    const zTiles = getSourceFaceTiles('cherry_log', { axis: 'z' });
    expect(yTiles).toEqual(getBlockFaceTiles('cherry_log'));
    expect(xTiles).not.toEqual(yTiles);
    expect(zTiles).not.toEqual(yTiles);
    expect(xTiles).not.toEqual(zTiles);
    for (const tile of [...xTiles, ...zTiles]) {
      expect(tile).toBeGreaterThan(0);
      expect(tile).toBeLessThan(TILE_COUNT);
    }
  });

  it('未知状态回退默认朝向；有状态方块（楼梯/墙/树叶）均能取到有效贴图', () => {
    expect(getSourceFaceTiles('oak_planks', { unknown: 'x' })).toEqual(getBlockFaceTiles('oak_planks'));
    for (const [id, states] of [
      ['stone_stairs', { facing: 'south', half: 'top', shape: 'straight' }],
      ['tuff_brick_wall', { east: 'low', north: 'low', south: 'none', up: 'true', west: 'low' }],
      ['cherry_leaves', {}],
      ['waxed_copper_grate', {}],
    ] as const) {
      const tiles = getSourceFaceTiles(id, states);
      expect(tiles.length).toBe(6);
      for (const tile of tiles) {
        expect(tile).toBeGreaterThanOrEqual(0);
        expect(tile).toBeLessThan(TILE_COUNT);
      }
    }
  });
});
