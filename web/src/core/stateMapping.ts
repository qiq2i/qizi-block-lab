/**
 * 基岩方块状态 → Java 方块变体 safe_name / Java id 的映射规则。
 *
 * 移植自 Python `giant_block/bedrock/block_mapper.py` 中的纯查表与邻接判定部分
 * （`compute_safe_name` / `rename_for_lookup` / 各类名称映射表）。这些规则都是
 * 历史游戏内实测结论（见 `docs/ARCHITECTURE.md` 4.1），移植时必须保持行为一致：
 * - 火把墙面挂靠方向取反；
 * - 门上半的 open/facing 取 y-1 下半方块的状态；
 * - 栅栏/玻璃板/栏杆连接到同族或相邻完整方块（full_blocks，邻居名先归一到 Java id）；
 * - 墙 `{low,tall}` 补 none；床颜色取 states.color 或 aux>>4；箱子用 facing 变体。
 */

import type { SourceBlock, SourceStructure, StateValue } from './source';

/** 方块状态字典（基岩源状态）。 */
export type SourceStates = Record<string, StateValue>;

export type Position = readonly [number, number, number];

/** 网易/旧版基岩方块名 → 官方基岩名（== Java id）。Ported from rbn_map。 */
export const NETEASE_NAME_MAP: Record<string, string> = {
  'minecraft:snow_layer': 'minecraft:snow',
  'minecraft:snow': 'minecraft:snow_block',
  'minecraft:stonecutter_block': 'minecraft:stonecutter',
  'minecraft:trip_wire': 'minecraft:tripwire',
  'minecraft:mob_spawner': 'minecraft:spawner',
  'minecraft:melon_block': 'minecraft:melon',
  'minecraft:azalea_leaves_flowered': 'minecraft:flowering_azalea_leaves',
  'minecraft:web': 'minecraft:cobweb',
  'minecraft:fence_gate': 'minecraft:oak_fence_gate',
  'minecraft:normal_stone_stairs': 'minecraft:stone_stairs',
  'minecraft:prismarine_bricks_stairs': 'minecraft:prismarine_brick_stairs',
  'minecraft:trapdoor': 'minecraft:oak_trapdoor',
  'minecraft:wooden_door': 'minecraft:oak_door',
  'minecraft:slime': 'minecraft:slime_block',
  'minecraft:waxed_copper': 'minecraft:waxed_copper_block',
  'minecraft:end_bricks': 'minecraft:end_stone_bricks',
  'minecraft:quartz_ore': 'minecraft:nether_quartz_ore',
  'minecraft:grass_path': 'minecraft:dirt_path',
  'minecraft:lit_redstone_ore': 'minecraft:redstone_ore',
  'minecraft:dirt_with_roots': 'minecraft:rooted_dirt',
  'minecraft:reeds': 'minecraft:sugar_cane',
  'minecraft:noteblock': 'minecraft:note_block',
  'minecraft:silver_glazed_terracotta': 'minecraft:light_gray_glazed_terracotta',
  'minecraft:lit_pumpkin': 'minecraft:jack_o_lantern',
};

/** Java 方块 id → 官方基岩 1.21.130 名称修正（颜色匹配后的完整方块）。 */
export const JAVA_TO_BEDROCK_NAME: Record<string, string> = {
  snow: 'snow_block',
};

/** 基岩 facing_direction → 方向后缀。0=down, 1=up, 2=north, 3=south, 4=west, 5=east。 */
export const FACING_DIRECTION_SUFFIX: Record<number, string> = {
  0: 'down',
  1: 'up',
  2: 'north',
  3: 'south',
  4: 'west',
  5: 'east',
};

/** 基岩楼梯 weirdo_direction → Java facing。 */
export const WEIRDO_DIRECTION_SUFFIX: Record<number, string> = {
  0: 'east',
  1: 'west',
  2: 'south',
  3: 'north',
};

/** 基岩活板门 direction → Java facing。 */
export const TRAPDOOR_DIRECTION_SUFFIX: Record<number, string> = {
  0: 'east',
  1: 'west',
  2: 'south',
  3: 'north',
};

