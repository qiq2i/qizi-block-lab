import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CanonicalBlock, StructureGrid } from '../src/core/ir';
import {
  TILE_MASK,
  TILE_SHIFT,
  buildSourceModelGeometry,
  getBlockModelListId,
  parseBlockModelStore,
  type BlockModelStore,
  type SourceModelGeometry,
} from '../src/blockModels';
import modelsMeta from '../src/data/block_models.json';
import texturesMeta from '../src/data/block_textures.json';

const BIN_PATH = resolve(__dirname, '..', 'public', 'data', 'block-models.bin');
const STORE: BlockModelStore = parseBlockModelStore(
  readFileSync(BIN_PATH).buffer as ArrayBuffer,
);

interface GeomSummary {
  geo: SourceModelGeometry;
  quads: number;
  min: [number, number, number];
  max: [number, number, number];
  tiles: Set<number>;
  shades: Set<number>;
}

function summarize(grid: StructureGrid): GeomSummary {
  const geo = buildSourceModelGeometry(
    { grid, sourceSize: [grid.size[0], grid.size[1], grid.size[2]] },
    STORE,
  );
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  const tiles = new Set<number>();
  const shades = new Set<number>();
  for (let i = 0; i < geo.positions.length / 3; i += 1) {
    for (let a = 0; a < 3; a += 1) {
      const v = geo.positions[i * 3 + a];
      min[a] = Math.min(min[a], v);
      max[a] = Math.max(max[a], v);
    }
    const packed = geo.tileShade[i];
    tiles.add(packed & TILE_MASK);
    shades.add(Math.floor(packed / (1 << TILE_SHIFT)));
  }
  return { geo, quads: geo.quadCount, min, max, tiles, shades };
}

function single(id: string, states: Record<string, string> = {}): GeomSummary {
  return summarize(new StructureGrid([1, 1, 1], [new CanonicalBlock(id, states)]));
}

function bounds(summary: GeomSummary): number[] {
  return [...summary.min, ...summary.max].map((v) => Math.round(v * 10000) / 10000);
}

function closeTo(actual: number[], expected: number[]): void {
  expect(actual.length).toBe(expected.length);
  for (let i = 0; i < actual.length; i += 1) {
    expect(actual[i]).toBeCloseTo(expected[i], 3);
  }
}

describe('方块模型几何烘焙数据（GBM1）', () => {
  it('二进制头部/几何与元数据一致，所有四边形贴图与明暗档位有效', () => {
    expect(STORE.quadCount).toBe(modelsMeta.quadCount);
    expect(STORE.partCount).toBe(modelsMeta.partCount);
    expect(STORE.listCount).toBe(modelsMeta.listCount);
    expect(STORE.quadCount).toBe(96104);
    expect(STORE.partCount).toBe(7418);
    expect(Object.keys(modelsMeta.blocks).length).toBe(1189);
    const tileCount = (texturesMeta as { tileCount: number }).tileCount;
    const { view, quadsOffset } = STORE;
    let badPositions = 0;
    let badTiles = 0;
    let badShades = 0;
    for (let q = 0; q < STORE.quadCount; q += 1) {
      for (let k = 0; k < 4; k += 1) {
        const off = quadsOffset + q * 48 + k * 12;
        const x = view.getInt16(off, true);
        const y = view.getInt16(off + 2, true);
        const z = view.getInt16(off + 4, true);
        const packed = view.getUint16(off + 10, true);
        if (!(Math.abs(x) < 32767 && Math.abs(y) < 32767 && Math.abs(z) < 32767)) {
          badPositions += 1;
        }
        if ((packed & TILE_MASK) >= tileCount) {
          badTiles += 1;
        }
        if ((packed >> TILE_SHIFT) > 3) {
          badShades += 1;
        }
      }
    }
    expect(badPositions).toBe(0);
    expect(badTiles).toBe(0);
    expect(badShades).toBe(0);
  });

  it('未知方块回退为立方体，barrier 等隐形方块跳过', () => {
    const unknown = single('not_a_block');
    expect(unknown.geo.modelBlocks).toBe(0);
    expect(unknown.geo.fallbackBlocks).toBe(1);
    expect(unknown.quads).toBe(6);
    closeTo(bounds(unknown), [0, 0, 0, 1, 1, 1]);

    const barrier = single('barrier');
    expect(barrier.quads).toBe(0);
    expect(barrier.geo.fallbackBlocks).toBe(0);

    expect(getBlockModelListId(STORE, 'not_a_block', {})).toBeNull();
  });
});

