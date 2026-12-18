// Runs in every Higgsfield tab (isolated world).
// Tracks job states reported by page-hook.js and detects the moment a job
// goes from "in progress" to finished, failed or blocked.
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
  const FAILED = new Set(["failed", "failure", "error", "rejected", "timeout", "expired"]);
  const BLOCKED = new Set(["nsfw", "ip_detected"]); // Higgsfield's content filters
  const CANCELED = new Set(["canceled", "cancelled"]); // the user did this; no alert

  const VIDEO_HINT = /video|seedance|kling|veo|minimax|hailuo|wan2|wan_|sora|motion|genjutsu|lipsync|speak|cinematic|dop|animate|vidu|luma|runway|pixverse/i;
  const IMAGE_HINT = /image|soul|seedream|nano_banana|banana|gpt_image|flux|kontext|upscale|photo|text2image|recraft|imagen/i;

  // A burst of stream events right after it (re)connects may describe old jobs;
  // during this window only jobs we saw running are announced.
  const STREAM_SETTLE_MS = 3000;

  const jobs = new Map(); // id -> { status, type, firstSeen, createdAt }
  const owned = new Set(); // jobs this tab started (it sent the "generate" request)
  let pending = [];
  let flushTimer = null;
  let lastActiveCount = -1;
  let streamOpenedAt = 0;

  function kindOf(type) {
    if (VIDEO_HINT.test(type)) return "video";
    if (IMAGE_HINT.test(type)) return "image";
    return "other";
  }

  function outcomeOf(status) {
    if (SUCCESS.has(status)) return "ok";
    if (FAILED.has(status)) return "failed";
    if (BLOCKED.has(status)) return "blocked";
    if (CANCELED.has(status)) return "canceled";
    return null;
  }

  function extensionAlive() {
    try {
      return Boolean(chrome.runtime && chrome.runtime.id);
    } catch (e) {
      return false;
    }
  }

  function handleJob({ id, status, type, createdAt }, via) {
    if (status === "__missing") {
      jobs.delete(id);
      return;
    }
    const now = Date.now();
    const prev = jobs.get(id);
    const record = {
      status,
      type: type || (prev && prev.type) || "",
      firstSeen: (prev && prev.firstSeen) || now,
      createdAt: createdAt || (prev && prev.createdAt) || 0
    };

    if (ACTIVE.has(status)) {
      jobs.set(id, record);
      return;
    }
    const outcome = outcomeOf(status);
    if (!outcome) return; // unknown state: ignore

    const wasRunning = prev && ACTIVE.has(prev.status);
    const alreadyFinal = prev && outcomeOf(prev.status);
    // The account-wide stream also reports jobs that finished while this tab was on another page.
    const fromStream =
      via === "stream" && !alreadyFinal && streamOpenedAt && now - streamOpenedAt > STREAM_SETTLE_MS;

    if ((wasRunning || fromStream) && outcome !== "canceled") {
      const startedAt = record.createdAt || (wasRunning ? record.firstSeen : 0);
      pending.push({
        id,
        outcome,
        kind: kindOf(record.type),
        model: record.type,
        owned: owned.has(id),
        startedAt,
        endedAt: now
      });
      clearTimeout(flushTimer);
      flushTimer = setTimeout(flush, 1500); // group jobs that finish together
    }
    jobs.set(id, record);
  }

  function flush() {
    if (!pending.length) return;
    const finished = pending;
    pending = [];
    send({ kind: "hf-done", jobs: finished });
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window || !event.data || event.data.source !== "hf-notifier") return;
    if (event.data.streamOpen) {
      streamOpenedAt = Date.now();
      return;
    }
    const list = event.data.jobs;
    if (!Array.isArray(list)) return;
    for (const job of list.slice(0, 500)) {
      if (job && typeof job.id === "string" && typeof job.status === "string") {
        if (event.data.created) owned.add(job.id);
        handleJob(
          {
            id: job.id,
            status: job.status,
            type: typeof job.type === "string" ? job.type : "",
            createdAt: typeof job.createdAt === "number" ? job.createdAt : 0
          },
          event.data.via
        );
      }
    }
    reportActiveCount();
  });

  // ---- Talking to the background ----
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
  window.addEventListener("pageshow", (e) => {
    if (e.persisted) {
      lastActiveCount = -1;
      reportActiveCount();
    }
  });

  try {
    chrome.runtime.onMessage.addListener((msg) => {
      if (!msg) return;
      if (msg.kind === "hf-badge" && (msg.symbol === "✅" || msg.symbol === "❌")) showTitleBadge(msg.symbol);
      if (msg.kind === "hf-banner" && typeof msg.title === "string") showBanner(msg);
    });
  } catch (e) {}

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

  // ---- In-page banner (visible even when the OS hides notifications) ----
  let bannerHost = null;
  let bannerTimer = null;

  const BANNER_CSS = `
    :host { all: initial; }
    .wrap { position: fixed; top: 16px; right: 16px; z-index: 2147483647; display: flex; flex-direction: column; gap: 8px;
      font: 13px/1.45 system-ui, -apple-system, "Segoe UI", "Malgun Gothic", "Apple SD Gothic Neo", sans-serif;
      word-break: keep-all; overflow-wrap: anywhere; }
    .card { display: grid; grid-template-columns: 10px 1fr auto; gap: 12px; align-items: start; width: 320px;
      padding: 14px 14px 14px 16px; border-radius: 14px; background: #1a1c19; color: #eef0ec;
      box-shadow: 0 18px 40px -16px rgba(0,0,0,.55), 0 0 0 1px rgba(255,255,255,.06);
      transform: translateY(-6px); opacity: 0; transition: transform .18s ease, opacity .18s ease; }
    .card.in { transform: none; opacity: 1; }
    .lamp { width: 10px; height: 10px; margin-top: 5px; border-radius: 50%; background: #e6ff17;
      box-shadow: 0 0 0 3px rgba(230,255,23,.16), 0 0 10px rgba(230,255,23,.55); }
    .lamp.bad { background: #e23b2e; box-shadow: 0 0 0 3px rgba(226,59,46,.16), 0 0 10px rgba(226,59,46,.55); }
    .title { font-weight: 650; font-size: 14px; }
    .msg { margin-top: 2px; color: #a3aaa1; }
    button { all: unset; cursor: pointer; width: 22px; height: 22px; display: grid; place-items: center;
      border-radius: 6px; color: #a3aaa1; font-size: 16px; line-height: 1; }
    button:hover { background: rgba(255,255,255,.08); color: #eef0ec; }
    button:focus-visible { outline: 2px solid #e6ff17; outline-offset: 1px; }
    @media (prefers-reduced-motion: reduce) { .card { transition: none; } }
  `;

  function showBanner({ title, message, ok, closeLabel }) {
    if (!document.body) return;
    if (!bannerHost || !bannerHost.isConnected) {
      bannerHost = document.createElement("hf-gen-done-alert");
      const root = bannerHost.attachShadow({ mode: "open" });
      const style = document.createElement("style");
      style.textContent = BANNER_CSS;
      const wrap = document.createElement("div");
      wrap.className = "wrap";
      wrap.setAttribute("role", "status");
      wrap.setAttribute("aria-live", "polite");
      root.append(style, wrap);
      document.body.append(bannerHost);
    }
    const wrap = bannerHost.shadowRoot.querySelector(".wrap");
    const card = document.createElement("div");
    card.className = "card";
    const lamp = document.createElement("span");
    lamp.className = ok ? "lamp" : "lamp bad";
    const text = document.createElement("div");
    const t = document.createElement("div");
    t.className = "title";
    t.textContent = title.replace(/^(✅|❌|⛔)\s*/, "");
    const m = document.createElement("div");
    m.className = "msg";
    m.textContent = String(message || "");
    text.append(t, m);
    const close = document.createElement("button");
    close.type = "button";
    close.textContent = "×";
    close.setAttribute("aria-label", String(closeLabel || "Close"));
    close.addEventListener("click", () => card.remove());
    card.append(lamp, text, close);
    wrap.prepend(card);
    while (wrap.children.length > 3) wrap.lastElementChild.remove();
    requestAnimationFrame(() => card.classList.add("in"));
    clearTimeout(bannerTimer);
    bannerTimer = setTimeout(() => wrap.replaceChildren(), 12000);
  }
})();
