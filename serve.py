#!/usr/bin/env python3
"""The dashboard server. It listens on this computer only (127.0.0.1) and needs nothing but Python 3.9+.

    python3 serve.py --demo       a made-up company with 25 agents, to look around
    python3 serve.py              your own agents, from agents.json
    options: --port 8765  --config path/to/agents.json  --open (opens your browser)
"""
import argparse
import http.server
import json
import mimetypes
import os
import subprocess
import sys
import threading
import time
import urllib.parse
import webbrowser

import config

WEB = os.path.join(config.HERE, "web")
IDLE_S = 45                                                   # live readers stop this long after the Live house was last open


def log(*a):
    print(time.strftime("%H:%M:%S"), *a, flush=True)


class Collector:
    """Reads the run logs every few minutes, and at once when you press Refresh."""

    def __init__(self):
        self.lock, self.wake, self.running, self.error = threading.Lock(), threading.Event(), False, None

    def once(self):
        import collect
        with self.lock:
            self.running = True
            try:
                t0 = time.time()
                d, _ = collect.refresh()
                self.error = None
                log("collected: %d runs, %d agents, %.1f s" % (d["run_count"], len(d["agents"]), time.time() - t0))
                return d["refresh_minutes"]
            except config.ConfigError as e:
                self.error = str(e)
            except Exception as e:
                self.error = "%s: %s" % (type(e).__name__, e)
            finally:
                self.running = False
            log("collecting failed:", self.error)
            return 1

    def loop(self):
        while True:
            minutes = self.once()
            self.wake.wait(minutes * 60)
            self.wake.clear()


class Live:
    """One long-running reader per machine, started when the Live house is opened and stopped soon after it is closed."""

    def __init__(self):
        self.lock, self.asked, self.version = threading.Lock(), 0.0, 0
        self.state, self.threads = {}, {}

    def touch(self):
        self.asked = time.time()
        for m in config.load()["machines"]:
            with self.lock:
                t = self.threads.get(m["id"])
                if not t or not t.is_alive():
                    self.state.setdefault(m["id"], {"name": m["name"], "fast": None, "slow": None, "docs": {}, "error": None})
                    self.threads[m["id"]] = t = threading.Thread(target=self.follow, args=(m,), daemon=True)
                    t.start()

    def follow(self, m):
        st = self.state[m["id"]]
        while time.time() - self.asked < IDLE_S:
            c = config.load()
            cmd, src = config.command(m, config.probe_args(c, m, "live", every=c.get("live_seconds") or 4, slow_every=c.get("slow_seconds") or 60))
            p = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
            threading.Thread(target=self.stop_when_idle, args=(p, os.path.getmtime(config.path())), daemon=True).start()
            try:
                p.stdin.write(src)
                p.stdin.close()
                for line in p.stdout:
                    o = json.loads(line)
                    with self.lock:
                        st[o["k"]] = o["docs"] if o["k"] == "docs" else o
                        st["error"] = None
                        self.version += o["k"] != "fast"
            except (OSError, ValueError) as e:
                st["error"] = str(e)[:200]
            p.kill()
            msg = p.stderr.read().decode("utf-8", "replace").strip().splitlines()
            p.wait()
            if msg and time.time() - self.asked < IDLE_S:
                st["error"] = msg[-1][:200]
                time.sleep(5)

    def stop_when_idle(self, p, config_mtime):
        while p.poll() is None:
            changed = os.path.exists(config.path()) and os.path.getmtime(config.path()) != config_mtime
            if changed or time.time() - self.asked > IDLE_S:
                return p.kill()
            time.sleep(1)

    def view(self, version):
        out = {"now": time.time(), "runs": {}, "jobs": {}, "machines": {}, "slow_v": self.version}
        slow = {"talk": [], "need": [], "todo": [], "last": {}, "docs": []}
        with self.lock:
            for mid, s in self.state.items():
                f = s["fast"] or {}
                out["runs"].update(f.get("runs") or {})
                out["jobs"].update(f.get("jobs") or {})
                out["machines"][mid] = {"name": s["name"], "at": f.get("now"), "error": s["error"]}
                for k in ("talk", "need", "todo"):
                    slow[k] += (s["slow"] or {}).get(k) or []
                slow["last"].update((s["slow"] or {}).get("last") or {})
                slow["docs"] += list(s["docs"])
        slow["talk"].sort(key=lambda x: x["t"])
        if str(version) != str(self.version):
            out["slow"] = slow
        return out

    def docs(self, key):
        with self.lock:
            return next((s["docs"][key] for s in self.state.values() if key in s["docs"]), [])


COLLECTOR, LIVE = Collector(), Live()


def on_machine(mode, item, **more):
    """Runs probe.py in `detail` or `answer` mode for one request. item = "Team/agent|file.md"."""
    key, _, file = str(item).partition("|")
    c = config.load()
    a = next((a for a in c["agents"] if a["key"] == key and a.get("inbox")), None)
    if not a or not file.endswith(".md") or "/" in file or "\\" in file:
        return {"ok": False, "error": "No such request."}
    m = next(m for m in c["machines"] if m["id"] == a["machine"])
    try:
        return config.run_probe(m, config.probe_args(c, m, mode, [a], file=file, **more), 30)
    except (RuntimeError, ValueError, subprocess.SubprocessError) as e:
        return {"ok": False, "error": "%s didn't answer: %s" % (m["name"], str(e)[:160])}


