"""Reads agents.json: your machines, teams, accounts and agents. README.md explains every field."""
import json
import os
import re
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
PALETTE = ["#3a86e0", "#e8743b", "#1fae7c", "#e0a21a", "#e27aa0", "#3f9a3f", "#7a69e0", "#d9534f"]
KINDS = ("agent", "script", "service")          # agent: thinks with a model. script: scheduled code. service: always on
ID = re.compile(r"[A-Za-z0-9][\w.-]*$")
SECRET = re.compile(r"sk-[A-Za-z0-9_-]{16,}|\b\d{6,}:[A-Za-z0-9_-]{30,}|\bgh[pousr]_[A-Za-z0-9]{20,}")


class ConfigError(Exception):
    pass


def path():
    return os.path.abspath(os.path.expanduser(os.environ.get("AGENT_DASHBOARD_CONFIG") or os.path.join(HERE, "agents.json")))


def data_dir():
    d = os.path.join(os.path.dirname(path()), "data")
    os.makedirs(d, exist_ok=True)
    return d


def raw():
    try:
        with open(path(), encoding="utf-8") as f:
            return json.load(f)
    except FileNotFoundError:
        raise ConfigError("There is no %s yet. Copy agents.example.json to agents.json, or try the demo: python3 serve.py --demo" % path())
    except ValueError as e:
        raise ConfigError("%s is not valid JSON: %s" % (path(), e))


def load():
    """The configuration with every default filled in. Raises ConfigError with a plain message if something is wrong."""
    return check(raw())


def check(c):
    if SECRET.search(json.dumps(c)):
        raise ConfigError("agents.json contains something that looks like a token or key. Name the account instead; the dashboard never needs the key.")
    c = dict(c, title=c.get("title") or "Agents", refresh_minutes=c.get("refresh_minutes") or 10, stale_minutes=c.get("stale_minutes") or 15)
    c["machines"] = [dict(m, name=m.get("name") or m.get("id"), handoffs=m.get("handoffs") or []) for m in c.get("machines") or [{"id": "local", "name": "This computer"}]]
    teams, agents, seen = [dict(t) for t in c.get("teams") or []], [], set()
    mids = [m.get("id") for m in c["machines"]]
    for m in c["machines"]:
        if not ID.match(str(m.get("id") or "")):
            raise ConfigError("Machine id %r: use letters, digits, - . _" % m.get("id"))
        if str(m.get("ssh") or "").startswith("-"):
            raise ConfigError("Machine %s: ssh must be a host name, not an option." % m["id"])
    for a in c.get("agents") or []:
        a = dict(a)
        for f in ("team", "id"):
            if not ID.match(str(a.get(f) or "")):
                raise ConfigError("Agent %r: %s must be set, using letters, digits, - . _" % (a.get("name") or a.get("id"), f))
        a["key"] = "%s/%s" % (a["team"], a["id"])
        if a["key"] in seen:
            raise ConfigError("%s is in agents.json twice." % a["key"])
        seen.add(a["key"])
        a["machine"] = a.get("machine") or mids[0]
        if a["machine"] not in mids:
            raise ConfigError("%s runs on machine %r, which is not in the machines list." % (a["key"], a["machine"]))
        a["kind"] = a.get("kind") or "agent"
        if a["kind"] not in KINDS:
            raise ConfigError("%s: kind must be one of %s." % (a["key"], ", ".join(KINDS)))
        a.setdefault("name", a["id"])
        a.setdefault("enabled", True)
        agents.append(a)
        if a["team"] not in [t.get("id") for t in teams]:
            teams.append({"id": a["team"]})
    for i, t in enumerate(teams):
        t["name"] = t.get("name") or t["id"]
        t["color"] = t.get("color") if re.match(r"#[0-9a-fA-F]{6}$", str(t.get("color") or "")) else PALETTE[i % len(PALETTE)]
        t["private"] = bool(t.get("private"))
    c["teams"], c["agents"] = teams, agents
    private = {t["id"] for t in teams if t["private"]}
    for a in agents:
        a["private"] = bool(a.get("private")) or a["team"] in private
    c["accounts"] = c.get("accounts") or {}
    return c


FOR_PROBE = ("key", "runs", "private", "inbox", "todo", "instructions", "label", "log")


def probe_args(c, machine, mode, agents=None, **more):
    mine = [{k: a[k] for k in FOR_PROBE if a.get(k)} for a in (agents if agents is not None else c["agents"]) if a["machine"] == machine["id"]]
    return dict({"mode": mode, "machine": machine["id"], "agents": mine, "handoffs": machine["handoffs"], "stale_s": c["stale_minutes"] * 60}, **more)


def command(machine, args):
    """(command, stdin) that runs probe.py on that machine: here directly, elsewhere by sending the file over ssh."""
    import shlex
    text, probe = json.dumps(args), os.path.join(HERE, "probe.py")
    if not machine.get("ssh"):
        return [sys.executable, "-u", probe, text], b""
    with open(probe, "rb") as f:
        return ["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=10", "-o", "ServerAliveInterval=15", "--", machine["ssh"],
                "python3 -u - " + shlex.quote(text)], f.read()


def run_probe(machine, args, timeout=300):
    cmd, src = command(machine, args)
    p = subprocess.run(cmd, input=src, capture_output=True, timeout=timeout)
    if p.returncode:
        raise RuntimeError((p.stderr.decode("utf-8", "replace").strip().splitlines() or ["exit code %d" % p.returncode])[-1][:200])
    return json.loads(p.stdout)
