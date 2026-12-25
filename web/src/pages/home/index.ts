import type { PageModule } from '../../site/router';
import { currentLang } from '../../site/i18n';
import zhTemplate from './index.html?raw';
import enTemplate from './index.en.html?raw';

/** 首页：站点入口与工具索引（无重型依赖，随主包或独立小分包加载）；按语言选用中 / 英模板。 */
export const homePage: PageModule = {
  title: 'Minecraft 结构与方块工具集',
  mount(root) {
    root.innerHTML = currentLang() === 'en' ? enTemplate : zhTemplate;
  },
};