def act(body):
    r = on_machine("answer", body.get("id"), verb=body.get("verb"), note=body.get("note"))
    with open(os.path.join(config.data_dir(), "actions.jsonl"), "a", encoding="utf-8") as f:
        f.write(json.dumps({"at": time.strftime("%Y-%m-%dT%H:%M:%S"), "id": body.get("id"), "verb": body.get("verb"), "note": body.get("note"), "ok": r.get("ok"), "error": r.get("error")}, ensure_ascii=False) + "\n")
    return r


class Handler(http.server.BaseHTTPRequestHandler):
    server_version, sys_version, protocol_version = "agent-dashboard", "", "HTTP/1.1"

    def log_message(self, *a):
        pass

    def send(self, code, body, ctype="application/json"):
        body = body if isinstance(body, bytes) else json.dumps(body, separators=(",", ":")).encode()
        self.send_response(code)
        for k, v in (("Content-Type", ctype), ("Content-Length", str(len(body))), ("Cache-Control", "no-store"), ("X-Content-Type-Options", "nosniff"),
                     ("X-Frame-Options", "DENY"), ("Referrer-Policy", "no-referrer"),
                     ("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'")):
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def local(self):
        """Only this computer's own address may be used, so a web page elsewhere can't reach the dashboard through your browser."""
        return self.headers.get("Host") in ("127.0.0.1:%d" % self.server.server_port, "localhost:%d" % self.server.server_port)

    def do_GET(self):
        if not self.local():
            return self.send(403, {"error": "local use only"})
        u = urllib.parse.urlsplit(self.path)
        q = {k: v[0] for k, v in urllib.parse.parse_qs(u.query).items()}
        try:
            if u.path == "/data.json":
                p = os.path.join(config.data_dir(), "data.json")
                if not os.path.exists(p):
                    return self.send(503, {"error": COLLECTOR.error or "Reading your agents' logs for the first time…"})
                with open(p, "rb") as f:
                    return self.send(200, f.read())
            if u.path == "/live.json":
                LIVE.touch()
                return self.send(200, LIVE.view(q.get("v")))
            if u.path == "/doc.json":
                return self.send(200, LIVE.docs(q.get("agent")))
            if u.path == "/item.json":
                return self.send(200, on_machine("detail", q.get("id")))
            if u.path == "/status":
                return self.send(200, {"running": COLLECTOR.running, "error": COLLECTOR.error})
        except config.ConfigError as e:
            return self.send(503, {"error": str(e)})
        name = {"/": "index.html"}.get(u.path, u.path[1:])
        if name in os.listdir(WEB):                           # only the files in web/, never a path
            with open(os.path.join(WEB, name), "rb") as f:
                return self.send(200, f.read(), (mimetypes.guess_type(name)[0] or "application/octet-stream") + "; charset=utf-8")
        self.send(404, {"error": "not found"})

    do_HEAD = do_GET

    def do_POST(self):
        size = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(size) if size <= 20000 else b""
        origin = self.headers.get("Origin")
        if not self.local() or self.headers.get("X-Dashboard") != "1" or (origin and origin != "http://" + self.headers["Host"]) or size > 20000:
            self.close_connection = True
            return self.send(403, {"ok": False, "error": "refused"})
        if self.path == "/refresh":
            COLLECTOR.running = True
            COLLECTOR.wake.set()
            return self.send(200, {"ok": True})
        if self.path == "/act":
            try:
                return self.send(200, act(json.loads(body)))
            except (ValueError, AttributeError):
                return self.send(400, {"ok": False, "error": "bad request"})
            except config.ConfigError as e:
                return self.send(503, {"ok": False, "error": str(e)})
        self.send(404, {"ok": False, "error": "not found"})


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--demo", action="store_true", help="show made-up agents")
    p.add_argument("--port", type=int, default=int(os.environ.get("AGENT_DASHBOARD_PORT") or 8765))
    p.add_argument("--config", help="path to agents.json")
    p.add_argument("--open", action="store_true", help="open the page in your browser")
    a = p.parse_args()
    if a.config:
        os.environ["AGENT_DASHBOARD_CONFIG"] = a.config
    if a.demo:
        import demo
        os.environ["AGENT_DASHBOARD_CONFIG"] = demo.build()
        threading.Thread(target=demo.keep_moving, daemon=True).start()
    try:
        c = config.load()
    except config.ConfigError as e:
        sys.exit(str(e))
    try:
        srv = http.server.ThreadingHTTPServer(("127.0.0.1", a.port), Handler)
    except OSError as e:
        sys.exit("Port %d can't be used (%s). Try another: python3 serve.py --port %d" % (a.port, e.strerror, a.port + 1))
    threading.Thread(target=COLLECTOR.loop, daemon=True).start()
    url = "http://127.0.0.1:%d" % a.port
    log("%d agents from %s" % (len(c["agents"]), config.path()))
    log("open %s   (Ctrl+C stops it)" % url)
    if a.open:
        webbrowser.open(url)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print()


if __name__ == "__main__":
    main()
