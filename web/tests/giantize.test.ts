/**
 * 完整管线核心测试：IR → 体素化/最近色匹配 → 巨型结构文件 / 基岩存档。
 *
 * 与 Python 参考实现（GiantBlockFactory + save_builder）做逐字节/指纹对齐：
 * - fish1 巨型网格（160×160×112）全部方块名的 SHA-256；
 * - fish1 基岩存档 db/000005.log 与 output/saves/fish1 逐字节一致；
 * - jxfk_ck1（144 种状态方块，含箱子族与铜傀儡雕像等硬编码方块的烘焙几何体素）的存档日志逐字节一致。
 */

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import { blockIdToCanonical, parseStructure } from '../src/core/adapters';
import { StructureGrid } from '../src/core/ir';
import { buildColorCandidates } from '../src/core/colorMatch';
import { BAN_BLOCKS, BLOCK_COLORS, FULL_BLOCKS } from '../src/data';
import {
  buildMatchedTextureData,
  buildPreviewData,
  buildSourceTextureData,
  collectVoxelRequests,
  giantizeStructure,
  type GiantizeOptions,
  type GiantizeResult,
} from '../src/core/giantize';
import {
  buildGiantJavaStructure,
  buildGiantMcstructure,
  structureBlockLimitWarning,
} from '../src/core/giantStructure';
import { buildJavaWorldSave, JAVA_WORLD_SECTION_COUNT } from '../src/core/javaWorld';
import { parseNbt, asCompound, asListItems, asString, asNumber, plainValue } from '../src/core/nbt';
import { gunzipSync, unzipSync, unzlibSync } from 'fflate';
import { parseMcstructure } from '../src/core/mcstructure';
import { parseJavaStructure } from '../src/core/javaStructure';
import { buildBedrockSave } from '../src/core/saveBuilder';
import { parseLog } from '../src/core/leveldb';
import { ensureVoxelVariants, readCachedVoxelJson } from './helpers/voxelCache';

const WEB_DIR = resolve(__dirname, '..');
const PROJECT_DIR = resolve(WEB_DIR, '..');
const REFERENCE_DIR = resolve(PROJECT_DIR, '..', '参考信息', '结构方块参考');
const JAVA_26_3_DIR = resolve(PROJECT_DIR, '..', '参考信息', 'JAVA版26.3结构方块');
const TEMPLATE_DIR = resolve(WEB_DIR, 'public', 'save-template');

const nodeLoader: Pick<GiantizeOptions, 'loadVoxelJson'> = {
  async loadVoxelJson(shortId, safeName) {
    return readCachedVoxelJson(shortId, safeName);
  },
};

function prepareStructureVoxels(grid: ReturnType<typeof loadReferenceGrid>): void {
  ensureVoxelVariants(collectVoxelRequests(grid));
}

function loadReferenceGrid(name: string) {
  const bytes = new Uint8Array(readFileSync(resolve(REFERENCE_DIR, `${name}.mcstructure`)));
  return parseStructure(bytes, 'bedrock');
}

let fishCache: GiantizeResult | null = null;
async function getFishResult(): Promise<GiantizeResult> {
  if (!fishCache) {
    const grid = loadReferenceGrid('fish1');
    prepareStructureVoxels(grid);
    fishCache = await giantizeStructure(grid, nodeLoader);
  }
  return fishCache;
}

let jxfkCache: GiantizeResult | null = null;
async function getJxfkResult(): Promise<GiantizeResult> {
  if (!jxfkCache) {
    const grid = loadReferenceGrid('jxfk_ck1');
    prepareStructureVoxels(grid);
    jxfkCache = await giantizeStructure(grid, nodeLoader);
  }
  return jxfkCache;
}

