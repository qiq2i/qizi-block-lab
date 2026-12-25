/**
 * 禁用方块设置（最近色匹配候选过滤）。
 *
 * - 默认禁用列表来自内置 `ban_blocks.json`（`BAN_BLOCKS`，与 Python 参考实现一致）；
 * - 玩家可输入多个方块 ID（每行 / 逗号分隔）或上传 JSON（字符串数组，同 `ban_blocks.json`）追加禁用；
 * - 设置以「相对默认的新增 / 移除」记录并持久化到 localStorage，默认列表更新时仍可生效。
 *
 * 输入 ID 归一规则：
 * - 去命名空间（`minecraft:` 等）、去状态（`[...]`）、转小写；
 * - 先按 Java 短 id 查 `BLOCK_COLORS`（候选方块表）；查不到再按基岩/网易旧名（`brick_block`、
 *   `lit_pumpkin` 等）走 `bedrockIdToJavaId` 反查；
 * - 仍查不到视为未知 ID，由调用方提示并忽略。
 */

import { BAN_BLOCKS, BLOCK_COLORS } from '../data';
import { bedrockIdToJavaId } from './adapters';

/** localStorage 持久化键。 */
export const BAN_SETTINGS_STORAGE_KEY = 'giant-block-ban-settings-v1';

/** 颜色表中已知的方块短 id（禁用 / 候选都以此为准）。 */
export const KNOWN_BLOCK_IDS: ReadonlySet<string> = new Set(Object.keys(BLOCK_COLORS));

/** 默认禁用方块短 id（内置 `ban_blocks.json`）。 */
export const DEFAULT_BAN_IDS: ReadonlySet<string> = new Set(BAN_BLOCKS);

/** 相对默认列表的禁用设置。 */
export interface BanSettings {
  /** 额外禁用的方块短 id（不在默认列表中的） */
  added: string[];
  /** 从默认列表解除禁用的方块短 id */
  removed: string[];
}

/** 解析结果：有效 id 与无法识别的原始条目。 */
export interface BanEntryResolution {
  ids: string[];
  unknown: string[];
}

function emptySettings(): BanSettings {
  return { added: [], removed: [] };
}

/**
 * 归一化单个方块 ID 为 `BLOCK_COLORS` 中的短 id；无法识别返回 null。
 */
export function normalizeBlockId(
  raw: string,
  known: ReadonlySet<string> = KNOWN_BLOCK_IDS,
): string | null {
  let text = raw.replace(/^\uFEFF/, '').trim().toLowerCase();
  if (!text) {
    return null;
  }
  // 去状态方括号：minecraft:oak_stairs[facing=east] → minecraft:oak_stairs
  const bracket = text.indexOf('[');
  if (bracket >= 0) {
    text = text.slice(0, bracket);
  }
  // 去命名空间（保留最后一个冒号后的名字）
  const colon = text.lastIndexOf(':');
  if (colon >= 0) {
    text = text.slice(colon + 1);
  }
  text = text.trim();
  if (!/^[a-z0-9_]+$/.test(text)) {
    return null;
  }
  if (known.has(text)) {
    return text;
  }
  // 基岩 / 网易旧名反查（brick_block → bricks、lit_pumpkin → jack_o_lantern 等）
  const viaBedrock = bedrockIdToJavaId(`minecraft:${text}`).replace(/^minecraft:/, '');
  return known.has(viaBedrock) ? viaBedrock : null;
}

/** 原始条目列表 → 去重后的有效短 id + 未知条目。 */
export function resolveBanEntries(
  entries: readonly string[],
  known: ReadonlySet<string> = KNOWN_BLOCK_IDS,
): BanEntryResolution {
  const ids: string[] = [];
  const unknown: string[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    const resolved = normalizeBlockId(entry, known);
    if (resolved === null) {
      const cleaned = entry.trim();
      if (cleaned && !unknown.includes(cleaned)) {
        unknown.push(cleaned);
      }
      continue;
    }
    if (!seen.has(resolved)) {
      seen.add(resolved);
      ids.push(resolved);
    }
  }
  return { ids, unknown };
}

/**
 * 解析文本输入（每行一个或逗号 / 空格分隔，支持 `#` / `//` 注释）。
 */
