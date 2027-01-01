#!/usr/bin/env python3
"""
Native WebKitGTK 4.1 runner for cross-browser verification on Linux hosts where
cached Playwright WebKit binaries link an older ICU library.

Reads a JSON job specification from stdin:
  {
    "width": 1280,
    "height": 900,
    "jobs": [
      {
        "name": "replay",
        "url": "http://127.0.0.1:.../replay.html",
        "waitScript": "...",          # optional async JS body returning truthy when ready
        "screenshotPath": "...",      # optional full-document PNG output path
        "script": "..."               # async JS function body returning JSON-serializable value
      }
    ]
  }

Writes a single JSON object to stdout with engine version, userAgent, and per-job results.
"""
import json
import os
import sys
import traceback

import gi

gi.require_version("Gtk", "3.0")
gi.require_version("WebKit2", "4.1")
from gi.repository import GLib, Gtk, WebKit2


HOOK_SCRIPT = """
(() => {
  window.__wkErrors = [];
  window.__wkConsoleErrors = [];
  window.addEventListener("error", (ev) => {
    window.__wkErrors.push(ev.message || String(ev.error || "window error"));
  });
  window.addEventListener("unhandledrejection", (ev) => {
    window.__wkErrors.push("UnhandledRejection: " + String(ev.reason));
  });
  const origErr = console.error.bind(console);
  console.error = (...args) => {
    window.__wkConsoleErrors.push(args.map((a) => (typeof a === "string" ? a : String(a))).join(" "));
    origErr(...args);
  };
})();
"""


