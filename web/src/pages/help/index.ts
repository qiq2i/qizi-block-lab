import type { PageModule } from '../../site/router';
import { currentLang } from '../../site/i18n';
import zhTemplate from './index.html?raw';
import enTemplate from './index.en.html?raw';

const SECTION_IDS = new Set([
  'doc-quick-start',
  'doc-io',
  'doc-pipeline',
  'doc-limits',
  'doc-faq',
  'doc-credits',
]);

/** 帮助页：静态说明文档，按语言选用中 / 英模板；支持 `#/help?section=xxx` 锚点跳转。 */
export const helpPage: PageModule = {
  title: '帮助与说明',
  mount(root) {
    root.innerHTML = currentLang() === 'en' ? enTemplate : zhTemplate;
    const hash = window.location.hash.replace(/^#/, '');
    const query = hash.includes('?') ? hash.slice(hash.indexOf('?') + 1) : '';
    const section = new URLSearchParams(query).get('section');
    if (section) {
      const id = `doc-${section.replace(/^doc-/, '')}`;
      if (SECTION_IDS.has(id)) {
        requestAnimationFrame(() => {
          root.querySelector(`#${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        });
      }
    }
  },
};
