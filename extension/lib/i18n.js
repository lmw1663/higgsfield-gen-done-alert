// Language support. Chrome's built-in chrome.i18n always follows the browser
// language, so this module loads the same _locales files itself to let people
// pick a language in Settings.

export const LANGUAGES = [
  { code: "ko", name: "한국어" },
  { code: "en", name: "English" },
  { code: "ja", name: "日本語" },
  { code: "zh_CN", name: "简体中文" },
  { code: "zh_TW", name: "繁體中文" },
  { code: "es", name: "Español" },
  { code: "fr", name: "Français" },
  { code: "de", name: "Deutsch" },
  { code: "it", name: "Italiano" },
  { code: "pt_BR", name: "Português (Brasil)" }
];

const SUPPORTED = new Set(LANGUAGES.map((l) => l.code));
const cache = new Map();

/** Maps a browser language tag (e.g. "zh-HK", "pt-PT", "en-US") to a supported code. */
export function matchBrowserLanguage(tag) {
  const lower = String(tag || "en").toLowerCase().replace("_", "-");
  if (lower.startsWith("zh")) {
    return /-(tw|hk|mo|hant)/.test(lower) ? "zh_TW" : "zh_CN";
  }
  const base = lower.split("-")[0];
  if (base === "pt") return "pt_BR";
  return SUPPORTED.has(base) ? base : "en";
}

export async function getLanguageSetting() {
  const { lang = "auto" } = await chrome.storage.sync.get({ lang: "auto" });
  return lang === "auto" || SUPPORTED.has(lang) ? lang : "auto";
}

export async function resolveLanguage(setting) {
  const value = setting ?? (await getLanguageSetting());
  return value === "auto" ? matchBrowserLanguage(chrome.i18n.getUILanguage()) : value;
}

async function loadMessages(code) {
  if (cache.has(code)) return cache.get(code);
  const res = await fetch(chrome.runtime.getURL(`_locales/${code}/messages.json`));
  const json = await res.json();
  const flat = {};
  for (const key of Object.keys(json)) flat[key] = json[key].message;
  cache.set(code, flat);
  return flat;
}

/** Returns { lang, t } where t(key, ...subs) gives the translated text (English as fallback). */
export async function getTranslator(setting) {
  const lang = await resolveLanguage(setting);
  const [primary, fallback] = await Promise.all([loadMessages(lang), loadMessages("en")]);
  const t = (key, ...subs) => {
    let text = primary[key] ?? fallback[key] ?? key;
    subs.forEach((value, i) => {
      text = text.split(`$${i + 1}`).join(String(value));
    });
    return text;
  };
  return { lang, t };
}

/** BCP-47 tag for Intl APIs. */
export function intlTag(code) {
  return code.replace("_", "-");
}

/** Fills elements marked with data-i18n="key". */
export function translatePage(t, lang) {
  document.documentElement.lang = intlTag(lang);
  document.querySelectorAll("[data-i18n]").forEach((el) => {
    el.textContent = t(el.dataset.i18n);
  });
  document.querySelectorAll("[data-i18n-aria]").forEach((el) => {
    el.setAttribute("aria-label", t(el.dataset.i18nAria));
  });
}