describe('潜影盒（17 种颜色/类型，6 个 facing 朝向）', () => {
  const shulker = (id: string, facing: string) => single(id, { facing });

  it('默认潜影盒为 12 面满格立方体，6 个朝向几何各不相同', () => {
    const ids = new Set<number>();
    for (const facing of ['up', 'down', 'north', 'south', 'east', 'west']) {
      const s = shulker('shulker_box', facing);
      expect(s.geo.modelBlocks, facing).toBe(1);
      expect(s.geo.fallbackBlocks, facing).toBe(0);
      expect(s.quads, facing).toBe(12);
      closeTo(bounds(s), [0, 0, 0, 1, 1, 1]);
      const listId = getBlockModelListId(STORE, 'shulker_box', { facing });
      expect(listId).not.toBeNull();
      ids.add(listId as number);
    }
    expect(ids.size).toBe(6);
    // 缺少 facing 状态时按默认 up 处理
    expect(single('shulker_box', {}).quads).toBe(12);
  });

  it('16 种颜色各自使用独立贴图（与默认潜影盒不同）', () => {
    const tilesOf = (id: string): string => {
      const s = shulker(id, 'up');
      const unique = new Set<number>();
      for (const packed of s.geo.tileShade) {
        unique.add(Math.floor(packed) & TILE_MASK);
      }
      return [...unique].sort((a, b) => a - b).join(',');
    };
    const base = tilesOf('shulker_box');
    const colors = ['white', 'orange', 'magenta', 'light_blue', 'yellow', 'lime', 'pink', 'gray',
      'light_gray', 'cyan', 'purple', 'blue', 'brown', 'green', 'red', 'black'];
    const seen = new Set<string>([base]);
    for (const color of colors) {
      const id = `${color}_shulker_box`;
      const s = shulker(id, 'up');
      expect(s.geo.modelBlocks, id).toBe(1);
      expect(s.quads, id).toBe(12);
      const tiles = tilesOf(id);
      expect(tiles, id).not.toBe(base);
      seen.add(tiles);
    }
    expect(seen.size).toBe(17);
  });
});

describe('旗帜（16 色站立 rotation 16 向 + 墙旗 facing 4 向）', () => {
  it('站立旗帜为 20×40 布料 + 木杆，四向旋转几何不同', () => {
    const shape = (rotation: number) => bounds(single('red_banner', { rotation: String(rotation) }));
    const r0 = single('red_banner', { rotation: '0' });
    expect(r0.geo.modelBlocks).toBe(1);
    expect(r0.geo.fallbackBlocks).toBe(0);
    expect(r0.quads).toBe(46);
    closeTo(bounds(r0), [0.0833, 0, 0.4583, 0.9167, 1.834, 0.5964]);
    const r4 = shape(4);
    closeTo(r4, [0.4036, 0, 0.0833, 0.5417, 1.834, 0.9167]);
    const shapes = [0, 4, 8, 12].map((r) => JSON.stringify(shape(r)));
    expect(new Set(shapes).size).toBe(4);
  });

  it('墙旗为无杆横杆+布料，四 facing 分别贴到对应墙侧', () => {
    const wall = (facing: string) => single('red_wall_banner', { facing });
    const north = wall('north');
    expect(north.geo.modelBlocks).toBe(1);
    expect(north.quads).toBe(32);
    closeTo(bounds(north), [0.0833, -0.812, 0.8411, 0.9167, 0.8547, 0.9792]);
    closeTo(bounds(wall('south')), [0.0833, -0.812, 0.0208, 0.9167, 0.8547, 0.1589]);
    closeTo(bounds(wall('east')), [0.0208, -0.812, 0.0833, 0.1589, 0.8547, 0.9167]);
    closeTo(bounds(wall('west')), [0.8411, -0.812, 0.0833, 0.9792, 0.8547, 0.9167]);
  });

  it('16 色布料按染料染色（贴图不同），站立/墙旗 32 个方块均有模型', () => {
    const tilesOf = (id: string): string => {
      const s = single(id, { rotation: '0' });
      const unique = new Set<number>();
      for (const packed of s.geo.tileShade) {
        unique.add(Math.floor(packed) & TILE_MASK);
      }
      return [...unique].sort((a, b) => a - b).join(',');
    };
    const colors = ['white', 'orange', 'magenta', 'light_blue', 'yellow', 'lime', 'pink', 'gray',
      'light_gray', 'cyan', 'purple', 'blue', 'brown', 'green', 'red', 'black'];
    const seen = new Set<string>();
    for (const color of colors) {
      expect(getBlockModelListId(STORE, `${color}_banner`, { rotation: '0' }), color).not.toBeNull();
      expect(getBlockModelListId(STORE, `${color}_wall_banner`, { facing: 'north' }), color).not.toBeNull();
      const s = single(`${color}_banner`, { rotation: '0' });
      expect(s.geo.modelBlocks, color).toBe(1);
      seen.add(tilesOf(`${color}_banner`));
    }
    expect(seen.size).toBe(16);
    expect(tilesOf('red_banner')).not.toBe(tilesOf('blue_banner'));
  });
});

