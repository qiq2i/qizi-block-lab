/**
 * 体素化 Web Worker：加载 GBM1 几何与图集，按 list id 体素化为紧凑体素列表。
 *
 * 不依赖 DOM / Canvas：图集 PNG 由 `core/png.ts` 用 fflate 解码，因此同一套代码可在
 * Vitest Node 环境直接测试。资源只加载一次，之后复用。
 */

import { decodePng, type DecodedPng } from '../core/png';
import {
  parseGbmStore,
  voxelizeListToEntries,
  type GbmStore,
} from '../core/voxelize';
import type {
  VoxelAssetUrls,
  VoxelizeRequestMessage,
  VoxelizeResponseMessage,
} from '../core/voxelProtocol';

interface WorkerScope {
  onmessage: ((event: MessageEvent<VoxelizeRequestMessage>) => void) | null;
  postMessage: (message: VoxelizeResponseMessage) => void;
}

const scope = self as unknown as WorkerScope;

interface LoadedAssets {
  store: GbmStore;
  atlas: DecodedPng;
}

let assetsPromise: Promise<LoadedAssets> | null = null;
let assetsKey = '';

async function fetchBytes(url: string, label: string): Promise<Uint8Array> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`${label} 加载失败: HTTP ${response.status}`);
  }
  return new Uint8Array(await response.arrayBuffer());
}

function loadAssets(urls: VoxelAssetUrls): Promise<LoadedAssets> {
  const key = `${urls.bin}|${urls.atlas}`;
  if (assetsPromise && assetsKey === key) {
    return assetsPromise;
  }
  assetsKey = key;
  assetsPromise = (async () => {
    const [binBytes, atlasBytes] = await Promise.all([
      fetchBytes(urls.bin, '方块模型几何'),
      fetchBytes(urls.atlas, '贴图图集'),
    ]);
    return {
      store: parseGbmStore(binBytes),
      atlas: decodePng(atlasBytes),
    };
  })().catch((error: unknown) => {
    // 失败后允许下次重试
    assetsPromise = null;
    throw error;
  });
  return assetsPromise;
}

scope.onmessage = (event: MessageEvent<VoxelizeRequestMessage>) => {
  const message = event.data;
  if (!message || message.type !== 'voxelize') {
    return;
  }
  void (async () => {
    try {
      const assets = await loadAssets(message.urls);
      const voxels = voxelizeListToEntries(
        assets.store,
        message.listId,
        assets.atlas,
        message.kind,
      );
      scope.postMessage({ type: 'result', id: message.id, key: message.key, voxels });
    } catch (error) {
      scope.postMessage({
        type: 'error',
        id: message.id,
        key: message.key,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  })();
};
