"""End-to-end test for the Higgsfield notifier extension (v1.0 store build).

A fake higgsfield.ai page (served through Playwright routing) polls a fake
job-status API the same way the real site does. The test drives job states
and checks what the extension does.
"""
import os
import json
import shutil
import sys
import tempfile
import time

from playwright.sync_api import sync_playwright

EXT = sys.argv[1]
SHOTS = sys.argv[2] if len(sys.argv) > 2 else os.path.dirname(os.path.abspath(__file__))
API = "https://fnf-api-gw.higgsfield.ai"

STATE = {}  # job id -> {"status":..., "job_set_type":...}
MISSING = []
HISTORY = [
    {"type": "job", "job": {"id": "old-1", "status": "completed", "job_set_type": "seedance_2_5"}},
    {"type": "job", "job": {"id": "old-2", "status": "failed", "job_set_type": "nano_banana_2"}},
]

PAGE = """<!doctype html><html><head><title>Cinema Studio | Higgsfield</title></head>
<body><h1>fake higgsfield</h1>
<script>
const API = "%s";
fetch(API + "/fnf/folders/abc/items/v2?size=50").then(r => r.json());
setInterval(() => {
  fetch(API + "/fnf/jobs/status-batch", {method: "POST", body: JSON.stringify({ids: []})}).catch(() => {});
}, 400);
window.startJob = (id, type) =>
  fetch(API + "/fnf/jobs/v2/" + type, {method: "POST", body: JSON.stringify({id})}).then(r => r.json());
</script></body></html>""" % API

CORS = {"access-control-allow-origin": "https://higgsfield.ai", "content-type": "application/json"}
results = []


def check(name, ok, detail=""):
    results.append((name, bool(ok), detail))
    print(("PASS " if ok else "FAIL ") + name + (f"  [{detail}]" if detail else ""))


def handle_api(route):
    req = route.request
    if req.method == "OPTIONS":
        route.fulfill(status=204, headers={**CORS, "access-control-allow-methods": "GET,POST",
                                           "access-control-allow-headers": "*"})
        return
    url = req.url
    if "/_clerk/" in url:
        body = {"id": "clerk-secret", "status": "active"}
    elif "/items/" in url:
        body = {"items": HISTORY}
    elif "status-batch" in url:
        body = {"items": [{"id": k, **v} for k, v in STATE.items()], "missing": MISSING}
    elif "/jobs/v2/" in url and req.method == "POST":
        jid = json.loads(req.post_data or "{}").get("id")
        jtype = url.rsplit("/", 1)[-1]
        STATE[jid] = {"status": "queued", "job_set_type": jtype}
        body = {"job_sets": [{"id": "set-" + jid, "type": jtype, "jobs": [{"id": jid, "status": "queued"}]}]}
    else:
        body = {}
    route.fulfill(status=200, headers=CORS, body=json.dumps(body))


def run_job(page, jid, jtype, final="completed", wait=4500):
    STATE[jid] = {"status": "in_progress", "job_set_type": jtype}
    page.wait_for_timeout(1000)
    STATE[jid]["status"] = final
    page.wait_for_timeout(wait)