describe('头颅（7 种地面 rotation 16 向 + 7 种墙头 facing 4 向）', () => {
  it('普通头/双层头/龙首/猪灵头面数与包围盒正确', () => {
    const skull = single('skeleton_skull', { rotation: '0' });
    expect(skull.geo.modelBlocks).toBe(1);
    expect(skull.quads).toBe(6);
    closeTo(bounds(skull), [0.25, 0, 0.25, 0.75, 0.5, 0.75]);

    // 僵尸/玩家使用带帽子外层的双层头（12 面，外层外扩 0.25 像素）
    const zombie = single('zombie_head', { rotation: '8' });
    expect(zombie.quads).toBe(12);
    closeTo(bounds(zombie), [0.2344, -0.0156, 0.2344, 0.7656, 0.5156, 0.7656]);

    const dragon = single('dragon_head', { rotation: '8' });
    expect(dragon.quads).toBe(42);
    closeTo(bounds(dragon), [0.125, -0.146, 0.2188, 0.875, 0.9368, 1.625]);
    const dragon0 = single('dragon_head', { rotation: '0' });
    closeTo(bounds(dragon0), [0.125, -0.146, -0.625, 0.875, 0.9368, 0.7812]);

    const piglin = single('piglin_head', { rotation: '8' });
    expect(piglin.quads).toBe(36);
    closeTo(bounds(piglin), [-0.0303, 0, 0.25, 1.0303, 0.5, 0.8125]);
  });

  it('地面头颅 16 向旋转几何不同；墙面头颅按 facing 贴到四侧', () => {
    const ids = new Set<number>();
    for (let r = 0; r < 16; r += 1) {
      ids.add(getBlockModelListId(STORE, 'skeleton_skull', { rotation: String(r) }) as number);
    }
    expect(ids.size).toBe(16);

    const wall = (facing: string) => single('skeleton_wall_skull', { facing });
    const south = wall('south');
    expect(south.geo.modelBlocks).toBe(1);
    expect(south.quads).toBe(6);
    closeTo(bounds(south), [0.25, 0.25, 0, 0.75, 0.75, 0.5]);
    closeTo(bounds(wall('north')), [0.25, 0.25, 0.5, 0.75, 0.75, 1]);
    closeTo(bounds(wall('east')), [0, 0.25, 0.25, 0.5, 0.75, 0.75]);
    closeTo(bounds(wall('west')), [0.5, 0.25, 0.25, 1, 0.75, 0.75]);
  });

  it('7 种地面头颅与 7 种墙头均有模型，贴图分组正确', () => {
    const floors = ['skeleton_skull', 'wither_skeleton_skull', 'zombie_head', 'creeper_head',
      'player_head', 'dragon_head', 'piglin_head'];
    const walls = ['skeleton_wall_skull', 'wither_skeleton_wall_skull', 'zombie_wall_head',
      'creeper_wall_head', 'player_wall_head', 'dragon_wall_head', 'piglin_wall_head'];
    for (const id of floors) {
      const s = single(id, { rotation: '0' });
      expect(s.geo.modelBlocks, id).toBe(1);
      expect(s.geo.fallbackBlocks, id).toBe(0);
    }
    for (const id of walls) {
      const s = single(id, { facing: 'south' });
      expect(s.geo.modelBlocks, id).toBe(1);
      expect(s.geo.fallbackBlocks, id).toBe(0);
    }
  });
});

