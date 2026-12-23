"""python3 -m unittest discover tests      (nothing to install, takes a few seconds)"""
import json
import os
import sys
import tempfile
import time
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
import collect  # noqa: E402
import config  # noqa: E402
import probe  # noqa: E402

NOW = time.time()


def iso(t):
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(t))


class Files(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.dir = os.path.realpath(self.tmp.name)

    def put(self, name, text):
        p = os.path.join(self.dir, name)
        os.makedirs(os.path.dirname(p), exist_ok=True)
        with open(p, "w", encoding="utf-8") as f:
            f.write(text if isinstance(text, str) else "".join(json.dumps(x) + "\n" for x in text))
        return p


class RunLogs(Files):
    STREAM = [
        {"type": "system", "subtype": "init", "model": "claude-opus-5-6", "apiKeySource": "none", "session_id": "s"},
        {"type": "assistant", "timestamp": "2026-12-01T07:00:05Z", "message": {"id": "m1", "model": "claude-opus-5-6", "content": [
            {"type": "tool_use", "id": "t1", "name": "Bash", "input": {"command": "npm test", "description": "Running the tests"}}], "usage": {"input_tokens": 5, "output_tokens": 7, "cache_read_input_tokens": 100}}},
        {"type": "user", "timestamp": "2026-12-01T07:00:25Z", "message": {"content": [{"type": "tool_result", "tool_use_id": "t1", "is_error": True}]}},
        {"type": "rate_limit_event", "rate_limit_info": {"status": "allowed", "unifiedWindows": {"five_hour": {"utilization": 0.4, "resetsAt": 1}, "seven_day": {"utilization": 0.6, "resetsAt": 2}}}}]
    RESULT = {"type": "result", "is_error": False, "duration_ms": 60000, "total_cost_usd": 1.25, "result": "Done", "modelUsage": {
        "claude-opus-5-6": {"inputTokens": 1, "outputTokens": 2, "cacheReadInputTokens": 3, "cacheCreationInputTokens": 4, "costUSD": 1.25}}}

    def test_stream_grows_while_it_is_read(self):
        p = self.put("run-20261201-070000.jsonl", self.STREAM)
        r = probe.Run(p).read()
        self.assertFalse(r.done)
        self.assertEqual((r.steps[0]["k"], r.steps[0]["s"], r.steps[0]["d"], r.fails), ("test", "Running the tests", 20.0, 1))
        self.assertEqual(r.tokens(), [5, 7, 100, 0])
        with open(p, "a") as f:
            f.write(json.dumps(self.RESULT))                  # no line break at the end
        r.read()
        rec = r.record(False)
        self.assertEqual((r.done, rec["cost"], rec["tin"], rec["tcw"], rec["five_hour"], rec["seven_day"], rec["result"]), (True, 1.25, 1, 4, 0.4, 0.6, "Done"))
        self.assertEqual(rec["end"] - rec["start"], 60)
        self.assertIsNone(r.record(True)["result"])
        self.assertEqual(r.out(True)["steps"][0]["s"], "")

    def test_single_json_result(self):
        r = probe.Run(self.put("run-20261201-070000.json", json.dumps(self.RESULT))).read()
        self.assertEqual((r.fmt, r.done, r.cost, r.model), ("json", True, 1.25, "claude-opus-5-6"))

    def test_own_claude_code_session(self):
        L = [{"type": "user", "sessionId": "x", "timestamp": iso(NOW - 60), "message": {"content": "hello"}},
             {"type": "assistant", "sessionId": "x", "timestamp": iso(NOW - 30), "message": {"id": "m", "model": "claude-opus-5-6", "stop_reason": "end_turn", "content": [{"type": "text", "text": "Hi"}], "usage": {"input_tokens": 3, "output_tokens": 4}}}]
        r = probe.Run(self.put("abc.jsonl", L * 2)).read()    # the same message twice counts once
        self.assertEqual((r.fmt, r.done, r.tokens()[:2], r.say), ("transcript", True, [3, 4], "Hi"))

    def test_any_other_agent(self):
        L = [{"type": "start", "time": iso(NOW - 90), "model": "some-model"}, {"type": "step", "time": iso(NOW - 60), "kind": "web", "text": "Searching"},
             {"type": "end", "time": iso(NOW), "status": "error", "cost_usd": 0.5, "input_tokens": 10, "output_tokens": 20, "summary": "It broke"}]
        rec = probe.Run(self.put("run.jsonl", L)).read().record(False)
        self.assertEqual((rec["model"], rec["cost"], rec["tin"], rec["tout"], rec["is_error"], round(rec["end"] - rec["start"])), ("some-model", 0.5, 10, 20, True, 90))

    def test_broken_lines_are_skipped(self):
        r = probe.Run(self.put("run-20261201-070000.jsonl", 'not json\n{"type":"assistant","message":null}\n[1,2]\n' + json.dumps(self.RESULT) + "\n")).read()
        self.assertTrue(r.done)

    def test_secrets_are_masked(self):
        for s in ("sk-ant-" + "a1B2" * 8, "ghp_" + "a1B2" * 8, "123456789:" + "a1B2" * 9, "password=" + "hunter2hunter2", "Bearer " + "abc.def" * 4):
            self.assertNotIn(s[-12:], probe.clip("Running: curl " + s))
        self.assertEqual(probe.clip("Editing src/cart/total.ts"), "Editing src/cart/total.ts")


class Requests(Files):
    def setUp(self):
        super().setUp()
        self.p = self.put("inbox/release.md", "# Release it?\n\nAll tests pass.\n")
        self.put("secret.md", "# no\n")
        self.args = {"agents": [{"key": "T/a", "inbox": os.path.join(self.dir, "inbox")}], "file": "release.md"}

    def waiting(self):
        return probe.slow({"agents": self.args["agents"]})["need"]

    def test_answer_and_come_back(self):
        self.assertEqual([(n["s"], n["d"]) for n in self.waiting()], [("Release it?", "All tests pass.")])
        self.assertTrue(probe.answer(dict(self.args, verb="ask", note="How long?"))["ok"])
        self.assertEqual(self.waiting(), [])
        os.utime(self.p, (NOW + 60, NOW + 60))                # the agent updates its request
        self.assertEqual(self.waiting()[0]["said"], "How long?")
        self.assertTrue(probe.answer(dict(self.args, verb="approve", note=""))["ok"])
        with open(self.p[:-3] + ".answer.json") as f:
            a = json.load(f)
        self.assertEqual((a["answer"], a["earlier"][0]["note"]), ("approve", "How long?"))

    def test_only_requests_in_the_inbox(self):
        for f in ("../secret.md", "nope.md", self.p, ""):
            self.assertFalse(probe.detail(dict(self.args, file=f))["ok"])
            self.assertFalse(probe.answer(dict(self.args, file=f, verb="approve"))["ok"])
        self.assertFalse(probe.answer(dict(self.args, verb="delete"))["ok"])


class Config(unittest.TestCase):
    def bad(self, **c):
        with self.assertRaises(config.ConfigError):
            config.check(c)

    def test_defaults_and_mistakes(self):
        c = config.check({"agents": [{"team": "T", "id": "a"}]})
        self.assertEqual((c["agents"][0]["machine"], c["agents"][0]["kind"], c["teams"][0]["name"]), ("local", "agent", "T"))
        self.bad(agents=[{"team": "T", "id": "a"}, {"team": "T", "id": "a"}])
        self.bad(agents=[{"team": "T", "id": "a", "machine": "nowhere"}])
        self.bad(agents=[{"team": "T", "id": "../a"}])
        self.bad(agents=[{"team": "T", "id": "a", "what": "uses sk-ant-" + "x" * 30}])
        self.bad(machines=[{"id": "m", "ssh": "-oProxyCommand=x"}])

    def test_example_is_valid(self):
        with open(os.path.join(ROOT, "agents.example.json")) as f:
            c = config.check(json.load(f))
        self.assertTrue(next(a for a in c["agents"] if a["id"] == "bookkeeper")["private"])

    def test_remote_command_is_quoted(self):
        cmd, src = config.command({"id": "m", "ssh": "me@host"}, {"mode": "collect", "agents": [{"runs": "~/it's; rm -rf x"}]})
        self.assertEqual(cmd[-2], "me@host")
        self.assertTrue(cmd[-1].startswith("python3 -u - '") and src.startswith(b"#!"))
        import shlex
        self.assertEqual(len(shlex.split(cmd[-1])), 4)


class Numbers(unittest.TestCase):
    def test_accounts_are_told_apart_by_their_weekly_reset(self):
        agents = {"T/a": {"account": "Main"}, "T/b": {"account": "Second"}, "T/c": {}, "T/d": {"account": "Main"}}
        runs = [{"agent": "T/a", "seven_day_reset": 1797000000}, {"agent": "T/b", "seven_day_reset": 1797100000}, {"agent": "T/c", "seven_day_reset": 1797000000 + 7 * 86400},
                {"agent": "T/d"}, {"agent": "T/c", "api": True}]
        acc = collect.assign_accounts({"accounts": {}}, runs, agents)
        self.assertEqual([acc[r["account"]]["label"] for r in runs], ["Main", "Second", "Main", "Main", "API key"])

    def test_status(self):
        s = lambda **r: collect.status_of(dict({"mtime": NOW - 5000}, **r), NOW, 900)
        self.assertEqual([s(done=False), s(done=False, mtime=NOW), s(done=False, fmt="transcript"), s(done=True), s(done=True, is_error=True), s(done=True, is_error=True, limit_hit=True)],
                         ["stopped", "running", "ok", "ok", "error", "usage limit"])

    def test_cost_is_spread_over_the_hours_of_a_run(self):
        S = collect.Sums(NOW)
        p = S.hours([{"start": NOW - 5 * 3600, "end": NOW - 2 * 3600, "cost": 8.0}])
        self.assertAlmostEqual(sum(map(sum, p["cost"])), 2.0, places=1)       # a 4-week average
        self.assertEqual(sum(p["starts"]), 1)


class Demo(unittest.TestCase):
    def test_everything_together(self):
        import demo
        old, demo.ROOT = demo.ROOT, os.path.join(tempfile.mkdtemp(), "demo")
        demo.MARK = os.path.join(demo.ROOT, ".made-by-demo")
        self.addCleanup(setattr, demo, "ROOT", old)
        os.environ["AGENT_DASHBOARD_CONFIG"] = demo.build()
        self.addCleanup(os.environ.pop, "AGENT_DASHBOARD_CONFIG")
        d, snaps = collect.refresh()
        self.assertEqual([m["error"] for m in d["machines"]], [None] * 3)
        self.assertEqual([s.get("errors") for s in snaps.values()], [[]] * 3)
        self.assertEqual(len(d["agents"]), len(demo.A))
        self.assertGreater(d["run_count"], 800)
        self.assertEqual(d["agents"]["Engineering/deps"]["health"], "red")
        self.assertTrue(all(r["summary"] is None for r in d["agents"]["Finance/books"]["recent"]))
        self.assertEqual({a["label"] for a in d["accounts"].values()}, {"Main", "Second", "API key", "Local model"})
        again, _ = collect.refresh()                          # reading twice must not count anything twice
        self.assertEqual(again["total"]["d30"]["runs"], d["total"]["d30"]["runs"])


if __name__ == "__main__":
    unittest.main()
