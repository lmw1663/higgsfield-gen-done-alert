import { LANGUAGES, getTranslator, translatePage } from "./lib/i18n.js";
import { DEFAULTS, renderToggles, sendTestAlert } from "./lib/ui.js";

const welcome = new URLSearchParams(location.search).has("welcome");
document.getElementById("welcome").hidden = !welcome;

async function render() {
  const settings = await chrome.storage.sync.get(DEFAULTS);
  const { t, lang } = await getTranslator(settings.lang);
  translatePage(t, lang);
  document.title = t("settingsTitle");

  const select = document.getElementById("lang");
  select.replaceChildren(
    new Option(t("langAuto"), "auto"),
    ...LANGUAGES.map((l) => new Option(l.name, l.code))
  );
  select.value = settings.lang;

  renderToggles(document.getElementById("toggles"), t, settings);
  return t;
}

let t = await render();

document.getElementById("lang").addEventListener("change", async (e) => {
  await chrome.storage.sync.set({ lang: e.target.value });
  t = await render(); // re-draw the page in the new language right away
  document.getElementById("lang").focus();
});

for (const [button, note] of [["test", "note"], ["welcomeTest", "welcomeNote"]]) {
  document.getElementById(button).addEventListener("click", () => sendTestAlert(t, document.getElementById(note)));
}
