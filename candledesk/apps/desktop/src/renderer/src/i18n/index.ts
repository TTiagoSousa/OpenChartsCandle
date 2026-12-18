import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import type { Language } from '@candledesk/shared';
import ptPT from './locales/pt-PT.json';
import en from './locales/en.json';

export const LANGUAGES: { code: Language; name: string }[] = [
  { code: 'pt-PT', name: 'Português' },
  { code: 'en', name: 'English' },
];

void i18n.use(initReactI18next).init({
  resources: { 'pt-PT': { common: ptPT }, en: { common: en } },
  lng: 'pt-PT',
  fallbackLng: 'pt-PT',
  defaultNS: 'common',
  interpolation: { escapeValue: false },
  returnNull: false,
});

export function applyLanguage(code: Language): void {
  if (i18n.language !== code) void i18n.changeLanguage(code);
  document.documentElement.lang = code;
}

export default i18n;