let sample263Cache: GiantizeResult | null = null;
/** Java 26.3 结构样例（参考信息/JAVA版26.3结构方块/26.3.nbt）：4×4×4 源结构。 */
async function getSample263Result(): Promise<GiantizeResult> {
  if (!sample263Cache) {
    const bytes = new Uint8Array(readFileSync(resolve(JAVA_26_3_DIR, '26.3.nbt')));
    const grid = parseStructure(bytes, 'java');
    prepareStructureVoxels(grid);
    sample263Cache = await giantizeStructure(grid, nodeLoader);
  }
  return sample263Cache;
}

describe('巨型化管线（fish1）', () => {
  it('统计与 Python 参考实现一致', async () => {
    const result = await getFishResult();
    expect(result.sourceSize).toEqual([10, 10, 7]);
    expect(result.giantSize).toEqual([160, 160, 112]);
    expect(result.models.length).toBe(5);
    expect(result.fallbackBlocks).toEqual([]);
    expect(result.occupiedVoxels).toBe(186576);
    expect(result.matchedStats.length).toBe(9);
    expect(result.matchedStats[0]).toMatchObject({ javaName: 'minecraft:lime_wool', count: 55836 });
  });

  it('匹配方块贴图实例数据：默认抽样、完整模式与体素位置一一对应', async () => {
    const result = await getFishResult();
    const lookup = (shortId: string) => {
      const n = shortId.length % 1000;
      return [n, n + 1, n + 2, n + 3, n + 4, n + 5] as const;
    };
    // 默认：每个匹配方块是 6 面立方体，默认抽样到约 100,000 方块保证流畅
    const sampled = buildMatchedTextureData(result, lookup);
    expect(sampled.totalPoints).toBe(186576);
    expect(sampled.sampled).toBe(true);
    expect(sampled.count).toBe(Math.ceil(186576 / 2));
    expect(sampled.positions.length).toBe(sampled.count * 3);
    expect(sampled.tileA.length).toBe(sampled.count * 3);
    expect(sampled.tileB.length).toBe(sampled.count * 3);
    expect(sampled.boundsSize).toEqual([160, 160, 112]);

    // 完整模式（Infinity）：全部 186,576 个方块，与预览点数据位置一致
    const full = buildMatchedTextureData(result, lookup, Number.POSITIVE_INFINITY);
    expect(full.count).toBe(186576);
    expect(full.totalPoints).toBe(186576);
    expect(full.sampled).toBe(false);
    expect(full.positions.length).toBe(full.count * 3);
    const preview = buildPreviewData(result, 'matched');
    expect(preview.count).toBe(full.count);
    for (let i = 0; i < 60; i += 1) {
      expect(full.positions[i]).toBe(preview.positions[i]);
    }
    expect(full.tileA[1]).toBe(full.tileA[0] + 1);
    expect(Number.isInteger(full.tileA[0])).toBe(true);
  });

  it('源结构贴图实例数据：位置与源预览一致、支持状态查找与抽样', async () => {
    const result = await getFishResult();
    const total = result.grid.voxelCount;
    const lookup = (_shortId: string, states: Record<string, string>) => {
      const n = Object.keys(states).length % 1000;
      return [n, n + 1, n + 2, n + 3, n + 4, n + 5] as const;
    };
    const data = buildSourceTextureData(result, lookup, Number.POSITIVE_INFINITY);
    expect(data.count).toBe(total);
    expect(data.totalPoints).toBe(total);
    expect(data.sampled).toBe(false);
    expect(data.boundsSize).toEqual([10, 10, 7]);
    const preview = buildPreviewData(result, 'source');
    expect(preview.count).toBe(total);
    for (let i = 0; i < 60; i += 1) {
      expect(data.positions[i]).toBe(preview.positions[i]);
    }
    // 强制抽样上限时进行均匀抽样
    const sampled = buildSourceTextureData(result, lookup, Math.max(1, Math.floor(total / 3)));
    expect(sampled.sampled).toBe(true);
    expect(sampled.count).toBeLessThan(total);
    expect(sampled.totalPoints).toBe(total);
  });

  it('基岩巨型结构 .mcstructure：尺寸/方块总数/全网格指纹一致', async () => {
    const result = await getFishResult();
    const bytes = buildGiantMcstructure(result);
    expect(bytes.length).toBeGreaterThan(20_000_000);
    // 巨型结构纵向 160 > 源结构上限 24，仅测试解析时放开上限
    const parsed = parseMcstructure(bytes, Number.POSITIVE_INFINITY);
    expect(parsed.size).toEqual([160, 160, 112]);
    expect(parsed.voxelCount).toBe(186576);
    const names = parsed.blocks.map((block) => (block === null ? 'minecraft:air' : block.name));
    const hash = createHash('sha256').update(`${names.join('\n')}\n`, 'utf8').digest('hex');
    expect(hash).toBe('bd16b7f47cceba8fd879c3093f4ec1529ea30c963d2f3155bb7dee1f42eb31b8');
  });

  it('Java 巨型结构 .nbt：尺寸/方块总数/可解析', async () => {
    const result = await getFishResult();
    const bytes = buildGiantJavaStructure(result);
    const parsed = parseJavaStructure(bytes);
    expect(parsed.size).toEqual([160, 160, 112]);
    expect(parsed.voxelCount).toBe(186576);
    const javaBlocks = new Set(parsed.blocks.filter((b) => b !== null).map((b) => b!.blockId));
    expect(javaBlocks.size).toBe(9);
    expect(javaBlocks.has('minecraft:lime_wool')).toBe(true);
  });

  it('基岩存档：WAL 与 level.dat 与 Python 产物逐字节一致', async () => {
    const result = await getFishResult();
    const built = await buildBedrockSave(result, {
      levelName: '巨大化fish1',
      spawnX: 8,
      spawnY: 98,
      spawnZ: 8,
      loadTemplateFile: async (relativePath) =>
        new Uint8Array(readFileSync(resolve(TEMPLATE_DIR, relativePath))),
    });
    const pyLog = new Uint8Array(
      readFileSync(resolve(PROJECT_DIR, 'output', 'saves', 'fish1', 'db', '000005.log')),
    );
    expect(built.logBytes.length).toBe(pyLog.length);
    expect(Buffer.from(built.logBytes).equals(Buffer.from(pyLog))).toBe(true);
    // 生成 WAL 末尾追加删除模板 ~local_player（让玩家按 level.dat 的 Spawn 出生）
    const lastEntry = parseLog(built.logBytes).entries.at(-1)!;
    expect(new TextDecoder().decode(lastEntry.key)).toBe('~local_player');
    expect(lastEntry.value.length).toBe(0);
    const pyLevel = new Uint8Array(
      readFileSync(resolve(PROJECT_DIR, 'output', 'saves', 'fish1', 'level.dat')),
    );
    expect(Buffer.from(built.files['level.dat']).equals(Buffer.from(pyLevel))).toBe(true);
    expect(new TextDecoder().decode(built.files['levelname.txt'])).toBe('巨大化fish1');
  });
});

