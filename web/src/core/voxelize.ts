/**
 * 浏览器端体素化：GBM1 烘焙几何 + 贴图图集 → 16³ RGB → 紧凑体素列表。
 *
 * 与 Python 参考实现的关系：
 * - 硬编码方块（88 个 / 861 状态）：逐条复刻 `tools/hardcoded_voxels.py` 的
 *   光栅化与采样规则（轴向面取内侧一层、双线性 UV、alpha < 0.1 cutout、均值四舍六入五成双），
 *   输出与 Python 缓存的 `state_<N>.json` 逐字节一致；
 * - 普通方块：同一套 GBM1 + 图集流程，轴向面按烘焙四边形的内法线方向只取盒内一层
 *   （`0..0.6px`），非轴向面保留两侧（`|d| ≤ 0.6px`），像素采样加 1e-4 容差抵消 u16 UV 量化。
 *   Python 参考实现读取的是原始模型 JSON 与贴图，部分带旋转状态的方块（栅栏/栅栏门/墙等）
 *   在内侧面判定上依赖未旋转的元素包围盒，因此两边的体素位置可能相差一层；浏览器实现按
 *   几何内法线取内侧，作为纯静态部署的独立实现保留。
 *
 * 输出体素列表格式与 `data/voxels` JSON 一致：`[[x, y, z, "RRGGBB"], ...]`，
 * 坐标顺序 x → y → z（仅非空体素），可直接交给 `giantize.ts` 解析。
 */

import type { DecodedPng } from './png';

/** 体素化使用的几何类型：硬编码方块（原版实体渲染）或普通方块（blockstate 烘焙）。 */
export type VoxelKind = 'normal' | 'hardcoded';

/** 紧凑体素条目：[x, y, z, "RRGGBB"]。 */
export type VoxelEntry = [number, number, number, string];

export interface GbmStore {
  bytes: Uint8Array;
  view: DataView;
  quadCount: number;
  partCount: number;
  listCount: number;
  partsOffset: number;
  listsOffset: number;
  listPartsOffset: number;
  quadsOffset: number;
}

export const VOXEL_EDGE = 16;
const VOXEL_COUNT = VOXEL_EDGE ** 3;
const TILE_SIZE = 16;
const ATLAS_COLS = 32;
/** GBM1 顶点位置：像素 × 256（i16）。 */
const POSITION_SCALE = 256;
/** GBM1 UV：0..65535 归一化到单个图集 tile。 */
const UV_SCALE = 65535;
/** 非轴对齐面：体素中心到平面最大距离（与 Python rasterizer 一致）。 */
const ROTATED_PLANE_TOLERANCE = 0.6;
/** 轴对齐面：硬编码几何保留 [-(1-ε), ε]（法线反侧一层）。 */
const AXIS_PLANE_TOLERANCE = 1 - 1e-6;
/** alpha 低于 0.1（cutout 阈值）视为透明。 */
const ALPHA_CUTOFF = 0.1 * 255;
/** 角度/距离判断容差。 */
const EPS = 1e-6;

/** 解析 GBM1 头部并返回访问器（结构同 `blockModels.ts:parseBlockModelStore`）。 */
export function parseGbmStore(input: ArrayBuffer | Uint8Array): GbmStore {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < 20) {
    throw new Error('方块模型数据过短');
  }
  const magic = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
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
  if (quadsOffset + quadCount * 48 !== bytes.byteLength) {
    throw new Error('方块模型数据长度与头部不一致');
  }
  return { bytes, view, quadCount, partCount, listCount, partsOffset, listsOffset, listPartsOffset, quadsOffset };
}

