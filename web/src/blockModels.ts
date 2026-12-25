/**
 * 源结构三维预览：真实 Minecraft 方块模型几何（由 `tools/build_web_data.py` 烘焙）。
 *
 * 数据来源（官方 Java 资源包 blockstates/models JSON，见 `tools/block_models_baker.py`）：
 * - `src/data/block_models.json`：方块 → 默认几何 list / 各状态变体 list（对齐 `java_variants.json`）；
 * - `public/data/block-models.bin`：GBM1 二进制（部件 → 变体列表 → 四边形顶点）；
 * - 贴图仍来自 `block-atlas.png`（`blockTextures.ts` 的图集与 tile 索引）。
 *
 * 渲染时把源结构每个方块按状态选出实际模型四边形（门/活板门/十字植物/楼梯/栅栏等），
 * 拼成一个合并 BufferGeometry；箱子族（箱子/陷阱箱/末影箱/铜箱）没有 JSON 模型，
 * 由 `tools/hardcoded_block_models.py` 按原版方块实体模型烘焙（含双箱与四朝向）；
 * 其余没有 JSON 模型的特殊渲染方块（潜影盒/旗帜/头颅等）回退为带贴图的六面立方体
 * （隐形方块跳过）。
 */

import blockModelsJson from './data/block_models.json';
import { assetUrl } from './core/assets';
import { JAVA_VARIANTS } from './data';
import { findVariantIndex, getSourceFaceTiles } from './blockTextures';
import type { GiantizeResult } from './core/giantize';
import { getHardcodedListId, getHardcodedStateIndex } from './core/hardcodedState';

/** 方块模型几何烘焙元数据。 */
interface BlockModelMeta {
  version: number;
  partCount: number;
  listCount: number;
  quadCount: number;
  shadeValues: number[];
  /**
   * 方块 → 几何映射：
   * - `d`：无状态变体（或默认）几何 list id；
   * - `v`：按 `java_variants.json` 变体顺序排列的状态 list id（`-1` 表示同默认）；
   * - `h`：原版硬编码方块（箱子/潜影盒/旗帜/头颅/铜傀儡雕像/陶罐/潮涌核心/传送门/流体）
   *   的通用状态选择：`k` 为方块状态键（第一个键为高位），`v[key]` 为该键的取值列表（首个为默认），
   *   `ids` 按混合进制与取值笛卡尔积对齐。与 `tools/data/hardcoded_models.json` 及
   *   `giant_block/hardcoded_spec.py` 一致；无状态硬编码方块 `k=[]`、`ids` 只有 1 项。
   */
  blocks: Record<
    string,
    { d?: number; v?: number[]; h?: { k: string[]; v: Record<string, string[]>; ids: number[] } }
  >;
}

const META = blockModelsJson as unknown as BlockModelMeta;

/** 打包在 aTileShade 顶点属性中的 2 位明暗档位。 */
export const TILE_SHIFT = 14;
export const TILE_MASK = 0x3fff;

/** 无 JSON 模型（实体/特殊渲染）且前置不可见的方块：不回退为立方体。 */
const HIDDEN_FALLBACK_BLOCKS = new Set([
  'barrier',
  'light',
  'structure_void',
  'moving_piston',
  'bubble_column',
]);

export interface BlockModelStore {
  buffer: ArrayBuffer;
  view: DataView;
  quadCount: number;
  partCount: number;
  listCount: number;
  partsOffset: number;
  listsOffset: number;
  listPartsOffset: number;
  quadsOffset: number;
}

export interface SourceModelGeometry {
  /** 顶点世界坐标（x/y/z） */
  positions: Float32Array;
  /** 顶点贴图局部 UV（0..1，左上为 0,0） */
  uvs: Float32Array;
  /** 顶点打包值：tile 索引 | (明暗档位 << 14) */
  tileShade: Float32Array;
  /** 三角形索引 */
  indices: Uint32Array;
  /** 四边形总数（模型 + 回退立方体） */
  quadCount: number;
  /** 以真实模型渲染的源方块数 */
  modelBlocks: number;
  /** 以六面立方体回退的源方块数 */
  fallbackBlocks: number;
  /** 场景尺寸 [sx, sy, sz] */
  boundsSize: [number, number, number];
}

