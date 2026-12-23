#!/usr/bin/env python3
"""Reads agent logs on ONE machine and prints JSON. The dashboard runs it locally, or sends it over ssh on stdin,
so nothing has to be installed on the other machines (Python 3.9+ is enough).

    python3 probe.py '<json args>'          args = {"mode": ..., "machine": ..., "agents": [...]}

Modes
  collect   every run log changed since `since`: when, how long, model, tokens, cost, rate limits, result
  live      one JSON object per line until the connection closes:
              {"k":"fast"}  every few seconds: which agents have an unfinished run, and its latest steps
              {"k":"slow"}  every minute: hand-offs, requests waiting for you, to-dos, last finished run
              {"k":"docs"}  at the start and every 30 minutes: each agent's instruction files
  detail    the full text of one request in an agent's inbox
  answer    writes your answer next to that request. This is the ONLY thing this program ever writes.

It never reads login files or process environments, and it masks text that looks like a token or a key.
"""
import calendar
import collections
import glob
import json
import os
import platform
import re
import subprocess
import sys
import time

ERR = []
DAY = 86400
NAME_TS = re.compile(r"(\d{8})-(\d{6})")
SECRET_RE = re.compile(
    r"(sk-[A-Za-z0-9_-]{16,}|\b\d{6,}:[A-Za-z0-9_-]{30,}\b|\bgh[pousr]_[A-Za-z0-9]{20,}|\bgithub_pat_\w{20,}|\bAIza[\w-]{30,}"
    r"|\bAKIA[0-9A-Z]{16}\b|\bxox[abprs]-[\w-]{10,}|\beyJ[\w-]{20,}(?:\.[\w-]+)*|(?i:bearer\s+)[\w.-]{16,}"
    r"|(?i:\b[\w-]*(?:token|api[_-]?key|secret|password|passwd)\b\s*[=:]\s*)[\"']?[^\s\"'<>{}()|,;]{8,}"
    r"|\b(?=\w*\d)(?=\w*[A-Z])(?=\w*[a-z])[A-Za-z0-9_]{36,}\b)")


def redact(s):
    return SECRET_RE.sub("<hidden>", s)


def clip(s, n=220):
    s = redact(" ".join(str(s or "").replace("**", "").replace("`", "").split()))
    return s if len(s) <= n else s[: n - 1].rstrip() + "…"


def err(where, e):
    ERR.append("%s: %s" % (where, str(e)[:160]))


def full(p):
    return os.path.expanduser(str(p))


def as_list(x):
    return x if isinstance(x, list) else [x] if x else []


def base(p):
    return os.path.basename(str(p or "").rstrip("/")) or str(p or "")


def ts(s):
    """ISO time or epoch number -> epoch. 'Z' or an offset is respected; without one it is this machine's local time."""
    if s is None or s == "":
        return None
    if isinstance(s, (int, float)):
        return float(s) / (1000 if s > 1e11 else 1)
    s = str(s)
    try:
        t = time.strptime(s[:19].replace(" ", "T"), "%Y-%m-%dT%H:%M:%S")
    except ValueError:
        return None
    rest = s[19:]
    m = re.search(r"([+-])(\d\d):?(\d\d)$", rest)
    if m:
        off = (int(m.group(2)) * 3600 + int(m.group(3)) * 60) * (1 if m.group(1) == "+" else -1)
        return calendar.timegm(t) - off
    return calendar.timegm(t) if rest.endswith("Z") else time.mktime(t)


# ------------------------------------------------------------------ what one tool call means, in plain words
TALK_CMD = re.compile(r"\b(gh (?:pr|issue) (?:comment|create|edit)|notify|slack|telegram|sendmail|mail -s|reply|handoffs?\.jsonl)\b", re.I)
VERDICT_CMD = re.compile(r"\b(gh pr review|verdict|--approve|--request-changes)\b", re.I)
TEST_CMD = re.compile(r"\b(npm (?:run )?(?:test|lint)|pnpm test|yarn test|pytest|unittest|go test|cargo test|make (?:test|check)|vitest|jest|eslint|ruff|mypy|tsc)\b", re.I)
WEB_CMD = re.compile(r"\b(curl|wget|https?://)", re.I)
READ_CMD = re.compile(r"^\s*(?:cd [^&;]+(?:&&|;)\s*)?(ls|cat|head|tail|grep|rg|find|wc|sed -n|awk|diff|jq|file|stat|du|tree|echo|date|git (?:log|status|diff|show|blame)|gh \w+ (?:view|list))\b")


