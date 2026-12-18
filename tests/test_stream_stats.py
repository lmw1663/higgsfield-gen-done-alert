"""Tests for 1.1.0: account-wide job stream, blocked-job alert, in-page banner, stats.

The job stream is served by a small local HTTPS server that keeps the
connection open and pushes Server-Sent Events, like Higgsfield's real stream.
"""
import json
import os
import queue
import ssl
import subprocess
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import test_extension as T  # fake page + API
from playwright.sync_api import sync_playwright

EXT = sys.argv[1]
SHOTS = sys.argv[2] if len(sys.argv) > 2 else os.path.dirname(os.path.abspath(__file__))
STREAM_HOST = "stream-test.higgsfield.ai"
PORT = 8443
EVENTS = queue.Queue()
results = []


def check(name, ok, detail=""):
    results.append((name, bool(ok)))
    print(("PASS " if ok else "FAIL ") + name + (f"  [{detail}]" if detail else ""))


class StreamHandler(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "https://higgsfield.ai")
        self.send_header("Access-Control-Allow-Headers", "*")
        self.send_header("Access-Control-Allow-Private-Network", "true")
        self.end_headers()

    def do_GET(self):
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Access-Control-Allow-Origin", "https://higgsfield.ai")
        self.end_headers()
        self.wfile.write(b": connected\n\n")
        self.wfile.flush()
        deadline = time.time() + 120
        while time.time() < deadline:
            try:
                chunk = EVENTS.get(timeout=0.5)
            except queue.Empty:
                continue
            try:
                self.wfile.write(chunk.encode())
                self.wfile.flush()
            except Exception:
                return


def start_server(tmp):
    cert, key = os.path.join(tmp, "c.pem"), os.path.join(tmp, "k.pem")
    subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert,
                    "-days", "1", "-subj", f"/CN={STREAM_HOST}"], check=True, capture_output=True)
    httpd = ThreadingHTTPServer(("127.0.0.1", PORT), StreamHandler)
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.load_cert_chain(cert, key)
    httpd.socket = ctx.wrap_socket(httpd.socket, server_side=True)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd


def event(job_id, status, jtype="seedance_2_5"):
    data = json.dumps({"job_id": job_id, "status": status, "job_set_type": jtype})
    return f"event: job:status_changed\ndata: {data}\n\n"


STREAM_PAGE = T.PAGE.replace(
    "</script></body></html>",
    f"""
fetch("https://{STREAM_HOST}/fnf-notification/notifications/stream").then(async r => {{
  const reader = r.body.getReader(); for (;;) {{ const x = await reader.read(); if (x.done) break; }}
}}).catch(() => {{}});
</script></body></html>""")


