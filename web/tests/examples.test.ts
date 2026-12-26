/**
 * 工具页输入示例（选择输入卡内两个折叠 + 内置 .nbt）回归：
 *
 * - 折叠结构：示例已并入「选择输入」卡（hero-card），两个折叠按钮 aria 属性与内容一致；
 * - 示例文件：14 个（6 个硬编码方块 + 全部可见方块 + 7 个状态变体）；
 * - 状态变体示例：门 / 活板门 / 楼梯 / 栅栏与墙 / 轴向 / 床 / 作物与红石，经与浏览器 Worker
 *   相同的 TS 体素化（GBM1 + 图集）完整管线运行，无回退，占用体素数固定；
 * - 全部可见方块：1189 种方块平放在 XZ 平面单层（40×1×30 源格 → 640×16×480 巨型），
 *   各有可解析的体素任务（无回退），完整管线占用 1,011,684 体素，且满足 Java 存档尺寸限制。
 */

import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import modelMetaJson from '../src/data/block_models.json';
import { JAVA_VARIANTS } from '../src/data';
import { parseStructure } from '../src/core/adapters';
import { decodePng } from '../src/core/png';
import { getHardcodedSafeName } from '../src/core/hardcodedState';
import { giantizeStructure, matchVariantKey } from '../src/core/giantize';
import { checkJavaWorldLimits } from '../src/core/javaWorld';
import { resolveVoxelJob } from '../src/core/voxelWorkerClient';
import { listQuadCount, parseGbmStore, voxelizeListToEntries } from '../src/core/voxelize';

const WEB_DIR = resolve(__dirname, '..');
const EXAMPLES_DIR = resolve(WEB_DIR, 'public', 'examples');
const TOOL_HTML = readFileSync(resolve(WEB_DIR, 'src', 'pages', 'giantizer', 'tool.html'), 'utf8');

const MODEL_META = modelMetaJson as unknown as { blocks: Record<string, { d?: number; v?: number[]; h?: { ids: number[] } }> };

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

const STORE = parseGbmStore(toArrayBuffer(readFileSync(resolve(WEB_DIR, 'public', 'data', 'block-models.bin'))));
const ATLAS = decodePng(new Uint8Array(readFileSync(resolve(WEB_DIR, 'public', 'data', 'block-atlas.png'))));

/** 与浏览器 Worker 相同的 TS 体素读取器（供完整管线在 Node 测试环境验证示例）。 */
const tsLoader = {
  async loadVoxelJson(shortId: string, safeName: string): Promise<unknown | null> {
    const job = resolveVoxelJob(shortId, safeName);
    if (!job) {
      return null;
    }
    return voxelizeListToEntries(STORE, job.listId, ATLAS, job.kind);
  },
};

function loadExample(name: string) {
  const file = resolve(EXAMPLES_DIR, `${name}.nbt`);
  expect(existsSync(file), `${name}.nbt 应由 build_web_data.py:build_examples 生成`).toBe(true);
  return parseStructure(new Uint8Array(readFileSync(file)), 'java');
}

function safeNameForBlock(shortId: string, states: Record<string, string>): string | null {
  const hardcoded = getHardcodedSafeName(shortId, states);
  if (hardcoded !== null) {
    return hardcoded;
  }
  const keys = JAVA_VARIANTS[shortId];
  if (!keys || keys.length === 0) {
    return null;
  }
  const variantKey = matchVariantKey(keys, states);
  if (variantKey === null) {
    return null;
  }
  return variantKey ? variantKey.replace(/=/g, '_').replace(/,/g, '__') : 'default';
}

const STATE_EXAMPLES: Array<{ name: string; blocks: number; occupied: number }> = [
  { name: 'state_doors', blocks: 32, occupied: 16256 },
  { name: 'state_trapdoors', blocks: 32, occupied: 29632 },
  { name: 'state_stairs', blocks: 40, occupied: 52992 },
  { name: 'state_connections', blocks: 24, occupied: 12620 },
  { name: 'state_axes', blocks: 12, occupied: 16224 },
  { name: 'state_beds', blocks: 32, occupied: 23872 },
  { name: 'state_growth_redstone', blocks: 32, occupied: 24986 },
];