def step_of(name, inp):
    """(kind, plain words) for one tool call. Kinds: web read build test talk verdict helper plan tool."""
    inp = inp if isinstance(inp, dict) else {}
    if name in ("WebFetch", "WebSearch"):
        q = inp.get("query") or re.sub(r"^https?://(www\.)?", "", str(inp.get("url") or ""))
        return "web", ("Searching the web: " if name == "WebSearch" else "Reading a web page: ") + str(q)
    if name in ("Read", "NotebookRead"):
        return "read", "Reading " + base(inp.get("file_path"))
    if name in ("Grep", "Glob"):
        return "read", "Looking for “%s”" % str(inp.get("pattern"))[:80]
    if name in ("Write", "Edit", "MultiEdit", "NotebookEdit"):
        return "build", ("Writing " if name == "Write" else "Editing ") + base(inp.get("file_path") or inp.get("notebook_path"))
    if name in ("Agent", "Task"):
        return "helper", "Briefing a helper: " + str(inp.get("description") or inp.get("subagent_type") or "")
    if name in ("TodoWrite", "TaskCreate", "TaskUpdate"):
        return "plan", "Updating its to-do list"
    if name == "Bash":
        c, d = str(inp.get("command") or ""), str(inp.get("description") or "")
        d = d or "Running: " + c[:110]
        for kind, rx in (("verdict", VERDICT_CMD), ("test", TEST_CMD), ("read", READ_CMD), ("talk", TALK_CMD), ("web", WEB_CMD)):
            if rx.search(c):
                return kind, d
        return "build", d
    if name.startswith("mcp__"):
        parts = name.split("__")
        return "tool", "Using %s: %s" % (parts[1].replace("_", " "), parts[-1].replace("_", " "))
    return "tool", "Using " + name