describe('铜傀儡雕像（8 种氧化/打蜡 × 4 姿态 × 4 朝向）', () => {
  const golem = (id: string, pose: string, facing = 'south') =>
    single(id, { facing, copper_golem_pose: pose });

  it('4 种姿态面数与包围盒正确，均站在地面（y=0）', () => {
    const standing = golem('copper_golem_statue', 'standing');
    expect(standing.geo.modelBlocks).toBe(1);
    expect(standing.quads).toBe(54);
    closeTo(bounds(standing), [0.0625, 0, 0.1865, 0.9375, 1.499, 0.875]);

    const sitting = golem('copper_golem_statue', 'sitting');
    expect(sitting.quads).toBe(66);
    closeTo(bounds(sitting), [0.0579, 0, 0.2, 0.9421, 1.249, 0.936]);

    const running = golem('copper_golem_statue', 'running');
    expect(running.quads).toBe(54);
    closeTo(bounds(running), [0.0366, -0.0237, 0.0667, 0.957, 1.4802, 1.0054]);

    const star = golem('copper_golem_statue', 'star');
    expect(star.quads).toBe(54);
    closeTo(bounds(star), [-0.0132, 0.0042, 0.1875, 1.0132, 1.499, 0.875]);

    // 姿态几何互不相同；缺少姿态属性时默认 standing
    const shapes = ['standing', 'sitting', 'running', 'star'].map((p) =>
      JSON.stringify(bounds(golem('copper_golem_statue', p))),
    );
    expect(new Set(shapes).size).toBe(4);
    expect(single('copper_golem_statue', { facing: 'south' }).quads).toBe(54);
  });

  it('facing 决定朝向；4 种氧化贴图不同，打蜡复用对应氧化贴图', () => {
    const tilesOf = (id: string): string => {
      const s = golem(id, 'standing');
      const unique = new Set<number>();
      for (const packed of s.geo.tileShade) {
        unique.add(Math.floor(packed) & TILE_MASK);
      }
      return [...unique].sort((a, b) => a - b).join(',');
    };
    const sSouth = getBlockModelListId(STORE, 'copper_golem_statue', {
      facing: 'south', copper_golem_pose: 'standing',
    });
    const sNorth = getBlockModelListId(STORE, 'copper_golem_statue', {
      facing: 'north', copper_golem_pose: 'standing',
    });
    expect(sSouth).not.toBe(sNorth);

    const base = ['copper_golem_statue', 'waxed_copper_golem_statue'];
    const groups: string[][] = [
      ['copper_golem_statue', 'waxed_copper_golem_statue'],
      ['exposed_copper_golem_statue', 'waxed_exposed_copper_golem_statue'],
      ['weathered_copper_golem_statue', 'waxed_weathered_copper_golem_statue'],
      ['oxidized_copper_golem_statue', 'waxed_oxidized_copper_golem_statue'],
    ];
    const seen = new Set<string>();
    for (const [plain, waxed] of groups) {
      expect(tilesOf(plain)).toBe(tilesOf(waxed));
      seen.add(tilesOf(plain));
      // 每个方块 16 组状态（4 朝向 × 4 姿态）均有模型
      for (const pose of ['standing', 'sitting', 'running', 'star']) {
        for (const facing of ['north', 'south', 'east', 'west']) {
          expect(getBlockModelListId(STORE, waxed, { facing, copper_golem_pose: pose }), `${waxed}:${pose}:${facing}`).not.toBeNull();
        }
      }
    }
    expect(seen.size).toBe(4);
    expect(base.length).toBe(2);
  });
});