describe('巨型化管线（jxfk_ck1：状态方块 / 箱子 / 回退）', () => {
  it('回退清单与 Python 一致（硬编码方块均由烘焙几何体素化，无回退）', async () => {
    const result = await getJxfkResult();
    expect(result.sourceSize).toEqual([32, 11, 7]);
    expect(result.fallbackBlocks).toEqual([]);
    // 基岩 cardina_direction 恢复为 Java facing，铜傀儡雕像还恢复默认姿态
    const chestModels = result.models.filter((m) => m.key.startsWith('minecraft:chest['));
    expect(chestModels.length).toBeGreaterThan(0);
    expect(chestModels.every((m) => m.source === 'voxel' && !m.fallback)).toBe(true);
    expect(chestModels.map((m) => m.key).sort()).toEqual([
      'minecraft:chest[facing=east,type=single]',
      'minecraft:chest[facing=north,type=single]',
    ]);
    const golemModels = result.models.filter((m) => m.key.includes('copper_golem_statue['));
    expect(golemModels.length).toBe(3);
    expect(golemModels.every((m) => m.key.includes('copper_golem_pose=standing'))).toBe(true);
  });

  it('基岩存档 WAL / level.dat 与当前 Python 参考实现逐字节一致（SHA-256 对齐）', async () => {
    const result = await getJxfkResult();
    const built = await buildBedrockSave(result, {
      levelName: '巨大化jxfk_ck1',
      spawnX: 8,
      spawnY: -64 + 11 * 16 + 2,
      spawnZ: 8,
      loadTemplateFile: async (relativePath) =>
        new Uint8Array(readFileSync(resolve(TEMPLATE_DIR, relativePath))),
    });
    // 当前 Python 实现（GiantBlockFactory + build_save，含预扫描、硬编码方块烘焙几何体素与
    // 末尾删除模板玩家数据 ~local_player）生成的 WAL 3,437,875 字节。
    expect(built.logBytes.length).toBe(3437875);
    expect(createHash('sha256').update(built.logBytes).digest('hex')).toBe(
      'd59d82d5bbb27ab4ef621113767abb2e0cb488b27a6c9f4ebbb733d7a0381da3',
    );
    expect(createHash('sha256').update(built.files['level.dat']).digest('hex')).toBe(
      '44b5a784b5bae2368e6a5042cf2beae561e13cad5440c4a3f216aa1a7b95a3a9',
    );
  });

  it('巨型结构导出的体积上限保护生效（超过 12,000,000 格拒绝）', async () => {
    const fake = { giantSize: [300, 300, 300] } as unknown as GiantizeResult;
    expect(() => buildGiantMcstructure(fake)).toThrow(/超过.*上限/);
    expect(() => buildGiantJavaStructure(fake)).toThrow(/超过.*上限/);
  });
});