# ------------------------------------------------------------------ one run log
class Run:
    """One run log, read bit by bit as it grows. Four shapes are understood, told apart by their lines:

    stream      claude -p ... --output-format stream-json --verbose > run-YYYYMMDD-HHMMSS.jsonl
    json        claude -p ... --output-format json > run-YYYYMMDD-HHMMSS.json
    transcript  the session files Claude Code keeps itself: ~/.claude/projects/<folder>/*.jsonl
    plain       any other agent: {"type":"start"} / {"type":"step"} / {"type":"end"} lines (see README)
    """

    def __init__(self, path):
        self.path, self.off, self.buf = path, 0, b""
        self.fmt = self.model = self.cli = self.cost = self.turns = self.duration = self.result = None
        self.first = self.last = self.say = self.mtime = None
        self.done = self.error = self.limit_hit = self.api = False
        self.models, self.rate, self.usage, self.total = {}, {}, {}, None
        self.steps, self.kinds = collections.deque(maxlen=60), collections.Counter()
        self.files, self.pending, self.todos = collections.OrderedDict(), {}, []
        self.n = self.fails = self.ctx = self.helpers = 0

    def read(self):
        try:
            st = os.stat(self.path)
            if st.st_size < self.off:                         # replaced by a shorter file: start again
                self.__init__(self.path)
            self.mtime = st.st_mtime
            if st.st_size == self.off:
                return self
            with open(self.path, "rb") as f:
                f.seek(self.off)
                data = self.buf + f.read()
                self.off = f.tell()
        except OSError as e:
            err("run log", e)
            return self
        lines = data.split(b"\n")
        self.buf = lines.pop()
        if self.buf.strip()[-1:] in (b"}", b"]") and self.feed_raw(self.buf):    # a last line without a line break
            self.buf = b""
        for raw in lines:
            self.feed_raw(raw)
        return self

    def feed_raw(self, raw):
        if not raw.strip():
            return True
        try:
            d = json.loads(raw.decode("utf-8", "replace"))
        except ValueError:
            return False
        for x in d if isinstance(d, list) else [d]:
            if isinstance(x, dict):
                try:
                    self.feed(x)
                except (TypeError, ValueError, AttributeError, KeyError) as e:
                    err("line in " + base(self.path), repr(e))
        return True

    # -- lines
    def feed(self, d):
        kind, t = d.get("type"), ts(d.get("timestamp") if d.get("timestamp") is not None else d.get("time"))
        if t:
            self.first = min(self.first or t, t)
            self.last = max(self.last or t, t)
        if kind == "system" and d.get("subtype") == "init":
            self.fmt, self.done = "stream", False
            self.model, self.cli = d.get("model"), d.get("claude_code_version")
            self.api = d.get("apiKeySource") not in (None, "none")
        elif kind in ("assistant", "user"):
            self.message(d, t)
        elif kind == "rate_limit_event":
            self.limits(d.get("rate_limit_info") or {})
        elif kind == "result":
            self.finish(d)
        elif kind == "start":
            self.fmt, self.done, self.model = "plain", False, d.get("model")
        elif kind == "step":
            self.fmt = self.fmt or "plain"
            self.step(t, str(d.get("kind") or "work"), d.get("text"))
        elif kind == "end":
            self.fmt, self.done = "plain", True
            status = str(d.get("status") or "ok").lower()
            self.error, self.limit_hit = status != "ok", "limit" in status
            self.cost, self.result = d.get("cost_usd"), clip(d.get("summary"), 320)
            self.total = [d.get(k) or 0 for k in ("input_tokens", "output_tokens", "cache_read_tokens", "cache_write_tokens")]
            if d.get("model"):
                self.model = d["model"]

    def step(self, t, kind, text):
        self.n += 1
        self.kinds[kind] += 1
        self.steps.append({"t": t, "k": kind, "s": clip(text, 190)})
        return self.steps[-1]

    def message(self, d, t):
        self.fmt = self.fmt or ("transcript" if "sessionId" in d else "stream")
        m = d.get("message") or {}
        side = bool(d.get("isSidechain") or d.get("parent_tool_use_id"))        # a helper's own steps: count its tokens only
        if d["type"] == "assistant":
            u = m.get("usage") or {}
            if u:
                self.usage[m.get("id") or len(self.usage)] = [u.get(k) or 0 for k in (
                    "input_tokens", "output_tokens", "cache_read_input_tokens", "cache_creation_input_tokens")]
            if side:
                return
            self.model = m.get("model") or self.model
            if u:
                self.ctx = (u.get("input_tokens") or 0) + (u.get("cache_read_input_tokens") or 0) + (u.get("cache_creation_input_tokens") or 0)
            if self.fmt == "transcript":                      # a session file has no end line: a finished turn is its end
                self.done = m.get("stop_reason") == "end_turn"
        elif self.fmt == "transcript" and not side:
            self.done = False
        for b in m.get("content") if isinstance(m.get("content"), list) and not side else []:
            if not isinstance(b, dict):
                continue
            k = b.get("type")
            if k == "tool_use":
                inp = b.get("input") if isinstance(b.get("input"), dict) else {}
                kind, label = step_of(b.get("name") or "", inp)
                self.pending[b.get("id")] = self.step(t, kind, label)
                if kind == "build" and inp.get("file_path"):
                    self.files[base(inp["file_path"])] = t
                if kind == "helper":
                    self.helpers += 1
                if b.get("name") == "TodoWrite" and isinstance(inp.get("todos"), list):
                    self.todos = [{"s": clip(x.get("content"), 160), "st": x.get("status")} for x in inp["todos"][:25] if isinstance(x, dict)]
            elif k == "tool_result":
                s = self.pending.pop(b.get("tool_use_id"), None)
                if s is not None:
                    s["d"] = round((t or 0) - (s["t"] or 0), 1) if t and s["t"] else None
                    if b.get("is_error"):
                        s["bad"] = 1
                        self.fails += 1
            elif k == "text" and d["type"] == "assistant" and (b.get("text") or "").strip():
                self.say = clip(b["text"], 900)

    def limits(self, info):
        """Claude sends how full the 5-hour and weekly windows of the account are along with each run."""
        for k, w in (info.get("unifiedWindows") or {}).items():
            if k in ("five_hour", "seven_day") and isinstance(w, dict):
                self.rate[k], self.rate[k + "_reset"] = w.get("utilization"), w.get("resetsAt")
        k = info.get("rateLimitType")
        if k in ("five_hour", "seven_day") and self.rate.get(k) is None and info.get("utilization") is not None:
            self.rate[k], self.rate[k + "_reset"] = info["utilization"], info.get("resetsAt")

    def finish(self, d):
        self.fmt, self.done = self.fmt or "json", True
        self.cost, self.turns, self.error = d.get("total_cost_usd"), d.get("num_turns"), bool(d.get("is_error"))
        self.duration = (d.get("duration_ms") or 0) / 1000.0 or None
        mu = d.get("modelUsage") or {}
        if mu:
            self.models = {m: round(v.get("costUSD") or 0, 4) for m, v in mu.items()}
            self.total = [sum(v.get(k) or 0 for v in mu.values()) for k in (
                "inputTokens", "outputTokens", "cacheReadInputTokens", "cacheCreationInputTokens")]
            self.model = self.model or max(self.models, key=self.models.get)
        elif d.get("usage"):
            self.total = [d["usage"].get(k) or 0 for k in (
                "input_tokens", "output_tokens", "cache_read_input_tokens", "cache_creation_input_tokens")]
        txt = d.get("result") if isinstance(d.get("result"), str) else ""
        self.result = clip(txt, 320) or None
        self.limit_hit = self.error and bool(re.search(r"hit your .{0,12}limit|usage limit|limit reached", txt, re.I))

    # -- results
    def tokens(self):
        return self.total or [sum(x) for x in zip(*self.usage.values())] or [0, 0, 0, 0]

    def start(self):
        m = NAME_TS.search(base(self.path))
        if m:
            try:
                return time.mktime(time.strptime(m.group(1) + m.group(2), "%Y%m%d%H%M%S"))
            except ValueError:
                pass
        return self.first or (self.mtime or time.time()) - (self.duration or 0)

    def end(self):
        return max(self.start(), self.start() + self.duration if self.duration else self.last or self.mtime or 0)

    def record(self, private):
        """The line the history keeps about this run."""
        tin, tout, tcr, tcw = self.tokens()
        r = {"start": self.start(), "end": self.end(), "mtime": self.mtime, "fmt": self.fmt, "done": self.done, "model": self.model,
             "cost": self.cost, "tin": tin, "tout": tout, "tcr": tcr, "tcw": tcw, "is_error": self.error, "limit_hit": self.limit_hit,
             "api": self.api, "turns": self.turns, "steps": self.n, "result": None if private else self.result or clip(self.say, 320) or None}
        r.update(self.rate)
        return r

    def out(self, private, steps=30):
        """What the live view shows about this run."""
        st = [dict(x) for x in list(self.steps)[-steps:]]
        if private:
            st = [{"t": x["t"], "k": x["k"], "s": "", "d": x.get("d")} for x in st]
        return {"start": self.start(), "last": self.last or self.mtime, "steps": st, "waiting": bool(self.pending), "n": self.n, "fails": self.fails,
                "kinds": dict(self.kinds), "say": None if private else self.result if self.done and self.result else self.say,
                "model": self.model, "tout": self.tokens()[1], "ctx": self.ctx, "helpers": self.helpers,
                "todos": [] if private else self.todos, "files": [] if private else list(self.files)[-12:], "private": private}