/** 某个 list 包含的四边形数量（部件按顺序累加）。 */
export function listQuadCount(store: GbmStore, listId: number): number {
  if (listId < 0 || listId >= store.listCount) {
    return 0;
  }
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

/** 与 numpy.rint 一致的“四舍六入五成双”取整（输入非负）。 */
function roundHalfEven(value: number): number {
  const floor = Math.floor(value);
  const diff = value - floor;
  if (diff > 0.5) {
    return floor + 1;
  }
  if (diff < 0.5) {
    return floor;
  }
  return floor % 2 === 0 ? floor : floor + 1;
}

/**
 * 体素化 GBM1 中的一个 list（16³ 体素中心采样）。
 *
 * @returns RGB 缓冲（长度 4096×3，索引 `(x*16+y)*16+z`），全空返回 null。
 */
export function voxelizeList(
  store: GbmStore,
  listId: number,
  atlas: DecodedPng,
  kind: VoxelKind,
): Uint8Array | null {
  if (listId < 0 || listId >= store.listCount) {
    return null;
  }
  const hardcoded = kind === 'hardcoded';
  const sampleEps = hardcoded ? 0 : 1e-4;
  const atlasWidth = atlas.width;
  const atlasHeight = atlas.height;
  const atlasData = atlas.data;

  const sums = new Float64Array(VOXEL_COUNT * 3);
  const counts = new Int32Array(VOXEL_COUNT);
  let written = 0;

  const { view, partsOffset, listsOffset, listPartsOffset, quadsOffset } = store;
  const partStart = view.getUint32(listsOffset + listId * 8, true);
  const partCount = view.getUint32(listsOffset + listId * 8 + 4, true);

  for (let partIndex = 0; partIndex < partCount; partIndex += 1) {
    const partId = view.getUint32(listPartsOffset + (partStart + partIndex) * 4, true);
    const quadStart = view.getUint32(partsOffset + partId * 8, true);
    const quadCount = view.getUint32(partsOffset + partId * 8 + 4, true);
    for (let q = 0; q < quadCount; q += 1) {
      const base = quadsOffset + (quadStart + q) * 48;
      // 顶点 p0..p3：位置 px（/256）+ 图集 tile 内归一化 UV（/65535）+ 打包 tile 索引
      const x0 = view.getInt16(base, true) / POSITION_SCALE;
      const y0 = view.getInt16(base + 2, true) / POSITION_SCALE;
      const z0 = view.getInt16(base + 4, true) / POSITION_SCALE;
      const u0 = view.getUint16(base + 6, true) / UV_SCALE;
      const v0 = view.getUint16(base + 8, true) / UV_SCALE;
      const tile = view.getUint16(base + 10, true) & 0x3fff;

      const x1 = view.getInt16(base + 12, true) / POSITION_SCALE;
      const y1 = view.getInt16(base + 14, true) / POSITION_SCALE;
      const z1 = view.getInt16(base + 16, true) / POSITION_SCALE;
      const u1 = view.getUint16(base + 18, true) / UV_SCALE;
      const v1 = view.getUint16(base + 20, true) / UV_SCALE;

      const x2 = view.getInt16(base + 24, true) / POSITION_SCALE;
      const y2 = view.getInt16(base + 26, true) / POSITION_SCALE;
      const z2 = view.getInt16(base + 28, true) / POSITION_SCALE;
      const u2 = view.getUint16(base + 30, true) / UV_SCALE;
      const v2 = view.getUint16(base + 32, true) / UV_SCALE;

      const x3 = view.getInt16(base + 36, true) / POSITION_SCALE;
      const y3 = view.getInt16(base + 38, true) / POSITION_SCALE;
      const z3 = view.getInt16(base + 40, true) / POSITION_SCALE;
      const u3 = view.getUint16(base + 42, true) / UV_SCALE;
      const v3 = view.getUint16(base + 44, true) / UV_SCALE;

      // 四边形边向量 e_u = p1 - p0，e_v = p3 - p0，法线 = e_u × e_v
      const ex = x1 - x0;
      const ey = y1 - y0;
      const ez = z1 - z0;
      const fx = x3 - x0;
      const fy = y3 - y0;
      const fz = z3 - z0;
      let nx = ey * fz - ez * fy;
      let ny = ez * fx - ex * fz;
      let nz = ex * fy - ey * fx;
      const lenN = Math.sqrt(nx * nx + ny * ny + nz * nz);
      const lenU2 = ex * ex + ey * ey + ez * ez;
      const lenV2 = fx * fx + fy * fy + fz * fz;
      if (lenN < 1e-9 || lenU2 < 1e-12 || lenV2 < 1e-12) {
        continue;
      }
      nx /= lenN;
      ny /= lenN;
      nz /= lenN;
      const planeD = -(nx * x0 + ny * y0 + nz * z0);

      const minX = Math.min(x0, x1, x2, x3);
      const maxX = Math.max(x0, x1, x2, x3);
      const minY = Math.min(y0, y1, y2, y3);
      const maxY = Math.max(y0, y1, y2, y3);
      const minZ = Math.min(z0, z1, z2, z3);
      const maxZ = Math.max(z0, z1, z2, z3);
      const axisAligned = maxX - minX < EPS || maxY - minY < EPS || maxZ - minZ < EPS;

      const iMin = Math.max(0, Math.floor(minX - 0.5));
      const iMax = Math.min(VOXEL_EDGE, Math.ceil(maxX + 0.5));
      const jMin = Math.max(0, Math.floor(minY - 0.5));
      const jMax = Math.min(VOXEL_EDGE, Math.ceil(maxY + 0.5));
      const kMin = Math.max(0, Math.floor(minZ - 0.5));
      const kMax = Math.min(VOXEL_EDGE, Math.ceil(maxZ + 0.5));
      if (iMin >= iMax || jMin >= jMax || kMin >= kMax) {
        continue;
      }

      const tileCol = (tile % ATLAS_COLS) * TILE_SIZE;
      const tileRow = Math.floor(tile / ATLAS_COLS) * TILE_SIZE;

      for (let i = iMin; i < iMax; i += 1) {
        const cx = i + 0.5;
        for (let j = jMin; j < jMax; j += 1) {
          const cy = j + 0.5;
          for (let k = kMin; k < kMax; k += 1) {
            const cz = k + 0.5;
            const dist = nx * cx + ny * cy + nz * cz + planeD;
            if (axisAligned) {
              if (hardcoded) {
                // 硬编码四边形绕序统一为外法线：内侧为 dist ≤ 0 的一层
                if (dist > EPS || dist < -AXIS_PLANE_TOLERANCE) {
                  continue;
                }
              } else if (dist < -EPS || dist > ROTATED_PLANE_TOLERANCE) {
                // 普通方块烘焙四边形绕序为内法线（cross(p1-p0,p3-p0) 指向元素内部）
                continue;
              }
            } else if (Math.abs(dist) > ROTATED_PLANE_TOLERANCE) {
              continue;
            }
            const dx = cx - x0;
            const dy = cy - y0;
            const dz = cz - z0;
            const alpha = (dx * ex + dy * ey + dz * ez) / lenU2;
            if (alpha < -EPS || alpha > 1 + EPS) {
              continue;
            }
            const beta = (dx * fx + dy * fy + dz * fz) / lenV2;
            if (beta < -EPS || beta > 1 + EPS) {
              continue;
            }
            // 双线性插值 UV（顶点顺序 p0,p1,p2,p3；与 Python 累加顺序一致）
            const w00 = (1 - alpha) * (1 - beta);
            const w10 = alpha * (1 - beta);
            const w11 = alpha * beta;
            const w01 = (1 - alpha) * beta;
            const tu = w00 * u0 + w10 * u1 + w11 * u2 + w01 * u3;
            const tv = w00 * v0 + w10 * v1 + w11 * v2 + w01 * v3;

            let tx = Math.trunc(tu * TILE_SIZE + sampleEps);
            if (tx < 0) {
              tx = 0;
            } else if (tx > TILE_SIZE - 1) {
              tx = TILE_SIZE - 1;
            }
            let ty = Math.trunc(tv * TILE_SIZE + sampleEps);
            if (ty < 0) {
              ty = 0;
            } else if (ty > TILE_SIZE - 1) {
              ty = TILE_SIZE - 1;
            }
            const px = tileCol + tx;
            const py = tileRow + ty;
            if (px < 0 || py < 0 || px >= atlasWidth || py >= atlasHeight) {
              continue;
            }
            const p = (py * atlasWidth + px) * 4;
            if (atlasData[p + 3] < ALPHA_CUTOFF) {
              continue;
            }
            const voxel = (i * VOXEL_EDGE + j) * VOXEL_EDGE + k;
            const offset = voxel * 3;
            sums[offset] += atlasData[p];
            sums[offset + 1] += atlasData[p + 1];
            sums[offset + 2] += atlasData[p + 2];
            counts[voxel] += 1;
            written += 1;
          }
        }
      }
    }
  }

  // 2) 贴图空间回退采样：标准体素中心采样一个命中都没有时（0.5 像素宽的绊线、
  //    位于方块底边的幼苗等细于 1 体素的模型），遍历四边形覆盖的图集 texel，
  //    把不透明 texel 中心通过 UV 仿射反映射回四边形平面，落到最近体素
  //    （负坐标 / 超过 16 的坐标夹到边界体素）。与 Python voxelizer 的回退路径一致。
  if (written === 0) {
    for (let partIndex = 0; partIndex < partCount; partIndex += 1) {
      const partId = view.getUint32(listPartsOffset + (partStart + partIndex) * 4, true);
      const quadStart = view.getUint32(partsOffset + partId * 8, true);
      const quadCount = view.getUint32(partsOffset + partId * 8 + 4, true);
      for (let q = 0; q < quadCount; q += 1) {
        const base = quadsOffset + (quadStart + q) * 48;
        const x0 = view.getInt16(base, true) / POSITION_SCALE;
        const y0 = view.getInt16(base + 2, true) / POSITION_SCALE;
        const z0 = view.getInt16(base + 4, true) / POSITION_SCALE;
        const u0 = view.getUint16(base + 6, true) / UV_SCALE;
        const v0 = view.getUint16(base + 8, true) / UV_SCALE;
        const tile = view.getUint16(base + 10, true) & 0x3fff;

        const x1 = view.getInt16(base + 12, true) / POSITION_SCALE;
        const y1 = view.getInt16(base + 14, true) / POSITION_SCALE;
        const z1 = view.getInt16(base + 16, true) / POSITION_SCALE;
        const u1 = view.getUint16(base + 18, true) / UV_SCALE;
        const v1 = view.getUint16(base + 20, true) / UV_SCALE;

        // 回退采样只用到 p0/p1/p3 的位置与四个顶点的 UV（p2 位置不参与）
        const u2 = view.getUint16(base + 30, true) / UV_SCALE;
        const v2 = view.getUint16(base + 32, true) / UV_SCALE;

        const x3 = view.getInt16(base + 36, true) / POSITION_SCALE;
        const y3 = view.getInt16(base + 38, true) / POSITION_SCALE;
        const z3 = view.getInt16(base + 40, true) / POSITION_SCALE;
        const u3 = view.getUint16(base + 42, true) / UV_SCALE;
        const v3 = view.getUint16(base + 44, true) / UV_SCALE;

        const duU = u1 - u0;
        const duV = v1 - v0;
        const dvU = u3 - u0;
        const dvV = v3 - v0;
        const det = duU * dvV - duV * dvU;
        if (Math.abs(det) < 1e-12) {
          continue;
        }
        const euX = x1 - x0;
        const euY = y1 - y0;
        const euZ = z1 - z0;
        const evX = x3 - x0;
        const evY = y3 - y0;
        const evZ = z3 - z0;

        const minU = Math.min(u0, u1, u2, u3);
        const maxU = Math.max(u0, u1, u2, u3);
        const minV = Math.min(v0, v1, v2, v3);
        const maxV = Math.max(v0, v1, v2, v3);
        const px0 = Math.max(0, Math.floor(minU * TILE_SIZE - 0.5));
        const px1 = Math.min(TILE_SIZE - 1, Math.ceil(maxU * TILE_SIZE - 0.5));
        const py0 = Math.max(0, Math.floor(minV * TILE_SIZE - 0.5));
        const py1 = Math.min(TILE_SIZE - 1, Math.ceil(maxV * TILE_SIZE - 0.5));
        const tileCol = (tile % ATLAS_COLS) * TILE_SIZE;
        const tileRow = Math.floor(tile / ATLAS_COLS) * TILE_SIZE;

        for (let py = py0; py <= py1; py += 1) {
          const tv = (py + 0.5) / TILE_SIZE;
          const atlasY = tileRow + py;
          if (atlasY < 0 || atlasY >= atlasHeight) {
            continue;
          }
          for (let px = px0; px <= px1; px += 1) {
            const atlasX = tileCol + px;
            if (atlasX < 0 || atlasX >= atlasWidth) {
              continue;
            }
            const p = (atlasY * atlasWidth + atlasX) * 4 + 3;
            if (atlasData[p] < ALPHA_CUTOFF) {
              continue;
            }
            const tu = (px + 0.5) / TILE_SIZE;
            const rx = tu - u0;
            const ry = tv - v0;
            const alpha = (rx * dvV - ry * dvU) / det;
            const beta = (duU * ry - duV * rx) / det;
            if (alpha < -1e-4 || alpha > 1 + 1e-4 || beta < -1e-4 || beta > 1 + 1e-4) {
              continue;
            }
            const wx = x0 + alpha * euX + beta * evX;
            const wy = y0 + alpha * euY + beta * evY;
            const wz = z0 + alpha * euZ + beta * evZ;
            const ci = Math.min(VOXEL_EDGE - 1, Math.max(0, Math.floor(wx)));
            const cj = Math.min(VOXEL_EDGE - 1, Math.max(0, Math.floor(wy)));
            const ck = Math.min(VOXEL_EDGE - 1, Math.max(0, Math.floor(wz)));
            const texel = (atlasY * atlasWidth + atlasX) * 4;
            const voxel = (ci * VOXEL_EDGE + cj) * VOXEL_EDGE + ck;
            const offset = voxel * 3;
            sums[offset] += atlasData[texel];
            sums[offset + 1] += atlasData[texel + 1];
            sums[offset + 2] += atlasData[texel + 2];
            counts[voxel] += 1;
            written += 1;
          }
        }
      }
    }
  }

  if (written === 0) {
    return null;
  }
  const rgb = new Uint8Array(VOXEL_COUNT * 3);
  let any = false;
  for (let voxel = 0; voxel < VOXEL_COUNT; voxel += 1) {
    const count = counts[voxel];
    if (count <= 0) {
      continue;
    }
    const offset = voxel * 3;
    for (let channel = 0; channel < 3; channel += 1) {
      const value = roundHalfEven(sums[offset + channel] / count);
      if (value > 0) {
        rgb[offset + channel] = value > 255 ? 255 : value;
      }
    }
    if (rgb[offset] > 0 || rgb[offset + 1] > 0 || rgb[offset + 2] > 0) {
      any = true;
    }
  }
  return any ? rgb : null;
}

/** RGB 缓冲 → 紧凑体素列表（仅非空体素，x → y → z 顺序）。 */
export function voxelListFromRgb(rgb: Uint8Array | null): VoxelEntry[] | null {
  if (!rgb) {
    return null;
  }
  const list: VoxelEntry[] = [];
  for (let x = 0; x < VOXEL_EDGE; x += 1) {
    for (let y = 0; y < VOXEL_EDGE; y += 1) {
      for (let z = 0; z < VOXEL_EDGE; z += 1) {
        const offset = ((x * VOXEL_EDGE + y) * VOXEL_EDGE + z) * 3;
        const r = rgb[offset];
        const g = rgb[offset + 1];
        const b = rgb[offset + 2];
        if (r || g || b) {
          const hex = `${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b
            .toString(16)
            .padStart(2, '0')}`.toUpperCase();
          list.push([x, y, z, hex]);
        }
      }
    }
  }
  return list.length > 0 ? list : null;
}

/** 一步到位：list id → 紧凑体素列表（worker 与测试共用）。 */
export function voxelizeListToEntries(
  store: GbmStore,
  listId: number,
  atlas: DecodedPng,
  kind: VoxelKind,
): VoxelEntry[] | null {
  return voxelListFromRgb(voxelizeList(store, listId, atlas, kind));
}