describe('禁用方块设置影响最近色匹配', () => {
  it('额外禁用的方块不再参与最近色匹配（候选集变化影响输出）', async () => {
    const oakGrid = new StructureGrid([1, 1, 1], [blockIdToCanonical('minecraft:oak_planks', 'java')]);
    ensureVoxelVariants(collectVoxelRequests(oakGrid));
    const defaultCandidates = buildColorCandidates(BLOCK_COLORS, FULL_BLOCKS, BAN_BLOCKS);
    const defaultResult = await giantizeStructure(oakGrid, { ...nodeLoader, candidates: defaultCandidates });
    const baselineId = defaultResult.matchedStats[0].id;
    expect(baselineId.length).toBeGreaterThan(0);

    const withExtraBan = buildColorCandidates(
      BLOCK_COLORS,
      FULL_BLOCKS,
      new Set([...BAN_BLOCKS, baselineId]),
    );
    const bannedResult = await giantizeStructure(oakGrid, { ...nodeLoader, candidates: withExtraBan });
    expect(bannedResult.matchedStats.some((stat) => stat.id === baselineId)).toBe(false);
    expect(bannedResult.matchedStats[0].id).not.toBe(baselineId);

    // 解除默认禁用的方块（如 bricks）会回到候选集，参与后续匹配
    const allowBricksBans = new Set(BAN_BLOCKS);
    allowBricksBans.delete('bricks');
    const allowedCandidates = buildColorCandidates(BLOCK_COLORS, FULL_BLOCKS, allowBricksBans);
    expect(allowedCandidates.some((candidate) => candidate.id === 'bricks')).toBe(true);
    expect(defaultCandidates.some((candidate) => candidate.id === 'bricks')).toBe(false);
  });
});