def run_files(agent, since=0.0):
    """[(mtime, path)], newest first."""
    out = {}
    for pat in as_list(agent.get("runs")):
        for p in glob.glob(full(pat), recursive=True):
            try:
                st = os.stat(p)
            except OSError:
                continue
            if st.st_mtime >= since and st.st_size:
                out[p] = st.st_mtime
    return sorted(((m, p) for p, m in out.items()), reverse=True)


# ------------------------------------------------------------------ background jobs (launchd on a Mac, systemd on Linux)
def jobs(agents):
    out, labels = {}, {a["label"]: a["key"] for a in agents if a.get("label")}
    if not labels:
        return out
    try:
        if platform.system() == "Darwin":
            txt = subprocess.run(["launchctl", "list"], capture_output=True, text=True, timeout=15).stdout
            seen = {p[2]: p for p in (l.split("\t") for l in txt.splitlines()[1:]) if len(p) == 3}
            for label, key in labels.items():
                p = seen.get(label)
                out[key] = {"loaded": bool(p), "pid": int(p[0]) if p and p[0] != "-" else None,
                            "exit": int(p[1]) if p and p[1] != "-" else None}
        else:
            for label, key in labels.items():
                for scope in (["--user"], []):
                    txt = subprocess.run(["systemctl"] + scope + ["show", label, "-p", "LoadState", "-p", "ActiveState", "-p", "MainPID", "-p", "ExecMainStatus"],
                                         capture_output=True, text=True, timeout=15).stdout
                    v = dict(l.split("=", 1) for l in txt.splitlines() if "=" in l)
                    out[key] = {"loaded": v.get("LoadState") == "loaded", "pid": int(v.get("MainPID") or 0) or None,
                                "exit": int(v["ExecMainStatus"]) if v.get("ExecMainStatus", "").isdigit() else None}
                    if out[key]["loaded"]:
                        break
    except (OSError, ValueError, subprocess.SubprocessError) as e:
        err("background jobs", e)
    return out