describe('装饰陶罐 / 潮涌核心 / 末地传送门 / 流体', () => {
  it('装饰陶罐 20 面（底座+四侧），4 朝向均有模型', () => {
    const pot = single('decorated_pot', { facing: 'north' });
    expect(pot.geo.modelBlocks).toBe(1);
    expect(pot.geo.fallbackBlocks).toBe(0);
    expect(pot.quads).toBe(20);
    closeTo(bounds(pot), [0.0625, 0, 0.0625, 0.9375, 1.2437, 0.9375]);
    for (const facing of ['north', 'south', 'east', 'west']) {
      expect(single('decorated_pot', { facing }).quads).toBe(20);
    }
  });

  it('潮涌核心为居中 5/16..11/16 壳体（6 面）', () => {
    const conduit = single('conduit', { waterlogged: 'true' });
    expect(conduit.geo.modelBlocks).toBe(1);
    expect(conduit.quads).toBe(6);
    closeTo(bounds(conduit), [0.3125, 0.3125, 0.3125, 0.6875, 0.6875, 0.6875]);
  });

  it('末地传送门为 y 0.375..0.75 薄层、折跃门为整格，均为满亮 16×16 平铺星空调', () => {
    const portal = single('end_portal');
    expect(portal.geo.modelBlocks).toBe(1);
    expect(portal.quads).toBe(1536);
    closeTo(bounds(portal), [0, 0.375, 0, 1, 0.75, 1]);
    expect([...portal.shades]).toEqual([3]);
    expect(portal.tiles.size).toBe(256); // 16×16 个 16px 贴图补丁覆盖整张 256×256 贴图

    const gateway = single('end_gateway');
    expect(gateway.quads).toBe(1536);
    closeTo(bounds(gateway), [0, 0, 0, 1, 1, 1]);
    expect([...gateway.shades]).toEqual([3]);
    expect([...gateway.tiles].sort((a, b) => a - b)).toEqual(
      [...portal.tiles].sort((a, b) => a - b),
    );
  });

  it('水/岩浆按 level 0..7 的流体高度 (8-level)/9 渲染，水经蓝色染色，8..15 复用满高', () => {
    const water0 = single('water', { level: '0' });
    expect(water0.geo.modelBlocks).toBe(1);
    expect(water0.geo.fallbackBlocks).toBe(0);
    expect(water0.quads).toBe(6);
    closeTo(bounds(water0), [0, 0, 0, 1, 0.8889, 1]);
    expect(water0.tiles.size).toBe(2); // 静止 + 流动贴图

    const water4 = single('water', { level: '4' });
    closeTo(bounds(water4), [0, 0, 0, 1, 0.4443, 1]);
    expect(bounds(water4)[4]).toBeCloseTo(7.111 / 16, 2);

    // 下落水（level=8..15）复用满高模型
    const water8 = single('water', { level: '8' });
    expect(bounds(water8)).toEqual(bounds(water0));
    expect(getBlockModelListId(STORE, 'water', { level: '8' })).toBe(
      getBlockModelListId(STORE, 'water', { level: '0' }),
    );

    const lava0 = single('lava', { level: '0' });
    expect(lava0.quads).toBe(6);
    closeTo(bounds(lava0), [0, 0, 0, 1, 0.8889, 1]);
    expect([...lava0.tiles].sort()).not.toEqual([...water0.tiles].sort());
    // 岩浆不改色：静止/流动 tile 与水的对应贴图不同
    expect(lava0.tiles.size).toBe(2);
  });
});

