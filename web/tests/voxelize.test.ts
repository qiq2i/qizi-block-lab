/**
 * 浏览器端体素化核心（GBM1 + 图集）回归：
 *
 * - PNG 解码：图集 512×2048 RGBA；
 * - 硬编码方块：与 Python 参考实现（`tools/hardcoded_voxels.py`）生成的缓存逐字节一致
 *   （箱子/潜影盒/旗帜/头颅/铜傀儡雕像/陶罐/潮涌核心/传送门/水/岩浆等 34 个状态）；
 * - 普通方块：轴向面按内法线取一层（实心方块 1352 个外壳体素）、楼梯/台阶/楼梯/栅栏/门等非空；
 * - 全部 1189 个可见方块默认模型体素化非空（原版空模型 `pitcher_crop` upper 不在默认模型里）；
 * - Worker 端 list id 解析器 `resolveVoxelJob` 对硬编码与普通变体都返回正确 kind / listId。
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import modelMetaJson from '../src/data/block_models.json';
import { JAVA_VARIANTS } from '../src/data';
import { decodePng } from '../src/core/png';
import {
  listQuadCount,
  parseGbmStore,
  voxelizeList,
  voxelizeListToEntries,
  voxelListFromRgb,
  type VoxelEntry,
  type VoxelKind,
} from '../src/core/voxelize';
import { resolveVoxelJob } from '../src/core/voxelWorkerClient';
import { ensureVoxelVariants, readCachedVoxelJson } from './helpers/voxelCache';

const WEB_DIR = resolve(__dirname, '..');
const PUBLIC_DATA_DIR = resolve(WEB_DIR, 'public', 'data');

interface BlockMetaEntry {
  d?: number;
  v?: number[];
  h?: { k: string[]; v: Record<string, string[]>; ids: number[] };
}
const MODEL_META = modelMetaJson as unknown as { blocks: Record<string, BlockMetaEntry> };
const BLOCK_COLORS = JSON.parse(
  readFileSync(resolve(WEB_DIR, '..', 'data', 'voxels', 'block_colors.json'), 'utf8'),
) as Record<string, string>;
const HIDDEN = new Set(['barrier', 'bubble_column', 'light', 'moving_piston', 'structure_void']);

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

const STORE = parseGbmStore(toArrayBuffer(readFileSync(resolve(PUBLIC_DATA_DIR, 'block-models.bin'))));
const ATLAS = decodePng(readFileSync(resolve(PUBLIC_DATA_DIR, 'block-atlas.png')));

/** 与前端/生成器一致的变体键 → safe_name。 */
function variantKeyToSafeName(key: string): string {
  return key ? key.replace(/=/g, '_').replace(/,/g, '__') : 'default';
}

function defaultNormalEntries(shortId: string): VoxelEntry[] | null {
  const entry = MODEL_META.blocks[shortId];
  if (!entry || entry.d === undefined) {
    return null;
  }
  return voxelizeListToEntries(STORE, entry.d, ATLAS, 'normal');
}

function normalJob(shortId: string, variantKey: string): { listId: number; kind: VoxelKind } {
  const job = resolveVoxelJob(shortId, variantKeyToSafeName(variantKey));
  expect(job, `${shortId}:${variantKey}`).not.toBeNull();
  return job as { listId: number; kind: VoxelKind };
}

describe('PNG 解码与 GBM1 访问', () => {
  it('解码 block-atlas.png 为 512×2048 RGBA', () => {
    expect(ATLAS.width).toBe(512);
    expect(ATLAS.height).toBe(2048);
    expect(ATLAS.data.length).toBe(512 * 2048 * 4);
    // tile 0 为缺失占位（非全透明）
    let opaque = 0;
    for (let i = 3; i < 16 * 16 * 4; i += 4) {
      if (ATLAS.data[i] > 0) {
        opaque += 1;
      }
    }
    expect(opaque).toBeGreaterThan(0);
  });

  it('GBM1 头部统计与模型元数据一致', () => {
    expect(STORE.quadCount).toBe(96104);
    expect(STORE.partCount).toBe(7418);
    expect(STORE.listCount).toBe(13348);
    expect(listQuadCount(STORE, MODEL_META.blocks.chest.h!.ids[0])).toBe(18);
    expect(listQuadCount(STORE, MODEL_META.blocks.acacia_planks.d!)).toBe(6);
  });
});