def main():
    spec = json.loads(sys.stdin.read())
    width = int(spec.get("width", 1280))
    height = int(spec.get("height", 900))
    jobs = spec.get("jobs", [])
    timeout_sec = int(spec.get("timeoutSec", 90))

    version = (
        f"{WebKit2.get_major_version()}."
        f"{WebKit2.get_minor_version()}."
        f"{WebKit2.get_micro_version()}"
    )

    ucm = WebKit2.UserContentManager()
    ucm.add_script(
        WebKit2.UserScript(
            HOOK_SCRIPT,
            WebKit2.UserContentInjectedFrames.TOP_FRAME,
            WebKit2.UserScriptInjectionTime.START,
            None,
            None,
        )
    )

    win = Gtk.OffscreenWindow()
    win.set_default_size(width, height)
    wv = WebKit2.WebView.new_with_user_content_manager(ucm)
    wv.set_size_request(width, height)
    settings = wv.get_settings()
    settings.set_enable_write_console_messages_to_stdout(False)
    settings.set_javascript_can_access_clipboard(True)
    settings.set_allow_file_access_from_file_urls(False)
    win.add(wv)
    win.show_all()

    state = {
        "index": -1,
        "userAgent": None,
        "results": [],
        "httpErrors": [],
        "loadError": None,
        "done": False,
    }

    def finish(fatal=None):
        if state["done"]:
            return
        state["done"] = True
        payload = {
            "engine": "webkit-gtk",
            "version": version,
            "userAgent": state["userAgent"],
            "results": state["results"],
            "fatal": fatal,
        }
        sys.stdout.write(json.dumps(payload))
        sys.stdout.flush()
        Gtk.main_quit()

    def on_resource_started(_view, _resource, request):
        def on_response(res, _pspec):
            resp = res.get_response()
            if resp is not None:
                code = resp.get_status_code()
                if code >= 400:
                    state["httpErrors"].append(f"HTTP {code} {resp.get_uri()}")

        _resource.connect("notify::response", on_response)

    def on_load_failed(_view, _event, uri, error):
        state["loadError"] = f"Load failed for {uri}: {error}"
        return False

    wv.connect("resource-load-started", on_resource_started)
    wv.connect("load-failed", on_load_failed)

    def eval_async(js_body, callback):
        wrapped = (
            "return await (async () => {\n"
            + js_body
            + "\n})().then("
            "  (value) => JSON.stringify({ ok: true, value }),"
            "  (err) => JSON.stringify({ ok: false, error: err && err.stack ? String(err.stack) : String(err) })"
            ");"
        )

        def on_done(view, res):
            try:
                val = view.call_async_javascript_function_finish(res)
                raw = val.to_string() if val is not None else '{"ok":false,"error":"null js result"}'
                callback(json.loads(raw))
            except Exception as exc:
                callback({"ok": False, "error": f"WebKit JS error: {exc}"})

        wv.call_async_javascript_function(wrapped, -1, None, None, None, None, on_done)

    def start_next():
        state["index"] += 1
        if state["index"] >= len(jobs):
            finish()
            return
        job = jobs[state["index"]]
        state["httpErrors"] = []
        state["loadError"] = None
        wv.load_uri(job["url"])

    def run_current_job():
        job = jobs[state["index"]]

        def after_ready(ready_res):
            if not ready_res.get("ok"):
                state["results"].append({
                    "name": job["name"],
                    "ok": False,
                    "error": ready_res.get("error"),
                    "httpErrors": list(state["httpErrors"]),
                })
                start_next()
                return

            def capture_and_run():
                def after_script(script_res):
                    def after_errors(err_res):
                        err_val = err_res.get("value") if err_res.get("ok") else {}
                        if state["userAgent"] is None and isinstance(err_val, dict):
                            state["userAgent"] = err_val.get("ua")
                        state["results"].append({
                            "name": job["name"],
                            "ok": bool(script_res.get("ok")),
                            "value": script_res.get("value"),
                            "error": script_res.get("error"),
                            "pageErrors": err_val.get("pageErrors", []) if isinstance(err_val, dict) else [],
                            "consoleErrors": err_val.get("consoleErrors", []) if isinstance(err_val, dict) else [],
                            "httpErrors": list(state["httpErrors"]),
                            "loadError": state["loadError"],
                        })
                        start_next()

                    eval_async(
                        "return { ua: navigator.userAgent, pageErrors: window.__wkErrors || [], consoleErrors: window.__wkConsoleErrors || [] };",
                        after_errors,
                    )

                if job.get("script"):
                    eval_async(job["script"], after_script)
                else:
                    after_script({"ok": True, "value": None})

            screenshot_path = job.get("screenshotPath")
            if screenshot_path:
                os.makedirs(os.path.dirname(screenshot_path), exist_ok=True)

                def after_paint():
                    def on_snap(view, res):
                        try:
                            surf = view.get_snapshot_finish(res)
                            surf.write_to_png(screenshot_path)
                        except Exception as exc:
                            state["httpErrors"].append(f"Snapshot error: {exc}")
                        capture_and_run()

                    wv.get_snapshot(
                        WebKit2.SnapshotRegion.FULL_DOCUMENT,
                        WebKit2.SnapshotOptions.NONE,
                        None,
                        on_snap,
                    )
                    return False

                GLib.timeout_add(150, after_paint)
            else:
                capture_and_run()

        if job.get("waitScript"):
            eval_async(job["waitScript"], after_ready)
        else:
            after_ready({"ok": True, "value": True})

    def on_load_changed(_view, event):
        if event != WebKit2.LoadEvent.FINISHED:
            return
        if state["index"] < 0 or state["index"] >= len(jobs):
            return
        if state["loadError"]:
            job = jobs[state["index"]]
            state["results"].append({
                "name": job["name"],
                "ok": False,
                "error": state["loadError"],
                "httpErrors": list(state["httpErrors"]),
            })
            start_next()
            return
        GLib.idle_add(lambda: (run_current_job(), False)[1])

    wv.connect("load-changed", on_load_changed)
    GLib.timeout_add_seconds(timeout_sec, lambda: (finish(f"Timed out after {timeout_sec}s"), False)[1])
    GLib.idle_add(lambda: (start_next(), False)[1])
    Gtk.main()


if __name__ == "__main__":
    try:
        main()
    except Exception:
        sys.stdout.write(json.dumps({"engine": "webkit-gtk", "fatal": traceback.format_exc(), "results": []}))
        sys.stdout.flush()
        sys.exit(1)
