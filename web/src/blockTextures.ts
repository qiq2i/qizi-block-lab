/**
 * 匹配方块 Minecraft 贴图图集（由 `tools/build_web_data.py` 生成）。
 *
 * - `src/data/block_textures.json`：全部方块默认朝向 6 面 tile 索引 + 状态变体差异映射（variantTiles）；
 * - `public/data/block-atlas.png`：32×128 格、每格 16×16 像素的贴图图集（Nearest 采样）。
 *
 * tile 顺序与 Three.js BoxGeometry 面一致：`[east(+X), west(-X), up(+Y), down(-Y), south(+Z), north(-Z)]`。
 */

import * as THREE from 'three';
import textureMetaJson from './data/block_textures.json';
import { assetUrl } from './core/assets';
import { JAVA_VARIANTS } from './data';

export type FaceTiles = readonly [number, number, number, number, number, number];

interface BlockTexturesMeta {
  cols: number;
  rows: number;
  tileSize: number;
  missingTile: number;
  tileCount: number;
  tiles: Record<string, number[]>;
  colorTiles: Record<string, number>;
  /** 与 java_variants.json 变体键顺序对齐；null 表示同默认朝向 */
  variantTiles?: Record<string, Array<number[] | null>>;
}

const META = textureMetaJson as unknown as BlockTexturesMeta;

/** 贴图图集布局（供 DOM/Canvas 图标按 tile 索引取原版贴图）。 */
export const BLOCK_ATLAS_LAYOUT = {
  cols: META.cols,
  rows: META.rows,
  tileSize: META.tileSize,
} as const;

export interface BlockTextureAtlas {
  texture: THREE.Texture;
  cols: number;
  rows: number;
  tileSize: number;
}

const faceTilesCache = new Map<string, FaceTiles>();
const sourceFaceTilesCache = new Map<string, FaceTiles>();

function tupleFromNumbers(entry: readonly number[]): FaceTiles {
  return [entry[0], entry[1], entry[2], entry[3], entry[4], entry[5]];
}

/** 取方块默认朝向六面 tile 索引；未知方块用缺失占位。 */
export function getBlockFaceTiles(shortId: string): FaceTiles {
  const cached = faceTilesCache.get(shortId);
  if (cached) {
    return cached;
  }
  const entry = META.tiles[shortId];
  let tiles: FaceTiles;
  if (entry && entry.length >= 6) {
    tiles = tupleFromNumbers(entry);
  } else {
    const colorTile = META.colorTiles[shortId];
    const idx = colorTile !== undefined ? colorTile : META.missingTile;
    tiles = [idx, idx, idx, idx, idx, idx];
  }
  faceTilesCache.set(shortId, tiles);
  return tiles;
}

/** 解析 variant key（`a=1,b=2`）为属性字典。 */
function parseVariantKey(variantKey: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!variantKey) {
    return out;
  }
  for (const part of variantKey.split(',')) {
    const eq = part.indexOf('=');
    if (eq >= 0) {
      out[part.slice(0, eq).trim()] = part.slice(eq + 1).trim();
    }
  }
  return out;
}

/** 按与体素化一致的规则，在 Java 变体键列表中找与方块状态匹配的下标。 */
export function findVariantIndex(shortId: string, states: Record<string, unknown>): number | null {
  const variantKeys = JAVA_VARIANTS[shortId];
  if (!variantKeys || variantKeys.length === 0) {
    return null;
  }
  const wanted: Record<string, string> = {};
  for (const [key, value] of Object.entries(states)) {
    wanted[String(key).toLowerCase()] = String(value).toLowerCase();
  }
  let bestIndex: number | null = null;
  let bestCount = -1;
  for (let index = 0; index < variantKeys.length; index += 1) {
    const props = parseVariantKey(variantKeys[index]);
    let matches = true;
    let count = 0;
    for (const [prop, value] of Object.entries(props)) {
      count += 1;
      if (wanted[prop] !== value) {
        matches = false;
        break;
      }
    }
    if (matches && count > bestCount) {
      bestIndex = index;
      bestCount = count;
    }
  }
  return bestIndex;
}

/**
 * 取源结构方块的六面贴图（源结构三维预览用）。
 *
 * 按方块的 blockstate 变体（朝向 / 轴向 / 上下半等）使用对应的六面贴图；
 * 没有差异或匹配不到时回退到该方块默认朝向贴图。
 */
export function getSourceFaceTiles(shortId: string, states: Record<string, unknown>): FaceTiles {
  const stateKey = Object.entries(states)
    .map(([key, value]) => `${String(key).toLowerCase()}=${String(value).toLowerCase()}`)
    .sort()
    .join(',');
  const cacheKey = `${shortId}|${stateKey}`;
  const cached = sourceFaceTilesCache.get(cacheKey);
  if (cached) {
    return cached;
  }
  const fallback = getBlockFaceTiles(shortId);
  let tiles = fallback;
  const variant = META.variantTiles?.[shortId];
  if (variant) {
    const index = findVariantIndex(shortId, states);
    if (index !== null) {
      const entry = variant[index];
      if (entry && entry.length >= 6) {
        tiles = tupleFromNumbers(entry);
      }
    }
  }
  sourceFaceTilesCache.set(cacheKey, tiles);
  return tiles;
}

let atlasPromise: Promise<BlockTextureAtlas> | null = null;

/** 懒加载方块贴图图集（单例；失败时下次调用可重试）。 */
export function loadBlockAtlas(): Promise<BlockTextureAtlas> {
  if (!atlasPromise) {
    atlasPromise = new THREE.TextureLoader()
      .loadAsync(assetUrl('data/block-atlas.png'))
      .then((texture) => {
        texture.flipY = false; // 图集按图片自上而下 row=0，与着色器 v 方向配合
        texture.magFilter = THREE.NearestFilter;
        texture.minFilter = THREE.NearestFilter;
        texture.generateMipmaps = false;
        texture.wrapS = THREE.ClampToEdgeWrapping;
        texture.wrapT = THREE.ClampToEdgeWrapping;
        texture.colorSpace = THREE.NoColorSpace; // 着色器直接输出 sRGB 像素值
        texture.needsUpdate = true;
        return {
          texture,
          cols: META.cols,
          rows: META.rows,
          tileSize: META.tileSize,
        };
      })
      .catch((error) => {
        atlasPromise = null;
        throw error;
      });
  }
  return atlasPromise;
}
