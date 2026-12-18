// Decides when and where to alert: desktop notification, sound, tab title,
// taskbar flash and switching to the finished tab.
import { getTranslator } from "./lib/i18n.js";

const DEFAULTS = { sound: true, title: true, flash: true, autoSwitch: true, banner: true, lang: "auto" };
const HISTORY_LIMIT = 3000; // finished jobs kept for the stats page (local only)
const NOTIFIED_TTL_MS = 6 * 60 * 60 * 1000; // remember notified job ids for 6 hours
const OWNER_WAIT_MS = 2500; // how long to wait for the tab that started a job

const HF_URLS = ["https://higgsfield.ai/*", "https://www.higgsfield.ai/*"];

chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  const current = await chrome.storage.sync.get(DEFAULTS);
  await chrome.storage.sync.set({ ...DEFAULTS, ...current });
  // Chrome only adds content scripts to pages loaded after install/update,
  // so attach to Higgsfield tabs that are already open.
  await attachToOpenTabs();
  if (reason === "install") {
    chrome.tabs.create({ url: "options.html?welcome=1" });
  }
});

async function attachToOpenTabs() {
  let tabs = [];
  try {
    tabs = await chrome.tabs.query({ url: HF_URLS });
  } catch (e) {
    return;
  }
  const { hfTabs = {} } = await chrome.storage.session.get("hfTabs");
  await Promise.all(
    tabs
      .filter((tab) => !(tab.id in hfTabs) && !tab.discarded)
      .map(async (tab) => {
        try {
          await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["page-hook.js"], world: "MAIN" });
          await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["content.js"] });
        } catch (e) {
          // The tab may be loading or showing an error page; it will pick the scripts up on its next load.
        }
      })
  );
}

// ---------------------------------------------------------------------------
// Which Higgsfield tabs are open and how many jobs each is generating
// ---------------------------------------------------------------------------
let tabQueue = Promise.resolve();
function updateTabs(change) {
  tabQueue = tabQueue
    .then(async () => {
      const { hfTabs = {} } = await chrome.storage.session.get("hfTabs");
      change(hfTabs);
      await chrome.storage.session.set({ hfTabs });
    })
    .catch(() => {});
  return tabQueue;
}

chrome.tabs.onRemoved.addListener((tabId) => updateTabs((tabs) => delete tabs[tabId]));

// ---------------------------------------------------------------------------
// One alert per job, even if two tabs show the same job.
// The tab that started the job wins; otherwise the first tab that saw it finish.
// ---------------------------------------------------------------------------
const waitingForOwner = new Map(); // jobId -> timeout id

async function claim(ids) {
  const { notified = {} } = await chrome.storage.session.get("notified");
  const now = Date.now();
  for (const id of Object.keys(notified)) {
    if (now - notified[id] > NOTIFIED_TTL_MS) delete notified[id];
  }
  const fresh = ids.filter((id) => !notified[id]);
  for (const id of fresh) notified[id] = now;
  await chrome.storage.session.set({ notified });
  return new Set(fresh);
}

let claimQueue = Promise.resolve();
function claimSerial(ids) {
  const result = claimQueue.then(() => claim(ids));
  claimQueue = result.catch(() => {});
  return result;
}

async function deliver(jobs, tab) {
  const fresh = await claimSerial(jobs.map((j) => j.id));
  const toAlert = jobs.filter((j) => fresh.has(j.id));
  if (!toAlert.length) return;
  await recordHistory(toAlert);
  await alertUser(toAlert, tab);
}

// ---------------------------------------------------------------------------
// Generation history for the stats page (chrome.storage.local, never sent anywhere)
// ---------------------------------------------------------------------------
let historyQueue = Promise.resolve();
function recordHistory(jobs) {
  historyQueue = historyQueue
    .then(async () => {
      const { history = [] } = await chrome.storage.local.get("history");
      for (const job of jobs) {
        history.push({
          model: job.model || "",
          kind: job.kind,
          outcome: job.outcome,
          startedAt: job.startedAt || 0,
          endedAt: job.endedAt || Date.now()
        });
      }
      if (history.length > HISTORY_LIMIT) history.splice(0, history.length - HISTORY_LIMIT);
      await chrome.storage.local.set({ history });
    })
    .catch(() => {});
  return historyQueue;
}

function onJobsFinished(jobs, tab) {
  const ownedNow = [];
  const others = [];
  for (const job of jobs) {
    if (job.owned) {
      waitingForOwner.delete(job.id); // the pending timer will skip it
      ownedNow.push(job);
    } else {
      others.push(job);
    }
  }
  if (ownedNow.length) deliver(ownedNow, tab);
  if (others.length) {
    // Give the tab that started these jobs a moment to report them first.
    const timer = setTimeout(() => {
      const still = others.filter((j) => waitingForOwner.get(j.id) === timer);
      still.forEach((j) => waitingForOwner.delete(j.id));
      if (still.length) deliver(still, tab);
    }, OWNER_WAIT_MS);
    others.forEach((j) => {
      if (!waitingForOwner.has(j.id)) waitingForOwner.set(j.id, timer);
    });
  }
}

// ---------------------------------------------------------------------------
// The alert itself
// ---------------------------------------------------------------------------
function describe(jobs, t) {
  const count = { video: 0, image: 0, other: 0, failed: 0, blocked: 0 };
  for (const job of jobs) {
    if (job.outcome === "failed") count.failed += 1;
    else if (job.outcome === "blocked") count.blocked += 1;
    else count[job.kind in count ? job.kind : "other"] += 1;
  }
  const parts = [];
  if (count.video) parts.push(t("countVideo", count.video));
  if (count.image) parts.push(t("countImage", count.image));
  if (count.other) parts.push(t("countOther", count.other));
  const lines = [];
  if (parts.length) lines.push(t("msgDone", parts.join(", ")));
  if (count.failed) lines.push(t("msgFailed", count.failed));
  if (count.blocked) lines.push(t("msgBlocked", count.blocked));
  const anyDone = parts.length > 0;
  let title = t("titleDone");
  if (!anyDone) title = count.blocked && !count.failed ? t("titleBlocked") : t("titleFailed");
  return { title, message: lines.join(" ") || t("msgGeneric"), ok: anyDone };
}

