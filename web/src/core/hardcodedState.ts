/**
 * 原版硬编码方块（资源包无模型 JSON）的状态 → 变体下标 / 体素 safe_name。
 *
 * 状态表来自 `src/data/block_models.json`（烘焙元数据 `h.k` / `h.v` / `h.ids`）：
 * - `h.k` 为状态键（首键高位，混合进制）；
 * - `h.v[key]` 为该键的取值列表（首位为默认，未知/缺失取 0）；
 * - `h.ids[下标]` 为对应的 GBM1 几何列表 id；
 * - 体素变体文件名统一为 `state_<下标>`（Python `giant_block/hardcoded_spec.py` 同规则）。
 */

import blockModelsJson from '../data/block_models.json';

interface HardcodedStateMeta {
  k: string[];
  v: Record<string, string[]>;
  ids: number[];
}

interface BlockModelEntry {
  d?: number;
  v?: number[];
  h?: HardcodedStateMeta;
}

const META_BLOCKS = (blockModelsJson as unknown as { blocks: Record<string, BlockModelEntry> }).blocks;

/** 状态键列表（硬编码方块）；普通方块返回 null。 */
export function getHardcodedStateKeys(shortId: string): readonly string[] | null {
  const h = META_BLOCKS[shortId]?.h;
  return h ? h.k : null;
}

/** 按方块状态计算硬编码方块的混合进制状态下标；非硬编码返回 null。 */
export function getHardcodedStateIndex(
  shortId: string,
  states: Record<string, unknown>,
): number | null {
  const h = META_BLOCKS[shortId]?.h;
  if (!h) {
    return null;
  }
  const wanted: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(states)) {
    wanted[key.toLowerCase()] = value;
  }
  let index = 0;
  for (const key of h.k) {
    const values = h.v[key] ?? [];
    const raw = wanted[key.toLowerCase()];
    let idx = raw === undefined ? 0 : values.indexOf(String(raw).toLowerCase());
    if (idx < 0) {
      idx = 0;
    }
    index = index * Math.max(1, values.length) + idx;
  }
  return index;
}

/** 硬编码方块对应的体素变体 safe_name（`state_<下标>`）；非硬编码返回 null。 */
export function getHardcodedSafeName(
  shortId: string,
  states: Record<string, unknown>,
): string | null {
  const index = getHardcodedStateIndex(shortId, states);
  return index === null ? null : `state_${index}`;
}

/** 硬编码方块的状态下标 → 几何列表 id；非硬编码/越界返回 null。 */
export function getHardcodedListId(shortId: string, index: number): number | null {
  const h = META_BLOCKS[shortId]?.h;
  if (!h) {
    return null;
  }
  return index >= 0 && index < h.ids.length ? h.ids[index] : null;
}

// ---------------------------------------------------------------------------
// 基岩版方块状态 → Java 硬编码方块状态（与 Python hardcoded_spec 保持一致）
// ---------------------------------------------------------------------------

const DYE_COLOR_NAMES: readonly string[] = [
  'white', 'orange', 'magenta', 'light_blue', 'yellow', 'lime', 'pink', 'gray',
  'light_gray', 'cyan', 'purple', 'blue', 'brown', 'green', 'red', 'black',
];
const CHEST_IDS: readonly string[] = [
  'chest', 'trapped_chest', 'ender_chest',
  'copper_chest', 'exposed_copper_chest', 'weathered_copper_chest', 'oxidized_copper_chest',
  'waxed_copper_chest', 'waxed_exposed_copper_chest', 'waxed_weathered_copper_chest',
  'waxed_oxidized_copper_chest',
];
const SHULKER_IDS: readonly string[] = ['shulker_box', ...DYE_COLOR_NAMES.map((c) => `${c}_shulker_box`)];
const GOLEM_IDS: readonly string[] = [
  'copper_golem_statue', 'exposed_copper_golem_statue', 'weathered_copper_golem_statue',
  'oxidized_copper_golem_statue', 'waxed_copper_golem_statue', 'waxed_exposed_copper_golem_statue',
  'waxed_weathered_copper_golem_statue', 'waxed_oxidized_copper_golem_statue',
];
const STANDING_BANNER_IDS: readonly string[] = DYE_COLOR_NAMES.map((c) => `${c}_banner`);
const WALL_BANNER_IDS: readonly string[] = DYE_COLOR_NAMES.map((c) => `${c}_wall_banner`);
const FLOOR_HEAD_IDS: readonly string[] = [
  'skeleton_skull', 'wither_skeleton_skull', 'zombie_head', 'creeper_head',
  'player_head', 'dragon_head', 'piglin_head',
];
const WALL_HEAD_IDS: readonly string[] = [
  'skeleton_wall_skull', 'wither_skeleton_wall_skull', 'zombie_wall_head',
  'creeper_wall_head', 'player_wall_head', 'dragon_wall_head', 'piglin_wall_head',
];
const GOLEM_POSES: readonly string[] = ['standing', 'sitting', 'running', 'star'];

