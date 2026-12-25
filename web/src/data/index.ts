/**
 * Web 端内置精简数据包（由 `tools/build_web_data.py` 生成）。
 *
 * - BLOCK_COLORS：方块短 id → 平均色 `#RRGGBB`（40KB）
 * - FULL_BLOCKS：完整方块 id 集合（颜色匹配候选与连接判定用）
 * - BAN_BLOCKS：颜色匹配禁用方块
 * - JAVA_VARIANTS：Java blockstate 短 id → 变体键列表（基岩方块 → Java 状态反查）
 */

import banBlocksJson from './ban_blocks.json';
import blockColorsJson from './block_colors.json';
import fullBlocksJson from './full_blocks.json';
import javaVariantsJson from './java_variants.json';

export const BLOCK_COLORS: Record<string, string> = blockColorsJson;
export const FULL_BLOCKS: ReadonlySet<string> = new Set(fullBlocksJson);
export const BAN_BLOCKS: ReadonlySet<string> = new Set(banBlocksJson);
export const JAVA_VARIANTS: Record<string, string[]> = javaVariantsJson;
