"""Installs the extension while a Higgsfield tab is already open (the real-world case)."""
import os
import json, sys, tempfile, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import test_extension as T
from playwright.sync_api import sync_playwright

EXT = sys.argv[1]
ok_all = True
def check(name, ok, detail=""):
    global ok_all
    ok_all &= bool(ok)
    print(("PASS " if ok else "FAIL ") + name + (f"  [{detail}]" if detail else ""))

with sync_playwright() as p:
    ctx = p.chromium.launch_persistent_context(tempfile.mkdtemp(), executable_path="/usr/bin/google-chrome", headless=True,
        args=["--headless=new", "--enable-unsafe-extension-debugging", "--lang=ko"], ignore_default_args=["--disable-extensions"])
    ctx.route("https://higgsfield.ai/**", lambda r: r.fulfill(status=200, content_type="text/html", body=T.PAGE))
    ctx.route(T.API + "/**", T.handle_api)
    page = ctx.new_page()
    page.goto("https://higgsfield.ai/ko/generate/already-open")
    T.STATE["job-x"] = {"status": "in_progress", "job_set_type": "seedance_2_5"}
    page.wait_for_timeout(1000)
    check("before install: no extension in the tab", page.evaluate("() => !window.__hfNotifierHooked"))

    cdp = ctx.browser.new_browser_cdp_session() if ctx.browser else None
    if cdp is None:
        # persistent contexts expose the browser session through a page target
        cdp = ctx.new_cdp_session(page)
    ext_id = cdp.send("Extensions.loadUnpacked", {"path": EXT})["id"]
    check("extension installed via CDP", bool(ext_id), ext_id)
    page.wait_for_timeout(2500)
    check("already-open tab attached without refresh", page.evaluate("() => !!window.__hfNotifierHooked"))
    ext = ctx.new_page()
    ext.goto(f"chrome-extension://{ext_id}/options.html")
    ext.wait_for_timeout(800)
    tabs = ext.evaluate("() => chrome.storage.session.get('hfTabs').then(r => r.hfTabs)")
    check("tab shows up as watched, 1 job generating", bool(tabs) and 1 in tabs.values(), str(tabs))
    T.STATE["job-x"]["status"] = "completed"
    page.wait_for_timeout(4500)
    n = ext.evaluate("() => chrome.notifications.getAll().then(a => Object.values(a).length)")
    check("job started before install still alerts when done", n == 1, str(n))
    # popup safety net does not double-inject
    ext.evaluate("() => chrome.runtime.sendMessage({kind:'attach'})")
    page.wait_for_timeout(500)
    ext.evaluate("() => chrome.notifications.getAll().then(a => Promise.all(Object.keys(a).map(id => chrome.notifications.clear(id))))")
    T.STATE["job-y"] = {"status": "in_progress", "job_set_type": "nano_banana_2"}
    page.wait_for_timeout(1200)
    T.STATE["job-y"]["status"] = "completed"
    page.wait_for_timeout(4500)
    n = ext.evaluate("() => chrome.notifications.getAll().then(a => Object.values(a).length)")
    check("re-attach from popup causes no duplicate alerts", n == 1, str(n))
    ctx.close()
print("ALL PASS" if ok_all else "SOME FAILED")