/** 解析 GBM1 二进制为几何存储（测试可直接传 ArrayBuffer）。 */
export function parseBlockModelStore(buffer: ArrayBuffer): BlockModelStore {
  const view = new DataView(buffer);
  if (buffer.byteLength < 20) {
    throw new Error('方块模型数据过短');
  }
  const magic = String.fromCharCode(
    view.getUint8(0),
    view.getUint8(1),
    view.getUint8(2),
    view.getUint8(3),
  );
  if (magic !== 'GBM1') {
    throw new Error(`方块模型数据格式不正确: ${magic}`);
  }
  const quadCount = view.getUint32(4, true);
  const partCount = view.getUint32(8, true);
  const listCount = view.getUint32(12, true);
  const listPartCount = view.getUint32(16, true);
  const partsOffset = 20;
  const listsOffset = partsOffset + partCount * 8;
  const listPartsOffset = listsOffset + listCount * 8;
  const quadsOffset = listPartsOffset + listPartCount * 4;
  if (quadsOffset + quadCount * 48 !== buffer.byteLength) {
    throw new Error('方块模型数据长度与头部不一致');
  }
  return {
    buffer,
    view,
    quadCount,
    partCount,
    listCount,
    partsOffset,
    listsOffset,
    listPartsOffset,
    quadsOffset,
  };
}

let storePromise: Promise<BlockModelStore> | null = null;

/** 懒加载并解析 `block-models.bin`（单例；失败可重试）。 */
export function loadBlockModels(): Promise<BlockModelStore> {
  if (!storePromise) {
    storePromise = fetch(assetUrl('data/block-models.bin'))
      .then((response) => {
        if (!response.ok) {
          throw new Error(`方块模型数据加载失败: HTTP ${response.status}`);
        }
        return response.arrayBuffer();
      })
      .then(parseBlockModelStore)
      .catch((error) => {
        storePromise = null;
        throw error;
      });
  }
  return storePromise;
}

/** 按方块状态取得几何 list id；无模型条目返回 null（走立方体回退）。 */
export function getBlockModelListId(
  _store: BlockModelStore,
  shortId: string,
  states: Record<string, unknown>,
): number | null {
  const entry = META.blocks[shortId];
  if (!entry) {
    return null;
  }
  if (entry.h) {
    const index = getHardcodedStateIndex(shortId, states);
    return index === null ? null : getHardcodedListId(shortId, index);
  }
  let listId = entry.d;
  if (listId === undefined) {
    return null;
  }
  if (entry.v) {
    const variantIndex = findVariantIndex(shortId, states);
    if (variantIndex !== null) {
      const mapped = entry.v[variantIndex];
      if (mapped >= 0) {
        listId = mapped;
      }
    }
  }
  return listId;
}

/** 立方体回退面（world 局部 0..1；顺序同 getSourceFaceTiles：east,west,up,down,south,north）。 */
const CUBE_FACES: ReadonlyArray<{
  corners: ReadonlyArray<readonly [number, number, number]>;
  shade: number;
}> = [
  { corners: [[1, 1, 1], [1, 1, 0], [1, 0, 0], [1, 0, 1]], shade: 1 }, // east
  { corners: [[0, 1, 0], [0, 1, 1], [0, 0, 1], [0, 0, 0]], shade: 1 }, // west
  { corners: [[0, 1, 0], [1, 1, 0], [1, 1, 1], [0, 1, 1]], shade: 3 }, // up
  { corners: [[0, 0, 1], [1, 0, 1], [1, 0, 0], [0, 0, 0]], shade: 0 }, // down
  { corners: [[0, 1, 1], [1, 1, 1], [1, 0, 1], [0, 0, 1]], shade: 2 }, // south
  { corners: [[1, 1, 0], [0, 1, 0], [0, 0, 0], [1, 0, 0]], shade: 2 }, // north
];
const QUAD_UVS: ReadonlyArray<readonly [number, number]> = [
  [0, 0],
  [1, 0],
  [1, 1],
  [0, 1],
];

/** 统计某个 list 引用的四边形数。 */
function listQuadCount(store: BlockModelStore, listId: number): number {
  const { view, listsOffset, listPartsOffset, partsOffset } = store;
  const partStart = view.getUint32(listsOffset + listId * 8, true);
  const partCount = view.getUint32(listsOffset + listId * 8 + 4, true);
  let quads = 0;
  for (let i = 0; i < partCount; i += 1) {
    const partId = view.getUint32(listPartsOffset + (partStart + i) * 4, true);
    quads += view.getUint32(partsOffset + partId * 8 + 4, true);
  }
  return quads;
}

/**
 * 构建源结构真实模型几何（所有源方块按状态取模型四边形并合并）。
 *
 * 坐标与既有三维预览一致：方块 (x,y,z) 占据 [x,x+1]×[y,y+1]×[z,z+1]。
 */
