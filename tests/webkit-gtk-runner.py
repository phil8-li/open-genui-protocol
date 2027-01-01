#!/usr/bin/env python3
"""
Native WebKitGTK 4.1 runner for cross-browser verification on Linux hosts where
Playwright WebKit binaries cannot launch.

Provides real trusted browser IME composition via a WebKit2.InputMethodContext
subclass (preedit-started / preedit-changed / committed / preedit-finished).

Reads a JSON specification from stdin:
  {
    "width": 1280,
    "height": 900,
    "timeoutSec": 90,
    "jobs": [
      {
        "name": "replay",
        "url": "http://127.0.0.1:.../replay.html",
        "waitScript": "...",
        "steps": [
          { "op": "screenshot", "path": "..." },
          { "op": "eval", "script": "...", "saveAs": "result" },
          { "op": "imeStart" },
          { "op": "imePreedit", "text": "にほんご" },
          { "op": "imeCommit", "text": "日本語" },
          { "op": "wait", "ms": 2300 }
        ]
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


class ScriptedIMContext(WebKit2.InputMethodContext):
    """Drives real trusted WebKit IME events through WebKit2.InputMethodContext."""

    def __init__(self):
        super().__init__()
        self._preedit = ""
        self._cursor = 0

    def do_get_preedit(self):
        return (self._preedit, [], self._cursor)

    def start_preedit(self):
        self._preedit = ""
        self._cursor = 0
        self.emit("preedit-started")

    def set_preedit(self, text, cursor=None):
        self._preedit = text
        self._cursor = len(text) if cursor is None else int(cursor)
        self.emit("preedit-changed")

    def commit(self, text):
        self._preedit = ""
        self._cursor = 0
        self.emit("committed", text)
        self.emit("preedit-finished")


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

    im_ctx = ScriptedIMContext()
    win = Gtk.OffscreenWindow()
    win.set_default_size(width, height)
    wv = WebKit2.WebView.new_with_user_content_manager(ucm)
    wv.set_size_request(width, height)
    wv.set_input_method_context(im_ctx)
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

    def on_resource_started(_view, resource, _request):
        def on_response(res, _pspec):
            resp = res.get_response()
            if resp is not None:
                code = resp.get_status_code()
                if code >= 400:
                    state["httpErrors"].append(f"HTTP {code} {resp.get_uri()}")

        resource.connect("notify::response", on_response)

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

    def complete_job(job, ok, value, error=None):
        def after_errors(err_res):
            err_val = err_res.get("value") if err_res.get("ok") else {}
            if state["userAgent"] is None and isinstance(err_val, dict):
                state["userAgent"] = err_val.get("ua")
            state["results"].append({
                "name": job["name"],
                "ok": ok,
                "value": value,
                "error": error,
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

    def run_current_job():
        job = jobs[state["index"]]
        steps = list(job.get("steps", []))
        if not steps:
            if job.get("screenshotPath"):
                steps.append({"op": "screenshot", "path": job["screenshotPath"]})
            if job.get("script"):
                steps.append({"op": "eval", "script": job["script"]})

        saved = {}
        last_val = [None]

        def run_step(idx):
            if idx >= len(steps):
                complete_job(job, True, saved if saved else last_val[0])
                return
            step = steps[idx]
            op = step.get("op")

            if op == "eval":
                def after_eval(res):
                    if not res.get("ok"):
                        complete_job(job, False, saved if saved else None, res.get("error"))
                        return
                    last_val[0] = res.get("value")
                    if step.get("saveAs"):
                        saved[step["saveAs"]] = res.get("value")
                    run_step(idx + 1)

                eval_async(step["script"], after_eval)
            elif op == "imeStart":
                im_ctx.start_preedit()
                GLib.timeout_add(30, lambda: (run_step(idx + 1), False)[1])
            elif op == "imePreedit":
                im_ctx.set_preedit(step.get("text", ""), step.get("cursor"))
                GLib.timeout_add(30, lambda: (run_step(idx + 1), False)[1])
            elif op == "imeCommit":
                im_ctx.commit(step.get("text", ""))
                GLib.timeout_add(50, lambda: (run_step(idx + 1), False)[1])
            elif op == "wait":
                GLib.timeout_add(int(step.get("ms", 50)), lambda: (run_step(idx + 1), False)[1])
            elif op == "screenshot":
                path = step.get("path")
                if not path:
                    run_step(idx + 1)
                    return
                os.makedirs(os.path.dirname(path), exist_ok=True)

                def after_paint():
                    def on_snap(view, res):
                        try:
                            surf = view.get_snapshot_finish(res)
                            surf.write_to_png(path)
                        except Exception as exc:
                            state["httpErrors"].append(f"Snapshot error: {exc}")
                        run_step(idx + 1)

                    wv.get_snapshot(
                        WebKit2.SnapshotRegion.FULL_DOCUMENT,
                        WebKit2.SnapshotOptions.NONE,
                        None,
                        on_snap,
                    )
                    return False

                GLib.timeout_add(150, after_paint)
            else:
                complete_job(job, False, None, f"Unknown step op: {op}")

        def after_ready(ready_res):
            if not ready_res.get("ok"):
                complete_job(job, False, None, ready_res.get("error"))
                return
            run_step(0)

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
