#!/usr/bin/env python3
"""Put an agent on the dashboard, or change one, without editing agents.json by hand. Made so that an agent can do it too.

    python3 register.py add --team Support --id triage --name "Ticket triage" \\
        --what "Reads new tickets and sorts them by urgency." --schedule "every 30 min" \\
        --model claude-opus-5-6 --account Main --runs "~/agents/triage/logs/run-*.jsonl"
    python3 register.py list                    every agent, and whether its logs are found
    python3 register.py show Support/triage     what is registered
    python3 register.py retire Support/triage   keep its history, show it as switched off
    python3 register.py machine --id server --name "Home server" --ssh me@server.local

`add` with an id that exists changes only the fields you give. Quote --runs, so that your shell leaves the * alone.
"""
import argparse
import json
import os
import re
import sys

import config

TEXT = ("name", "machine", "what", "schedule", "model", "account", "folder", "label", "group", "role", "started_by", "inbox", "todo", "log")
LISTS = ("runs", "instructions", "inputs", "outputs")


def save(c):
    config.check(c)                                           # never write a file the dashboard can't read
    p = config.path()
    with open(p + ".tmp", "w", encoding="utf-8") as f:
        json.dump(c, f, indent=2, ensure_ascii=False)
        f.write("\n")
    os.replace(p + ".tmp", p)


def current():
    return config.raw() if os.path.exists(config.path()) else {"machines": [{"id": "local", "name": "This computer"}], "teams": [], "agents": []}


def find(c, key):
    a = next((a for a in c.get("agents") or [] if "%s/%s" % (a.get("team"), a.get("id")) == key), None)
    return a or sys.exit("%s is not registered. See: python3 register.py list" % key)


def add(o):
    c = current()
    a = next((a for a in c.setdefault("agents", []) if a.get("team") == o.team and a.get("id") == o.id), None)
    new = a is None
    if new:
        if not (o.name and o.what):
            sys.exit("A new agent needs at least --name and --what.")
        a = {"team": o.team, "id": o.id}
        c["agents"].append(a)
    for f in TEXT:
        if getattr(o, f) is not None:
            a[f] = getattr(o, f)
    for f in LISTS:
        if getattr(o, f) is not None:
            a[f] = [x.strip() for x in getattr(o, f).split(";") if x.strip()]
    if o.kind:
        a["kind"] = o.kind
    if o.event_driven:
        a["event_driven"] = True
    a.pop("enabled", None)
    save(c)
    print("%s %s/%s. The dashboard shows it after its next refresh." % ("Added" if new else "Updated", o.team, o.id))


def retire(o):
    c = current()
    find(c, o.key)["enabled"] = False
    save(c)
    print("%s shows as switched off. This does not stop the agent itself." % o.key)


def show(o):
    print(json.dumps(find(current(), o.key), indent=2, ensure_ascii=False))


def machine(o):
    c = current()
    m = next((m for m in c.setdefault("machines", []) if m.get("id") == o.id), None)
    if not m:
        m = {"id": o.id}
        c["machines"].append(m)
    m.update({k: v for k, v in (("name", o.name), ("ssh", o.ssh), ("desc", o.desc)) if v is not None})
    save(c)
    print("Saved machine %s." % o.id)


def list_all(_):
    c = config.load()
    for m in c["machines"]:
        try:
            got = config.run_probe(m, config.probe_args(c, m, "collect", since=0), 300)
        except Exception as e:
            print("%s: can't be read: %s" % (m["name"], e))
            continue
        print("%s" % m["name"])
        for a in [a for a in c["agents"] if a["machine"] == m["id"]]:
            n = sum(1 for r in got["runs"] if r["agent"] == a["key"])
            said = "%d run log%s" % (n, "" if n == 1 else "s") if n else "no run logs found at %s" % ", ".join(a["runs"] if isinstance(a["runs"], list) else [a["runs"]]) if a.get("runs") else "no run logs set"
            print("  %-32s %s%s" % (a["key"], said, "" if a["enabled"] else " (switched off)"))


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sp = p.add_subparsers(dest="cmd", required=True)
    q = sp.add_parser("add")
    q.add_argument("--team", required=True)
    q.add_argument("--id", required=True)
    q.add_argument("--kind", choices=config.KINDS)
    q.add_argument("--event-driven", action="store_true", help="runs when work arrives, so it has no hour to move")
    for f in TEXT + LISTS:
        q.add_argument("--" + f.replace("_", "-"), help="separate several with ;" if f in LISTS else None)
    q.set_defaults(fn=add)
    for n, f in (("show", show), ("retire", retire)):
        q = sp.add_parser(n)
        q.add_argument("key", help="Team/id")
        q.set_defaults(fn=f)
    q = sp.add_parser("machine")
    q.add_argument("--id", required=True)
    for f in ("name", "ssh", "desc"):
        q.add_argument("--" + f)
    q.set_defaults(fn=machine)
    sp.add_parser("list").set_defaults(fn=list_all)
    o = p.parse_args()
    if getattr(o, "id", None) and not re.match(r"[A-Za-z0-9][\w.-]*$", o.id):
        sys.exit("--id: letters, digits, - . _ only")
    try:
        o.fn(o)
    except config.ConfigError as e:
        sys.exit(str(e))


if __name__ == "__main__":
    main()
