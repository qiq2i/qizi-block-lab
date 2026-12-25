/**
 * 站点路由：Hash 路由（`#/path`），纯静态托管零配置。
 *
 * - 路由表按路径动态 import 页面模块，页面代码各自分包、按需加载；
 * - `keepAlive` 页面（如巨大化方块解析器）首次挂载后保留 DOM，切换路由只做隐藏/显示，
 *   管线结果与三维视图状态不丢失；
 * - 未知路径渲染 404 页面；模块加载失败给出可重试的错误状态；
 * - 语言切换（`LANG_EVENT`）时销毁并重挂当前路由，keepAlive 页同样重建。
 */

import { LANG_EVENT, t } from './i18n';

export interface PageContext {
  /** 规范化后的路由路径（如 `/tools/giantizer`） */
  path: string;
  /** 导航到其他页面 */
  navigate: (path: string) => void;
}

export interface PageModule {
  /** 页面标题（拼接在站点名之前；经 `t()` 翻译） */
  title: string;
  /** 是否在离开路由后保留 DOM（保留表单/结果/预览状态） */
  keepAlive?: boolean;
  /** 把页面内容渲染到 `root` 并绑定事件 */
  mount(root: HTMLElement, ctx: PageContext): void | Promise<void>;
  /** 释放页面资源（切换语言重建 keepAlive 页时调用：终止 Worker、销毁渲染器） */
  dispose?: () => void;
}

export interface RouteDefinition {
  path: string;
  load: () => Promise<PageModule>;
}

interface RouterOptions {
  outlet: HTMLElement;
  routes: readonly RouteDefinition[];
  notFound: () => Promise<PageModule>;
  siteName: string;
  /** 路由命中或未命中时回调（用于导航高亮等） */
  onRoute?: (path: string, matched: boolean) => void;
}

interface CachedPage {
  el: HTMLElement;
  module: PageModule;
}

function normalizePath(raw: string): string {
  const pathOnly = raw.split('?')[0].split('#')[0] || '/';
  const withSlash = pathOnly.startsWith('/') ? pathOnly : `/${pathOnly}`;
  if (withSlash.length > 1) {
    return withSlash.replace(/\/+$/, '');
  }
  return withSlash;
}

/** 读取当前 hash 对应的路由路径（`#/help?x=1` → `/help`；空 hash → `/`）。 */
export function readHashPath(): string {
  const hash = window.location.hash.replace(/^#/, '');
  return normalizePath(hash || '/');
}

/** 生成 `#/path` 链接。 */
export function hashHref(path: string): string {
  return `#${normalizePath(path)}`;
}

export function createRouter(options: RouterOptions): { start: () => Promise<void> } {
  const { outlet, routes, notFound, siteName, onRoute } = options;
  const routeMap = new Map(routes.map((route) => [normalizePath(route.path), route]));
  const alive = new Map<string, CachedPage>();
  let navToken = 0;
  let firstRender = true;

  /** 英文等语言下的文档标题：`页面标题 · 站点名`，两段都经 `t()` 翻译。 */
  function documentTitle(pageTitle: string): string {
    return `${t(pageTitle)} · ${t(siteName)}`;
  }

  /** 切换语言：释放并移除所有 keepAlive 页，强制按新语言重新挂载当前路由。 */
  function handleLanguageChange(): void {
    for (const cached of alive.values()) {
      cached.el.remove();
      cached.module.dispose?.();
    }
    alive.clear();
    void handleLocation();
  }

  function setNavActive(path: string, matched: boolean): void {
    for (const link of Array.from(
      document.querySelectorAll<HTMLAnchorElement>('.site-nav a[data-nav]'),
    )) {
      const active = matched && link.dataset.nav === path;
      link.classList.toggle('active', active);
      if (active) {
        link.setAttribute('aria-current', 'page');
      } else {
        link.removeAttribute('aria-current');
      }
    }
    onRoute?.(path, matched);
  }

  function showOnly(el: HTMLElement): void {
    for (const cached of alive.values()) {
      cached.el.hidden = cached.el !== el;
    }
    for (const child of Array.from(outlet.children)) {
      if (child instanceof HTMLElement && child.dataset.pageShell === 'transient') {
        child.remove();
      }
    }
  }

  function renderLoading(): void {
    const loading = document.createElement('div');
    loading.className = 'page-loading';
    loading.dataset.pageShell = 'transient';
    loading.textContent = t('正在加载页面…');
    outlet.appendChild(loading);
  }

  function renderLoadError(path: string, error: unknown): void {
    const box = document.createElement('div');
    box.className = 'page-error';
    box.dataset.pageShell = 'transient';
    const title = document.createElement('h1');
    title.textContent = t('页面加载失败');
    const text = document.createElement('p');
    text.textContent = error instanceof Error ? error.message : String(error);
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.className = 'btn primary';
    retry.textContent = t('重新加载');
    retry.addEventListener('click', () => {
      window.location.hash = hashHref(path);
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    const home = document.createElement('a');
    home.className = 'btn';
    home.href = hashHref('/');
    home.textContent = t('回到首页');
    box.append(title, text, retry, home);
    outlet.appendChild(box);
  }

  function navigate(path: string): void {
    window.location.hash = hashHref(path);
  }

  async function handleLocation(): Promise<void> {
    const token = ++navToken;
    const path = readHashPath();
    const route = routeMap.get(path);
    const matched = route !== undefined;
    setNavActive(path, matched);

    // 已缓存的 keepAlive 页面直接切换显示
    if (matched) {
      const cached = alive.get(path);
      if (cached) {
        showOnly(cached.el);
        document.title = documentTitle(cached.module.title);
        if (!firstRender) {
          window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
          outlet.focus({ preventScroll: true });
        }
        firstRender = false;
        return;
      }
    }

    // 加载新页面：先隐藏旧页面并显示占位
    for (const cached of alive.values()) {
      cached.el.hidden = true;
    }
    for (const child of Array.from(outlet.children)) {
      if (child instanceof HTMLElement && child.dataset.pageShell === 'transient') {
        child.remove();
      }
    }
    renderLoading();
    outlet.focus({ preventScroll: true });

    try {
      const module = await (route ? route.load() : notFound());
      if (token !== navToken) {
        return;
      }
      const el = document.createElement('div');
      el.className = 'page';
      el.dataset.route = path;
      outlet.appendChild(el);
      await module.mount(el, { path, navigate });
      if (token !== navToken) {
        el.remove();
        return;
      }
      showOnly(el);
      document.title = documentTitle(module.title);
      if (module.keepAlive) {
        alive.set(path, { el, module });
      } else {
        // 非 keepAlive 页面：下次导航时移除（占位只会清理 transient 节点）
        el.dataset.pageShell = 'transient';
      }
      if (!firstRender) {
        window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
      }
      firstRender = false;
    } catch (error) {
      if (token !== navToken) {
        return;
      }
      for (const child of Array.from(outlet.children)) {
        if (child instanceof HTMLElement && child.dataset.pageShell === 'transient') {
          child.remove();
        }
      }
      document.title = documentTitle('页面加载失败');
      renderLoadError(path, error);
    }
  }

  async function start(): Promise<void> {
    if (!window.location.hash) {
      // 默认进入首页（不新增历史记录）
      window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}#/`);
    }
    window.addEventListener('hashchange', () => {
      void handleLocation();
    });
    window.addEventListener(LANG_EVENT, () => {
      handleLanguageChange();
    });
    await handleLocation();
  }

  return { start };
}
