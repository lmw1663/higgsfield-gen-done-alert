// Shared bits for the popup and the settings page.
import { intlTag } from "./i18n.js";

export const DEFAULTS = { sound: true, title: true, flash: true, autoSwitch: true, banner: true, lang: "auto" };

export const TOGGLES = [
  { key: "autoSwitch", label: "optAutoSwitch", hint: "optAutoSwitchHint" },
  { key: "sound", label: "optSound", hint: "optSoundHint" },
  { key: "title", label: "optTitle", hint: "optTitleHint" },
  { key: "banner", label: "optBanner", hint: "optBannerHint" },
  { key: "flash", label: "optFlash", hint: "optFlashHint" }
];

/** Renders switch rows into `container` and saves changes immediately. */
export function renderToggles(container, t, settings) {
  const template = document.getElementById("toggle-row");
  container.replaceChildren();
  for (const item of TOGGLES) {
    const row = template.content.firstElementChild.cloneNode(true);
    const input = row.querySelector("input");
    input.id = `opt-${item.key}`;
    input.checked = Boolean(settings[item.key]);
    row.setAttribute("for", input.id);
    row.querySelector(".row-label").textContent = t(item.label);
    row.querySelector(".row-hint").textContent = t(item.hint);
    input.addEventListener("change", () => chrome.storage.sync.set({ [item.key]: input.checked }));
    container.append(row);
  }
}

/** "3 minutes ago" in the chosen language. */
export function relativeTime(timestamp, lang) {
  const seconds = Math.round((timestamp - Date.now()) / 1000);
  const rtf = new Intl.RelativeTimeFormat(intlTag(lang), { numeric: "auto" });
  const abs = Math.abs(seconds);
  if (abs < 60) return rtf.format(seconds, "second");
  if (abs < 3600) return rtf.format(Math.round(seconds / 60), "minute");
  if (abs < 86400) return rtf.format(Math.round(seconds / 3600), "hour");
  return rtf.format(Math.round(seconds / 86400), "day");
}

export async function sendTestAlert(t, noteEl) {
  try {
    const res = await chrome.runtime.sendMessage({ kind: "test" });
    noteEl.textContent = t(res && res.ok ? "testSent" : "testFailed");
  } catch (e) {
    noteEl.textContent = t("testFailed");
  }
}
