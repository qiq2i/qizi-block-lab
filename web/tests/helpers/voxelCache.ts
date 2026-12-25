/**
 * Vitest 辅助：按需生成测试用体素变体（不依赖全量 data/voxels）。
 *
 * 调用 `tools/gen_web_voxels.py` 把请求的变体写入 `web/.cache/voxels`（仅首次生成）。
 */

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export const WEB_DIR = resolve(__dirname, '..', '..');
export const PROJECT_DIR = resolve(WEB_DIR, '..');
export const VOXEL_CACHE_DIR = resolve(WEB_DIR, '.cache', 'voxels');
const GEN_SCRIPT = resolve(PROJECT_DIR, 'tools', 'gen_web_voxels.py');
const PYTHON_BIN = process.env.GIANT_PYTHON || 'D:/Program/python/3.13.2/python';

export interface VoxelRequest {
  id: string;
  safe: string;
}

const attempted = new Set<string>();

/** 确保请求的体素变体已在缓存中（缺失则调用一次 Python 生成器批量生成）。 */
export function ensureVoxelVariants(requests: readonly VoxelRequest[]): void {
  const missing: VoxelRequest[] = [];
  const seen = new Set<string>();
  for (const request of requests) {
    const key = `${request.id}/${request.safe}`;
    if (seen.has(key) || attempted.has(key)) {
      continue;
    }
    seen.add(key);
    if (!existsSync(resolve(VOXEL_CACHE_DIR, request.id, `${request.safe}.json`))) {
      missing.push(request);
    }
  }
  if (missing.length === 0) {
    return;
  }
  for (const item of missing) {
    attempted.add(`${item.id}/${item.safe}`);
  }
  const result = spawnSync(PYTHON_BIN, [GEN_SCRIPT, '--out-dir', VOXEL_CACHE_DIR], {
    cwd: PROJECT_DIR,
    input: JSON.stringify(missing),
    encoding: 'utf8',
    timeout: 180_000,
    maxBuffer: 8 * 1024 * 1024,
  });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(
      `gen_web_voxels.py 失败（exit=${String(result.status)}）：${result.stderr || result.stdout}`,
    );
  }
}

/** 读取缓存中的体素 JSON；不存在（无模型变体）返回 null。 */
export function readCachedVoxelJson(id: string, safe: string): unknown | null {
  const file = resolve(VOXEL_CACHE_DIR, id, `${safe}.json`);
  if (!existsSync(file)) {
    return null;
  }
  return JSON.parse(readFileSync(file, 'utf8')) as unknown;
}
