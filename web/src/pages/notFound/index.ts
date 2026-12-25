import type { PageModule } from '../../site/router';
import { currentLang } from '../../site/i18n';
import zhTemplate from './index.html?raw';
import enTemplate from './index.en.html?raw';

/** 404：未知 hash 路径时渲染；按语言选用中 / 英模板。 */
export const notFoundPage: PageModule = {
  title: '页面不存在',
  mount(root) {
    root.innerHTML = currentLang() === 'en' ? enTemplate : zhTemplate;
  },
};