def last_line(path):
    try:
        with open(full(path), "rb") as f:
            f.seek(0, 2)
            f.seek(max(0, f.tell() - 6000))
            lines = [l for l in f.read().decode("utf-8", "replace").splitlines() if l.strip()]
        return {"mtime": os.path.getmtime(full(path)), "line": clip(lines[-1], 300) if lines else ""}
    except OSError:
        return None


def collect(args):
    t0, out = time.time(), {"runs": [], "logs": {}}
    for a in args["agents"]:
        for _, p in run_files(a, 0 if a.get("new") else args.get("since") or 0):
            r = Run(p).read()
            if r.fmt:
                out["runs"].append(dict(r.record(bool(a.get("private"))), key="%s:%s" % (args["machine"], p), agent=a["key"]))
        if a.get("log"):
            x = last_line(a["log"])
            if x and a.get("private"):
                x["line"] = ""
            out["logs"][a["key"]] = x
    out.update(now=t0, jobs=jobs(args["agents"]), took=round(time.time() - t0, 2), errors=ERR[:20])
    return out


# ------------------------------------------------------------------ requests waiting for you
def answer_path(p):
    return p[:-3] + ".answer.json"


def read_json(p, default=None):
    try:
        with open(p, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return default


def requests(agent):
    """[(path, title, first paragraph, mtime, answer)] for every *.md in the agent's inbox folder, newest first."""
    out = []
    for p in glob.glob(os.path.join(full(agent["inbox"]), "*.md")):
        try:
            with open(p, encoding="utf-8", errors="replace") as f:
                lines = [l.strip() for l in f.read(20000).splitlines()]
            mt = os.path.getmtime(p)
        except OSError:
            continue
        lines = [l for l in lines if l]
        title = lines[0].lstrip("# ") if lines else base(p)
        body = next((l for l in lines[1:] if not l.startswith(("#", "|", "```"))), "")
        out.append((p, title, body, mt, read_json(answer_path(p))))
    return sorted(out, key=lambda x: -x[3])


def is_open(mt, answer):
    """A request waits for you until you answer it. If the agent rewrites it after that, it waits for you again."""
    return not answer or (ts(answer.get("at")) or 0) < mt - 1


def one_request(args):
    """The file named by the page, but only if it really is a request in that agent's own inbox."""
    a, name = args["agents"][0], str(args.get("file") or "")
    return next((r for r in requests(a) if base(r[0]) == name), None) if a.get("inbox") else None


def detail(args):
    r = one_request(args)
    if not r:
        return {"ok": False, "error": "That request is no longer there."}
    with open(r[0], encoding="utf-8", errors="replace") as f:
        text = f.read(60000)
    return {"ok": True, "text": redact(text), "mtime": r[3], "answer": r[4]}


VERBS = ("approve", "decline", "ask", "comment")


def answer(args):
    r, verb, note = one_request(args), args.get("verb"), str(args.get("note") or "").strip()[:4000]
    if verb not in VERBS:
        return {"ok": False, "error": "Unknown answer."}
    if not r:
        return {"ok": False, "error": "That request is no longer there."}
    if not is_open(r[3], r[4]) and r[4].get("answer") in ("approve", "decline"):
        return {"ok": False, "error": "You already answered this one (%s)." % r[4]["answer"]}
    old = r[4] or {}
    new = {"answer": verb, "note": note, "at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
           "earlier": (old.get("earlier") or []) + ([{k: old.get(k) for k in ("answer", "note", "at")}] if old.get("answer") else [])}
    p = answer_path(r[0])
    with open(p + ".tmp", "w", encoding="utf-8") as f:
        json.dump(new, f, indent=1, ensure_ascii=False)
    os.replace(p + ".tmp", p)
    return {"ok": True, "file": base(p)}


# ------------------------------------------------------------------ the live view
RUNS = {}


def run_of(path):
    if path not in RUNS:
        RUNS[path] = Run(path)
    return RUNS[path].read()


def fast(args):
    now, t0, stale, out = time.time(), time.time(), args.get("stale_s", 900), {}
    for a in args["agents"]:
        mine = [run_of(p) for _, p in run_files(a, now - stale)[:4]]
        mine = [r for r in mine if r.fmt and not r.done]
        if mine:
            out[a["key"]] = dict(mine[0].out(bool(a.get("private"))), more=len(mine) - 1)
    return {"k": "fast", "now": now, "runs": out, "jobs": jobs(args["agents"]), "took": round(time.time() - t0, 2)}


def handoffs(paths, since):
    out = []
    for path in paths:
        try:
            with open(full(path), encoding="utf-8", errors="replace") as f:
                lines = f.readlines()[-1500:]
        except OSError as e:
            err("handoffs", e)
            continue
        for l in lines:
            try:
                d = json.loads(l)
                t = ts(d.get("time") or d.get("timestamp"))
                if t and t >= since and d.get("from") and d.get("to"):
                    out.append({"t": t, "from": str(d["from"]), "to": str(d["to"]), "kind": str(d.get("kind") or "handoff"),
                                "text": clip(d.get("text"), 260), "item": clip(d.get("item"), 90)})
            except (ValueError, AttributeError):
                continue
    return out


def todo_boxes(path, n=10):
    try:
        with open(full(path), encoding="utf-8", errors="replace") as f:
            L = [re.sub(r"^\s*[-*] \[ \]\s*", "", l) for l in f if re.match(r"\s*[-*] \[ \] ", l)]
    except OSError:
        return []
    out = [{"s": clip(l, 170), "src": base(path)} for l in L[:n]]
    return out + ([{"s": "…and %d more" % (len(L) - n), "src": base(path)}] if len(L) > n else [])


def slow(args):
    now = time.time()
    o = {"k": "slow", "now": now, "talk": handoffs(args.get("handoffs") or [], now - 3 * DAY), "need": [], "todo": [], "last": {}}
    says = {"approve": "agree", "decline": "argue"}
    for a in args["agents"]:
        k = a["key"]
        for p, title, body, mt, ans in requests(a) if a.get("inbox") else []:
            if is_open(mt, ans):
                o["need"].append({"a": k, "s": clip(title, 150), "d": clip(body, 360), "t": mt, "file": base(p),
                                  "said": clip(ans.get("note"), 200) if ans else ""})
            if now - mt < 3 * DAY:
                o["talk"].append({"t": mt, "from": k, "to": "you", "kind": "escalate", "text": clip(title, 260), "item": ""})
            if ans and now - (ts(ans.get("at")) or 0) < 3 * DAY:
                o["talk"].append({"t": ts(ans["at"]), "from": "you", "to": k, "kind": says.get(ans.get("answer"), "note"),
                                  "text": clip(ans.get("note") or title, 260), "item": clip(title, 90) if ans.get("note") else ""})
        for t in todo_boxes(a["todo"]) if a.get("todo") else []:
            o["todo"].append(dict(t, a=k))
        for _, p in run_files(a, now - 9 * DAY)[:5]:
            r = run_of(p)
            if r.fmt and (r.done or now - (r.mtime or 0) > args.get("stale_s", 900)):
                o["last"][k] = dict(r.out(bool(a.get("private")), 40), last=r.end())
                break
    o["talk"].sort(key=lambda x: x["t"])
    o["errors"] = ERR[-10:]
    del ERR[:]
    for p in [p for p, r in RUNS.items() if now - (r.mtime or 0) > 10 * DAY]:
        del RUNS[p]
    return o


def docs(args):
    out = {}
    for a in args["agents"]:
        L = []
        for pat in as_list(a.get("instructions")):
            for p in sorted(glob.glob(full(pat), recursive=True))[:8]:
                try:
                    with open(p, encoding="utf-8", errors="replace") as f:
                        L.append({"name": base(p), "path": p.replace(os.path.expanduser("~"), "~", 1), "mtime": os.path.getmtime(p), "text": redact(f.read(60000))})
                except OSError:
                    continue
        if L:
            out[a["key"]] = L
    return {"k": "docs", "docs": out}


def live(args):
    t0, t_slow, t_docs, every = time.time(), 0, 0, float(args.get("every", 4))
    while time.time() - t0 < 6 * 3600:
        a = time.time()
        L = [fast(args)]
        if a - t_slow > args.get("slow_every", 60):
            L.append(slow(args))
            t_slow = a
        if a - t_docs > 1800:
            L.append(docs(args))
            t_docs = a
        for o in L:
            sys.stdout.write(json.dumps(o, separators=(",", ":")) + "\n")
        sys.stdout.flush()
        if args.get("once"):
            return
        time.sleep(max(0.5, every - (time.time() - a)))


def main():
    args = json.loads(sys.argv[1])
    if args["mode"] == "live":
        try:
            live(args)
        except (BrokenPipeError, KeyboardInterrupt):
            sys.stderr.close()
        return
    json.dump({"collect": collect, "detail": detail, "answer": answer}[args["mode"]](args), sys.stdout, separators=(",", ":"))


if __name__ == "__main__":
    main()
