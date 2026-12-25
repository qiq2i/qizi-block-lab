/** 站点浅色 / 深色主题：初始化、切换与持久化（localStorage）；按钮提示语随站点语言变化。 */

import { LANG_EVENT, t } from './i18n';

export type Theme = 'light' | 'dark';

const STORAGE_KEY = 'blocklab-theme';
const MEDIA_QUERY = '(prefers-color-scheme: dark)';

function isTheme(value: string | null): value is Theme {
  return value === 'light' || value === 'dark';
}

/** 当前生效主题（以 `<html data-theme>` 为准）。 */
export function currentTheme(): Theme {
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
}

function applyButtonState(theme: Theme): void {
  const button = document.getElementById('theme-toggle');
  if (!button) {
    return;
  }
  button.setAttribute('aria-pressed', String(theme === 'dark'));
  const label = t(theme === 'dark' ? '切换到浅色主题' : '切换到深色主题');
  button.setAttribute('aria-label', label);
  button.setAttribute('title', label);
}

/** 应用并持久化主题。 */
export function setTheme(theme: Theme): void {
  document.documentElement.dataset.theme = theme;
  try {
    localStorage.setItem(STORAGE_KEY, theme);
  } catch {
    // 隐私模式等场景下无法写入 localStorage：仅本次生效
  }
  applyButtonState(theme);
}

/**
 * 初始化主题：index.html 头部内联脚本已先行设置 data-theme 以避免闪烁；
 * 这里补齐按钮状态、切换事件，以及未手动选择时对系统主题变化的跟随。
 */
export function initTheme(): void {
  const initial = currentTheme();
  applyButtonState(initial);

  const button = document.getElementById('theme-toggle');
  button?.addEventListener('click', () => {
    setTheme(currentTheme() === 'dark' ? 'light' : 'dark');
  });

  // 语言切换后刷新按钮提示语（站点壳文案由 applyShellLang 更新）
  window.addEventListener(LANG_EVENT, () => {
    applyButtonState(currentTheme());
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      applyButtonState(currentTheme());
    }
  });

  const media = window.matchMedia?.(MEDIA_QUERY);
  media?.addEventListener?.('change', (event) => {
    let saved: string | null = null;
    try {
      saved = localStorage.getItem(STORAGE_KEY);
    } catch {
      saved = null;
    }
    if (!isTheme(saved)) {
      document.documentElement.dataset.theme = event.matches ? 'dark' : 'light';
      applyButtonState(currentTheme());
    }
  });
}
