/**
 * 资源 URL 拼装：兼容 Vite `base: './'` 与子路径部署（如 /tool/）。
 */
export function assetUrl(relativePath: string): string {
  const base = import.meta.env.BASE_URL || './';
  const normalizedBase = base.endsWith('/') ? base : `${base}/`;
  return `${normalizedBase}${relativePath.replace(/^\/+/, '')}`;
}