export function buildSourceModelGeometry(
  result: Pick<GiantizeResult, 'grid' | 'sourceSize'>,
  store: BlockModelStore,
): SourceModelGeometry {
  const [sx, sy, sz] = result.sourceSize;
  const blocks = result.grid.blocks;
  const listByBlock = new Int32Array(blocks.length).fill(-2);
  let totalQuads = 0;
  let modelBlocks = 0;
  let fallbackBlocks = 0;

  for (let index = 0; index < blocks.length; index += 1) {
    const block = blocks[index];
    if (block === null) {
      continue;
    }
    const listId = getBlockModelListId(store, block.shortId, block.states);
    if (listId !== null) {
      const quads = listQuadCount(store, listId);
      if (quads === 0) {
        continue;
      }
      listByBlock[index] = listId;
      totalQuads += quads;
      modelBlocks += 1;
    } else if (HIDDEN_FALLBACK_BLOCKS.has(block.shortId)) {
      continue;
    } else {
      listByBlock[index] = -1;
      totalQuads += 6;
      fallbackBlocks += 1;
    }
  }

  const vertexCount = totalQuads * 4;
  const positions = new Float32Array(vertexCount * 3);
  const uvs = new Float32Array(vertexCount * 2);
  const tileShade = new Float32Array(vertexCount);
  const indices = new Uint32Array(totalQuads * 6);
  const { view, partsOffset, listsOffset, listPartsOffset, quadsOffset } = store;

  let quadCursor = 0;
  const pushIndex = (baseVertex: number): void => {
    const base = quadCursor * 6;
    indices[base] = baseVertex;
    indices[base + 1] = baseVertex + 1;
    indices[base + 2] = baseVertex + 2;
    indices[base + 3] = baseVertex;
    indices[base + 4] = baseVertex + 2;
    indices[base + 5] = baseVertex + 3;
    quadCursor += 1;
  };

  for (let index = 0; index < blocks.length; index += 1) {
    const listId = listByBlock[index];
    if (listId === -2) {
      continue;
    }
    const block = blocks[index]!;
    const z = index % sz;
    const rest = (index - z) / sz;
    const y = rest % sy;
    const x = (rest - y) / sy;

    if (listId === -1) {
      // 无 JSON 模型的特殊渲染方块：带贴图六面立方体回退
      const tiles = getSourceFaceTiles(block.shortId, block.states);
      for (let faceIndex = 0; faceIndex < 6; faceIndex += 1) {
        const face = CUBE_FACES[faceIndex];
        const baseVertex = quadCursor * 4;
        const packed = tiles[faceIndex] | (face.shade << TILE_SHIFT);
        for (let k = 0; k < 4; k += 1) {
          const [cx, cy, cz] = face.corners[k];
          const v = baseVertex + k;
          positions[v * 3] = x + cx;
          positions[v * 3 + 1] = y + cy;
          positions[v * 3 + 2] = z + cz;
          uvs[v * 2] = QUAD_UVS[k][0];
          uvs[v * 2 + 1] = QUAD_UVS[k][1];
          tileShade[v] = packed;
        }
        pushIndex(baseVertex);
      }
      continue;
    }

    const partStart = view.getUint32(listsOffset + listId * 8, true);
    const partCount = view.getUint32(listsOffset + listId * 8 + 4, true);
    for (let i = 0; i < partCount; i += 1) {
      const partId = view.getUint32(listPartsOffset + (partStart + i) * 4, true);
      const quadStart = view.getUint32(partsOffset + partId * 8, true);
      const quadCount = view.getUint32(partsOffset + partId * 8 + 4, true);
      for (let q = 0; q < quadCount; q += 1) {
        const quadByteOffset = quadsOffset + (quadStart + q) * 48;
        const baseVertex = quadCursor * 4;
        for (let k = 0; k < 4; k += 1) {
          const off = quadByteOffset + k * 12;
          const v = baseVertex + k;
          positions[v * 3] = x + view.getInt16(off, true) / 4096;
          positions[v * 3 + 1] = y + view.getInt16(off + 2, true) / 4096;
          positions[v * 3 + 2] = z + view.getInt16(off + 4, true) / 4096;
          uvs[v * 2] = view.getUint16(off + 6, true) / 65535;
          uvs[v * 2 + 1] = view.getUint16(off + 8, true) / 65535;
          tileShade[v] = view.getUint16(off + 10, true);
        }
        pushIndex(baseVertex);
      }
    }
  }

  return {
    positions,
    uvs,
    tileShade,
    indices,
    quadCount: quadCursor,
    modelBlocks,
    fallbackBlocks,
    boundsSize: [sx, sy, sz],
  };
}

/** 供测试/调试：变体键数据（与 block_models.json 的 v 数组对齐）。 */
export function modelVariantKeys(shortId: string): readonly string[] | undefined {
  return JAVA_VARIANTS[shortId];
}