/** 基岩按钮 facing_direction → face + facing 后缀。 */
export const BUTTON_FACING_SUFFIX: Record<number, string> = {
  0: 'face_ceiling__facing_north',
  1: 'face_floor__facing_north',
  2: 'face_wall__facing_north',
  3: 'face_wall__facing_south',
  4: 'face_wall__facing_west',
  5: 'face_wall__facing_east',
};

/** 基岩墙告示牌 / 珊瑚墙扇 facing_direction → Java facing。 */
export const WALL_FACING_SUFFIX: Record<number, string> = {
  2: 'facing_north',
  3: 'facing_south',
  4: 'facing_west',
  5: 'facing_east',
};

/** 无变体方块使用的 safe_name。 */
export const DEFAULT_SAFE_NAME = 'default';

/** 站立火把 → Java 墙火把 id（火把挂在墙上时使用）。 */
export const WALL_TORCH_RENAME: Record<string, string> = {
  'minecraft:torch': 'minecraft:wall_torch',
  'minecraft:soul_torch': 'minecraft:soul_wall_torch',
  'minecraft:redstone_torch': 'minecraft:redstone_wall_torch',
  'minecraft:copper_torch': 'minecraft:copper_wall_torch',
};

/** 基岩火把方向指向墙，与 Java wall_torch facing 相反（游戏内实测），需取反。 */
export const TORCH_FACING_INVERT: Record<string, string> = {
  north: 'south',
  south: 'north',
  east: 'west',
  west: 'east',
};

/** 基岩床颜色 aux → 颜色名（aux = color*16 + direction + head_piece_bit*8）。 */
export const BED_COLOR_NAMES: readonly string[] = [
  'white', 'orange', 'magenta', 'light_blue', 'yellow', 'lime', 'pink',
  'gray', 'light_gray', 'cyan', 'purple', 'blue', 'brown', 'green', 'red',
  'black',
];

/** 基岩 wall_connection_type_* → Java 墙连接值。 */
export const WALL_CONNECTION_MAP: Record<string, string> = {
  none: 'none',
  short: 'low',
  tall: 'tall',
};

/** 基岩/网易名称与 Java id 不一致的情况（用于邻居查 full_blocks）。 */
export const BEDROCK_TO_JAVA_LOOKUP: Record<string, string> = {
  'minecraft:snow': 'minecraft:snow_block',
};

const DOUBLE_SLAB_SUFFIX_LEN = 'double_slab'.length;
const STANDING_SIGN_SUFFIX_LEN = 'standing_sign'.length;
const HANGING_SIGN_SUFFIX_LEN = 'hanging_sign'.length;

function hasOwn(record: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

function toInt(value: unknown, fallback = 0): number {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? Math.trunc(value) : fallback;
  }
  if (typeof value === 'boolean') {
    return value ? 1 : 0;
  }
  const parsed = Number.parseInt(String(value), 10);
  return Number.isNaN(parsed) ? fallback : parsed;
}

function boolSuffix(value: unknown): string {
  return value ? 'true' : 'false';
}

/** 基岩源方块名 → 官方基岩名。 */
export function resolveSourceName(name: string): string {
  return NETEASE_NAME_MAP[name] ?? name;
}

/** 读取方向状态：优先 ``minecraft:cardinal_direction``，否则按 facing_direction 查表。 */
function facingFromDirection(states: SourceStates): string {
  const cardinal = states['minecraft:cardinal_direction'];
  if (typeof cardinal === 'string') {
    return cardinal;
  }
  return FACING_DIRECTION_SUFFIX[toInt(states.facing_direction, 0)] ?? 'north';
}

function stripPrefix(name: string): string {
  const index = name.indexOf(':');
  return index >= 0 ? name.slice(index + 1) : name;
}

/** 把基岩/网易邻居名归一为 Java id（去命名空间），用于 full_blocks 判定。 */
export function javaLookupId(bedrockName: string): string {
  const official = resolveSourceName(bedrockName);
  const renamed = renameForLookup(official, '');
  const mapped = BEDROCK_TO_JAVA_LOOKUP[renamed] ?? renamed;
  return stripPrefix(mapped);
}

