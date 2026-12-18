import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import ptPT from './locales/pt-PT.json';
import en from './locales/en.json';

export const LANGUAGES = [
  { code: 'pt-PT', name: 'Português' },
  { code: 'en', name: 'English' },
] as const;

export type LanguageCode = (typeof LANGUAGES)[number]['code'];

const STORAGE_KEY = 'candledesk-admin.language';

const isLanguage = (value: string | null | undefined): value is LanguageCode => LANGUAGES.some((l) => l.code === value);

function initialLanguage(): LanguageCode {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (isLanguage(stored)) return stored;
  } catch {
    /* sem localStorage */
  }
  return (navigator.language || '').toLowerCase().startsWith('pt') || !navigator.language ? 'pt-PT' : 'en';
}

void i18n.use(initReactI18next).init({
  resources: { 'pt-PT': { common: ptPT }, en: { common: en } },
  lng: initialLanguage(),
  fallbackLng: 'pt-PT',
  defaultNS: 'common',
  interpolation: { escapeValue: false },
  returnNull: false,
});

document.documentElement.lang = i18n.language;

export const currentLanguage = (): LanguageCode => (isLanguage(i18n.language) ? i18n.language : 'pt-PT');

export async function setLanguage(code: LanguageCode) {
  await i18n.changeLanguage(code);
  document.documentElement.lang = code;
  try {
    localStorage.setItem(STORAGE_KEY, code);
  } catch {
    /* sem localStorage */
  }
}

export const dateLocale = (): string => (currentLanguage() === 'en' ? 'en-GB' : 'pt-PT');

export default i18n;
