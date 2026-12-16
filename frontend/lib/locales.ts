export const systemLocales = [
  {code: 'it', label: 'Italiano'},
  {code: 'en', label: 'English'},
] as const;

export type SystemLocale = typeof systemLocales[number]['code'];

export function isSystemLocale(value?: string): value is SystemLocale {
  return systemLocales.some(option => option.code === value);
}

export function resolveSystemLocale(value?: string): SystemLocale {
  return isSystemLocale(value) ? value : systemLocales[0].code;
}

export function systemLocaleLabel(value?: string) {
  return systemLocales.find(option => option.code === value)?.label;
}