export function parseBanText(
  text: string,
  known: ReadonlySet<string> = KNOWN_BLOCK_IDS,
): BanEntryResolution {
  const tokens: string[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    // 去行内注释（# 或 // 起始，前导空白或行首）
    const line = rawLine.replace(/(^|\s)(#|\/\/).*$/, '');
    for (const token of line.split(/[\s,;，；]+/)) {
      const cleaned = token.trim();
      if (cleaned) {
        tokens.push(cleaned);
      }
    }
  }
  return resolveBanEntries(tokens, known);
}

/**
 * 解析 JSON 文件内容并归一化为禁用 id。
 *
 * 支持格式：
 * - 字符串数组：`["sand", "minecraft:gravel"]`（同项目 `ban_blocks.json`）
 * - 对象数组：`[{ "id": "sand" }, { "block": "gravel" }]`
 * - 包装对象：`{ "ban_blocks": [...] }`（也接受 `banBlocks` / `blocks` / `ids` / `ban`）
 * - 键值映射：`{ "sand": true, "gravel": true }`
 */
export function parseBanJson(
  text: string,
  known: ReadonlySet<string> = KNOWN_BLOCK_IDS,
): BanEntryResolution {
  let data: unknown;
  try {
    data = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`JSON 解析失败：${detail}`);
  }

  const rawEntries: string[] = [];
  const pushEntry = (value: unknown): void => {
    if (typeof value === 'string') {
      rawEntries.push(value);
      return;
    }
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const record = value as Record<string, unknown>;
      const field = record.id ?? record.block ?? record.name ?? record.block_id ?? record.blockId;
      if (typeof field === 'string') {
        rawEntries.push(field);
      }
    }
  };

  if (Array.isArray(data)) {
    data.forEach(pushEntry);
  } else if (data && typeof data === 'object') {
    const record = data as Record<string, unknown>;
    const listKey = ['ban_blocks', 'banBlocks', 'blocks', 'ids', 'ban'].find((key) =>
      Array.isArray(record[key]),
    );
    if (listKey) {
      (record[listKey] as unknown[]).forEach(pushEntry);
    } else {
      // 键值映射：{ "sand": true, "gravel": true }
      const keys = Object.keys(record).filter((key) => {
        const value = record[key];
        return value !== false && value !== null && value !== undefined && value !== 0;
      });
      if (keys.length > 0 && resolveBanEntries(keys, known).ids.length > 0) {
        rawEntries.push(...keys);
      }
    }
  }

  if (rawEntries.length === 0) {
    throw new Error(
      'JSON 中未找到禁用方块列表（应为字符串数组，如 ["sand", "gravel"]，或 {"ban_blocks": [...]}）',
    );
  }
  return resolveBanEntries(rawEntries, known);
}

/** 按默认列表 + 新增 / 移除得到最终生效的禁用集合。 */
export function effectiveBanIds(
  settings: BanSettings,
  defaults: ReadonlySet<string> = DEFAULT_BAN_IDS,
): Set<string> {
  const result = new Set(defaults);
  for (const id of settings.removed) {
    result.delete(id);
  }
  for (const id of settings.added) {
    result.add(id);
  }
  return result;
}

/** 加入禁用 id（默认列表中的 id 会从「移除」中撤销）。 */
export function addBanIds(
  settings: BanSettings,
  ids: readonly string[],
  defaults: ReadonlySet<string> = DEFAULT_BAN_IDS,
): BanSettings {
  const added = new Set(settings.added);
  const removed = new Set(settings.removed);
  for (const id of ids) {
    removed.delete(id);
    if (!defaults.has(id)) {
      added.add(id);
    }
  }
  return { added: [...added].sort(), removed: [...removed].sort() };
}

/** 移除禁用 id（解除禁用；默认列表中的 id 记入 removed）。 */
export function removeBanIds(
  settings: BanSettings,
  ids: readonly string[],
  defaults: ReadonlySet<string> = DEFAULT_BAN_IDS,
): BanSettings {
  const added = new Set(settings.added);
  const removed = new Set(settings.removed);
  for (const id of ids) {
    added.delete(id);
    if (defaults.has(id)) {
      removed.add(id);
    }
  }
  return { added: [...added].sort(), removed: [...removed].sort() };
}

/** 清空全部禁用（默认列表全部解除）。 */
export function clearBanIds(defaults: ReadonlySet<string> = DEFAULT_BAN_IDS): BanSettings {
  return { added: [], removed: [...defaults].sort() };
}

/** 恢复默认禁用列表。 */
export function resetBanSettings(): BanSettings {
  return emptySettings();
}

/** 读取持久化设置（损坏 / 不可用时回退默认）。 */
export function loadBanSettings(
  storage: Pick<Storage, 'getItem'> | null | undefined = typeof localStorage === 'undefined'
    ? null
    : localStorage,
): BanSettings {
  if (!storage) {
    return emptySettings();
  }
  try {
    const raw = storage.getItem(BAN_SETTINGS_STORAGE_KEY);
    if (!raw) {
      return emptySettings();
    }
    const parsed = JSON.parse(raw) as Partial<BanSettings> | null;
    if (!parsed || typeof parsed !== 'object') {
      return emptySettings();
    }
    const added = Array.isArray(parsed.added) ? parsed.added.filter((v): v is string => typeof v === 'string') : [];
    const removed = Array.isArray(parsed.removed) ? parsed.removed.filter((v): v is string => typeof v === 'string') : [];
    let settings = emptySettings();
    settings = addBanIds(settings, resolveBanEntries(added).ids);
    settings = removeBanIds(settings, resolveBanEntries(removed).ids);
    return settings;
  } catch {
    return emptySettings();
  }
}

/** 写入持久化设置（忽略隐私模式等写入异常）。 */
export function saveBanSettings(
  settings: BanSettings,
  storage: Pick<Storage, 'setItem'> | null | undefined = typeof localStorage === 'undefined'
    ? null
    : localStorage,
): void {
  if (!storage) {
    return;
  }
  try {
    storage.setItem(BAN_SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // 存储不可用时仅保留内存状态
  }
}
