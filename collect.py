#!/usr/bin/env python3
"""Collects run logs from every machine into data/history.db, then builds data/data.json for the page.

    python3 collect.py          read what is new since last time (serve.py does this by itself every few minutes)
    python3 collect.py --full   read every log again
"""
import collections
import datetime as dt
import json
import os
import re
import sqlite3
import sys
import threading
import time

import config

DAY = 86400
HOURS = range(24)


def read_json(p, default=None):
    try:
        with open(p, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return default


def write_json(p, obj):
    tmp = "%s.%d.tmp" % (p, threading.get_ident())
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(obj, f, separators=(",", ":"), ensure_ascii=False)
    os.replace(tmp, p)


# ------------------------------------------------------------------ reading the machines
def db():
    con = sqlite3.connect(os.path.join(config.data_dir(), "history.db"), timeout=30)
    con.execute("CREATE TABLE IF NOT EXISTS runs (key TEXT PRIMARY KEY, agent TEXT, start REAL, rec TEXT)")
    return con


def probe_all(c, full=False):
    """Ask every machine at the same time. A machine that doesn't answer keeps its last known state."""
    snaps_p = os.path.join(config.data_dir(), "machines.json")
    snaps, runs = read_json(snaps_p, {}) or {}, []
    con = db()
    known = {x[0] for x in con.execute("SELECT DISTINCT agent FROM runs")}

    def one(m):
        s, t0 = snaps.get(m["id"]) or {}, time.time()
        since = 0 if full or not s.get("ok_at") else s["ok_at"] - 3 * 3600
        try:
            args = config.probe_args(c, m, "collect", since=since)
            for a in args["agents"]:
                a["new"] = a["key"] not in known
            out = config.run_probe(m, args, 600)
            runs.extend(out.pop("runs"))
            s = dict(out, ok_at=out["now"], error=None)
        except Exception as e:
            s["error"] = str(e)[:200]
        s["last_try"] = t0
        snaps[m["id"]] = s

    threads = [threading.Thread(target=one, args=(m,)) for m in c["machines"]]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    with con:
        con.executemany("INSERT OR REPLACE INTO runs VALUES (?,?,?,?)", [(r["key"], r["agent"], r["start"], json.dumps(r, separators=(",", ":"))) for r in runs])
    con.close()
    write_json(snaps_p, snaps)
    return snaps


# ------------------------------------------------------------------ accounts
def anchor_of(reset):
    """Claude resets each account's weekly limit at its own weekday and hour. That time tells accounts apart without
    ever looking at a login."""
    t = dt.datetime.fromtimestamp(reset + 60, dt.timezone.utc)
    return t.replace(minute=t.minute // 30 * 30).strftime("%a %H:%M") + " UTC"


def assign_accounts(c, runs, agents):
    """Give every run an account id, and return {id: {"label", "kind", "weekly_reset"}}."""
    votes = collections.Counter()
    for r in runs:
        r["anchor"] = anchor_of(r["seven_day_reset"]) if r.get("seven_day_reset") else None
        name = (agents.get(r["agent"]) or {}).get("account")
        if r["anchor"]:
            votes[(r["anchor"], name)] += 1
    label, used = {}, set()                                   # weekly reset -> the name its agents give the account
    for (anchor, name), _ in votes.most_common():
        if name and anchor not in label and name not in used:
            label[anchor] = name
            used.add(name)
    letters = (chr(x) for x in range(65, 91))
    for anchor in sorted({a for a, _ in votes}):
        label.setdefault(anchor, "Claude account " + next(letters, "?"))
    by_name, accounts = {n: a for a, n in label.items()}, {}
    for r in runs:
        name = (agents.get(r["agent"]) or {}).get("account")
        anchor = r["anchor"] or by_name.get(name)
        if anchor:
            r["account"] = "acct:" + anchor
            accounts.setdefault(r["account"], {"label": label[anchor], "kind": "subscription", "weekly_reset": anchor})
        elif name or r.get("api"):
            r["account"] = "name:" + (name or "API key")
            accounts.setdefault(r["account"], {"label": name or "API key", "kind": "api" if r.get("api") else "other"})
        else:
            r["account"] = "none"
            accounts.setdefault("none", {"label": "Account not named", "kind": "other"})
    for e in accounts.values():
        e.update({k: v for k, v in (c["accounts"].get(e["label"]) or {}).items() if k in ("kind", "note")})
    return accounts


def window_now(last, key, now):
    """What the account's 5-hour or weekly window looks like now, from the latest reading."""
    if not last or last.get(key) is None:
        return {"state": "not measured"}
    v = {"value": last[key], "reset_at": last.get(key + "r"), "read_at": last["t"]}
    return dict(v, state="reset" if v["reset_at"] and v["reset_at"] < now else "measured")


# ------------------------------------------------------------------ adding up
def day_of(t):
    return dt.datetime.fromtimestamp(t).strftime("%Y-%m-%d")


def week_of(t):
    d = dt.datetime.fromtimestamp(t).date()
    return (d - dt.timedelta(days=d.weekday())).strftime("%Y-%m-%d")


def toks(r):
    return sum(r.get(k) or 0 for k in ("tin", "tout", "tcr", "tcw"))


class Sums:
    def __init__(self, now):
        self.now = now
        self.days = [day_of(now - DAY * i) for i in range(34, -1, -1)]
        self.weeks = sorted({week_of(now - 7 * DAY * i) for i in range(12)})

    @staticmethod
    def total(rs):
        t = {k: sum(r.get(k) or 0 for r in rs) for k in ("cost", "tin", "tout", "tcr", "tcw")}
        return dict(t, cost=round(t["cost"], 2), runs=len(rs), errors=sum(1 for r in rs if r["status"] in ("error", "stopped", "usage limit")))

    def usage(self, rs):
        by_day, by_week = collections.defaultdict(list), collections.defaultdict(list)
        for r in rs:
            by_day[day_of(r["start"])].append(r)
            by_week[week_of(r["start"])].append(r)
        return {"all": self.total(rs), "today": self.total(by_day[self.days[-1]]),
                "d7": self.total([r for r in rs if r["start"] >= self.now - 7 * DAY]),
                "d30": self.total([r for r in rs if r["start"] >= self.now - 30 * DAY]),
                "daily": [dict(self.total(by_day[d]), day=d) for d in self.days],
                "weekly": [dict(self.total(by_week[w]), week=w) for w in self.weeks]}

    def hours(self, rs):
        """Average cost per weekday and hour over the last 4 weeks, each run spread over the time it took."""
        cost, starts = [[0.0] * 24 for _ in range(7)], [0] * 24
        for r in rs:
            if r["start"] < self.now - 28 * DAY:
                continue
            t, end = r["start"], max(r["end"], r["start"] + 60)
            starts[dt.datetime.fromtimestamp(t).hour] += 1
            while t < end:
                lt = dt.datetime.fromtimestamp(t)
                nxt = min(end, (lt.replace(minute=0, second=0, microsecond=0) + dt.timedelta(hours=1)).timestamp())
                cost[lt.weekday()][lt.hour] += (r.get("cost") or 0) * (max(nxt, t + 1) - t) / (end - r["start"])
                t = max(nxt, t + 1)
        return {"cost": [[round(x / 4.0, 3) for x in row] for row in cost], "starts": starts}

    def next_usual(self, rs):
        """The next hour this agent usually starts: the first hour ahead (up to 8 days) in which it started a run on the same
        weekday and hour in at least half of the last 4 weeks. None = no regular time."""
        rs = [r for r in rs if r["start"] >= self.now - 28 * DAY]
        if not rs:
            return None
        weeks = max(1, min(4, int((self.now - min(r["start"] for r in rs)) / (7 * DAY) + 0.5)))
        seen = collections.defaultdict(set)
        for r in rs:
            t = dt.datetime.fromtimestamp(r["start"])
            seen[(t.weekday(), t.hour)].add(int((self.now - r["start"]) // (7 * DAY)))
        top = dt.datetime.fromtimestamp(self.now).replace(minute=0, second=0, microsecond=0)
        for k in range(8 * 24):
            t = top + dt.timedelta(hours=k)
            if len(seen.get((t.weekday(), t.hour), ())) >= max(1, (weeks + 1) // 2):
                return t.timestamp()
        return None


def status_of(r, now, stale):
    if not r.get("done"):
        if now - (r.get("mtime") or 0) < stale:
            return "running"
        return "ok" if r.get("fmt") == "transcript" else "stopped"
    return "usage limit" if r.get("limit_hit") else "error" if r.get("is_error") else "ok"


def health_of(a, now):
    c, lr, j = a["cat"], a["last_run"], a["job"]
    if not c["enabled"]:
        return "grey", "switched off"
    if c["kind"] == "service" and j and not j["pid"]:
        return "red", "this always-on job is not running"
    if j and not j["loaded"]:
        return "grey", "its background job is not loaded"
    if lr:
        age = now - lr["start"]
        if lr["status"] in ("error", "stopped") and age < DAY:
            return "red", "its last run failed" if lr["status"] == "error" else "its last run stopped before it finished"
        if lr["status"] == "usage limit" and age < 3 * DAY:
            return "amber", "its last run stopped on a usage limit"
        return ("green", "ran recently") if age < 3 * DAY else ("grey", "no run in the last 3 days")
    if j:
        if j["exit"] and not j["pid"]:
            return "amber", "its last run ended with exit code %d" % j["exit"]
        return "green", "running" if j["pid"] else "waiting for its next start"
    if a["log"]:
        return ("green", "its log changed recently") if now - a["log"]["mtime"] < 3 * DAY else ("grey", "its log hasn't changed for 3 days")
    return "grey", "no runs recorded"


# ------------------------------------------------------------------ busy hours and what could move
def schedule(accounts, runs, agents, S):
    out = []
    for aid, e in accounts.items():
        rs = [r for r in runs if r["account"] == aid and r["start"] >= S.now - 28 * DAY and r.get("cost")]
        if not rs:
            continue
        prof = S.hours(rs)
        hourly = [sum(day[h] for day in prof["cost"]) / 7.0 for h in HOURS]
        heavy = [x for x in e["readings"] if (x.get("h5") or 0) >= 0.8 and x["t"] >= S.now - 28 * DAY]
        if e["measurable"]:                                   # the hour of a full reading, and the 4 before it: that window
            busy = sorted({(dt.datetime.fromtimestamp(x["t"]).hour - k) % 24 for x in heavy for k in range(5)})
            basis = "measured: hours inside 5-hour windows that reached 80%" if busy else "measured: no 5-hour window reached 80% in 4 weeks"
        else:
            thr = sorted(hourly)[18]
            busy = [h for h in HOURS if hourly[h] >= thr and hourly[h] > 0]
            basis = "estimated: the busiest quarter of hours by cost, because this account's limits aren't measured"
        hints, by_agent = [], collections.defaultdict(list)
        for r in rs:
            by_agent[r["agent"]].append(r)
        for k, mine in by_agent.items():
            a = agents.get(k)
            if not a or a["event_driven"] or not a["cat"]["enabled"]:
                continue
            p = S.hours(mine)["cost"]
            hours = [sum(day[h] for day in p) for h in HOURS]
            total = sum(hours)
            if total <= 0:
                continue
            need = max(1, int((a["median_min"] or 30) / 60.0 + 0.99))
            free = [h for h in HOURS if not any((h + i) % 24 in busy for i in range(need))]
            best = min(free, key=lambda h: sum(hourly[(h + i) % 24] for i in range(need)), default=None)
            share = sum(hours[h] for h in busy) / total
            hints.append({"agent": k, "schedule": a["cat"].get("schedule"), "share_in_busy_hours": round(share, 2), "usual_hour": max(HOURS, key=lambda h: hours[h]),
                          "suggest_hour": best, "run_hours": need, "weekly_cost": round(total, 2), "move": best is not None and share >= 0.4})
        hints.sort(key=lambda x: (-x["move"], -x["share_in_busy_hours"] * x["weekly_cost"]))
        spent = sum(r["cost"] for r in rs)
        out.append({"account": aid, "profile": prof, "quiet_hours": sorted(sorted(HOURS, key=lambda h: hourly[h])[:6]), "busy_hours": busy, "busy_basis": basis,
                    "hints": hints[:12], "full_windows": len(heavy), "last_full": heavy[-1]["t"] if heavy else None, "sum": sum(hourly),
                    "event_driven_share": round(sum(r["cost"] for r in rs if (agents.get(r["agent"]) or {}).get("event_driven")) / spent, 2)})
    return sorted(out, key=lambda s: -s["sum"])


def relocate(accounts, runs, agents, now):
    """Weekly room per account, and which heavy agents could move to an account with room to spare."""
    for aid, e in accounts.items():
        e["capacity"] = e["headroom"] = None
        w = e["current"]["seven_day"]
        e["used"] = w["value"] if w["state"] == "measured" else 0.0 if w["state"] == "reset" else None
        ref = next((x for x in reversed(e["readings"]) if (x.get("d7") or 0) >= 0.1 and x.get("d7r")), None)
        spent = sum(r.get("cost") or 0 for r in runs if ref and r["account"] == aid and ref["d7r"] - 7 * DAY <= r["start"] <= ref["t"])
        if spent > 0:
            e["capacity"] = round(spent / ref["d7"])
            e["headroom"] = round(e["capacity"] * max(0.0, 1 - (e["used"] or 0)))
    full = [a for a, e in accounts.items() if (e["used"] or 0) >= 0.8]
    room = {a: e["headroom"] for a, e in accounts.items() if a not in full and e["headroom"]}
    cands = collections.Counter()
    for r in runs:
        if r["account"] in full and r["start"] >= now - 7 * DAY:
            cands[(r["account"], r["agent"])] += r.get("cost") or 0
    moves = []
    for (frm, k), cost in cands.most_common(8):
        if cost < 1:
            continue
        to = max((t for t in room if room[t] >= cost * 1.1), key=lambda t: room[t], default=None)
        if to:
            room[to] -= cost
        moves.append({"agent": k, "from": frm, "to": to, "weekly_cost": round(cost, 2), "room_left": round(room[to]) if to else None,
                      "event_driven": bool((agents.get(k) or {}).get("event_driven"))})
    return {"full": full, "moves": moves}


# ------------------------------------------------------------------ data.json
FOR_PAGE = ("team", "id", "name", "machine", "kind", "role", "group", "what", "schedule", "started_by", "model", "folder", "account", "inputs", "outputs", "enabled", "label", "private")


def build(c, snaps, now=None):
    now, stale = now or time.time(), c["stale_minutes"] * 60
    con = db()
    runs = [json.loads(x[0]) for x in con.execute("SELECT rec FROM runs ORDER BY start")]
    con.close()
    cat = {a["key"]: a for a in c["agents"]}
    runs = [r for r in runs if r["agent"] in cat]
    for r in runs:
        r["status"] = status_of(r, now, stale)
        if r["status"] == "running":
            r["end"] = max(r["end"], r["mtime"] or 0)
        if cat[r["agent"]]["private"]:
            r["result"] = None
    S = Sums(now)
    accounts = assign_accounts(c, runs, cat)
    by_agent, by_account, by_team = (collections.defaultdict(list) for _ in range(3))
    for r in runs:
        by_agent[r["agent"]].append(r)
        by_account[r["account"]].append(r)
        by_team[cat[r["agent"]]["team"]].append(r)

    for aid, e in accounts.items():
        rs = by_account[aid]
        rd = sorted(({"t": r["end"], "h5": r.get("five_hour"), "h5r": r.get("five_hour_reset"), "d7": r.get("seven_day"), "d7r": r.get("seven_day_reset"), "agent": r["agent"]}
                     for r in rs if r.get("five_hour") is not None or r.get("seven_day") is not None), key=lambda x: x["t"])
        hit = next((r for r in reversed(rs) if r.get("limit_hit")), None)
        e.update(id=aid, usage=S.usage(rs), measurable=bool(rd), readings=rd, current={"five_hour": window_now(rd[-1] if rd else None, "h5", now), "seven_day": window_now(rd[-1] if rd else None, "d7", now)},
                 agents=dict(collections.Counter(r["agent"] for r in rs if r["start"] >= now - 30 * DAY).most_common()),
                 last_limit_hit={"t": hit["start"], "agent": hit["agent"]} if hit else None)

    agents = {}
    for k, a in cat.items():
        rs, snap = by_agent[k], snaps.get(a["machine"]) or {}
        took = sorted(r["end"] - r["start"] for r in rs[-40:] if r["status"] != "running")
        x = agents[k] = {"key": k, "team": a["team"], "cat": {f: a[f] for f in FOR_PAGE if a.get(f) is not None}, "usage": S.usage(rs), "profile": S.hours(rs), "next_usual": S.next_usual(rs),
                         "recent": [{"start": r["start"], "end": r["end"], "status": r["status"], "cost": r.get("cost"), "tok": toks(r), "model": r.get("model"),
                                     "account": r["account"], "h5": r.get("five_hour"), "d7": r.get("seven_day"), "summary": r.get("result")} for r in rs[-15:][::-1]],
                         "accounts": dict(collections.Counter(r["account"] for r in rs if r["start"] >= now - 30 * DAY).most_common()),
                         "median_min": round(took[len(took) // 2] / 60.0, 1) if took else None, "event_driven": bool(a.get("event_driven")) or a["kind"] != "agent",
                         "job": (snap.get("jobs") or {}).get(k), "log": (snap.get("logs") or {}).get(k)}
        x["last_run"] = x["recent"][0] if x["recent"] else None
        x["health"], x["health_why"] = health_of(x, now)

    teams = []
    for t in c["teams"]:
        mine = sorted((a for a in agents.values() if a["team"] == t["id"]), key=lambda a: (a["cat"]["kind"] != "agent", a["cat"].get("role") != "lead", a["cat"]["name"].lower()))
        if not mine:
            continue
        groups = collections.OrderedDict()
        for a in mine:
            groups.setdefault(a["cat"].get("group") or ("Agents" if a["cat"]["kind"] == "agent" else "Scripts and services"), []).append(a["key"])
        teams.append(dict(t, machines=sorted({a["cat"]["machine"] for a in mine}), groups=[{"name": g, "agents": ks} for g, ks in groups.items()], usage=S.usage(by_team[t["id"]])))
    sched, moves = schedule(accounts, runs, agents, S), relocate(accounts, runs, agents, now)
    for e in accounts.values():                               # the chart needs a few hundred points, not every run
        step = max(1, len(e["readings"]) // 400)
        e["readings"] = e["readings"][::-1][::step][::-1]
    data = {"generated_at": now, "title": c["title"], "demo": bool(c.get("demo")), "refresh_minutes": c["refresh_minutes"],
            "machines": [dict({k: (snaps.get(m["id"]) or {}).get(k) for k in ("ok_at", "last_try", "error", "took")}, id=m["id"], name=m["name"], desc=m.get("desc") or "") for m in c["machines"]],
            "teams": teams, "agents": agents, "accounts": accounts, "total": S.usage(runs), "schedule": sched, "relocate": moves, "days": S.days, "weeks": S.weeks, "run_count": len(runs)}
    write_json(os.path.join(config.data_dir(), "data.json"), data)
    return data


def refresh(full=False):
    c = config.load()
    snaps = probe_all(c, full)
    return build(c, snaps), snaps


if __name__ == "__main__":
    try:
        d, s = refresh("--full" in sys.argv)
    except config.ConfigError as e:
        sys.exit(str(e))
    for m in d["machines"]:
        print("%-20s %s" % (m["name"], "ERROR: " + m["error"] if m["error"] else "ok, %s s" % m["took"]), *(s[m["id"]].get("errors") or [])[:5], sep="\n    ")
    print("%d runs, %d agents" % (d["run_count"], len(d["agents"])))