def main():
    profile = tempfile.mkdtemp()
    with sync_playwright() as p:
        ctx = p.chromium.launch_persistent_context(
            profile, executable_path="/usr/bin/google-chrome", headless=True,
            args=["--headless=new", f"--disable-extensions-except={EXT}", f"--load-extension={EXT}",
                  "--lang=ko", "--no-first-run"],
            locale="ko-KR",
        )
        ctx.route("https://higgsfield.ai/**", lambda r: r.fulfill(status=200, content_type="text/html", body=PAGE))
        ctx.route(API + "/**", handle_api)

        sw = ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event("serviceworker", timeout=10000)
        ext_id = sw.url.split("/")[2]
        check("extension loads (module service worker)", bool(ext_id), ext_id)
        sw.evaluate("""() => {
          self.__created = [];
          const orig = chrome.notifications.create.bind(chrome.notifications);
          chrome.notifications.create = (...a) => { self.__created.push(a[a.length - 1]); return orig(...a); };
          self.__flash = [];
          const ow = chrome.windows.update.bind(chrome.windows);
          chrome.windows.update = (id, info) => { self.__flash.push(info); return ow(id, info); };
        }""")
        created = lambda: sw.evaluate("() => self.__created")
        offscreen = lambda: sw.evaluate("() => chrome.runtime.getContexts({contextTypes:['OFFSCREEN_DOCUMENT']}).then(c => c.length)")
        hf_tabs = lambda: sw.evaluate("() => chrome.storage.session.get('hfTabs').then(r => r.hfTabs)")
        is_active = lambda tid: sw.evaluate(f"() => chrome.tabs.get({tid}).then(t => t.active)")

        urls = []
        for _ in range(20):
            urls = sw.evaluate("() => chrome.runtime.getContexts({contextTypes:['TAB']}).then(c => c.map(x => x.documentUrl))")
            if any("options.html?welcome=1" in u for u in urls):
                break
            time.sleep(0.25)
        check("welcome screen opens on first install", any("options.html?welcome=1" in u for u in urls), str(urls))
        defaults = sw.evaluate("() => chrome.storage.sync.get(null)")
        check("defaults", defaults == {"sound": True, "title": True, "flash": True, "autoSwitch": True, "banner": True, "lang": "auto"}, str(defaults))

        page = ctx.new_page()
        page.goto("https://higgsfield.ai/ko/generate/test")
        ctx.new_cdp_session(page).send("Emulation.setFocusEmulationEnabled", {"enabled": False})
        page.wait_for_timeout(1500)
        check("history load gives no alert", len(created()) == 0, str(created()))
        check("Higgsfield tab registered for the popup", len(hf_tabs() or {}) == 1, str(hf_tabs()))
        tab_a = int(list(hf_tabs())[0])

        # 1. video finishes while the user is on another tab -> alert + auto switch
        other = ctx.new_page()
        other.goto("about:blank")
        other.bring_to_front()
        STATE["v1"] = {"status": "queued", "job_set_type": "seedance_2_5"}
        page.wait_for_timeout(1000)
        check("popup data: 1 job generating", list((hf_tabs() or {}).values()) == [1], str(hf_tabs()))
        run_job(page, "v1", "seedance_2_5")
        c = created()
        check("video done -> 1 alert in Korean (browser language)", len(c) == 1 and "영상 1개" in c[0]["message"],
              json.dumps(c, ensure_ascii=False))
        check("auto switch: finished tab is now shown", is_active(tab_a))
        check("sound plays", offscreen() == 1)
        last = sw.evaluate("() => chrome.storage.session.get('lastDone').then(r => r.lastDone)")
        check("last finished time saved for popup", bool(last and last.get("ok")), str(last))

        # 2. owner tab wins: same project open in two tabs, job started in tab B
        tab_b = ctx.new_page()
        tab_b.goto("https://higgsfield.ai/ko/asset/all")
        tab_b.wait_for_timeout(800)
        tab_b_id = int([k for k in hf_tabs() if int(k) != tab_a][0])
        tab_b.evaluate("() => startJob('own1', 'kling_v3')")
        page.bring_to_front()
        STATE["own1"]["status"] = "in_progress"
        page.wait_for_timeout(1200)
        STATE["own1"]["status"] = "completed"
        page.wait_for_timeout(4500)
        c = created()
        check("same job in 2 tabs -> only 1 alert", len(c) == 2, f"total={len(c)}")
        check("alert goes to the tab that started the job", is_active(tab_b_id) and not is_active(tab_a))

        # 3. two jobs finishing together -> one combined alert
        page.bring_to_front()
        STATE["v2"] = {"status": "in_progress", "job_set_type": "veo3"}
        STATE["i1"] = {"status": "queued", "job_set_type": "nano_banana_2"}
        page.wait_for_timeout(1000)
        STATE["v2"]["status"] = "completed"
        STATE["i1"]["status"] = "completed"
        page.wait_for_timeout(4500)
        c = created()
        check("2 jobs at once -> 1 combined alert",
              len(c) == 3 and "영상 1개" in c[2]["message"] and "이미지 1개" in c[2]["message"], c[-1]["message"] if c else "")

        # 4. failure
        run_job(page, "f1", "seedance_2_5", final="failed")
        c = created()
        check("failed job -> failure alert", len(c) == 4 and "❌" in c[3]["title"], c[-1]["title"] if c else "")

        # 5. language setting changes alert text
        sw.evaluate("() => chrome.storage.sync.set({lang: 'ja'})")
        run_job(page, "ja1", "seedance_2_5")
        c = created()
        check("language Japanese -> Japanese alert", len(c) == 5 and "動画" in c[4]["message"], c[-1]["message"] if c else "")
        sw.evaluate("() => chrome.storage.sync.set({lang: 'de'})")
        run_job(page, "de1", "nano_banana_2")
        c = created()
        check("language German -> German alert", len(c) == 6 and "Bild" in c[5]["message"], c[-1]["message"] if c else "")
        sw.evaluate("() => chrome.storage.sync.set({lang: 'auto'})")

        # 6. auto switch off -> user stays put, title badge appears
        sw.evaluate("() => chrome.storage.sync.set({autoSwitch: false})")
        tab_c = ctx.new_page()
        tab_c.goto("https://higgsfield.ai/ko/image")
        ctx.new_cdp_session(tab_c).send("Emulation.setFocusEmulationEnabled", {"enabled": False})
        other.bring_to_front()
        tab_c.wait_for_timeout(800)
        tab_c_id = int([k for k in hf_tabs() if int(k) not in (tab_a, tab_b_id)][0])
        tab_c.evaluate("() => startJob('v3', 'seedance_2_5')")  # started in tab C
        run_job(tab_c, "v3", "seedance_2_5")
        check("auto switch off: user stays on their tab", not is_active(tab_c_id))
        check("title badge on the finished tab", tab_c.title().startswith("✅ "), tab_c.title())
        tab_c.bring_to_front()
        tab_c.mouse.click(5, 5)
        tab_c.wait_for_timeout(300)
        check("badge clears when user returns", not tab_c.title().startswith("✅"), tab_c.title())
        tab_c.close()

        # 7. all extras off
        sw.evaluate("() => chrome.storage.sync.set({sound:false, title:false, flash:false})")
        sw.evaluate("() => { self.__flash = []; return chrome.offscreen.closeDocument().catch(()=>{}); }")
        other.bring_to_front()
        run_job(page, "v4", "seedance_2_5")
        c = created()
        check("extras off: desktop alert still shown", len(c) == 8, f"total={len(c)}")
        check("extras off: no title badge", not page.title().startswith("✅"), page.title())
        check("extras off: no sound", offscreen() == 0)
        check("extras off: no taskbar flash", not any(f.get("drawAttention") for f in sw.evaluate("() => self.__flash")))
        sw.evaluate("() => chrome.storage.sync.set({sound:true, title:true, flash:true, autoSwitch:true})")

        # 8. sign-in traffic never read
        leaked = page.evaluate("""async () => {
          let seen = false;
          const h = (e) => { if (e.data && e.data.source === 'hf-notifier' && JSON.stringify(e.data).includes('clerk-secret')) seen = true; };
          window.addEventListener('message', h);
          await fetch('https://fnf-api-gw.higgsfield.ai/_clerk/v1/status').catch(()=>{});
          await new Promise(r => setTimeout(r, 300));
          window.removeEventListener('message', h);
          return seen;
        }""")
        check("sign-in (/_clerk) responses are ignored", leaked is False)

        # 9. tab closed -> removed from status
        tab_b.close()
        page.wait_for_timeout(500)
        check("closed tab removed from status", len(hf_tabs() or {}) == 1, str(hf_tabs()))

        # 9b. a job deleted on the server stops counting, without an alert
        before = len(created())
        STATE["gone"] = {"status": "in_progress", "job_set_type": "seedance_2_5"}
        page.wait_for_timeout(1200)
        del STATE["gone"]
        MISSING.append("gone")
        page.wait_for_timeout(1500)
        MISSING.clear()
        check("deleted job: no longer counted, no alert", list(hf_tabs().values()) == [0] and len(created()) == before, str(hf_tabs()))

        # 10. popup
        STATE["live1"] = {"status": "in_progress", "job_set_type": "seedance_2_5"}
        STATE["live2"] = {"status": "queued", "job_set_type": "seedance_2_5"}
        page.wait_for_timeout(1200)
        popup = ctx.new_page()
        popup.set_viewport_size({"width": 312, "height": 470})
        popup.goto(f"chrome-extension://{ext_id}/popup.html")
        popup.wait_for_timeout(600)
        status = popup.inner_text("#statusTitle")
        check("popup shows live count", "2" in status, status)
        check("popup: 2 red lamps", popup.locator(".lamp.red").count() == 2)
        empty = popup.evaluate("() => [...document.querySelectorAll('[data-i18n]')].filter(e => !e.textContent.trim()).map(e => e.dataset.i18n)")
        check("popup: every label translated", empty == [], str(empty))
        popup.screenshot(path=f"{SHOTS}/popup_live_ko.png")
        popup.click("label[for=opt-title]")
        popup.wait_for_timeout(200)
        check("popup toggle saves", sw.evaluate("() => chrome.storage.sync.get('title')") == {"title": False})
        popup.click("label[for=opt-title]")
        before = len(created())
        popup.click("#test")
        popup.wait_for_timeout(800)
        check("test button sends an alert", len(created()) == before + 1)
        check("test button confirms", len(popup.inner_text("#note")) > 0, popup.inner_text("#note"))
        STATE["live1"]["status"] = "completed"
        STATE["live2"]["status"] = "completed"
        page.wait_for_timeout(4500)
        popup.reload()
        popup.wait_for_timeout(600)
        check("popup idle state with green lamp", popup.locator(".lamp.done").count() == 1, popup.inner_text("#statusTitle"))
        popup.screenshot(path=f"{SHOTS}/popup_idle_ko.png")

        # 11. settings page
        opts = ctx.new_page()
        opts.set_viewport_size({"width": 1280, "height": 900})
        opts.goto(f"chrome-extension://{ext_id}/options.html?welcome=1")
        opts.wait_for_timeout(600)
        check("settings page in Korean (auto)", opts.inner_text("h1") == "환경설정", opts.inner_text("h1"))
        opts.screenshot(path=f"{SHOTS}/options_welcome_ko.png", full_page=True)
        n_opts = opts.locator("#lang option").count()
        check("language list: auto + 10 languages", n_opts == 11, str(n_opts))
        for code, heading in [("en", "Settings"), ("ja", "設定"), ("zh_CN", "设置"), ("zh_TW", "設定"),
                              ("fr", "Paramètres"), ("es", "Ajustes"), ("de", "Einstellungen"),
                              ("it", "Impostazioni"), ("pt_BR", "Configurações")]:
            opts.select_option("#lang", code)
            opts.wait_for_timeout(300)
            check(f"settings switches to {code}", opts.inner_text("h1") == heading, opts.inner_text("h1"))
            empty = opts.evaluate("() => [...document.querySelectorAll('[data-i18n]')].filter(e => !e.textContent.trim()).map(e => e.dataset.i18n)")
            if empty:
                check(f"{code}: every label translated", False, str(empty))
        opts.select_option("#lang", "en")
        opts.wait_for_timeout(300)
        opts.screenshot(path=f"{SHOTS}/options_welcome_en.png", full_page=True)
        opts.goto(f"chrome-extension://{ext_id}/options.html")
        opts.wait_for_timeout(500)
        check("welcome block hidden on normal visits", not opts.locator("#welcome").is_visible())
        opts.select_option("#lang", "auto")
        opts.wait_for_timeout(300)

        ctx.close()
    shutil.rmtree(profile, ignore_errors=True)
    failed = [r for r in results if not r[1]]
    print(f"\n{len(results) - len(failed)}/{len(results)} passed")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