describe('箱子族硬编码模型（箱子/陷阱箱/末影箱/铜箱）', () => {
  const chest = (states: Record<string, string>, id = 'chest') => single(id, states);

  it('单箱为真实箱体+箱盖+锁扣（18 面），四朝向锁扣位置跟随 facing', () => {
    const south = chest({ facing: 'south', type: 'single' });
    expect(south.geo.modelBlocks).toBe(1);
    expect(south.geo.fallbackBlocks).toBe(0);
    expect(south.quads).toBe(18);
    closeTo(bounds(south), [1 / 16, 0, 1 / 16, 15 / 16, 14 / 16, 1]);
    closeTo(bounds(chest({ facing: 'north', type: 'single' })), [
      1 / 16, 0, 0, 15 / 16, 14 / 16, 15 / 16,
    ]);
    closeTo(bounds(chest({ facing: 'east', type: 'single' })), [
      1 / 16, 0, 1 / 16, 1, 14 / 16, 15 / 16,
    ]);
    closeTo(bounds(chest({ facing: 'west', type: 'single' })), [
      0, 0, 1 / 16, 15 / 16, 14 / 16, 15 / 16,
    ]);
    // 四个朝向几何均不相同（旋转后顶点位置不同）
    const shapes = ['north', 'south', 'east', 'west'].map((facing) =>
      JSON.stringify(bounds(chest({ facing, type: 'single' }))),
    );
    expect(new Set(shapes).size).toBe(4);
  });

  it('双箱：left/right 各 15 面（裁掉接缝面），拼接为 30/16 宽且贴图不同', () => {
    const left = chest({ facing: 'south', type: 'left' });
    const right = chest({ facing: 'south', type: 'right' });
    expect(left.quads).toBe(15);
    expect(right.quads).toBe(15);
    closeTo(bounds(left), [0, 0, 1 / 16, 15 / 16, 14 / 16, 1]);
    closeTo(bounds(right), [1 / 16, 0, 1 / 16, 1, 14 / 16, 1]);
    expect([...left.tiles]).not.toEqual([...right.tiles]);

    // facing=south 时 right 在西、left 在东：拼接后 x 覆盖 1/16..31/16（30/16 宽）
    const grid = new StructureGrid([2, 1, 1], [
      new CanonicalBlock('minecraft:chest', { facing: 'south', type: 'right', waterlogged: 'false' }),
      new CanonicalBlock('minecraft:chest', { facing: 'south', type: 'left', waterlogged: 'false' }),
    ]);
    const s = summarize(grid);
    expect(s.quads).toBe(30);
    closeTo(bounds(s), [1 / 16, 0, 1 / 16, 31 / 16, 14 / 16, 1]);
  });

  it('末影箱/陷阱箱/铜箱（含打蜡）均为硬编码模型，且各自贴图不同', () => {
    const ids = [
      'ender_chest', 'trapped_chest', 'copper_chest', 'exposed_copper_chest',
      'weathered_copper_chest', 'oxidized_copper_chest', 'waxed_copper_chest',
      'waxed_exposed_copper_chest', 'waxed_weathered_copper_chest',
      'waxed_oxidized_copper_chest',
    ];
    const tileSets = new Set<string>();
    for (const id of ids) {
      const s = single(id, { facing: 'north' });
      expect(s.geo.modelBlocks, id).toBe(1);
      expect(s.geo.fallbackBlocks, id).toBe(0);
      expect(s.quads, id).toBe(18);
      tileSets.add([...s.tiles].sort((a, b) => a - b).join(','));
    }
    // 箱子/陷阱箱/末影箱/4 种氧化铜各不同（打蜡铜复用对应氧化贴图）→ 6 组
    expect(tileSets.size).toBe(6);
    const tilesOf = (id: string): string => {
      const s = single(id, { facing: 'north' });
      const unique = new Set<number>();
      for (const packed of s.geo.tileShade) {
        unique.add(Math.floor(packed) & TILE_MASK);
      }
      return [...unique].sort((a, b) => a - b).join(',');
    };
    expect(tilesOf('waxed_copper_chest')).toBe(tilesOf('copper_chest'));
    expect(tilesOf('waxed_oxidized_copper_chest')).toBe(tilesOf('oxidized_copper_chest'));

    const ender = chest({ facing: 'east' }, 'ender_chest');
    expect(bounds(ender)).toEqual(bounds(chest({ facing: 'east', type: 'single' })));
  });
});

describe('十字植物类（dead_bush / cobweb / short_grass）', () => {
  it('均为交叉平面（4 个面、0.05~0.95 范围、无方向明暗），而非立方体', () => {
    for (const id of ['dead_bush', 'cobweb', 'short_grass']) {
      const s = single(id);
      expect(s.geo.modelBlocks).toBe(1);
      expect(s.geo.fallbackBlocks).toBe(0);
      expect(s.quads).toBe(4);
      closeTo(bounds(s), [0.05, 0, 0.05, 0.95, 1, 0.95]);
      expect([...s.shades]).toEqual([3]); // 元素 shade=false → 满亮度
      expect(s.tiles.size).toBe(1);
    }
    // 不同贴图（矮草是染色后的绿色贴图，死灌木/蜘蛛网各自独立 tile）
    const tiles = ['dead_bush', 'cobweb', 'short_grass'].map((id) => [...single(id).tiles][0]);
    expect(new Set(tiles).size).toBe(3);
  });
});

