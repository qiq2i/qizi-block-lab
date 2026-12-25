/**
 * 站点语言：简体中文（默认）/ English。
 *
 * - 选择保存在 localStorage(`blocklab-lang`)，未选择时一律使用中文（不跟随浏览器语言）；
 * - `t(zh)`：按中文原文查英文词典（`en.ts`），缺词时回退中文；同时支持核心模块拼出的动态句（正则规则）；
 * - `tr` 标签模板：``tr`共 ${n} 种方块` ``，按中文模板（插值写成 `{0}`）查英文模板；
 * - 切换语言时更新站点壳（导航 / 页脚 / 元信息）并派发 `LANG_EVENT`，由路由销毁并重挂当前页面
 *   （静态页面按语言选用 `*.html` / `*.en.html` 模板，避免中英混杂）。
 */

import { EN, EN_PATTERNS, EN_TPL } from './en';

export type Lang = 'zh' | 'en';

export const DEFAULT_LANG: Lang = 'zh';
export const LANG_STORAGE_KEY = 'blocklab-lang';
export const LANG_EVENT = 'blocklab:langchange';

function isLang(value: unknown): value is Lang {
  return value === 'zh' || value === 'en';
}

function readStoredLang(): Lang {
  try {
    if (typeof localStorage === 'undefined') {
      return DEFAULT_LANG;
    }
    const saved = localStorage.getItem(LANG_STORAGE_KEY);
    return isLang(saved) ? saved : DEFAULT_LANG;
  } catch {
    return DEFAULT_LANG;
  }
}

let lang: Lang = readStoredLang();

/** 当前语言。 */
export function currentLang(): Lang {
  return lang;
}

/** 按当前语言取 `toLocaleString` 区域（千分位等）。 */
export function numberLocale(): string {
  return lang === 'en' ? 'en-US' : 'zh-CN';
}

/** 中文原文 → 当前语言文本（英文查词典 / 正则规则，未命中回退中文）。 */
export function t(zh: string): string {
  if (lang === 'zh') {
    return zh;
  }
  const direct = EN[zh];
  if (direct !== undefined) {
    return direct;
  }
  for (const [pattern, replacer] of EN_PATTERNS) {
    const match = pattern.exec(zh);
    if (match) {
      return replacer(...match.slice(1).map((group) => group ?? ''));
    }
  }
  return zh;
}

/** 模板键：把插值段替换为 `{0}`、`{1}`…（与 `en.ts` 中 `EN_TPL` 的键格式一致）。 */
export function templateKey(segments: readonly string[]): string {
  let key = segments[0] ?? '';
  for (let i = 1; i < segments.length; i += 1) {
    key += `{${i - 1}}${segments[i]}`;
  }
  return key;
}

function interpolateZh(segments: readonly string[], values: readonly unknown[]): string {
  let out = segments[0] ?? '';
  for (let i = 0; i < values.length; i += 1) {
    out += `${String(values[i] ?? '')}${segments[i + 1] ?? ''}`;
  }
  return out;
}

/** 标签模板翻译：中文模式原样拼接；英文模式替换模板后再填插值。 */
export function tr(strings: TemplateStringsArray, ...values: unknown[]): string {
  if (lang === 'zh') {
    return interpolateZh(strings, values);
  }
  const template = EN_TPL[templateKey(strings)];
  if (template === undefined) {
    return interpolateZh(strings, values);
  }
  return template.replace(/\{(\d+)\}/g, (_match, index: string) => String(values[Number(index)] ?? ''));
}

// ---------------------------------------------------------------------------
// 站点壳（顶栏 / 页脚 / 元信息）：index.html 保持中文原文，这里按语言写入
// ---------------------------------------------------------------------------

type Pair = readonly [zh: string, en: string];

const SHELL_TEXT: Record<string, Pair> = {
  brandAria: ['棋孜方块工坊 首页', 'Qizi Block Lab – Home'],
  brandName: ['棋孜方块工坊', 'Qizi Block Lab'],
  brandSmall: ['Qizi Block Lab', 'Minecraft Tools'],
  navAria: ['主导航', 'Main navigation'],
  navHome: ['首页', 'Home'],
  navGiantizer: ['巨大化方块解析器', 'Giant Block Analyzer'],
  navHelp: ['帮助', 'Help'],
  footerName: ['棋孜方块工坊', 'Qizi Block Lab'],
  footerTagline: [
    'Minecraft 结构与方块工具集 · 全部在浏览器本地计算，文件不会上传',
    'Minecraft structure & block toolkit · everything runs locally in your browser; files are never uploaded',
  ],
  footerNavAria: ['页脚导航', 'Footer navigation'],
  footerHome: ['首页', 'Home'],
  footerGiantizer: ['巨大化方块解析器', 'Giant Block Analyzer'],
  footerHelp: ['帮助与说明', 'Help & Guide'],
  footerLegal: [
    '独立工具，与 Mojang Studios / Microsoft 无关；Minecraft 为 Mojang Studios 的商标。贴图与模型数据来自本地 Java 26.2 资源包，仅用于本地预览与格式转换。',
    'Independent tool, not affiliated with Mojang Studios / Microsoft; Minecraft is a trademark of Mojang Studios. Textures and model data come from the local Java 26.2 resource pack and are used only for local previews and format conversion.',
  ],
  metaDescription: [
    '棋孜方块工坊 · Minecraft 结构与方块工具集：把方块 ID 或结构文件经统一 IR、16³ 体素化与最近色匹配，在浏览器本地完成三维预览，并导出基岩/Java 结构文件或游戏存档。全部计算在浏览器完成，文件不会上传。',
    'Qizi Block Lab · Minecraft structure & block toolkit: turn block IDs or structure files into a unified IR, 16³ voxelization and nearest-color matching, preview in 3D locally in your browser, and export Bedrock/Java structure files or world saves. Everything runs in your browser; files are never uploaded.',
  ],
};