def main():
    tmp = tempfile.mkdtemp()
    httpd = start_server(tmp)
    with sync_playwright() as p:
        ctx = p.chromium.launch_persistent_context(
            tempfile.mkdtemp(), executable_path="/usr/bin/google-chrome", headless=True,
            args=["--headless=new", f"--disable-extensions-except={EXT}", f"--load-extension={EXT}", "--lang=ko",
                  f"--host-resolver-rules=MAP {STREAM_HOST} 127.0.0.1:{PORT}", "--ignore-certificate-errors", "--no-proxy-server", "--disable-features=LocalNetworkAccessChecks,BlockInsecurePrivateNetworkRequests,PrivateNetworkAccessSendPreflights,PrivateNetworkAccessRespectPreflightResults"],
            ignore_https_errors=True, locale="ko-KR")
        ctx.route("https://higgsfield.ai/**", lambda r: r.fulfill(status=200, content_type="text/html", body=STREAM_PAGE))
        ctx.route(T.API + "/**", T.handle_api)
        sw = ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event("serviceworker", timeout=10000)
        ext_id = sw.url.split("/")[2]
        sw.evaluate("""() => {
          self.__created = [];
          const orig = chrome.notifications.create.bind(chrome.notifications);
          chrome.notifications.create = (...a) => { self.__created.push(a[a.length - 1]); return orig(...a); };
        }""")
        created = lambda: sw.evaluate("() => self.__created")

        page = ctx.new_page()
        page.goto("https://higgsfield.ai/ko/image/soul")
        page.wait_for_timeout(1000)

        # A replay burst right after the stream connects must not alert for old jobs.
        EVENTS.put(event("old-replayed", "completed"))
        page.wait_for_timeout(2500)
        check("stream replay right after connect gives no alert", len(created()) == 0, str(created()))
        page.wait_for_timeout(1500)  # past the settle window

        # 1. Job started on another page finishes: only the stream knows -> alert
        EVENTS.put(event("vid-elsewhere", "completed", "seedance_2_5"))
        page.wait_for_timeout(4500)
        c = created()
        check("job finished on another Higgsfield page -> alert via stream", len(c) == 1 and "영상 1개" in c[0]["message"],
              json.dumps(c, ensure_ascii=False))

        # 2. Same job reported again by polling and stream -> still one alert
        T.STATE["both"] = {"status": "in_progress", "job_set_type": "kling_v3"}
        page.wait_for_timeout(1200)
        T.STATE["both"]["status"] = "completed"
        EVENTS.put(event("both", "completed", "kling_v3"))
        page.wait_for_timeout(4500)
        check("polling + stream for the same job -> one alert", len(created()) == 2, f"total={len(created())}")

        # 3. NSFW: tile vanishes while in progress, stream says nsfw -> blocked alert
        T.STATE["bad"] = {"status": "in_progress", "job_set_type": "nano_banana_2"}
        page.wait_for_timeout(1200)
        del T.STATE["bad"]
        T.MISSING.append("bad")
        EVENTS.put(event("bad", "nsfw", "nano_banana_2"))
        page.wait_for_timeout(4500)
        T.MISSING.clear()
        c = created()
        check("blocked (nsfw) job -> blocked alert with refund note",
              len(c) == 3 and "⛔" in c[2]["title"] and "크레딧" in c[2]["message"], c[-1]["title"] + " / " + c[-1]["message"] if c else "")

        # 4. Canceled by the user -> no alert
        EVENTS.put(event("cancel-me", "canceled"))
        page.wait_for_timeout(4000)
        check("canceled job -> no alert", len(created()) == 3, f"total={len(created())}")

        # 5. In-page banner appears in the Higgsfield tab
        T.STATE["banner-job"] = {"status": "in_progress", "job_set_type": "seedance_2_5"}
        page.wait_for_timeout(1200)
        T.STATE["banner-job"]["status"] = "completed"
        page.wait_for_timeout(4500)
        banner = page.evaluate("""() => {
          const host = document.querySelector('hf-gen-done-alert');
          if (!host) return null;
          return [...host.shadowRoot.querySelectorAll('.card')].map(c => c.innerText);
        }""")
        check("in-page banner shown", bool(banner) and any("Higgsfield" in b or "완료" in b for b in banner), str(banner))
        page.screenshot(path=f"{SHOTS}/banner_ko.png", clip={"x": 880, "y": 0, "width": 400, "height": 260})
        sw.evaluate("() => chrome.storage.sync.set({banner: false})")
        page.evaluate("() => document.querySelector('hf-gen-done-alert')?.remove()")
        T.STATE["no-banner"] = {"status": "in_progress", "job_set_type": "seedance_2_5"}
        page.wait_for_timeout(1200)
        T.STATE["no-banner"]["status"] = "completed"
        page.wait_for_timeout(4500)
        check("banner off -> no banner", page.evaluate("() => !document.querySelector('hf-gen-done-alert')"))
        sw.evaluate("() => chrome.storage.sync.set({banner: true})")

        # 6. Stats
        hist = sw.evaluate("() => chrome.storage.local.get('history').then(r => r.history || [])")
        check("history recorded for each alert (5 jobs)", len(hist) == 5, str(len(hist)))
        timed = [h for h in hist if h["startedAt"]]
        check("durations measured for jobs seen running", len(timed) >= 3, str([round((h['endedAt']-h['startedAt'])/1000,1) for h in timed]))
        # add a few realistic records for the screenshot
        sw.evaluate("""() => chrome.storage.local.get('history').then(({history=[]}) => {
          const now = Date.now(), m = 60000;
          const extra = [
            ['seedance_2_5', 'video', 'ok', 3.7*m], ['seedance_2_5', 'video', 'ok', 4.1*m], ['seedance_2_5', 'video', 'failed', 0],
            ['kling_v3', 'video', 'ok', 2.2*m], ['nano_banana_2', 'image', 'ok', 0.4*m], ['nano_banana_2', 'image', 'ok', 0.5*m],
            ['soul', 'image', 'ok', 0.6*m]];
          for (const [model, kind, outcome, d] of extra) history.push({model, kind, outcome, startedAt: d ? now - d - 3600000 : 0, endedAt: now - 3600000});
          return chrome.storage.local.set({history});
        })""")
        opts = ctx.new_page()
        opts.set_viewport_size({"width": 1280, "height": 900})
        opts.goto(f"chrome-extension://{ext_id}/options.html")
        opts.wait_for_timeout(800)
        totals = opts.inner_text("#totals")
        check("stats totals shown", "오늘" in totals and "전체" in totals, totals.replace("\n", " "))
        rows = opts.evaluate("() => [...document.querySelectorAll('#statsTable tbody tr')].map(r => [...r.cells].map(c => c.innerText))")
        check("per-model table with average time", any(r[0] == "Seedance 2.5" and "분" in r[2] for r in rows), str(rows))
        check("toggle list has banner option", opts.locator("#opt-banner").count() == 1)
        with opts.expect_download() as dl:
            opts.click("#exportCsv")
        csv_path = dl.value.path()
        csv_text = open(csv_path, encoding="utf-8-sig").read()
        check("CSV export has header + 12 rows", csv_text.splitlines()[0].startswith("finished_at") and len(csv_text.splitlines()) == 13,
              str(len(csv_text.splitlines())))
        opts.locator("#statsTable").scroll_into_view_if_needed()
        opts.screenshot(path=f"{SHOTS}/stats_ko.png", full_page=True)
        opts.click("#clearStats")
        opts.wait_for_timeout(200)
        still = sw.evaluate("() => chrome.storage.local.get('history').then(r => (r.history || []).length)")
        check("clear needs a second click", still == 12, str(still))
        opts.click("#clearStats")
        opts.wait_for_timeout(500)
        gone = sw.evaluate("() => chrome.storage.local.get('history').then(r => (r.history || []).length)")
        check("second click clears history", gone == 0, str(gone))
        check("empty state shown", opts.locator("#statsEmpty").is_visible())
        for code in ["en", "ja", "de"]:
            opts.select_option("#lang", code)
            opts.wait_for_timeout(300)
            empty = opts.evaluate("() => [...document.querySelectorAll('[data-i18n]')].filter(e => !e.hidden && !e.textContent.trim()).map(e => e.dataset.i18n)")
            check(f"settings fully translated in {code}", empty == [], str(empty))
        opts.select_option("#lang", "auto")
        ctx.close()
    httpd.shutdown()
    failed = [r for r in results if not r[1]]
    print(f"\n{len(results) - len(failed)}/{len(results)} passed")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
