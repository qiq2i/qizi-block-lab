/**
 * 浏览器内体素化客户端：主线程 → Worker 的消息封装与会话缓存。
 *
 * - 纯静态部署即可工作：只需要静态资源 `data/block-models.bin` 与 `data/block-atlas.png`；
 * - 按 `shortId + safeName` 解析 GBM1 list id（硬编码方块用 `state_<n>`；普通方块按
 *   `java_variants.json` 变体键 → safe_name 对齐 `block_models.json` 的 `d` / `v`）；
 * - 同一会话内已算出的变体结果缓存在主线程（Promise 级去重），重复运行不再进 Worker；
 * - `dispose()` 终止 Worker 以取消进行中的任务，下一次请求会重建。
 */

import modelMetaJson from '../data/block_models.json';
import { JAVA_VARIANTS } from '../data';
import { assetUrl } from './assets';
import type {
  VoxelizeRequestMessage,
  VoxelizeResponseMessage,
  VoxelAssetUrls,
} from './voxelProtocol';
import type { VoxelEntry, VoxelKind } from './voxelize';

interface BlockModelMeta {
  blocks: Record<
    string,
    { d?: number; v?: number[]; h?: { k: string[]; v: Record<string, string[]>; ids: number[] } }
  >;
}

const MODEL_META = modelMetaJson as unknown as BlockModelMeta;

interface VoxelJob {
  listId: number;
  kind: VoxelKind;
}

let jobLookup: Map<string, VoxelJob> | null = null;

function variantKeyToSafeName(variantKey: string): string {
  if (!variantKey) {
    return 'default';
  }
  return variantKey.replace(/=/g, '_').replace(/,/g, '__');
}

/** 构建 `${shortId}\0${safeName}` → { listId, kind } 查表（首次调用时构建一次）。 */
function getJobLookup(): Map<string, VoxelJob> {
  if (jobLookup) {
    return jobLookup;
  }
  const lookup = new Map<string, VoxelJob>();
  for (const [shortId, entry] of Object.entries(MODEL_META.blocks)) {
    if (entry.h) {
      entry.h.ids.forEach((listId, index) => {
        lookup.set(`${shortId}\u0000state_${index}`, { listId, kind: 'hardcoded' });
      });
      // Python index_from_safe 的 "default" → 0（客户端正常只会请求 state_<n>）
      lookup.set(`${shortId}\u0000default`, { listId: entry.h.ids[0], kind: 'hardcoded' });
      continue;
    }
    if (entry.d === undefined) {
      continue;
    }
    const variantKeys = JAVA_VARIANTS[shortId] ?? [''];
    for (let index = 0; index < variantKeys.length; index += 1) {
      const mapped = entry.v ? entry.v[index] : undefined;
      const listId = mapped !== undefined && mapped >= 0 ? mapped : entry.d;
      lookup.set(`${shortId}\u0000${variantKeyToSafeName(variantKeys[index])}`, {
        listId,
        kind: 'normal',
      });
    }
  }
  jobLookup = lookup;
  return lookup;
}

/** 解析 (shortId, safeName) 对应的体素化任务；未知组合返回 null（调用方走回退）。 */
export function resolveVoxelJob(shortId: string, safeName: string): VoxelJob | null {
  return getJobLookup().get(`${shortId}\u0000${safeName}`) ?? null;
}

interface PendingTask {
  key: string;
  resolve: (entries: VoxelEntry[] | null) => void;
  reject: (error: Error) => void;
}

export interface VoxelClient {
  /** 取得体素 JSON（`[[x,y,z,"RRGGBB"],...]`）；无模型/空模型返回 null。 */
  getVoxelJson(shortId: string, safeName: string): Promise<unknown | null>;
  /** 终止 Worker 并拒绝未完成任务（取消当前处理）；已缓存结果保留。 */
  dispose(): void;
}

export function createVoxelClient(): VoxelClient {
  let worker: Worker | null = null;
  let workerFailed = false;
  let nextRequestId = 1;
  const pending = new Map<number, PendingTask>();
  const cache = new Map<string, Promise<VoxelEntry[] | null>>();
  // Worker 内的 fetch 相对其自身脚本位置解析：这里统一转成绝对 URL（主线程 document.baseURI）
  const urls: VoxelAssetUrls = {
    bin: new URL(assetUrl('data/block-models.bin'), document.baseURI).href,
    atlas: new URL(assetUrl('data/block-atlas.png'), document.baseURI).href,
  };

  function rejectAll(message: string): void {
    const tasks = Array.from(pending.values());
    pending.clear();
    for (const task of tasks) {
      // 未完成的 Promise 不留在缓存里，下次运行可重试
      cache.delete(task.key);
      task.reject(new Error(message));
    }
  }

  function ensureWorker(): Worker {
    if (worker) {
      return worker;
    }
    if (workerFailed) {
      throw new Error('体素化 Worker 不可用');
    }
    try {
      worker = new Worker(new URL('../workers/voxel.worker.ts', import.meta.url), {
        type: 'module',
        name: 'giant-block-voxelizer',
      });
    } catch (error) {
      workerFailed = true;
      throw new Error(
        `无法启动体素化 Worker：${error instanceof Error ? error.message : String(error)}`,
      );
    }
    worker.onmessage = (event: MessageEvent<VoxelizeResponseMessage>) => {
      const message = event.data;
      if (!message || typeof message.id !== 'number') {
        return;
      }
      const task = pending.get(message.id);
      if (!task) {
        return;
      }
      pending.delete(message.id);
      if (message.type === 'result') {
        task.resolve(message.voxels);
      } else {
        cache.delete(task.key);
        task.reject(new Error(`浏览器内体素化失败：${message.message}`));
      }
    };
    worker.onerror = (event) => {
      // 运行期异常：丢弃当前 Worker，未完成任务全部拒绝；下次请求会重建
      worker = null;
      rejectAll(`体素化 Worker 异常：${event.message || '未知错误'}`);
    };
    return worker;
  }

  function request(shortId: string, safeName: string): Promise<VoxelEntry[] | null> {
    const key = `${shortId}/${safeName}`;
    const cached = cache.get(key);
    if (cached) {
      return cached;
    }
    const job = resolveVoxelJob(shortId, safeName);
    if (!job) {
      return Promise.resolve(null);
    }
    let activeWorker: Worker;
    try {
      activeWorker = ensureWorker();
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
    const promise = new Promise<VoxelEntry[] | null>((resolve, reject) => {
      const id = nextRequestId;
      nextRequestId += 1;
      pending.set(id, { key, resolve, reject });
      const message: VoxelizeRequestMessage = {
        type: 'voxelize',
        id,
        key,
        listId: job.listId,
        kind: job.kind,
        urls,
      };
      activeWorker.postMessage(message);
    });
    cache.set(key, promise);
    // 避免未处理的 rejection 噪声；调用方仍会收到同一 rejection
    promise.catch(() => undefined);
    return promise;
  }

  return {
    getVoxelJson(shortId, safeName) {
      return request(shortId, safeName);
    },
    dispose() {
      const current = worker;
      worker = null;
      current?.terminate();
      rejectAll('已取消体素化');
    },
  };
}
