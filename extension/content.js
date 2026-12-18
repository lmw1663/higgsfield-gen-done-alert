// Runs in every Higgsfield tab (isolated world).
// Tracks job states reported by page-hook.js and detects the moment a job
// goes from "in progress" to "finished" or "failed".
(() => {
  // Already running in this tab (and still connected to the extension)? Then stop here.
  // After an extension update the old copy is disconnected, so a fresh one takes over.
  try {
    if (window.__hfNotifierContent && window.__hfNotifierContent.alive()) return;
  } catch (e) {}
  window.__hfNotifierContent = { alive: () => extensionAlive() };

  const ACTIVE = new Set([
    "queued", "pending", "in_progress", "processing", "running", "waiting",
    "starting", "created", "submitted", "generating", "in_queue", "scheduled"
  ]);
  const SUCCESS = new Set(["completed", "complete", "succeeded", "success", "done", "finished"]);
  const FAILED = new Set([
    "failed", "failure", "error", "nsfw", "canceled", "cancelled", "rejected", "timeout", "expired"
  ]);

  const VIDEO_HINT = /video|seedance|kling|veo|minimax|hailuo|wan2|wan_|sora|motion|genjutsu|lipsync|speak|cinematic|dop|animate|vidu|luma|runway|pixverse/i;
  const IMAGE_HINT = /image|soul|seedream|nano_banana|banana|gpt_image|flux|kontext|upscale|photo|text2image|recraft|imagen/i;

  const jobs = new Map(); // id -> { status, type }
  const owned = new Set(); // jobs this tab started (it sent the "generate" request)
  let pending = [];
  let flushTimer = null;
  let lastActiveCount = -1;

  function kindOf(type) {
    if (VIDEO_HINT.test(type)) return "video";
    if (IMAGE_HINT.test(type)) return "image";
    return "other";
  }

  function extensionAlive() {
    try {
      return Boolean(chrome.runtime && chrome.runtime.id);
    } catch (e) {
      return false;
    }
  }

  function handleJob({ id, status, type }) {
    if (status === "__missing") {
      jobs.delete(id);
      return;
    }
    const prev = jobs.get(id);
    const knownType = type || (prev && prev.type) || "";

    if (ACTIVE.has(status)) {
      jobs.set(id, { status, type: knownType });
      return;
    }
    if (!SUCCESS.has(status) && !FAILED.has(status)) return; // unknown state: ignore

    // Only notify for jobs we saw running in this tab (prevents alerts when old history loads).
    if (prev && ACTIVE.has(prev.status)) {
      pending.push({ id, ok: SUCCESS.has(status), kind: kindOf(knownType), owned: owned.has(id) });
      clearTimeout(flushTimer);
      flushTimer = setTimeout(flush, 1500); // group jobs that finish together
    }
    jobs.set(id, { status, type: knownType });
  }

  function flush() {
    if (!pending.length) return;
    const finished = pending;
    pending = [];
    if (!extensionAlive()) return; // extension was reloaded; this old script is orphaned

    send({
      kind: "hf-done",
      jobs: finished.map(({ id, ok, kind, owned: mine }) => ({ id, ok, kind, owned: mine }))
    });
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window || !event.data || event.data.source !== "hf-notifier") return;
    const list = event.data.jobs;
    if (!Array.isArray(list)) return;
    for (const job of list.slice(0, 500)) {
      if (job && typeof job.id === "string" && typeof job.status === "string") {
        if (event.data.created) owned.add(job.id);
        handleJob({ id: job.id, status: job.status, type: typeof job.type === "string" ? job.type : "" });
      }
    }
    reportActiveCount();
  });

  // ---- Live status for the toolbar popup ----
  function send(message) {
    if (!extensionAlive()) return;
    try {
      chrome.runtime.sendMessage(message).catch(() => {});
    } catch (e) {}
  }

  function reportActiveCount() {
    let count = 0;
    for (const job of jobs.values()) if (ACTIVE.has(job.status)) count += 1;
    if (count === lastActiveCount) return;
    lastActiveCount = count;
    send({ kind: "hf-active", count });
  }

  reportActiveCount(); // registers this tab as a Higgsfield tab
  window.addEventListener("pagehide", () => send({ kind: "hf-leave" }));

  // The background picks one tab per finished job and asks it to mark its title.
  try {
    chrome.runtime.onMessage.addListener((msg) => {
      if (msg && msg.kind === "hf-badge" && (msg.symbol === "✅" || msg.symbol === "❌")) showTitleBadge(msg.symbol);
    });
  } catch (e) {}
  window.addEventListener("pageshow", (e) => {
    if (e.persisted) {
      lastActiveCount = -1;
      reportActiveCount();
    }
  });

  // ---- Tab title badge ----
  let badge = "";
  let titleObserver = null;
  const BADGE_RE = /^(✅|❌) /;

  function userIsLooking() {
    return document.visibilityState === "visible" && document.hasFocus();
  }

  function applyBadge() {
    if (!badge) return;
    const clean = document.title.replace(BADGE_RE, "");
    const wanted = `${badge} ${clean}`;
    if (document.title !== wanted) document.title = wanted;
  }

  function showTitleBadge(symbol) {
    if (userIsLooking()) return;
    try {
      chrome.storage.sync.get({ title: true }, (settings) => {
        // (setting is also checked by the background; checked again here in case it just changed)
        if (chrome.runtime.lastError || !settings.title || userIsLooking()) return;
        badge = symbol;
        applyBadge();
        if (!titleObserver) {
          titleObserver = new MutationObserver(applyBadge);
          titleObserver.observe(document.head || document.documentElement, {
            subtree: true, childList: true, characterData: true
          });
        }
      });
    } catch (e) {}
  }

  function clearBadge() {
    if (!badge) return;
    badge = "";
    if (titleObserver) {
      titleObserver.disconnect();
      titleObserver = null;
    }
    document.title = document.title.replace(BADGE_RE, "");
  }

  document.addEventListener("visibilitychange", () => {
    if (userIsLooking()) clearBadge();
  });
  window.addEventListener("focus", clearBadge);
  window.addEventListener("pointerdown", clearBadge, true);
  window.addEventListener("keydown", clearBadge, true);
})();
