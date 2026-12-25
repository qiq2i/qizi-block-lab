import { defineConfig } from 'vitest/config';

/**
 * Vite 配置：
 * - `base: './'`：构建产物使用相对路径，可部署到任意子目录或纯静态托管；
 * - 体素化通过浏览器 Worker 完成（`src/workers/voxel.worker.ts`），运行时不依赖
 *   本地 Node / Python 中间件；体素静态资源仅需 `public/data/block-models.bin` 与
 *   `public/data/block-atlas.png`；
 * - 工具页（Three.js + 编解码 + 体素管线）是懒加载分包，主入口只包含站点壳与路由。
 */
export default defineConfig({
  base: './',
  build: {
    // 工具页按需加载，包含 Three.js 与 NBT/LevelDB 编解码，单块约 1.6 MB（gzip ~300 KB）
    chunkSizeWarningLimit: 1700,
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    testTimeout: 120_000,
    hookTimeout: 120_000,
  },
});