async function alertUser(jobs, tab) {
  const settings = await chrome.storage.sync.get(DEFAULTS);
  const { t } = await getTranslator(settings.lang);
  const { title, message, ok } = describe(jobs, t);

  const id = await chrome.notifications.create({
    type: "basic",
    iconUrl: "icons/icon128.png",
    title,
    message,
    contextMessage: tab ? t("clickToOpen") : "",
    priority: 2
  });

  await chrome.storage.session.set({ lastDone: { at: Date.now(), ok } });

  if (settings.sound) playSound(ok ? "success" : "fail");

  if (settings.banner) {
    // Shown inside every open Higgsfield tab, so it is seen even when the OS hides notifications.
    const { hfTabs = {} } = await chrome.storage.session.get("hfTabs");
    const banner = { kind: "hf-banner", title, message, ok, closeLabel: t("bannerClose") };
    for (const tabId of Object.keys(hfTabs)) {
      chrome.tabs.sendMessage(Number(tabId), banner).catch(() => {});
    }
  }

  if (!tab) return id;
  await chrome.storage.session.set({ [`n_${id}`]: { tabId: tab.id, windowId: tab.windowId } });

  let windowFocused = false;
  try {
    windowFocused = (await chrome.windows.get(tab.windowId)).focused;
  } catch (e) {}

  if (settings.autoSwitch) {
    // Switch to the finished tab inside Chrome. We don't pull Chrome in front of
    // other apps; the OS would block that anyway and it would be disruptive.
    try {
      await chrome.tabs.update(tab.id, { active: true });
    } catch (e) {}
  }

  if (settings.title && !(settings.autoSwitch && windowFocused)) {
    chrome.tabs.sendMessage(tab.id, { kind: "hf-badge", symbol: ok ? "✅" : "❌" }).catch(() => {});
  }

  if (settings.flash && !windowFocused) {
    try {
      await chrome.windows.update(tab.windowId, { drawAttention: true });
    } catch (e) {}
  }
  return id;
}

// ---------------------------------------------------------------------------
// Sound (service workers can't play audio, so a hidden offscreen page does)
// ---------------------------------------------------------------------------
let creatingOffscreen = null;

async function ensureOffscreen() {
  const existing = await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] });
  if (existing.length) return;
  if (!creatingOffscreen) {
    creatingOffscreen = chrome.offscreen
      .createDocument({
        url: "offscreen.html",
        reasons: ["AUDIO_PLAYBACK"],
        justification: "Play a short chime when a generation finishes"
      })
      .finally(() => {
        creatingOffscreen = null;
      });
  }
  await creatingOffscreen;
}

async function playSound(tone) {
  try {
    await ensureOffscreen();
    for (let i = 0; i < 10; i++) {
      try {
        await chrome.runtime.sendMessage({ target: "offscreen", kind: "play", tone });
        return;
      } catch (err) {
        await new Promise((r) => setTimeout(r, 100)); // offscreen page still loading
      }
    }
  } catch (e) {
    console.warn("Could not play the alert sound", e);
  }
}

// ---------------------------------------------------------------------------
// Messages from tabs, popup and settings page
// ---------------------------------------------------------------------------
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.target === "offscreen") return;
  const tab = sender.tab;

  if (msg.kind === "hf-done" && Array.isArray(msg.jobs) && tab) {
    const jobs = msg.jobs
      .filter((j) => j && typeof j.id === "string")
      .slice(0, 100)
      .map((j) => ({
        id: j.id,
        outcome: ["ok", "failed", "blocked"].includes(j.outcome) ? j.outcome : "ok",
        kind: ["video", "image", "other"].includes(j.kind) ? j.kind : "other",
        model: String(j.model || "").slice(0, 80),
        owned: Boolean(j.owned),
        startedAt: Number(j.startedAt) || 0,
        endedAt: Number(j.endedAt) || Date.now()
      }));
    onJobsFinished(jobs, tab);
    return;
  }

  if (msg.kind === "hf-active" && tab) {
    const count = Math.max(0, Math.min(999, Number(msg.count) || 0));
    updateTabs((tabs) => {
      tabs[tab.id] = count;
    });
    return;
  }

  if (msg.kind === "hf-leave" && tab) {
    updateTabs((tabs) => delete tabs[tab.id]);
    return;
  }

  if (msg.kind === "attach") {
    attachToOpenTabs().then(() => sendResponse({ ok: true }));
    return true;
  }

  if (msg.kind === "test") {
    alertUser([{ id: `test-${Date.now()}`, outcome: "ok", kind: "video" }], null).then(
      (id) => sendResponse({ ok: Boolean(id) }),
      (err) => sendResponse({ ok: false, error: String(err) })
    );
    return true; // async response
  }
});

chrome.notifications.onClicked.addListener(async (id) => {
  const key = `n_${id}`;
  const target = (await chrome.storage.session.get(key))[key];
  chrome.notifications.clear(id);
  chrome.storage.session.remove(key);
  if (!target) return;
  try {
    await chrome.tabs.update(target.tabId, { active: true });
    await chrome.windows.update(target.windowId, { focused: true, drawAttention: false });
  } catch (e) {
    // The tab was closed in the meantime.
  }
});

chrome.notifications.onClosed.addListener((id) => chrome.storage.session.remove(`n_${id}`));