describe('工具页输入示例折叠（选择输入卡内）', () => {
  it('示例位于 hero-card，两个折叠的 aria 与分组按钮齐全', () => {
    expect(TOOL_HTML).not.toContain('card examples-card');
    const heroStart = TOOL_HTML.indexOf('class="card hero-card"');
    const examplesAt = TOOL_HTML.indexOf('id="examples-card"');
    const settingsAt = TOOL_HTML.indexOf('id="settings-card"');
    expect(heroStart).toBeGreaterThan(-1);
    expect(examplesAt).toBeGreaterThan(heroStart);
    expect(examplesAt).toBeLessThan(settingsAt);

    for (const [toggle, body] of [
      ['examples-hardcoded-body', 'examples-hardcoded-body'],
      ['examples-states-body', 'examples-states-body'],
    ] as const) {
      expect(TOOL_HTML).toContain(`data-fold-toggle="${toggle}"`);
      expect(TOOL_HTML).toContain(`aria-controls="${body}"`);
      expect(TOOL_HTML).toContain(`id="${body}" hidden`);
    }
    expect(TOOL_HTML).toContain('原版硬编码方块示例');
    expect(TOOL_HTML).toContain('更多示例：全部方块与状态变体');

    const buttons = [...TOOL_HTML.matchAll(/data-example="([^"]+)"/g)].map((m) => m[1]);
    expect(buttons).toEqual([
      'hardcoded_chests', 'hardcoded_shulker_boxes', 'hardcoded_banners',
      'hardcoded_heads', 'hardcoded_golem_statues', 'hardcoded_misc',
      'all_visible_blocks', 'state_doors', 'state_trapdoors', 'state_stairs',
      'state_connections', 'state_axes', 'state_beds', 'state_growth_redstone',
    ]);
    for (const name of buttons) {
      expect(existsSync(resolve(EXAMPLES_DIR, `${name}.nbt`)), `${name}.nbt`).toBe(true);
    }
  });
});

describe('同类方块不同状态示例（aux / blockstate 属性）', () => {
  for (const item of STATE_EXAMPLES) {
    it(`${item.name}：${item.blocks} 方块，TS 体素化无回退，占用 ${item.occupied}`, async () => {
      const grid = loadExample(item.name);
      expect(grid.voxelCount).toBe(item.blocks);
      const result = await giantizeStructure(grid, { loadVoxelJson: tsLoader.loadVoxelJson });
      expect(result.fallbackBlocks).toEqual([]);
      expect(result.occupiedVoxels).toBe(item.occupied);
    });
  }

  it('同方块不同状态确实产生不同模型/体素（楼梯形状、门开关、墙连接）', () => {
    const stairGrid = loadExample('state_stairs');
    const keys = stairGrid.blocks
      .filter((b): b is NonNullable<typeof b> => b !== null)
      .map((b) => `${b.states.facing}/${b.states.half}/${b.states.shape}`);
    expect(new Set(keys).size).toBe(40);
    const listIds = new Set<number>();
    for (const block of stairGrid.blocks) {
      if (block) {
        const safe = safeNameForBlock(block.shortId, block.states);
        const job = safe === null ? null : resolveVoxelJob(block.shortId, safe);
        expect(job, `${block.states.facing}/${block.states.half}/${block.states.shape}`).not.toBeNull();
        expect(listQuadCount(STORE, job!.listId)).toBeGreaterThan(0);
        listIds.add(job!.listId);
      }
    }
    // 40 个状态组合全部有模型；几何等价的状态（如 inner_left/facing=east 与
    // inner_right/facing=north）共享部件列表，去重后为 24 份几何
    expect(listIds.size).toBeGreaterThan(20);

    const wireGrid = loadExample('state_growth_redstone');
    const wireShapes = wireGrid.blocks.filter((b) => b?.shortId === 'redstone_wire');
    expect(wireShapes.length).toBe(8);
    expect(new Set(wireShapes.map((b) => `${b!.states.east}/${b!.states.north}/${b!.states.south}/${b!.states.west}`)).size).toBe(8);
  });
});

describe('全部可见方块示例', () => {
  it('1189 种方块（各取一个合法变体）均有可解析的体素任务，无未知方块', () => {
    const grid = loadExample('all_visible_blocks');
    // 平放 XZ 平面单层（y=0），40×30 源格，避免竖放导致 Y 过高、存档放不下
    expect(grid.size).toEqual([40, 1, 30]);
    expect(grid.voxelCount).toBe(1189);
    const uniqueIds = new Set<string>();
    const missing: string[] = [];
    for (const block of grid.blocks) {
      if (!block) {
        continue;
      }
      uniqueIds.add(block.shortId);
      expect(MODEL_META.blocks[block.shortId], `${block.shortId} 缺模型条目`).toBeDefined();
      const safe = safeNameForBlock(block.shortId, block.states);
      const job = safe === null ? null : resolveVoxelJob(block.shortId, safe);
      if (job === null) {
        missing.push(`${block.shortId}:${safe ?? 'no-safe'} ${JSON.stringify(block.states)}`);
      }
    }
    expect(uniqueIds.size).toBe(1189);
    expect(missing).toEqual([]);
  });

  it('完整管线无回退，占用 1,011,684 体素（264 种匹配方块）', async () => {
    const grid = loadExample('all_visible_blocks');
    const result = await giantizeStructure(grid, { loadVoxelJson: tsLoader.loadVoxelJson });
    expect(result.fallbackBlocks).toEqual([]);
    expect(result.models.length).toBe(1189);
    expect(result.occupiedVoxels).toBe(1011684);
    // 平放后巨型尺寸 640×16×480（高度 16 格，远低于世界高度上限）
    expect(result.giantSize).toEqual([640, 16, 480]);
    expect(result.giantSize[1]).toBeLessThanOrEqual(24 * 16);
    expect(checkJavaWorldLimits(result)).toBeNull();
  });
});