function sourceBlockAt(
  structure: SourceStructure | null | undefined,
  x: number,
  y: number,
  z: number,
): SourceBlock | null {
  if (!structure) {
    return null;
  }
  try {
    return structure.getBlock(x, y, z);
  } catch {
    return null;
  }
}

function neighbourAt(
  structure: SourceStructure | null | undefined,
  x: number,
  y: number,
  z: number,
): string | null {
  const neighbour = sourceBlockAt(structure, x, y, z);
  return neighbour === null ? null : resolveSourceName(neighbour.name);
}

function isFullSolid(javaId: string, fullBlocks: ReadonlySet<string> | null | undefined): boolean {
  if (!fullBlocks) {
    return false;
  }
  return fullBlocks.has(javaId);
}

/** 栅栏 / 玻璃板 / 铁栏杆的连接 safe_name（同族或相邻完整方块）。 */
function fenceConnectionsSafeName(
  name: string,
  structure: SourceStructure | null | undefined,
  position: Position | null | undefined,
  fullBlocks: ReadonlySet<string> | null | undefined,
): string {
  if (!structure || !position) {
    return 'east_false__north_false__south_false__west_false';
  }
  const [x, y, z] = position;

  const isConnected = (dx: number, dz: number): boolean => {
    const neighbourName = neighbourAt(structure, x + dx, y, z + dz);
    if (neighbourName === null) {
      return false;
    }
    if (name.endsWith('fence')) {
      if (neighbourName.endsWith('fence') || neighbourName.endsWith('fence_gate')) {
        return true;
      }
    } else if (name.endsWith('glass_pane')) {
      if (neighbourName.endsWith('glass_pane')) {
        return true;
      }
    } else if (neighbourName.endsWith('bars')) {
      return true;
    }
    return isFullSolid(javaLookupId(neighbourName), fullBlocks);
  };

  return [
    `east_${boolSuffix(isConnected(1, 0))}`,
    `north_${boolSuffix(isConnected(0, -1))}`,
    `south_${boolSuffix(isConnected(0, 1))}`,
    `west_${boolSuffix(isConnected(-1, 0))}`,
  ].join('__');
}

/** 墙没有调色板状态时的连接 safe_name：邻居为墙或完整方块时连接，上方为墙/完整方块时升高。 */
function wallConnectionsSafeName(
  _name: string,
  structure: SourceStructure | null | undefined,
  position: Position | null | undefined,
  fullBlocks: ReadonlySet<string> | null | undefined,
): string {
  if (!structure || !position) {
    return 'east_none__north_none__south_none__up_true__west_none';
  }
  const [x, y, z] = position;
  const directions: Record<string, readonly [number, number]> = {
    east: [1, 0],
    north: [0, -1],
    south: [0, 1],
    west: [-1, 0],
  };
  const connected: Record<string, string> = {};
  for (const [side, [dx, dz]] of Object.entries(directions)) {
    const neighbourName = neighbourAt(structure, x + dx, y, z + dz);
    const connects =
      neighbourName !== null &&
      (neighbourName.endsWith('wall') || isFullSolid(javaLookupId(neighbourName), fullBlocks));
    if (!connects) {
      connected[side] = 'none';
      continue;
    }
    const above = neighbourAt(structure, x + dx, y + 1, z + dz);
    const raises =
      above !== null &&
      (above.endsWith('wall') || isFullSolid(javaLookupId(above), fullBlocks));
    connected[side] = raises ? 'tall' : 'low';
  }

  const connections = Object.keys(connected).filter((side) => connected[side] !== 'none');
  const opposite: Record<string, string> = { east: 'west', west: 'east', north: 'south', south: 'north' };
  let post: boolean;
  if (connections.length === 2 && opposite[connections[0]] === connections[1]) {
    post = false;
  } else {
    post = true;
  }
  return (
    `east_${connected.east}__north_${connected.north}__south_${connected.south}` +
    `__up_${boolSuffix(post)}__west_${connected.west}`
  );
}