describe('门（oak_door）：朝向 / 开合 / 上下半 / 铰链', () => {
  const door = (facing: string, half: string, open: string, hinge = 'left') =>
    single('oak_door', { facing, half, hinge, open, powered: 'false' });

  it('关闭的门为 3/16 薄板：facing=east 位于西侧、facing=north 位于南侧，四个朝向各不相同', () => {
    const east = door('east', 'lower', 'false');
    expect(east.quads).toBe(5);
    closeTo(bounds(east), [0, 0, 0, 0.1875, 1, 1]);

    const north = door('north', 'lower', 'false');
    closeTo(bounds(north), [0, 0, 0.8125, 1, 1, 1]);

    const boxes = ['north', 'east', 'south', 'west'].map((f) =>
      JSON.stringify(bounds(door(f, 'lower', 'false'))),
    );
    expect(new Set(boxes).size).toBe(4);
  });

  it('打开的门旋转 90°：facing=east 时薄板在 z 0..3/16；四个朝向各不相同，且与关闭状态不同', () => {
    const openEast = door('east', 'lower', 'true');
    expect(openEast.quads).toBe(5);
    closeTo(bounds(openEast), [0, 0, 0, 1, 1, 0.1875]);

    const openNorth = door('north', 'lower', 'true');
    closeTo(bounds(openNorth), [0, 0, 0, 0.1875, 1, 1]);

    const boxes = ['north', 'east', 'south', 'west'].map((f) =>
      JSON.stringify(bounds(door(f, 'lower', 'true'))),
    );
    expect(new Set(boxes).size).toBe(4);
    for (const facing of ['north', 'east', 'south', 'west']) {
      expect(bounds(door(facing, 'lower', 'true'))).not.toEqual(
        bounds(door(facing, 'lower', 'false')),
      );
    }
  });

  it('上下半贴图不同（上半为门顶贴图），铰链左右使用镜像 UV 模型', () => {
    const lower = door('east', 'lower', 'false');
    const upper = door('east', 'upper', 'false');
    expect([...lower.tiles]).not.toEqual([...upper.tiles]);
    closeTo(bounds(upper), [0, 0, 0, 0.1875, 1, 1]);

    // hinge=right 使用独立的镜像 UV 模型（几何仍为同一薄板位置，贴图左右翻转）
    const right = door('east', 'lower', 'false', 'right');
    expect(right.quads).toBe(5);
    closeTo(bounds(right), [0, 0, 0, 0.1875, 1, 1]);
    const leftUvs = lower.geo.uvs;
    const rightUvs = right.geo.uvs;
    let uvDiff = 0;
    for (let i = 0; i < Math.min(leftUvs.length, rightUvs.length); i += 1) {
      if (Math.abs(leftUvs[i] - rightUvs[i]) > 1e-3) {
        uvDiff += 1;
      }
    }
    expect(uvDiff).toBeGreaterThan(0);
  });

  it('源结构中上下两格门组合为 2 格高的完整门', () => {
    const grid = new StructureGrid([1, 2, 1], [
      new CanonicalBlock('minecraft:oak_door', {
        facing: 'east', half: 'lower', hinge: 'left', open: 'false', powered: 'false',
      }),
      new CanonicalBlock('minecraft:oak_door', {
        facing: 'east', half: 'upper', hinge: 'left', open: 'false', powered: 'false',
      }),
    ]);
    const s = summarize(grid);
    expect(s.quads).toBe(10);
    closeTo(bounds(s), [0, 0, 0, 0.1875, 2, 1]);
  });
});

describe('活板门（oak_trapdoor）：半位 / 开合 / 朝向', () => {
  const trap = (facing: string, half: string, open: string) =>
    single('oak_trapdoor', {
      facing, half, open, powered: 'false', waterlogged: 'false',
    });

  it('关闭：bottom 为底部 3/16，top 为顶部 3/16，均覆盖整个水平面', () => {
    const bottom = trap('north', 'bottom', 'false');
    expect(bottom.quads).toBe(6);
    closeTo(bounds(bottom), [0, 0, 0, 1, 0.1875, 1]);
    const top = trap('north', 'top', 'false');
    closeTo(bounds(top), [0, 0.8125, 0, 1, 1, 1]);
  });

  it('打开：竖直 3/16 薄板，随 facing 旋转到四条边', () => {
    const expected: Record<string, number[]> = {
      north: [0, 0, 0.8125, 1, 1, 1],
      south: [0, 0, 0, 1, 1, 0.1875],
      east: [0, 0, 0, 0.1875, 1, 1],
      west: [0.8125, 0, 0, 1, 1, 1],
    };
    const boxes = new Set<string>();
    for (const facing of ['north', 'east', 'south', 'west']) {
      const open = trap(facing, 'bottom', 'true');
      expect(open.quads).toBe(6);
      closeTo(bounds(open), expected[facing]);
      boxes.add(JSON.stringify(bounds(open)));
    }
    expect(boxes.size).toBe(4);
    // 打开状态 open=true 与关闭状态形状不同
    expect(bounds(trap('north', 'bottom', 'true'))).not.toEqual(
      bounds(trap('north', 'bottom', 'false')),
    );
  });
});

