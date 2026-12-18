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
  renderStats();
  document.getElementById("lang").focus();
});

for (const [button, note] of [["test", "note"], ["welcomeTest", "welcomeNote"]]) {
  document.getElementById(button).addEventListener("click", () => sendTestAlert(t, document.getElementById(note)));
}

// ---------------------------------------------------------------------------
// Generation stats (from chrome.storage.local "history")
// ---------------------------------------------------------------------------
const DAY = 24 * 60 * 60 * 1000;

function prettyModel(model, t) {
  if (!model) return t("modelOther");
  return model
    .replace(/(\d)_(\d)/g, "$1.$2")
    .split("_")
    .filter(Boolean)
    .map((w) => (/^v?\d/.test(w) ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1)))
    .join(" ");
}

function formatDuration(ms, lang) {
  const total = Math.round(ms / 1000);
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  const tag = lang.replace("_", "-");
  const unit = (value, u) => new Intl.NumberFormat(tag, { style: "unit", unit: u, unitDisplay: "short" }).format(value);
  return minutes ? `${unit(minutes, "minute")} ${unit(seconds, "second")}` : unit(seconds, "second");
}

async function renderStats() {
  const settings = await chrome.storage.sync.get(DEFAULTS);
  const { t: tr, lang } = await getTranslator(settings.lang);
  const { history = [] } = await chrome.storage.local.get("history");
  const now = Date.now();
  const startOfToday = new Date().setHours(0, 0, 0, 0);
  const done = history.filter((h) => h.outcome === "ok");

  const totals = [
    [tr("statsToday"), done.filter((h) => h.endedAt >= startOfToday).length],
    [tr("statsWeek"), done.filter((h) => h.endedAt >= now - 7 * DAY).length],
    [tr("statsAll"), done.length]
  ];
  const totalsEl = document.getElementById("totals");
  totalsEl.replaceChildren(
    ...totals.map(([label, value]) => {
      const box = document.createElement("div");
      box.className = "total";
      const b = document.createElement("b");
      b.textContent = new Intl.NumberFormat(lang.replace("_", "-")).format(value);
      const span = document.createElement("span");
      span.textContent = label;
      box.append(b, span);
      return box;
    })
  );

  const byModel = new Map();
  for (const h of history) {
    const key = h.model || "";
    if (!byModel.has(key)) byModel.set(key, { count: 0, issues: 0, durations: [] });
    const row = byModel.get(key);
    if (h.outcome === "ok") {
      row.count += 1;
      const d = h.startedAt ? h.endedAt - h.startedAt : 0;
      if (d > 0 && d < 6 * 60 * 60 * 1000) row.durations.push(d);
    } else {
      row.issues += 1;
    }
  }
  const tableHost = document.getElementById("statsTable");
  document.getElementById("statsEmpty").hidden = history.length > 0;
  tableHost.hidden = history.length === 0;
  if (!history.length) {
    tableHost.replaceChildren();
    return;
  }
  const table = document.createElement("table");
  const head = table.createTHead().insertRow();
  for (const key of ["colModel", "colCount", "colAvg", "colIssues"]) {
    const th = document.createElement("th");
    th.textContent = tr(key);
    head.append(th);
  }
  const body = table.createTBody();
  const rows = [...byModel.entries()].sort((a, b) => b[1].count + b[1].issues - (a[1].count + a[1].issues));
  for (const [model, row] of rows) {
    const tr2 = body.insertRow();
    const avg = row.durations.length ? row.durations.reduce((a, b) => a + b, 0) / row.durations.length : 0;
    for (const value of [prettyModel(model, tr), row.count, avg ? formatDuration(avg, lang) : "–", row.issues]) {
      tr2.insertCell().textContent = String(value);
    }
  }
  tableHost.replaceChildren(table);
}

function csvCell(value) {
  const s = String(value ?? "");
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

document.getElementById("exportCsv").addEventListener("click", async () => {
  const { history = [] } = await chrome.storage.local.get("history");
  const lines = [["finished_at", "started_at", "duration_seconds", "model", "type", "result"].join(",")];
  for (const h of history) {
    const duration = h.startedAt ? Math.round((h.endedAt - h.startedAt) / 1000) : "";
    lines.push(
      [
        new Date(h.endedAt).toISOString(),
        h.startedAt ? new Date(h.startedAt).toISOString() : "",
        duration,
        h.model,
        h.kind,
        h.outcome
      ].map(csvCell).join(",")
    );
  }
  const blob = new Blob(["\ufeff" + lines.join("\n")], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `higgsfield-generations-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});

// Two-step clear (no browser dialogs): first click arms the button, second clears.
let clearArmed = null;
document.getElementById("clearStats").addEventListener("click", async (e) => {
  const button = e.currentTarget;
  const settings = await chrome.storage.sync.get(DEFAULTS);
  const { t: tr } = await getTranslator(settings.lang);
  if (!clearArmed) {
    button.classList.add("armed");
    button.textContent = tr("clearConfirm");
    clearArmed = setTimeout(() => {
      clearArmed = null;
      button.classList.remove("armed");
      button.textContent = tr("btnClearStats");
    }, 4000);
    return;
  }
  clearTimeout(clearArmed);
  clearArmed = null;
  await chrome.storage.local.remove("history");
  button.classList.remove("armed");
  button.textContent = tr("btnClearStats");
  document.getElementById("statsNote").textContent = tr("statsCleared");
  renderStats();
});

await renderStats();
chrome.storage.local.onChanged.addListener((changes) => {
  if (changes.history) renderStats();
});