/**
 * 基岩方块状态 → Java blockstate 变体 safe_name。
 *
 * @param officialName 官方基岩方块名（rbn_map 之后）
 * @param states 调色板状态
 * @param structure 源结构网格（连接类方块 / 门上半依赖）
 * @param position 方块坐标（配合 structure）
 * @param fullBlocks Java 完整方块 id 集合（连接类方块可连接）
 * @param aux 调色板 val（床颜色）
 */
export function computeSafeName(
  officialName: string,
  states: SourceStates,
  structure: SourceStructure | null | undefined,
  position: Position | null | undefined,
  fullBlocks: ReadonlySet<string> | null | undefined,
  _aux = 0,
): string {
  const name = officialName;

  if (name.endsWith('chest')) {
    return `facing_${String(states['minecraft:cardinal_direction'] ?? 'north')}`;
  }
  if (name.endsWith('wall') && hasOwn(states, 'wall_connection_type_east')) {
    const connection = (side: string): string =>
      WALL_CONNECTION_MAP[String(states[`wall_connection_type_${side}`] ?? 'none')] ?? 'none';
    return (
      `east_${connection('east')}__north_${connection('north')}__south_${connection('south')}` +
      `__up_${boolSuffix(states.wall_post_bit ?? false)}__west_${connection('west')}`
    );
  }
  if (name.endsWith('wall')) {
    return wallConnectionsSafeName(name, structure, position, fullBlocks);
  }
  if (name.endsWith('torch') && name !== 'minecraft:redstone_wall_torch' && !name.endsWith('wall_torch')) {
    const facing = String(states.torch_facing_direction ?? 'top');
    if (name === 'minecraft:redstone_torch') {
      const lit = boolSuffix(states.lit ?? true);
      if (facing === 'top') {
        return `lit_${lit}`;
      }
      return `facing_${TORCH_FACING_INVERT[facing] ?? facing}__lit_${lit}`;
    }
    if (facing === 'top') {
      return DEFAULT_SAFE_NAME;
    }
    return `facing_${TORCH_FACING_INVERT[facing] ?? facing}`;
  }

  if (name === 'minecraft:grass_block' || name === 'minecraft:mycelium' || name === 'minecraft:podzol') {
    return `snowy_${boolSuffix(states.snowy ?? false)}`;
  }
  if (name.endsWith('button')) {
    const base =
      BUTTON_FACING_SUFFIX[toInt(states.facing_direction, 0)] ?? 'face_ceiling__facing_north';
    return `${base}__powered_${boolSuffix(states.button_pressed_bit ?? false)}`;
  }
  if (name.endsWith('_door')) {
    // 基岩门上半的 open_bit 不可靠（开/关相同）：取 y-1 下半方块的状态；hinge 仍取上半自身。
    let doorStates: SourceStates = states;
    if (states.upper_block_bit && structure && position) {
      const lower = sourceBlockAt(structure, position[0], position[1] - 1, position[2]);
      if (lower !== null && lower.name === name) {
        doorStates = lower.states;
      }
    }
    return (
      `facing_${facingFromDirection(doorStates)}` +
      `__half_${states.upper_block_bit ? 'upper' : 'lower'}` +
      `__hinge_${states.door_hinge_bit ? 'left' : 'right'}` +
      `__open_${boolSuffix(doorStates.open_bit ?? false)}`
    );
  }
  if (name.endsWith('trapdoor')) {
    return (
      `facing_${TRAPDOOR_DIRECTION_SUFFIX[toInt(states.direction, 0)] ?? 'east'}` +
      `__half_${states.upside_down_bit ? 'top' : 'bottom'}` +
      `__open_${boolSuffix(states.open_bit ?? false)}`
    );
  }
  if (
    (name.endsWith('fence') && !name.endsWith('fence_gate')) ||
    name.endsWith('glass_pane') ||
    name.endsWith('bars')
  ) {
    return fenceConnectionsSafeName(name, structure, position, fullBlocks);
  }
  if (name.endsWith('fence_gate')) {
    return (
      `facing_${facingFromDirection(states)}` +
      `__in_wall_${boolSuffix(states.in_wall_bit ?? false)}` +
      `__open_${boolSuffix(states.open_bit ?? false)}`
    );
  }
  if (
    name === 'minecraft:deepslate' ||
    name.endsWith('log') ||
    name.endsWith('wood') ||
    name.endsWith('basalt') ||
    name.endsWith('bone_block') ||
    name.endsWith('chain') ||
    name.endsWith('hay_block') ||
    name.endsWith('bamboo_block') ||
    name.endsWith('purpur_pillar') ||
    name.endsWith('quartz_pillar') ||
    name.endsWith('froglight') ||
    name.endsWith('crimson_stem') ||
    name.endsWith('warped_stem') ||
    name.endsWith('hyphae') ||
    name.endsWith('infested_deepslate') ||
    name.endsWith('muddy_mangrove_roots') ||
    name.endsWith('polished_basalt')
  ) {
    return `axis_${String(states.pillar_axis ?? 'y')}`;
  }
  if (name === 'minecraft:creaking_heart') {
    return `axis_${String(states.pillar_axis ?? 'y')}__creaking_heart_state_${String(
      states.creaking_heart_state ?? 'uprooted',
    )}`;
  }
  if (name === 'minecraft:scaffolding') {
    return `bottom_${boolSuffix(toInt(states.stability, 0) >= 7)}`;
  }
  if (name === 'minecraft:mangrove_propagule') {
    return `age_${toInt(states.propagule_stage, 0)}__hanging_${boolSuffix(states.hanging ?? false)}`;
  }
  if (name === 'minecraft:bed' && hasOwn(states, 'head_piece_bit')) {
    // 单个基岩床方块 → Java <color>_bed 的头/脚两半。
    // 基岩床 direction：0=south, 1=west, 2=north, 3=east。
    const part = toInt(states.head_piece_bit, 0) ? 'head' : 'foot';
    const facingMap: Record<number, string> = { 0: 'south', 1: 'west', 2: 'north', 3: 'east' };
    const facing = facingMap[toInt(states.direction, 2)] ?? 'north';
    return `facing_${facing}__part_${part}`;
  }
  if (name === 'minecraft:end_portal_frame') {
    return `eye_${boolSuffix(states.end_portal_eye_bit ?? false)}__facing_${String(
      states['minecraft:cardinal_direction'] ?? 'east',
    )}`;
  }
  if (name === 'minecraft:glow_lichen') {
    // 基岩位掩码：1=down, 2=up, 4=south, 8=west, 16=north, 32=east。
    const bits = toInt(states.multi_face_direction_bits, 0);
    return (
      `down_${boolSuffix(bits & 1)}__east_${boolSuffix(bits & 32)}` +
      `__north_${boolSuffix(bits & 16)}__south_${boolSuffix(bits & 4)}` +
      `__up_${boolSuffix(bits & 2)}__west_${boolSuffix(bits & 8)}`
    );
  }
  if (name === 'minecraft:pointed_dripstone') {
    const thicknessRaw = String(states.dripstone_thickness ?? 'base');
    const thickness = thicknessRaw === 'merge' ? 'tip_merge' : thicknessRaw;
    return `thickness_${thickness}__vertical_direction_${states.hanging ? 'down' : 'up'}`;
  }
  if (name.endsWith('pressure_plate')) {
    return `powered_${boolSuffix(states.redstone_signal ?? 0)}`;
  }
  if (name.endsWith('stairs')) {
    return (
      `facing_${WEIRDO_DIRECTION_SUFFIX[toInt(states.weirdo_direction, 0)] ?? 'east'}` +
      `__half_${states.upside_down_bit ? 'top' : 'bottom'}__shape_straight`
    );
  }
  if (name.endsWith('double_slab')) {
    return 'type_double';
  }
  if (name.endsWith('slab')) {
    return `type_${String(states['minecraft:vertical_half'] ?? 'bottom')}`;
  }
  if (name.endsWith('wall_sign')) {
    return WALL_FACING_SUFFIX[toInt(states.facing_direction, 2)] ?? 'facing_north';
  }
  if (name.endsWith('standing_sign')) {
    return `rotation_${toInt(states.ground_sign_direction, 0)}`;
  }
  if (name.endsWith('golden_rail') || name.endsWith('rail')) {
    return `powered_${boolSuffix(states.rail_data_bit ?? false)}`;
  }
  if (name.endsWith('furnace') || name.endsWith('smoker')) {
    return `facing_${facingFromDirection(states)}__lit_${boolSuffix(
      states.mc_lit ?? states.lit ?? false,
    )}`;
  }
  if (name.endsWith('dispenser') || name.endsWith('dropper')) {
    return `facing_${facingFromDirection(states)}__triggered_${boolSuffix(
      states.triggered_bit ?? false,
    )}`;
  }
  if (name.endsWith('hopper')) {
    return `enabled_${boolSuffix(states.toggle_bit ?? true)}__facing_${
      FACING_DIRECTION_SUFFIX[toInt(states.facing_direction, 0)] ?? 'down'
    }`;
  }
  if (name.endsWith('barrel')) {
    return `facing_${FACING_DIRECTION_SUFFIX[toInt(states.facing_direction, 1)] ?? 'up'}__open_${
      boolSuffix(states.open_bit ?? false)
    }`;
  }
  if (name.endsWith('glazed_terracotta') || name.endsWith('ladder')) {
    return `facing_${facingFromDirection(states)}`;
  }
  if (name.endsWith('wall_torch') || name.endsWith('redstone_wall_torch')) {
    return WALL_FACING_SUFFIX[toInt(states.facing_direction, 2)] ?? 'facing_north';
  }
  if (
    name.endsWith('anvil') ||
    name.endsWith('carved_pumpkin') ||
    name.endsWith('jack_o_lantern') ||
    name.endsWith('lectern')
  ) {
    return `facing_${facingFromDirection(states)}`;
  }
  if (
    name.endsWith('melon_stem') ||
    name.endsWith('pumpkin_stem') ||
    name.endsWith('beetroot') ||
    name.endsWith('carrots') ||
    name.endsWith('potatoes') ||
    name.endsWith('wheat') ||
    name.endsWith('torchflower_crop')
  ) {
    return `age_${toInt(states.growth ?? states.age ?? 0, 0)}`;
  }
  if (name.endsWith('torch')) {
    return DEFAULT_SAFE_NAME;
  }
  return DEFAULT_SAFE_NAME;
}

