import { describe, expect, it } from 'vitest';
import { BAN_BLOCKS, BLOCK_COLORS, FULL_BLOCKS } from '../src/data';
import { buildColorCandidates } from '../src/core/colorMatch';
import {
  BAN_SETTINGS_STORAGE_KEY,
  DEFAULT_BAN_IDS,
  KNOWN_BLOCK_IDS,
  addBanIds,
  clearBanIds,
  effectiveBanIds,
  loadBanSettings,
  normalizeBlockId,
  parseBanJson,
  parseBanText,
  removeBanIds,
  resetBanSettings,
  saveBanSettings,
} from '../src/core/banList';

function memoryStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    dump: () => Object.fromEntries(map.entries()),
  };
}

describe('禁用方块设置：ID 归一化与解析', () => {
  it('接受短 id、带命名空间、带状态、不同大小写', () => {
    expect(normalizeBlockId(' sand ')).toBe('sand');
    expect(normalizeBlockId('minecraft:OAK_PLANKS')).toBe('oak_planks');
    expect(normalizeBlockId('minecraft:oak_stairs[facing=east,half=bottom]')).toBe('oak_stairs');
    expect(normalizeBlockId('oak_planks[axis=x,waterlogged=false]')).toBe('oak_planks');
  });

  it('基岩 / 网易旧名可反查到 Java 短 id', () => {
    expect(normalizeBlockId('brick_block')).toBe('bricks');
    expect(normalizeBlockId('minecraft:brick_block')).toBe('bricks');
    expect(normalizeBlockId('lit_pumpkin')).toBe('jack_o_lantern');
    expect(normalizeBlockId('melon_block')).toBe('melon');
  });

  it('未知或非法 id 返回 null', () => {
    expect(normalizeBlockId('')).toBeNull();
    expect(normalizeBlockId('not_a_real_block_xyz')).toBeNull();
    expect(normalizeBlockId('minecraft:')).toBeNull();
    expect(normalizeBlockId('bad id!')).toBeNull();
  });

  it('文本输入支持换行 / 逗号 / 分号 / 注释并去重', () => {
    const result = parseBanText(
      [
        '# 我的禁用列表',
        'minecraft:oak_planks, sand; gravel',
        'brick_block // 旧名',
        'oak_planks',
        'unknown_block',
      ].join('\n'),
    );
    expect(result.ids).toEqual(['oak_planks', 'sand', 'gravel', 'bricks']);
    expect(result.unknown).toEqual(['unknown_block']);
  });

  it('JSON 支持字符串数组（同 ban_blocks.json）', () => {
    const result = parseBanJson('["sand", "minecraft:gravel", "oak_planks", "sand", "nope"]');
    expect(result.ids).toEqual(['sand', 'gravel', 'oak_planks']);
    expect(result.unknown).toEqual(['nope']);
  });

  it('JSON 支持包装对象、对象数组与键值映射', () => {
    expect(parseBanJson('{"ban_blocks": ["sand", "gravel"]}').ids).toEqual(['sand', 'gravel']);
    expect(parseBanJson('[{"id": "sand"}, {"block": "gravel"}]').ids).toEqual(['sand', 'gravel']);
    expect(parseBanJson('{"sand": true, "gravel": false, "oak_planks": 1}').ids).toEqual([
      'sand',
      'oak_planks',
    ]);
  });

  it('JSON 非法或没有列表时给出明确错误', () => {
    expect(() => parseBanJson('{bad json')).toThrow(/JSON 解析失败/);
    expect(() => parseBanJson('[]')).toThrow(/未找到禁用方块列表/);
    expect(() => parseBanJson('{"foo": "bar"}')).toThrow(/未找到禁用方块列表/);
    expect(() => parseBanJson('"sand"')).toThrow(/未找到禁用方块列表/);
  });
});

describe('禁用方块设置：默认列表与增删', () => {
  it('默认列表来自内置 ban_blocks.json', () => {
    expect(DEFAULT_BAN_IDS.size).toBe(BAN_BLOCKS.size);
    expect(DEFAULT_BAN_IDS.has('sand')).toBe(true);
    expect(effectiveBanIds(resetBanSettings())).toEqual(new Set(BAN_BLOCKS));
  });

  it('新增 / 移除 / 恢复默认 / 清空', () => {
    let settings = resetBanSettings();
    settings = addBanIds(settings, ['oak_planks', 'sand']);
    // sand 已在默认列表：不会进入 added
    expect(settings).toEqual({ added: ['oak_planks'], removed: [] });
    expect(effectiveBanIds(settings).has('oak_planks')).toBe(true);

    settings = removeBanIds(settings, ['sand', 'oak_planks']);
    expect(settings).toEqual({ added: [], removed: ['sand'] });
    const effective = effectiveBanIds(settings);
    expect(effective.has('sand')).toBe(false);
    expect(effective.has('bricks')).toBe(true);

    // 重新加入已从默认移除的 sand：撤销 removed，而不是进入 added
    settings = addBanIds(settings, ['sand']);
    expect(settings).toEqual({ added: [], removed: [] });

    const cleared = clearBanIds();
    expect(effectiveBanIds(cleared).size).toBe(0);
    expect(cleared.removed.length).toBe(DEFAULT_BAN_IDS.size);
  });

  it('持久化可往返，损坏数据回退默认', () => {
    const storage = memoryStorage();
    let settings = resetBanSettings();
    settings = addBanIds(settings, ['oak_planks']);
    settings = removeBanIds(settings, ['sand']);
    saveBanSettings(settings, storage);
    expect(storage.dump()[BAN_SETTINGS_STORAGE_KEY]).toBeTruthy();
    expect(loadBanSettings(storage)).toEqual(settings);

    const broken = memoryStorage({ [BAN_SETTINGS_STORAGE_KEY]: '{not json' });
    expect(loadBanSettings(broken)).toEqual(resetBanSettings());

    const withUnknown = memoryStorage({
      [BAN_SETTINGS_STORAGE_KEY]: JSON.stringify({ added: ['oak_planks', 'nope'], removed: [] }),
    });
    expect(loadBanSettings(withUnknown)).toEqual({ added: ['oak_planks'], removed: [] });
  });

  it('禁用后候选方块减少且被禁用方块不再参与匹配', () => {
    const defaults = buildColorCandidates(BLOCK_COLORS, FULL_BLOCKS, DEFAULT_BAN_IDS);
    expect(defaults.some((c) => c.id === 'bricks')).toBe(false);
    expect(defaults.some((c) => c.id === 'oak_planks')).toBe(true);

    // 额外禁用 oak_planks
    const withExtraBan = buildColorCandidates(
      BLOCK_COLORS,
      FULL_BLOCKS,
      effectiveBanIds(addBanIds(resetBanSettings(), ['oak_planks'])),
    );
    expect(withExtraBan.some((c) => c.id === 'oak_planks')).toBe(false);
    expect(withExtraBan.length).toBe(defaults.length - 1);

    // 解除默认禁用的 bricks 后进入候选
    const withAllowedBricks = buildColorCandidates(
      BLOCK_COLORS,
      FULL_BLOCKS,
      effectiveBanIds(removeBanIds(resetBanSettings(), ['bricks'])),
    );
    expect(withAllowedBricks.some((c) => c.id === 'bricks')).toBe(true);
    expect(withAllowedBricks.length).toBe(defaults.length + 1);

    // 全部候选都是已知颜色表 + 完整方块
    for (const candidate of withExtraBan) {
      expect(KNOWN_BLOCK_IDS.has(candidate.id)).toBe(true);
      expect(FULL_BLOCKS.has(candidate.id)).toBe(true);
    }
  });
});