function pick(pair: Pair): string {
  return lang === 'en' ? pair[1] : pair[0];
}

function setText(selector: string, value: string): void {
  const element = document.querySelector<HTMLElement>(selector);
  if (element) {
    element.textContent = value;
  }
}

function setAttr(selector: string, attr: string, value: string): void {
  document.querySelector(selector)?.setAttribute(attr, value);
}

/** 把当前语言应用到站点壳（顶栏、页脚、meta、`<html lang>`、语言下拉框）。 */
export function applyShellLang(): void {
  if (typeof document === 'undefined') {
    return;
  }
  const root = document.documentElement;
  root.lang = lang === 'en' ? 'en' : 'zh-CN';

  setAttr('.site-header .site-brand', 'aria-label', pick(SHELL_TEXT.brandAria));
  setText('.site-header .site-brand-text strong', pick(SHELL_TEXT.brandName));
  setText('.site-header .site-brand-text small', pick(SHELL_TEXT.brandSmall));
  setAttr('.site-header .site-nav', 'aria-label', pick(SHELL_TEXT.navAria));
  setText('.site-nav a[data-nav="/"]', pick(SHELL_TEXT.navHome));
  setText('.site-nav a[data-nav="/tools/giantizer"]', pick(SHELL_TEXT.navGiantizer));
  setText('.site-nav a[data-nav="/help"]', pick(SHELL_TEXT.navHelp));

  setText('.site-footer-brand strong', pick(SHELL_TEXT.footerName));
  setText('.site-footer-brand span', pick(SHELL_TEXT.footerTagline));
  setAttr('.site-footer-nav', 'aria-label', pick(SHELL_TEXT.footerNavAria));
  const footerLinks = document.querySelectorAll<HTMLAnchorElement>('.site-footer-nav a');
  const footerTexts = [
    pick(SHELL_TEXT.footerHome),
    pick(SHELL_TEXT.footerGiantizer),
    pick(SHELL_TEXT.footerHelp),
  ];
  footerLinks.forEach((link, index) => {
    const text = footerTexts[index];
    if (text !== undefined) {
      link.textContent = text;
    }
  });
  setText('.site-footer-legal', pick(SHELL_TEXT.footerLegal));

  setAttr('meta[name="description"]', 'content', pick(SHELL_TEXT.metaDescription));

  const select = document.getElementById('lang-select') as HTMLSelectElement | null;
  if (select) {
    select.value = lang;
    select.setAttribute(
      'aria-label',
      lang === 'en' ? 'Interface language' : '界面语言',
    );
    select.title = lang === 'en' ? 'Interface language' : '界面语言';
  }
}

/** 切换并持久化语言；页面重挂由路由监听 `LANG_EVENT` 完成。 */
export function setLang(next: Lang): void {
  const changed = next !== lang;
  lang = next;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(LANG_STORAGE_KEY, next);
    }
  } catch {
    // 隐私模式等场景下无法写入 localStorage：仅本次生效
  }
  applyShellLang();
  // 切换语言时清掉旧语言残留的全局提示（#toast 属于站点壳，不会随页面重挂载清空）
  if (typeof document !== 'undefined') {
    const toast = document.getElementById('toast');
    if (toast) {
      toast.classList.remove('show');
      toast.textContent = '';
    }
  }
  if (changed && typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent<Lang>(LANG_EVENT, { detail: next }));
  }
}

/** 初始化语言：应用站点壳文案，绑定顶栏语言下拉框。 */
export function initI18n(): void {
  applyShellLang();
  if (typeof document === 'undefined') {
    return;
  }
  const select = document.getElementById('lang-select') as HTMLSelectElement | null;
  if (!select) {
    return;
  }
  select.value = lang;
  select.addEventListener('change', () => {
    setLang(select.value === 'en' ? 'en' : 'zh');
  });
}