/**
 * 查体素/变体前的方块重命名（对应 Python `rename_for_lookup`）。
 *
 * 双台阶→台阶、立式告示牌→sign、悬挂告示牌→wall_hanging_sign、chain→iron_chain、
 * 墙上的火把→Java 墙火把 id、brick_block→bricks、床颜色由 states.color 或 aux 高位决定。
 */
export function renameForLookup(
  officialName: string,
  safeName: string,
  states?: SourceStates | null,
  aux = 0,
): string {
  if (officialName.endsWith('_double_slab')) {
    return officialName.slice(0, officialName.length - DOUBLE_SLAB_SUFFIX_LEN) + 'slab';
  }
  if (officialName.endsWith('_standing_sign')) {
    return officialName.slice(0, officialName.length - STANDING_SIGN_SUFFIX_LEN) + 'sign';
  }
  if (officialName.endsWith('_hanging_sign')) {
    return (
      officialName.slice(0, officialName.length - HANGING_SIGN_SUFFIX_LEN) + 'wall_hanging_sign'
    );
  }
  if (WALL_TORCH_RENAME[officialName] !== undefined && safeName.startsWith('facing_')) {
    return WALL_TORCH_RENAME[officialName];
  }
  if (officialName === 'minecraft:brick_block') {
    return 'minecraft:bricks';
  }
  if (officialName === 'minecraft:bed') {
    let color: unknown = states ? states.color : undefined;
    if (color === undefined || color === null) {
      color = BED_COLOR_NAMES[(aux >> 4) & 0xf];
    }
    return `minecraft:${String(color)}_bed`;
  }
  return officialName;
}
