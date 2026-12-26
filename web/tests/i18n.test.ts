/**
 * 语言设置（简体中文默认 / English）回归：
 *
 * - 默认中文：`t` / `tr` 原样返回；切换英文后词典、模板句与核心生成句（正则）均给出英文，切回中文恢复；
 * - 覆盖：工具页 `index.ts` 中每一处 `t('…')` 与 ``tr`…` `` 模板键都在 `en.ts` 有对应英文；
 * - 静态模板：四个页面的英文模板存在、`id` 集合与中文模板完全一致、英文模板不含中文字符；
 * - 首页与站点壳：标题为「棋孜方块工坊」、顶栏有语言下拉（默认 zh）、规划中的工具卡片已从可见内容隐藏（保留在注释中）。
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { EN, EN_TPL } from '../src/site/en';
import { DEFAULT_LANG, currentLang, setLang, t, templateKey, tr } from '../src/site/i18n';

const WEB_DIR = resolve(__dirname, '..');
const read = (relative: string): string => readFileSync(resolve(WEB_DIR, relative), 'utf8');

const PAGES: ReadonlyArray<readonly [zh: string, en: string]> = [
  ['src/pages/home/index.html', 'src/pages/home/index.en.html'],
  ['src/pages/help/index.html', 'src/pages/help/index.en.html'],
  ['src/pages/notFound/index.html', 'src/pages/notFound/index.en.html'],
  ['src/pages/giantizer/tool.html', 'src/pages/giantizer/tool.en.html'],
];

function stripComments(source: string): string {
  return source
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
}

function idSet(html: string): Set<string> {
  const stripped = stripComments(html);
  return new Set(Array.from(stripped.matchAll(/\bid="([^"]+)"/g), (match) => match[1]));
}

/** 从 `start`（反引号后）扫描一个模板字面量，返回按 `${…}` 切分的静态段与结束位置。 */
function scanTemplate(code: string, start: number): { segments: string[]; end: number } {
  const segments: string[] = [];
  let buffer = '';
  let cursor = start;
  while (cursor < code.length) {
    if (code.startsWith('${', cursor)) {
      segments.push(buffer);
      buffer = '';
      let depth = 1;
      cursor += 2;
      while (cursor < code.length && depth > 0) {
        const ch = code[cursor];
        if (ch === '{') {
          depth += 1;
        } else if (ch === '}') {
          depth -= 1;
        }
        cursor += 1;
      }
      continue;
    }
    if (code[cursor] === '`') {
      segments.push(buffer);
      return { segments, end: cursor + 1 };
    }
    buffer += code[cursor];
    cursor += 1;
  }
  segments.push(buffer);
  return { segments, end: cursor };
}

/** 提取工具页 TS 中所有 `t('…')` 字面量与 ``tr`…` `` 模板键（与运行时 `templateKey` 规则一致）。 */
function collectUiKeys(source: string): { tKeys: string[]; trKeys: string[] } {
  const code = stripComments(source);
  const tKeys = new Set<string>();
  for (const match of code.matchAll(/\bt\(\s*'([^']*)'\s*\)/g)) {
    tKeys.add(match[1]);
  }
  const trKeys = new Set<string>();
  let position = 0;
  while (position < code.length) {
    const start = code.indexOf('tr`', position);
    if (start < 0) {
      break;
    }
    const { segments } = scanTemplate(code, start + 3);
    trKeys.add(templateKey(segments));
    // 从 tr` 之后继续扫描，嵌套在插值里的 tr` 也会被单独收集
    position = start + 3;
  }
  return { tKeys: Array.from(tKeys), trKeys: Array.from(trKeys) };
}

afterEach(() => {
  setLang('zh');
});

