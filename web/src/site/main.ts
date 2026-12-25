/**
 * 站点入口：样式、主题与 Hash 路由。
 *
 * 路由表按页面动态 import：首页 / 帮助 / 404 为轻量页面，巨大化方块解析器
 * （Three.js、NBT/LevelDB、体素管线等）只在访问 `#/tools/giantizer` 时加载。
 */

import './site.css';
import '../style.css';

import { createRouter, type PageModule, type RouteDefinition } from './router';
import { initI18n } from './i18n';
import { initTheme } from './theme';

const routes: RouteDefinition[] = [
  {
    path: '/',
    load: async (): Promise<PageModule> => (await import('../pages/home')).homePage,
  },
  {
    path: '/tools/giantizer',
    load: async (): Promise<PageModule> => {
      const module = await import('../pages/giantizer');
      return {
        title: '巨大化方块解析器',
        keepAlive: true,
        mount: module.mount,
        dispose: module.dispose,
      };
    },
  },
  {
    path: '/help',
    load: async (): Promise<PageModule> => (await import('../pages/help')).helpPage,
  },
];

initI18n();
initTheme();

const outlet = document.getElementById('page-root');
if (!outlet) {
  throw new Error('缺少页面容器 #page-root');
}

const router = createRouter({
  outlet,
  routes,
  notFound: async (): Promise<PageModule> => (await import('../pages/notFound')).notFoundPage,
  siteName: '棋孜方块工坊',
});

void router.start();