describe('输出限制警告（结构方块尺寸）', () => {
  it('Java 48×48×48 与基岩 64×384×64 限制分别判定并给出超出轴', () => {
    expect(structureBlockLimitWarning([48, 48, 48], 'java')).toBeNull();
    expect(structureBlockLimitWarning([49, 48, 48], 'java')).toContain('Java 版结构方块上限 48×48×48');
    expect(structureBlockLimitWarning([49, 48, 48], 'java')).toContain('X 49 > 48');

    expect(structureBlockLimitWarning([64, 384, 64], 'bedrock')).toBeNull();
    expect(structureBlockLimitWarning([64, 385, 64], 'bedrock')).toContain('基岩版结构方块上限 64×384×64');
    expect(structureBlockLimitWarning([64, 385, 64], 'bedrock')).toContain('Y 385 > 384');

    const fish = structureBlockLimitWarning([160, 160, 112], 'bedrock');
    expect(fish).toContain('X 160 > 64');
    expect(fish).toContain('Z 112 > 64');
    expect(fish).not.toContain('Y 160');
    const fishJava = structureBlockLimitWarning([160, 160, 112], 'java');
    expect(fishJava).toContain('X 160 > 48');
    expect(fishJava).toContain('Y 160 > 48');
    expect(fishJava).toContain('Z 112 > 48');
  });
});