describe('语言切换基础行为', () => {
  it('默认语言为中文，t / tr 原样返回', () => {
    expect(DEFAULT_LANG).toBe('zh');
    expect(currentLang()).toBe('zh');
    expect(t('巨大化方块解析器')).toBe('巨大化方块解析器');
    const count = 12;
    expect(tr`共 ${count} 种方块`).toBe('共 12 种方块');
  });

  it('切换到英文：词典、模板句与核心生成句均有英文', () => {
    setLang('en');
    expect(currentLang()).toBe('en');
    expect(t('巨大化方块解析器')).toBe('Giant Block Analyzer');
    expect(t('棋孜方块工坊')).toBe('Qizi Block Lab');
    expect(t('页面不存在')).toBe('Page Not Found');
    const count = 12;
    expect(tr`共 ${count} 种方块（IR 规范文本），按数量降序排列`).toBe(
      '12 block type(s) (canonical IR text), sorted by count descending',
    );
    expect(
      t('超出基岩版结构方块上限 64×384×64（X 80 > 64、Y 400 > 384）；文件仍可导出，但可能无法在游戏内结构方块加载'),
    ).toBe(
      'Exceeds the Bedrock Edition structure block limit 64×384×64 (X 80 > 64, Y 400 > 384); the file is still exported, but may not load in a structure block in-game',
    );
    expect(
      t('源结构高度 24 超过 Java 超平坦存档上限 23 个 section（368 格；基座 y=-60 起）'),
    ).toBe(
      'Source structure height 24 exceeds the Java superflat save limit of 23 sections (368 blocks; structure base y=-60)',
    );
    expect(t('JSON 解析失败：Unexpected token')).toBe('Failed to parse JSON: Unexpected token');
    // 未收录的中文原样回退
    expect(t('未收录的测试文案')).toBe('未收录的测试文案');

    setLang('zh');
    expect(t('巨大化方块解析器')).toBe('巨大化方块解析器');
  });
});

describe('文案覆盖', () => {
  it('工具页每一处 t() 与 tr 模板都在 en.ts 中有英文', () => {
    const { tKeys, trKeys } = collectUiKeys(read('src/pages/giantizer/index.ts'));
    expect(tKeys.length).toBeGreaterThan(30);
    expect(trKeys.length).toBeGreaterThan(60);
    expect(tKeys.filter((key) => !(key in EN))).toEqual([]);
    expect(trKeys.filter((key) => !(key in EN_TPL))).toEqual([]);
  });

  it('英文模板与中文模板 id 集合一致，且英文模板不含中文', () => {
    for (const [zhPath, enPath] of PAGES) {
      const zhHtml = read(zhPath);
      const enHtml = read(enPath);
      expect(Array.from(idSet(zhHtml)).sort(), `${enPath} 的 id 应与 ${zhPath} 一致`).toEqual(
        Array.from(idSet(enHtml)).sort(),
      );
      expect(enHtml.match(/[\u4e00-\u9fff]+/g) ?? [], `${enPath} 不应残留中文`).toEqual([]);
    }
  });

  it('工具页英文模板保留全部 data-example / data-fold-toggle / data-output / data-view 属性', () => {
    const pattern = /data-(?:example|fold-toggle|output|view|mode|edition|value)="[^"]+"/g;
    const zhAttrs = (read('src/pages/giantizer/tool.html').match(pattern) ?? []).sort();
    const enAttrs = (read('src/pages/giantizer/tool.en.html').match(pattern) ?? []).sort();
    expect(enAttrs).toEqual(zhAttrs);
    expect(zhAttrs.length).toBeGreaterThan(30);
  });
});

describe('站点壳与首页', () => {
  it('标题 / 品牌为「棋孜方块工坊」，顶栏语言下拉默认中文', () => {
    const html = read('index.html');
    expect(html).toContain('<title>棋孜方块工坊 · Minecraft 结构与方块工具集</title>');
    expect(html).toContain('<strong>棋孜方块工坊</strong>');
    expect(html).not.toContain('<strong>方块工坊</strong>');
    expect(html).toContain('<select');
    expect(html).toContain('id="lang-select"');
    expect(html).toMatch(/<option value="zh" selected>中文<\/option>/);
    expect(html).toContain('<option value="en">English</option>');
    // 语言持久化键与内联预置脚本
    expect(html).toContain("localStorage.getItem('blocklab-lang')");
    expect(html.indexOf('id="lang-select"')).toBeLessThan(html.indexOf('id="theme-toggle"'));
  });

  it('首页隐藏规划中的工具（保留在注释里），可见区域只保留巨大化方块解析器', () => {
    const html = read('src/pages/home/index.html');
    const visible = stripComments(html);
    expect(visible).not.toContain('is-planned');
    expect(visible).not.toContain('规划中');
    expect(visible.match(/<a class="tool-card is-active"/g) ?? []).toHaveLength(1);
    expect(visible.match(/<article class="tool-card/g) ?? []).toHaveLength(0);
    expect(visible).toContain('巨大化方块解析器');
    // 隐藏而非删除：规划中的卡片仍在注释中，方便后续恢复
    expect(html).toContain('结构格式互转');
    expect(html).toContain('规划中');
    // 英文首页同样只显示可用工具
    const enVisible = stripComments(read('src/pages/home/index.en.html'));
    expect(enVisible.match(/<a class="tool-card is-active"/g) ?? []).toHaveLength(1);
    expect(enVisible).not.toContain('is-planned');
  });
});
