import { getTranslator, translatePage } from "./lib/i18n.js";
import { DEFAULTS, renderToggles, relativeTime, sendTestAlert } from "./lib/ui.js";

const MAX_LAMPS = 6;
const RECENT_MS = 30 * 60 * 1000; // show the green lamp for 30 minutes after a finish

const settings = await chrome.storage.sync.get(DEFAULTS);
const { t, lang } = await getTranslator(settings.lang);
translatePage(t, lang);
document.getElementById("settings").title = t("btnSettings");
renderToggles(document.getElementById("toggles"), t, settings);

const lampsEl = document.getElementById("lamps");
const titleEl = document.getElementById("statusTitle");
const subEl = document.getElementById("statusSub");
const openBtn = document.getElementById("openHiggsfield");

function drawLamps(red, green) {
  lampsEl.replaceChildren();
  for (let i = 0; i < MAX_LAMPS; i++) {
    const lamp = document.createElement("span");
    lamp.className = "lamp" + (i < red ? " red" : i === 0 && green ? " done" : "");
    lampsEl.append(lamp);
  }
}

async function renderStatus() {
  const { hfTabs = {}, lastDone = null } = await chrome.storage.session.get(["hfTabs", "lastDone"]);
  const counts = Object.values(hfTabs);
  const tabCount = counts.length;
  const generating = counts.reduce((a, b) => a + b, 0);
  const recentOk = lastDone && lastDone.ok && Date.now() - lastDone.at < RECENT_MS;

  openBtn.hidden = tabCount > 0;
  if (!tabCount) {
    drawLamps(0, false);
    titleEl.textContent = t("statusNoTab");
    subEl.textContent = t("statusNoTabHint");
    return;
  }
  drawLamps(Math.min(generating, MAX_LAMPS), !generating && recentOk);
  titleEl.textContent = generating ? t("statusRendering", generating) : t("statusIdle");
  const lines = [t("statusTabs", tabCount)];
  if (lastDone) lines.push(t("lastDone", relativeTime(lastDone.at, lang)));
  subEl.replaceChildren(...lines.flatMap((line, i) => (i ? [document.createElement("br"), line] : [line])));
}

await renderStatus();
// Safety net: attach to any Higgsfield tab that isn't being watched yet.
chrome.runtime.sendMessage({ kind: "attach" }).catch(() => {});
chrome.storage.session.onChanged.addListener(renderStatus);

openBtn.addEventListener("click", () => chrome.tabs.create({ url: "https://higgsfield.ai/" }));
document.getElementById("settings").addEventListener("click", () => chrome.runtime.openOptionsPage());
document.getElementById("test").addEventListener("click", () =>
  sendTestAlert(t, document.getElementById("note"))
);