describe('Java 26.3 世界存档生成', () => {
  const readWorld = (built: Awaited<ReturnType<typeof buildJavaWorldSave>>) => {
    const unzipped = unzipSync(built.zipBytes);
    return unzipped;
  };

  it('fish1：26.3 目录布局、level.dat / world_gen_settings / 区块 NBT 与方块数校验', async () => {
    const result = await getFishResult();
    const nowMs = 1_734_350_000_000;
    const built = await buildJavaWorldSave(result, {
      levelName: '巨大化fish1',
      seed: 12345,
      nowMs,
    });
    expect(built.chunkCount).toBe(10 * 7);
    expect(built.regionCount).toBe(1);
    expect(built.spawn).toEqual([80, 102, 56]);
    expect(Object.keys(built.files).sort()).toEqual([
      'data/minecraft/world_gen_settings.dat',
      'dimensions/minecraft/overworld/region/r.0.0.mca',
      'level.dat',
      'level.dat_old',
      'session.lock',
    ]);
    expect(Array.from(built.files['session.lock'])).toEqual([0xe2, 0x98, 0x83]);

    // zip 根目录直接是存档文件（不套外层世界文件夹）
    const entries = Object.keys(readWorld(built)).sort();
    expect(entries).toEqual(Object.keys(built.files).sort());
    expect(entries).toContain('level.dat');
    expect(entries).toContain('dimensions/minecraft/overworld/region/r.0.0.mca');
    expect(entries.some((name) => name.startsWith('fish1/'))).toBe(false);

    // level.dat：gzip NBT 大端
    const levelRoot = parseNbt(gunzipSync(built.levelDatBytes), false);
    const data = asCompound(levelRoot.Data, 'Data');
    expect(asNumber(data.DataVersion)).toBe(5023);
    expect(asString(data.LevelName)).toBe('巨大化fish1');
    expect(asNumber(data.GameType)).toBe(1);
    expect(asNumber(data.allowCommands)).toBe(1);
    expect(asNumber(data.version)).toBe(19133);
    const version = asCompound(data.Version, 'Version');
    expect(asNumber(version.Id)).toBe(5023);
    expect(asString(version.Name)).toBe('26.3');
    expect(asString(version.Series)).toBe('main');
    const spawn = asCompound(data.spawn, 'spawn');
    expect(asString(spawn.dimension)).toBe('minecraft:overworld');
    expect(plainValue(spawn.pos)).toEqual([80, 102, 56]);
    const difficulty = asCompound(data.difficulty_settings, 'difficulty_settings');
    expect(asString(difficulty.difficulty)).toBe('normal');

    // world_gen_settings.dat
    const wgRoot = parseNbt(gunzipSync(built.files['data/minecraft/world_gen_settings.dat']), false);
    const wg = asCompound(wgRoot.data, 'data');
    expect(asNumber(wg.seed)).toBe(12345);
    expect(asNumber(wg.generate_structures)).toBe(0);
    const dims = asCompound(wg.dimensions, 'dimensions');
    for (const key of ['minecraft:overworld', 'minecraft:the_nether', 'minecraft:the_end'] as const) {
      const dim = asCompound(dims[key], key);
      expect(asString(dim.type)).toBe(key);
    }
    // 主世界固定为 26.3 原版超平坦（4 层，同底层地面）；无特征/湖泊/结构
    const overworld = asCompound(dims['minecraft:overworld'], 'overworld');
    const generator = asCompound(overworld.generator, 'generator');
    expect(asString(generator.type)).toBe('minecraft:flat');
    const flat = asCompound(generator.settings, 'flat settings');
    expect(asString(flat.biome)).toBe('minecraft:plains');
    expect(asNumber(flat.features)).toBe(0);
    expect(asNumber(flat.lakes)).toBe(0);
    expect(asListItems(flat.structure_overrides, 'structure_overrides')).toEqual([]);
    const flatLayers = asListItems(flat.layers, 'flat layers').map((layerTag) => {
      const layer = asCompound(layerTag, 'flat layer');
      return { block: asString(layer.block), height: asNumber(layer.height) };
    });
    expect(flatLayers).toEqual([
      { block: 'minecraft:bedrock', height: 1 },
      { block: 'minecraft:dirt', height: 2 },
      { block: 'minecraft:grass_block', height: 1 },
    ]);

    // 区域文件：8KiB 头、区块 zlib 压缩、完整状态与区块 NBT 字段
    const region = built.files['dimensions/minecraft/overworld/region/r.0.0.mca'];
    expect(region.length % 4096).toBe(0);
    const regionView = new DataView(region.buffer, region.byteOffset, region.byteLength);
    let chunkCount = 0;
    let nonAirBlocks = 0;
    let totalSections = 0;
    const blocks = new Map<string, number>();
    for (let i = 0; i < 1024; i += 1) {
      const location = regionView.getUint32(i * 4, false);
      if (location === 0) {
        continue;
      }
      const sector = location >>> 8;
      const sectorCount = location & 0xff;
      expect(sector).toBeGreaterThanOrEqual(2);
      expect(sectorCount).toBeGreaterThan(0);
      const start = sector * 4096;
      const length = regionView.getUint32(start, false);
      expect(region[start + 4]).toBe(2);
      const compressed = region.subarray(start + 5, start + 4 + length);
      const chunkRoot = parseNbt(unzlibSync(compressed), false);
      chunkCount += 1;
      expect(asNumber(chunkRoot.DataVersion)).toBe(5023);
      expect(asString(chunkRoot.Status)).toBe('minecraft:full');
      expect(asNumber(chunkRoot.yPos)).toBe(-4);
      const sectionItems = asListItems(chunkRoot.sections, 'sections');
      totalSections += sectionItems.length;
      // 完整 24 个 section（Y=-4..19），缺一不可（防止加载器补地形）
      expect(sectionItems.length).toBe(JAVA_WORLD_SECTION_COUNT);
      expect(asListItems(chunkRoot.PostProcessing, 'PostProcessing').length).toBe(
        JAVA_WORLD_SECTION_COUNT,
      );
      expect(asListItems(chunkRoot.block_ticks, 'block_ticks')).toEqual([]);
      expect(asListItems(chunkRoot.fluid_ticks, 'fluid_ticks')).toEqual([]);
      const chunkStructures = asCompound(chunkRoot.structures, 'structures');
      expect(chunkStructures.starts).toBeDefined();
      expect(chunkStructures.References).toBeDefined();
      for (const [sectionIndex, sectionTag] of sectionItems.entries()) {
        const section = asCompound(sectionTag, 'section');
        expect(asNumber(section.Y)).toBe(-4 + sectionIndex);
        const blockStates = asCompound(section.block_states, 'block_states');
        // 26.3 原版区块调色板：无属性方块为纯字符串
        const palette = asListItems(blockStates.palette, 'palette').map((entry) =>
          asString(entry),
        );
        const dataArray = blockStates.data;
        const counts = new Array<number>(palette.length).fill(0);
        if (dataArray === undefined) {
          counts[0] = 4096;
        } else {
          const longs = (dataArray.value as bigint[]);
          const bpe = Math.max(4, 32 - Math.clz32(palette.length - 1));
          const perLong = Math.floor(64 / bpe);
          const mask = (1n << BigInt(bpe)) - 1n;
          let index = 0;
          for (let i = 0; i < 4096; i += 1) {
            const longIndex = Math.floor(i / perLong);
            const slot = i % perLong;
            const value = Number((longs[longIndex] >> BigInt(slot * bpe)) & mask);
            expect(value).toBeLessThan(palette.length);
            counts[value] += 1;
            index += 1;
          }
          expect(index).toBe(4096);
        }
        for (let p = 0; p < palette.length; p += 1) {
          if (palette[p] === 'minecraft:air') {
            continue;
          }
          nonAirBlocks += counts[p];
          blocks.set(palette[p], (blocks.get(palette[p]) ?? 0) + counts[p]);
        }
        const biomes = asCompound(section.biomes, 'biomes');
        expect(plainValue(asListItems(biomes.palette, 'biome palette')[0])).toBe('minecraft:plains');
      }
      const heightmaps = asCompound(chunkRoot.Heightmaps, 'Heightmaps');
      for (const name of [
        'OCEAN_FLOOR',
        'MOTION_BLOCKING_NO_LEAVES',
        'MOTION_BLOCKING',
        'WORLD_SURFACE',
      ] as const) {
        expect((heightmaps[name].value as bigint[]).length).toBe(37);
      }
    }
    expect(chunkCount).toBe(70);
    expect(totalSections).toBe(built.sectionCount);
    expect(built.sectionCount).toBe(70 * JAVA_WORLD_SECTION_COUNT);
    // 非空气方块 = 巨型结构（基座 y=-60，坐在地面上）+ 每区块底层 4 层超平坦地面（4×256）
    const groundBlocks = (blocks.get('minecraft:bedrock') ?? 0)
      + (blocks.get('minecraft:dirt') ?? 0)
      + (blocks.get('minecraft:grass_block') ?? 0);
    const expectedGround = 4 * 256 * 70;
    expect(nonAirBlocks).toBe(result.occupiedVoxels + expectedGround);
    expect(groundBlocks).toBe(expectedGround);
    expect(blocks.get('minecraft:lime_wool')).toBe(55836);
    expect(built.zipBytes.length).toBeLessThan(1_000_000);
  });

  it('jxfk_ck1 同样可生成（224 区块，保留 matched 方块与状态贴图不一致）', async () => {
    const result = await getJxfkResult();
    const built = await buildJavaWorldSave(result, {
      levelName: '巨大化jxfk_ck1',
      nowMs: 1_734_350_000_000,
    });
    expect(built.chunkCount).toBe(32 * 7);
    expect(built.regionCount).toBe(1);
    expect(built.files['dimensions/minecraft/overworld/region/r.0.0.mca'].length % 4096).toBe(0);
    expect(built.zipBytes.length).toBeLessThan(3_000_000);
    expect(built.sectionCount).toBe(224 * JAVA_WORLD_SECTION_COUNT);
  });
});