const FACING_DIRECTION_CARDINAL: Record<number, string> = { 2: 'north', 3: 'south', 4: 'west', 5: 'east' };
const LEGACY_AUX_CARDINAL: readonly string[] = ['south', 'west', 'north', 'east'];
const FACING_DIRECTION_ALL: Record<number, string> = {
  0: 'down', 1: 'up', 2: 'north', 3: 'south', 4: 'west', 5: 'east',
};

function intValue(value: unknown, fallback = 0): number {
  if (typeof value === 'boolean') {
    return value ? 1 : 0;
  }
  const num = Number(value);
  return Number.isFinite(num) ? Math.trunc(num) : fallback;
}

function bedrockCardinal(states: Record<string, unknown>, aux: number): string {
  for (const key of ['minecraft:cardinal_direction', 'cardinal_direction']) {
    const value = states[key];
    if (typeof value === 'string' && ['north', 'south', 'east', 'west'].includes(value)) {
      return value;
    }
  }
  for (const key of ['facing_direction', 'minecraft:facing_direction']) {
    if (key in states) {
      const mapped = FACING_DIRECTION_CARDINAL[intValue(states[key], -1)];
      if (mapped) {
        return mapped;
      }
    }
  }
  return LEGACY_AUX_CARDINAL[aux & 3];
}

function bedrockShulkerFacing(states: Record<string, unknown>, aux: number): string {
  for (const key of ['facing_direction', 'minecraft:facing_direction', 'facing', 'minecraft:facing']) {
    if (key in states) {
      const mapped = FACING_DIRECTION_ALL[intValue(states[key], -1)];
      if (mapped) {
        return mapped;
      }
    }
  }
  return bedrockCardinal(states, aux);
}

/** 基岩硬编码方块状态/aux → 规范 Java 状态字典（缺失取默认值）。 */
export function bedrockStatesToJava(
  shortId: string,
  states: Record<string, unknown>,
  aux = 0,
): Record<string, string> {
  const spec = META_BLOCKS[shortId]?.h;
  if (!spec) {
    return {};
  }
  const result: Record<string, string> = {};
  for (const key of spec.k) {
    result[key] = spec.v[key]?.[0] ?? '';
  }
  if (CHEST_IDS.includes(shortId)) {
    result.facing = bedrockCardinal(states, aux);
  } else if (SHULKER_IDS.includes(shortId)) {
    result.facing = bedrockShulkerFacing(states, aux);
  } else if (GOLEM_IDS.includes(shortId)) {
    result.facing = bedrockCardinal(states, aux);
    const pose = String(states.copper_golem_pose ?? states['minecraft:copper_golem_pose'] ?? 'standing').toLowerCase();
    if (GOLEM_POSES.includes(pose)) {
      result.copper_golem_pose = pose;
    }
  } else if (WALL_BANNER_IDS.includes(shortId) || WALL_HEAD_IDS.includes(shortId)
    || shortId === 'decorated_pot') {
    result.facing = bedrockCardinal(states, aux);
  } else if (STANDING_BANNER_IDS.includes(shortId) || FLOOR_HEAD_IDS.includes(shortId)) {
    for (const key of ['ground_sign_direction', 'rotation', 'minecraft:ground_sign_direction']) {
      if (key in states) {
        result.rotation = String(((intValue(states[key], 0) % 16) + 16) % 16);
        break;
      }
    }
  } else if (shortId === 'water' || shortId === 'lava') {
    for (const key of ['liquid_depth', 'level', 'minecraft:liquid_depth']) {
      if (key in states) {
        result.level = String(Math.max(0, Math.min(15, intValue(states[key], 0))));
        break;
      }
    }
  }
  return result;
}
