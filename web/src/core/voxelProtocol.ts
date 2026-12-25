/** 主线程 ↔ 体素化 Worker 的消息协议。 */

import type { VoxelEntry, VoxelKind } from './voxelize';

export interface VoxelAssetUrls {
  /** GBM1 模型几何（public/data/block-models.bin） */
  bin: string;
  /** 贴图图集（public/data/block-atlas.png） */
  atlas: string;
}

export interface VoxelizeRequestMessage {
  type: 'voxelize';
  /** 请求序号（主线程自增） */
  id: number;
  /** 缓存键 `${shortId}/${safeName}` */
  key: string;
  /** GBM1 列表 id（由主线程按 meta + 变体键解析） */
  listId: number;
  kind: VoxelKind;
  urls: VoxelAssetUrls;
}

export type VoxelizeResponseMessage =
  | { type: 'result'; id: number; key: string; voxels: VoxelEntry[] | null }
  | { type: 'error'; id: number; key: string; message: string };
