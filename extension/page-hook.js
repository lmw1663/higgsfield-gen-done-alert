// Runs inside the Higgsfield page (MAIN world) at document_start.
// It reads a *copy* of the job-status responses the page already receives
// and forwards only { id, status, type } to content.js. The page itself is not changed.
(() => {
  if (window.__hfNotifierHooked) return;
  window.__hfNotifierHooked = true;

  // Only Higgsfield's own API (*.higgsfield.ai) and only requests that carry job state.
  const URL_PATTERN = /\/(jobs|media)\/|status|\/items/;

  function isWatched(url) {
    try {
      const u = new URL(url, location.href);
      const host = u.hostname;
      const ownHost = host === "higgsfield.ai" || host.endsWith(".higgsfield.ai");
      // Never touch sign-in traffic.
      return ownHost && !u.pathname.startsWith("/_clerk") && URL_PATTERN.test(u.pathname);
    } catch (e) {
      return false;
    }
  }

  // Find every object shaped like { id: string, status: string } in the JSON.
  function collectJobs(node, inheritedType, out, depth) {
    if (!node || typeof node !== "object" || depth > 8 || out.length > 500) return;
    if (Array.isArray(node)) {
      for (const item of node) collectJobs(item, inheritedType, out, depth + 1);
      return;
    }
    const type =
      (typeof node.job_set_type === "string" && node.job_set_type) ||
      (typeof node.type === "string" && node.type !== "job" && node.type) ||
      inheritedType ||
      "";
    if (typeof node.id === "string" && typeof node.status === "string") {
      const job = { id: node.id, status: node.status.toLowerCase(), type };
      // created_at (seconds) lets the stats measure how long a generation took.
      if (typeof node.created_at === "number" && node.created_at > 1e9) job.createdAt = Math.round(node.created_at * 1000);
      out.push(job);
    }
    // Jobs the server no longer knows (deleted) stop counting as "generating".
    if (Array.isArray(node.missing)) {
      for (const id of node.missing) if (typeof id === "string") out.push({ id, status: "__missing", type: "" });
    }
    for (const key in node) {
      const value = node[key];
      if (value && typeof value === "object") collectJobs(value, type, out, depth + 1);
    }
  }

  // A POST to /jobs/... that is not a status poll is the request that *starts* a
  // generation, so the tab that sent it owns those jobs.
  function isCreation(url, method) {
    if (String(method || "GET").toUpperCase() !== "POST") return false;
    try {
      const path = new URL(url, location.href).pathname;
      return /\/jobs\//.test(path) && !/status/.test(path);
    } catch (e) {
      return false;
    }
  }

  function report(text, created) {
    if (!text || text.length > 3_000_000) return;
    let data;
    try {
      data = JSON.parse(text);
    } catch (e) {
      return;
    }
    const jobs = [];
    collectJobs(data, "", jobs, 0);
    if (jobs.length) window.postMessage({ source: "hf-notifier", jobs, created: Boolean(created) }, location.origin);
  }

  // ---- Account-wide job stream ----
  // Higgsfield keeps one Server-Sent Events stream open for the whole account and
  // sends "job:status_changed" events on it. Reading a copy of it catches jobs that
  // finish while the user is on a different Higgsfield page than the one that started them.
  function isJobStream(url) {
    try {
      const u = new URL(url, location.href);
      const ownHost = u.hostname === "higgsfield.ai" || u.hostname.endsWith(".higgsfield.ai");
      return ownHost && /\/notifications\/stream$/.test(u.pathname);
    } catch (e) {
      return false;
    }
  }

  function handleStreamEvent(name, data) {
    if (name !== "job:status_changed" || !data) return;
    let payload;
    try {
      payload = JSON.parse(data);
    } catch (e) {
      return;
    }
    const jobs = [];
    const items = Array.isArray(payload) ? payload : [payload];
    for (const item of items) {
      if (!item || typeof item !== "object") continue;
      const id = item.job_id || item.id;
      if (typeof id !== "string" || typeof item.status !== "string") continue;
      jobs.push({
        id,
        status: item.status.toLowerCase(),
        type: typeof item.job_set_type === "string" ? item.job_set_type : ""
      });
    }
    if (jobs.length) window.postMessage({ source: "hf-notifier", jobs, via: "stream" }, location.origin);
  }

  // Minimal SSE parser: events are separated by a blank line; we need "event:" and "data:".
  function parseEvents(buffer, onEvent) {
    const normalized = buffer.replace(/\r\n?/g, "\n");
    const blocks = normalized.split("\n\n");
    const rest = blocks.pop();
    for (const block of blocks) {
      let name = "message";
      const data = [];
      for (const line of block.split("\n")) {
        if (!line || line.startsWith(":")) continue;
        const colon = line.indexOf(":");
        const field = colon === -1 ? line : line.slice(0, colon);
        const value = colon === -1 ? "" : line.slice(colon + 1).replace(/^ /, "");
        if (field === "event") name = value;
        else if (field === "data") data.push(value);
      }
      onEvent(name, data.join("\n"));
    }
    return rest;
  }

  async function tapStream(response) {
    if (!response || !response.ok || !response.body) return;
    window.postMessage({ source: "hf-notifier", streamOpen: true }, location.origin);
    const reader = response.clone().body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        buffer = parseEvents(buffer, handleStreamEvent);
        if (buffer.length > 1_000_000) buffer = ""; // never grow without bound
      }
    } catch (e) {
      // The page closed the stream (navigation, reconnect); the next one is tapped again.
    }
  }

  // The site may also use EventSource for the same stream.
  if (typeof window.EventSource === "function") {
    const OriginalEventSource = window.EventSource;
    const PatchedEventSource = function (url, config) {
      const source = new OriginalEventSource(url, config);
      try {
        if (isJobStream(String(url))) {
          window.postMessage({ source: "hf-notifier", streamOpen: true }, location.origin);
          source.addEventListener("job:status_changed", (e) => handleStreamEvent("job:status_changed", e.data));
        }
      } catch (e) {}
      return source;
    };
    PatchedEventSource.prototype = OriginalEventSource.prototype;
    Object.assign(PatchedEventSource, { CONNECTING: 0, OPEN: 1, CLOSED: 2 });
    window.EventSource = PatchedEventSource;
  }

  // fetch
  const originalFetch = window.fetch;
  window.fetch = function (...args) {
    const promise = originalFetch.apply(this, args);
    try {
      const input = args[0];
      const url = typeof input === "string" ? input : input && input.url ? input.url : String(input);
      if (isJobStream(url)) {
        promise.then(tapStream).catch(() => {});
        return promise;
      }
      if (isWatched(url)) {
        const method = (args[1] && args[1].method) || (input && input.method) || "GET";
        const created = isCreation(url, method);
        promise
          .then((res) => {
            if (res && res.ok) res.clone().text().then((text) => report(text, created)).catch(() => {});
          })
          .catch(() => {});
      }
    } catch (e) {}
    return promise;
  };

  // XMLHttpRequest (in case the site uses it)
  const originalOpen = XMLHttpRequest.prototype.open;
  const originalSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (method, url) {
    this.__hfNotifierUrl = String(url);
    this.__hfNotifierMethod = String(method);
    return originalOpen.apply(this, arguments);
  };
  XMLHttpRequest.prototype.send = function () {
    try {
      if (isWatched(this.__hfNotifierUrl)) {
        this.addEventListener("load", () => {
          try {
            if (this.status >= 200 && this.status < 300 && (this.responseType === "" || this.responseType === "text")) {
              report(this.responseText, isCreation(this.__hfNotifierUrl, this.__hfNotifierMethod));
            }
          } catch (e) {}
        });
      }
    } catch (e) {}
    return originalSend.apply(this, arguments);
  };
})();