describe('硬编码方块体素化与 Python 缓存逐字节一致', () => {
  const cases: Array<[string, number]> = [
    ['chest', 0], ['chest', 1], ['chest', 5], ['chest', 11], ['ender_chest', 0], ['copper_chest', 2],
    ['shulker_box', 0], ['shulker_box', 5], ['white_shulker_box', 1], ['red_shulker_box', 4],
    ['red_banner', 0], ['red_banner', 4], ['red_wall_banner', 0], ['blue_wall_banner', 2],
    ['skeleton_skull', 0], ['skeleton_skull', 8], ['zombie_head', 4], ['dragon_head', 0], ['piglin_head', 12],
    ['skeleton_wall_skull', 0], ['player_wall_head', 3], ['dragon_wall_head', 1],
    ['copper_golem_statue', 0], ['copper_golem_statue', 6], ['oxidized_copper_golem_statue', 9],
    ['waxed_copper_golem_statue', 15],
    ['decorated_pot', 0], ['decorated_pot', 2], ['conduit', 0], ['end_portal', 0], ['end_gateway', 0],
    ['water', 0], ['water', 4], ['water', 8], ['lava', 0], ['lava', 7],
  ];

  it('34+ 个硬编码状态结果完全相同（占用、坐标、颜色）', () => {
    ensureVoxelVariants(cases.map(([id, index]) => ({ id, safe: `state_${index}` })));
    const mismatches: string[] = [];
    for (const [shortId, index] of cases) {
      const safe = `state_${index}`;
      const job = resolveVoxelJob(shortId, safe);
      expect(job, `${shortId}/${safe}`).not.toBeNull();
      const expectedMeta = MODEL_META.blocks[shortId].h;
      expect(expectedMeta, shortId).toBeDefined();
      expect(job!.kind).toBe('hardcoded');
      expect(job!.listId).toBe(expectedMeta!.ids[index]);
      const mine = voxelizeListToEntries(STORE, job!.listId, ATLAS, 'hardcoded');
      const theirs = readCachedVoxelJson(shortId, safe);
      if (JSON.stringify(mine) !== JSON.stringify(theirs)) {
        const mineLen = mine?.length ?? 0;
        const theirsLen = Array.isArray(theirs) ? theirs.length : -1;
        mismatches.push(`${shortId}/${safe}: mine=${mineLen} py=${theirsLen}`);
      }
    }
    expect(mismatches).toEqual([]);
  });

  it('全部 88 个硬编码方块 861 个状态的几何与体素化均非空', () => {
    let total = 0;
    for (const [shortId, entry] of Object.entries(MODEL_META.blocks)) {
      if (!entry.h) {
        continue;
      }
      for (let index = 0; index < entry.h.ids.length; index += 1) {
        total += 1;
        const listId = entry.h.ids[index];
        expect(listQuadCount(STORE, listId), `${shortId}/${index} 几何`).toBeGreaterThan(0);
        const entries = voxelizeListToEntries(STORE, listId, ATLAS, 'hardcoded');
        expect(entries, `${shortId}/state_${index} 体素`).not.toBeNull();
        expect(entries!.length, `${shortId}/state_${index} 体素`).toBeGreaterThan(0);
      }
    }
    expect(total).toBe(861);
  });
});

describe('普通方块体素化（GBM1 烘焙几何 + 图集）', () => {
  it('实心方块为 1352 个外壳体素（16³ - 14³）', () => {
    const entries = defaultNormalEntries('acacia_planks');
    expect(entries).not.toBeNull();
    expect(entries!.length).toBe(1352);
    expect(JSON.stringify(entries)).toBe(
      JSON.stringify(voxelListFromRgb(voxelizeList(STORE, MODEL_META.blocks.acacia_planks.d!, ATLAS, 'normal'))),
    );
  });

  it('台阶 / 楼梯 / 栅栏 / 门 / 活板门 / 十字植物 / 火把非空且体积合理', () => {
    const count = (shortId: string, variantKey?: string): number => {
      if (variantKey === undefined) {
        return defaultNormalEntries(shortId)?.length ?? 0;
      }
      const job = normalJob(shortId, variantKey);
      expect(job.kind).toBe('normal');
      return voxelizeListToEntries(STORE, job.listId, ATLAS, 'normal')?.length ?? 0;
    };

    expect(count('acacia_slab', 'type=bottom')).toBe(872); // 16×16×8 外壳
    expect(count('acacia_slab', 'type=double')).toBe(1352);
    expect(count('oak_stairs', 'facing=east,half=bottom,shape=straight')).toBeGreaterThan(1300);
    expect(count('oak_stairs', 'facing=south,half=top,shape=inner_left')).toBeGreaterThan(1300);
    const fenceClosed = count('acacia_fence', 'east=false,north=false,south=false,west=false');
    const fenceOpen = count('acacia_fence', 'east=true,north=true,south=true,west=true');
    expect(fenceClosed).toBe(200); // 4×16×4 栅栏柱外壳
    expect(fenceOpen).toBeGreaterThan(fenceClosed);
    expect(count('oak_door', 'facing=north,half=lower,hinge=left,open=false')).toBeGreaterThan(0);
    expect(count('oak_trapdoor', 'facing=north,half=bottom,open=true')).toBeGreaterThan(0);
    expect(count('short_grass')).toBeGreaterThan(0);
    expect(count('melon_stem', 'age=0')).toBeGreaterThan(0);
    expect(count('tripwire', 'attached=false,east=false,north=false,south=false,west=false')).toBeGreaterThan(0);
    expect(count('dead_bush')).toBeGreaterThan(0);
    expect(count('cobweb')).toBeGreaterThan(0);
  });

  it('全部 1189 个可见方块的默认几何体素化非空', () => {
    const visible = Object.keys(BLOCK_COLORS).filter((id) => !HIDDEN.has(id));
    expect(visible.length).toBe(1189);
    const empties: string[] = [];
    for (const shortId of visible) {
      const entries =
        MODEL_META.blocks[shortId]?.h
          ? voxelizeListToEntries(STORE, MODEL_META.blocks[shortId].h!.ids[0], ATLAS, 'hardcoded')
          : defaultNormalEntries(shortId);
      if (!entries || entries.length === 0) {
        empties.push(shortId);
      }
    }
    expect(empties).toEqual([]);
  });

  it('普通方块变体下标解析与 java_variants 对齐', () => {
    const keys = JAVA_VARIANTS.acacia_fence;
    expect(keys.length).toBe(16);
    const job = normalJob('acacia_fence', 'east=true,north=true,south=false,west=true');
    expect(job.listId).toBe(69);
    // 硬编码未知 safe 名返回 null（走回退）
    expect(resolveVoxelJob('chest', 'state_999')).toBeNull();
    expect(resolveVoxelJob('not_a_block', 'default')).toBeNull();
  });
});