describe('其他特殊形状方块（楼梯/台阶/栅栏/墙/栅栏门/玻璃板/铁栏杆等）', () => {
  it('台阶为半高、楼梯为真实阶梯形、栅栏按连接方向叠加部件', () => {
    const slabBottom = single('stone_slab', { type: 'bottom', waterlogged: 'false' });
    closeTo(bounds(slabBottom), [0, 0, 0, 1, 0.5, 1]);
    const slabTop = single('stone_slab', { type: 'top', waterlogged: 'false' });
    closeTo(bounds(slabTop), [0, 0.5, 0, 1, 1, 1]);

    const stairs = single('oak_stairs', {
      facing: 'east', half: 'bottom', shape: 'straight', waterlogged: 'false',
    });
    expect(stairs.quads).toBe(11);
    closeTo(bounds(stairs), [0, 0, 0, 1, 1, 1]);

    const fenceOne = single('oak_fence', {
      north: 'true', east: 'false', south: 'false', west: 'false', waterlogged: 'false',
    });
    expect(fenceOne.quads).toBe(16); // 立柱 8 面 + 北侧横杆 8 面
    closeTo(bounds(fenceOne), [0.375, 0, 0, 0.625, 1, 0.625]);
    const fenceAll = single('oak_fence', {
      north: 'true', east: 'true', south: 'true', west: 'true', waterlogged: 'false',
    });
    expect(fenceAll.quads).toBe(46); // 立柱 + 4 个侧面部件
    closeTo(bounds(fenceAll), [0, 0, 0, 1, 1, 1]);
  });

  it('墙/栅栏门/玻璃板/铁栏杆/锁链/灯笼/告示牌/铁砧等均非立方体', () => {
    const wall = single('cobblestone_wall', {
      north: 'tall', east: 'low', south: 'none', west: 'low', up: 'true', waterlogged: 'false',
    });
    expect(wall.quads).toBeGreaterThan(10);

    const gateClosed = single('oak_fence_gate', {
      facing: 'east', open: 'false', powered: 'false', in_wall: 'false',
    });
    const gateOpen = single('oak_fence_gate', {
      facing: 'east', open: 'true', powered: 'false', in_wall: 'false',
    });
    expect(gateClosed.quads).toBeGreaterThan(6);
    expect(gateOpen.quads).toBeGreaterThan(6);
    expect(bounds(gateOpen)).not.toEqual(bounds(gateClosed));

    const pane = single('glass_pane', {
      north: 'true', east: 'false', south: 'true', west: 'false', waterlogged: 'false',
    });
    expect(pane.quads).toBe(14);
    // 南北两侧连接：中间薄片 x 7/16..9/16，贯通 z 0..1
    closeTo(bounds(pane), [0.4375, 0, 0, 0.5625, 1, 1]);

    const bars = single('iron_bars', {
      north: 'true', east: 'true', south: 'true', west: 'true', waterlogged: 'false',
    });
    expect(bars.quads).toBeGreaterThan(14);

    const chain = single('iron_chain', { axis: 'y', waterlogged: 'false' });
    expect(chain.quads).toBeGreaterThan(0);
    expect(chain.geo.modelBlocks).toBe(1);

    for (const [id, states] of [
      ['lantern', { hanging: 'false', waterlogged: 'false' }],
      ['oak_sign', { rotation: '0', waterlogged: 'false' }],
      ['anvil', { facing: 'east' }],
      ['oak_stairs', { facing: 'north', half: 'top', shape: 'outer_left', waterlogged: 'false' }],
      ['torch', {}],
      ['ladder', { facing: 'north', waterlogged: 'false' }],
      ['lever', { face: 'floor', facing: 'north', powered: 'false' }],
      ['repeater', { delay: '1', facing: 'north', locked: 'false', powered: 'false' }],
      ['comparator', { facing: 'north', mode: 'compare', powered: 'false' }],
      ['wheat', { age: '3' }],
      ['red_bed', { facing: 'south', part: 'foot', occupied: 'false' }],
    ] as Array<[string, Record<string, string>]>) {
      const s = single(id, states);
      expect(s.geo.modelBlocks, id).toBe(1);
      expect(s.quads, id).toBeGreaterThan(0);
      const notFullCube = s.quads > 6 || bounds(s).join(',') !== '0,0,0,1,1,1';
      expect(notFullCube, id).toBe(true);
    }
  });
});