describe('Java 26.3 结构输入（26.3.nbt）统一转化', () => {
  it('解析 → 体素化/最近色匹配：无回退，64³ 巨型结构 / 13,279 方块 / 51 种', async () => {
    const grid = parseStructure(
      new Uint8Array(readFileSync(resolve(JAVA_26_3_DIR, '26.3.nbt'))),
      'java',
    );
    expect(grid.size).toEqual([4, 4, 4]);
    expect(grid.voxelCount).toBe(22);
    const result = await getSample263Result();
    expect(result.sourceSize).toEqual([4, 4, 4]);
    expect(result.giantSize).toEqual([64, 64, 64]);
    expect(result.models.length).toBe(17);
    expect(result.fallbackBlocks).toEqual([]);
    expect(result.models.every((model) => model.source === 'voxel' && !model.fallback)).toBe(true);
    expect(result.occupiedVoxels).toBe(13279);
    expect(result.matchedStats.length).toBe(51);
    expect(result.matchedStats[0]).toMatchObject({ id: 'dark_oak_wood', count: 1942 });
    // 门/活板门/落叶/草等状态变体均通过按需生成的体素模型体素化（非 4096 实心方块）
    const byKey = new Map(result.models.map((model) => [model.key, model]));
    expect(byKey.get('minecraft:structure_block[mode=save]')?.occupied).toBe(1352);
    expect(byKey.get('minecraft:short_grass')?.occupied).toBe(306);
    expect(byKey.get('minecraft:spruce_trapdoor[facing=north,half=bottom,open=false,powered=false,waterlogged=false]')?.occupied).toBe(572);
  });

  it('四种输出：Java 26.3 .nbt / 基岩 .mcstructure / Java 26.3 世界 / 基岩存档', async () => {
    const result = await getSample263Result();

    // Java 26.3 巨型结构：64³（超出 Java 结构方块 48³ 仅警告）
    expect(structureBlockLimitWarning(result.giantSize, 'java')).toContain('X 64 > 48');
    expect(structureBlockLimitWarning(result.giantSize, 'bedrock')).toBeNull();
    const javaBytes = buildGiantJavaStructure(result);
    const javaRoot = parseNbt(gunzipSync(javaBytes), false);
    expect(asNumber(javaRoot.DataVersion)).toBe(5023);
    const firstPalette = asCompound(asListItems(javaRoot.palette, 'palette')[0], 'palette[0]');
    expect(firstPalette.id).toBeDefined();
    expect(firstPalette.Name).toBeUndefined();
    const parsedJava = parseJavaStructure(javaBytes);
    expect(parsedJava.size).toEqual([64, 64, 64]);
    expect(parsedJava.voxelCount).toBe(result.occupiedVoxels);
    const javaNames = new Set(
      parsedJava.blocks.filter((b) => b !== null).map((b) => b!.blockId),
    );
    expect(javaNames).toEqual(new Set(result.matchedStats.map((stat) => stat.javaName)));

    // 基岩巨型结构：64×64×64 恰好在 64×384×64 限制内
    const mcBytes = buildGiantMcstructure(result);
    const parsedMc = parseMcstructure(mcBytes, Number.POSITIVE_INFINITY);
    expect(parsedMc.size).toEqual([64, 64, 64]);
    expect(parsedMc.voxelCount).toBe(result.occupiedVoxels);

    // Java 26.3 世界存档：4×4 源格 → 16 区块；出生点在结构上方中心
    const javaWorld = await buildJavaWorldSave(result, {
      levelName: '巨大化26.3',
      nowMs: 1_734_350_000_000,
    });
    expect(javaWorld.chunkCount).toBe(16);
    expect(javaWorld.regionCount).toBe(1);
    expect(javaWorld.spawn).toEqual([32, 6, 32]);
    expect(javaWorld.zipBytes.length).toBeLessThan(200_000);
    const levelRoot = parseNbt(gunzipSync(javaWorld.levelDatBytes), false);
    expect(asNumber(asCompound(levelRoot.Data).DataVersion)).toBe(5023);
    expect(asString(asCompound(asCompound(levelRoot.Data).Version).Name)).toBe('26.3');

    // 基岩存档：16 区块（4×4），WAL + level.dat 均可由模板生成
    const bedrockSave = await buildBedrockSave(result, {
      levelName: '巨大化26.3',
      spawnX: 8,
      spawnY: -64 + 4 * 16 + 2,
      spawnZ: 8,
      loadTemplateFile: async (relativePath) =>
        new Uint8Array(readFileSync(resolve(TEMPLATE_DIR, relativePath))),
    });
    expect(bedrockSave.logBytes.length).toBeGreaterThan(0);
    expect(bedrockSave.zipBytes.length).toBeLessThan(200_000);
    expect(bedrockSave.files['level.dat'].length).toBeGreaterThan(0);
    expect(new TextDecoder().decode(bedrockSave.files['levelname.txt'])).toBe('巨大化26.3');
  });
});
