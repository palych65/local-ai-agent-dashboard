"""A made-up company to look around in: python3 serve.py --demo

It writes real files in the real formats (run logs, hand-offs, requests, to-do lists) to demo/, so the demo runs through
exactly the same code as your own agents would. Nobody and nothing in it exists. While the server runs, a few agents
keep working: they add steps to their logs, finish, hand work over, and react when you answer a request.
"""
import collections
import datetime as dt
import json
import os
import random
import shutil
import time

import config

ROOT = os.path.join(config.HERE, "demo")
MARK = os.path.join(ROOT, ".made-by-demo")
OPUS, SONNET, HAIKU, LOCAL = "claude-opus-5-6", "claude-sonnet-5-6", "claude-haiku-5-5", "llama-3.3-70b"
DAY = 86400
R = random.Random(11)

TEAMS = [("Support", "Customer support", "wood"), ("Engineering", "Engineering", "carpet"), ("Research", "Research", "tile"),
         ("Content", "Content studio", "wood"), ("Finance", "Finance", "carpet")]

# team, id, name, role, model, account, machine, minutes, cost, when, what, reads, makes.  when = (starts per day or list of times, weekdays only)
A = [
    ("Support", "lead", "Support lead", "lead", OPUS, "Main", "mini", 9, 1.1, (["08:00", "11:00", "14:00", "17:00"], 0), "Reads what the team did, decides what comes next, and asks you when a case needs a person.", ["Ticket queue", "Replies waiting for a check"], ["Work orders for the team", "Requests for you"]),
    ("Support", "triage", "Ticket triage", None, HAIKU, "Main", "mini", 4, 0.08, (["07:30", "09:30", "11:30", "13:30", "15:30", "17:30", "19:30"], 0), "Sorts new tickets by topic and urgency.", ["Support inbox"], ["Tagged tickets"]),
    ("Support", "replies", "Reply writer", None, OPUS, "Main", "mini", 14, 1.6, (4, 0), "Drafts an answer to each ticket from the help pages and the order history.", ["Tagged tickets", "Help pages"], ["Draft replies"]),
    ("Support", "checker", "Reply checker", "reviewer", OPUS, "Second", "mini", 7, 0.7, (4, 0), "Checks every draft for facts, tone and promises before it goes out.", ["Draft replies"], ["Approved replies", "Notes to the writer"]),
    ("Support", "chatbot", "Website chat", None, None, None, "cloud", 0, 0, None, "Answers simple questions on the website and passes the rest on as tickets.", ["Website visitors"], ["New tickets"]),
    ("Engineering", "lead", "Engineering lead", "lead", OPUS, "Second", "mini", 12, 1.5, (["07:00", "13:00", "18:00"], 1), "Turns bug reports and ideas into small tasks and follows them to release.", ["Issue tracker", "Test results"], ["Task briefs", "Release requests"]),
    ("Engineering", "fixer", "Bug fixer", None, OPUS, "Main", "laptop", 26, 3.4, (3, 1), "Reproduces a bug, writes a failing test, then fixes it.", ["Task briefs", "The code"], ["Pull requests"]),
    ("Engineering", "features", "Feature builder", None, OPUS, "Main", "laptop", 41, 5.2, (["10:00", "15:00"], 1), "Builds one small feature at a time from a brief.", ["Task briefs", "The code"], ["Pull requests"]),
    ("Engineering", "reviewer", "Code reviewer", "reviewer", OPUS, "Second", "mini", 11, 1.3, (4, 1), "Reviews every pull request and sends it back if a check is missing.", ["Pull requests"], ["Reviews"]),
    ("Engineering", "tests", "Test writer", None, SONNET, "Second", "laptop", 18, 0.9, (["20:00"], 1), "Finds code without tests and covers it.", ["Coverage report"], ["New tests"]),
    ("Engineering", "deps", "Dependency updater", None, HAIKU, "Second", "cloud", 8, 0.15, (["06:00"], 0), "Updates packages one by one and runs the tests after each.", ["Package lists"], ["Small pull requests"]),
    ("Engineering", "nightly", "Nightly build", None, None, None, "cloud", 0, 0, None, "Builds the app every night and keeps the result.", ["The code"], ["Build log"]),
    ("Research", "lead", "Research lead", "lead", OPUS, "Second", "mini", 10, 1.2, (["08:30", "16:30"], 1), "Chooses the questions worth answering and writes the weekly summary.", ["Findings", "Your questions"], ["Research briefs", "Weekly summary"]),
    ("Research", "web", "Web researcher", None, OPUS, "Main", "mini", 32, 2.9, (["09:00", "14:30"], 0), "Searches the web, reads the sources and writes down what they say.", ["Research briefs", "The web"], ["Findings with sources"]),
    ("Research", "papers", "Paper reader", None, SONNET, "Second", "mini", 21, 0.8, (["04:00"], 1), "Reads new papers overnight and pulls out the results that matter.", ["New papers"], ["One-page notes"]),
    ("Research", "facts", "Fact checker", "reviewer", OPUS, "Second", "mini", 12, 1.0, (3, 0), "Opens every source again and checks that it says what the finding claims.", ["Findings with sources"], ["Verdicts"]),
    ("Research", "digest", "Local summariser", None, LOCAL, "Local model", "laptop", 5, 0, (["06:30", "12:30", "18:30"], 0), "Summarises long documents on this computer with an open model.", ["Long documents"], ["Short summaries"]),
    ("Content", "editor", "Editor in chief", "lead", OPUS, "Main", "mini", 11, 1.3, (["08:15", "15:15"], 1), "Plans the week, edits every draft and asks you before anything is published.", ["Drafts", "Search figures"], ["Edits", "Requests for you"]),
    ("Content", "writer", "Blog writer", None, OPUS, "Main", "mini", 28, 2.7, (["07:15"], 0), "Writes one article a day from the research notes.", ["Findings with sources", "Style guide"], ["Drafts"]),
    ("Content", "seo", "SEO analyst", None, SONNET, "API key", "mini", 13, 0.6, (["05:00"], 0), "Looks at what people search for and where the site ranks.", ["Search figures"], ["Topic list", "Title suggestions"]),
    ("Content", "images", "Image picker", None, HAIKU, "API key", "mini", 4, 0.07, (2, 0), "Finds a fitting picture for each article and writes its alt text.", ["Drafts", "Picture library"], ["Pictures with alt text"]),
    ("Content", "newsletter", "Newsletter sender", None, None, None, "cloud", 0, 0, None, "Sends the approved newsletter every Thursday.", ["Approved newsletter"], ["Sent emails"]),
    ("Finance", "books", "Bookkeeper", None, OPUS, "Second", "mini", 15, 1.1, (["05:30"], 0), "Matches payments to invoices and flags what doesn't add up.", ["Bank export", "Invoices"], ["Matched ledger"]),
    ("Finance", "invoices", "Invoice chaser", None, SONNET, "Second", "mini", 6, 0.3, (["09:45"], 1), "Drafts friendly reminders for late invoices.", ["Matched ledger"], ["Reminder drafts"]),
    ("Finance", "backup", "Backup", None, None, None, "cloud", 0, 0, None, "Copies the ledger to a second place every night.", ["Matched ledger"], ["Encrypted backup"]),
]
SCRIPTS = {"Support/chatbot": ("service", "always on"), "Engineering/nightly": ("script", "daily 02:00"), "Content/newsletter": ("script", "Thursdays 10:00"), "Finance/backup": ("script", "daily 03:00")}
EVENT = {"Support/replies", "Support/checker", "Engineering/fixer", "Engineering/reviewer", "Research/facts", "Content/images"}


def bash(d, c="python3 tools/run.py"):
    return "Bash", {"command": c, "description": d}


def read(p):
    return "Read", {"file_path": p}


def edit(p):
    return "Edit", {"file_path": p}


WORK = {
    "Support/lead": [read("queue/today.md"), read("replies/waiting.md"), bash("Counting tickets older than a day", "wc -l queue/*.md"), ("Write", {"file_path": "orders/reply-writer.md"}), bash("Telling the reply writer what comes first", "./notify replies")],
    "Support/triage": [read("inbox/new.json"), ("Grep", {"pattern": "refund|broken|late"}), bash("Tagging 14 tickets by topic"), edit("queue/today.md")],
    "Support/replies": [read("queue/ticket-1187.md"), ("Grep", {"pattern": "return a gift"}), read("help/returns.md"), ("WebFetch", {"url": "https://example.com/carrier/holiday-times"}), ("Write", {"file_path": "replies/ticket-1187.md"}), read("queue/ticket-1190.md"), ("Write", {"file_path": "replies/ticket-1190.md"}), bash("Asking the checker to look at two replies", "./notify checker")],
    "Support/checker": [read("replies/ticket-1187.md"), read("help/returns.md"), bash("Checking the order dates it quotes", "python3 tools/order.py 1187"), bash("Verdict: approved, one date corrected", "./verdict 1187 APPROVE")],
    "Engineering/lead": [read("issues/open.md"), bash("Reading last night's test results", "cat build/last.log"), ("Agent", {"description": "find duplicate bug reports"}), ("Write", {"file_path": "tasks/cart-total.md"}), bash("Handing the task to the bug fixer", "./notify fixer")],
    "Engineering/fixer": [read("tasks/cart-total.md"), ("Grep", {"pattern": "roundPrice\\("}), read("src/cart/total.ts"), edit("src/cart/total.test.ts"), bash("Running the cart tests: 1 fails, as expected", "npm test -- cart"), edit("src/cart/total.ts"), bash("Running the cart tests again", "npm test -- cart"), bash("Checking types", "tsc --noEmit"), ("Bash", {"command": "gh pr create --fill", "description": "Opening a pull request"})],
    "Engineering/features": [read("tasks/gift-wrap.md"), ("Glob", {"pattern": "src/checkout/**"}), read("src/checkout/options.tsx"), ("TodoWrite", {"todos": [{"content": "Add the gift wrap option", "status": "completed"}, {"content": "Show its price in the summary", "status": "in_progress"}, {"content": "Cover it with a test", "status": "pending"}]}), edit("src/checkout/options.tsx"), edit("src/checkout/summary.tsx"), bash("Running the checkout tests", "npm test -- checkout"), ("Agent", {"description": "check the page with a screen reader"}), edit("src/checkout/options.test.tsx"), bash("Running every test", "npm test")],
    "Engineering/reviewer": [bash("Reading the pull request", "gh pr view 214"), read("src/cart/total.ts"), bash("Running its tests here", "npm test -- cart"), ("Grep", {"pattern": "toFixed"}), bash("Asking for one more test", "gh pr review 214 --request-changes")],
    "Engineering/tests": [bash("Listing files without tests", "npm run coverage"), read("src/shipping/zones.ts"), ("Write", {"file_path": "src/shipping/zones.test.ts"}), bash("Running the new tests", "npm test -- shipping")],
    "Engineering/deps": [read("package.json"), bash("Looking for new versions", "npm outdated"), edit("package.json"), bash("Running every test", "npm test")],
    "Research/lead": [read("findings/index.md"), ("WebSearch", {"query": "consumer survey sustainable packaging 2026"}), ("Write", {"file_path": "briefs/packaging.md"}), bash("Sending the brief to the web researcher", "./notify web")],
    "Research/web": [read("briefs/packaging.md"), ("WebSearch", {"query": "recycled mailer cost per unit small shops"}), ("WebFetch", {"url": "https://example.org/packaging/cost-study"}), ("WebFetch", {"url": "https://example.net/reports/mailers"}), ("Write", {"file_path": "findings/packaging.md"}), ("WebSearch", {"query": "customers pay more for plastic free delivery survey"}), ("WebFetch", {"url": "https://example.org/surveys/delivery"}), edit("findings/packaging.md"), bash("Passing the findings to the fact checker", "./notify facts")],
    "Research/papers": [("Glob", {"pattern": "papers/new/*.pdf"}), read("papers/new/packaging-lifecycle.pdf"), ("Write", {"file_path": "notes/packaging-lifecycle.md"})],
    "Research/facts": [read("findings/packaging.md"), ("WebFetch", {"url": "https://example.org/packaging/cost-study"}), ("WebFetch", {"url": "https://example.org/surveys/delivery"}), bash("Verdict: 7 of 8 claims hold", "./verdict packaging CHANGES")],
    "Content/editor": [read("drafts/thursday.md"), read("style-guide.md"), edit("drafts/thursday.md"), ("Write", {"file_path": "inbox/headline.md"}), bash("Sending notes to the writer", "./notify writer")],
    "Content/writer": [read("findings/packaging.md"), read("style-guide.md"), ("WebSearch", {"query": "how small shops switched to paper mailers"}), ("Write", {"file_path": "drafts/thursday.md"}), edit("drafts/thursday.md"), bash("Checking spelling and links", "python3 tools/check.py drafts/thursday.md"), bash("Telling the editor the draft is ready", "./notify editor")],
    "Content/seo": [bash("Reading this week's search figures"), ("WebSearch", {"query": "paper mailers for small business"}), ("Write", {"file_path": "topics/next-week.md"})],
    "Content/images": [read("drafts/thursday.md"), ("Glob", {"pattern": "library/parcels/*.jpg"}), edit("drafts/thursday.md")],
    "Finance/books": [read("bank/export.csv"), bash("Matching payments"), edit("ledger/december.csv"), bash("Checking that the totals agree")],
    "Finance/invoices": [read("ledger/late.csv"), ("Write", {"file_path": "reminders/drafts.md"})],
}
DONE = {
    "Support/lead": "The queue is under control: 31 open, none older than a day. One refund needs your decision.", "Support/triage": "14 tickets sorted: 9 about delivery, 3 returns, 2 urgent.",
    "Support/replies": "Two replies drafted and sent to the checker.", "Support/checker": "Approved both replies. Corrected one delivery date.",
    "Engineering/lead": "Three new tasks written. The gift wrap option can ship once you approve it.", "Engineering/fixer": "Fixed the rounding error in the cart total. Pull request opened, all tests pass.",
    "Engineering/features": "Gift wrap can be chosen at checkout and shows in the summary. All tests pass.", "Engineering/reviewer": "Sent one pull request back: it needs a test for an empty cart.",
    "Engineering/tests": "Added 11 tests for shipping zones. Coverage is up to 84%.", "Engineering/deps": "Updated 4 packages. All tests pass.",
    "Research/lead": "Next question: does plastic-free delivery bring customers back? Brief written.", "Research/web": "Eight findings with sources on packaging cost.",
    "Research/papers": "Two papers read. One is worth a closer look.", "Research/facts": "Seven of eight claims hold. One source says less than we claimed.", "Research/digest": "Summarised 3 documents, 41 pages in all.",
    "Content/editor": "Thursday's draft is edited. I need you to choose the headline.", "Content/writer": "Draft ready: how small shops moved to paper mailers.",
    "Content/seo": "Five topics for next week, sorted by interest.", "Content/images": "One picture chosen, with alt text.", "Finance/books": "Done.", "Finance/invoices": "Done.",
}
TALK = [("Support/triage", "Support/replies", "handoff", "Six tickets are ready to answer, two of them urgent.", "today's queue"), ("Support/replies", "Support/checker", "handoff", "Two drafts to check.", "tickets 1187, 1190"),
        ("Support/checker", "Support/replies", "agree", "Both can go. I corrected the delivery date in the first one.", "tickets 1187, 1190"), ("Engineering/lead", "Engineering/fixer", "handoff", "The cart total is one cent off with three items. Brief attached.", "cart total"),
        ("Engineering/fixer", "Engineering/reviewer", "handoff", "Fixed, with a test that failed before.", "pull request 214"), ("Engineering/reviewer", "Engineering/fixer", "argue", "Please add a test for an empty cart before this goes in.", "pull request 214"),
        ("Research/lead", "Research/web", "handoff", "What does recycled packaging really cost a small shop?", "packaging"), ("Research/web", "Research/facts", "handoff", "Eight claims, each with its source.", "packaging"),
        ("Research/facts", "Research/web", "argue", "The survey asked 200 people, not 2,000. Please correct claim 5.", "packaging"), ("Research/facts", "Content/writer", "handoff", "These seven findings are safe to use.", "packaging"),
        ("Content/writer", "Content/editor", "handoff", "Thursday's draft is ready for you.", "Thursday's article"), ("Content/editor", "Content/writer", "note", "Good. Shorten the introduction and start with the shop owner.", "Thursday's article"),
        ("Content/seo", "Content/editor", "note", "People search for “paper mailers”, not “sustainable packaging”.", "next week")]
ASKS = {
    "Engineering/lead": ("gift-wrap-release.md", "Release the gift wrap option?", """The gift wrap option is finished and reviewed. It can go live as soon as you say so.

## What changes for customers
- A tick box “Gift wrap (+3.50)” at checkout
- The price shows as its own line in the summary and on the receipt

## How it was checked
| Check | Result |
|---|---|
| Tests | 412 passed, 0 failed |
| Code review | approved after one change |
| Screen reader | the option and its price are read out |

## If something goes wrong
It sits behind a switch. Turning it off takes one minute and needs no new release."""),
    "Support/lead": ("refund-1042.md", "Refund order 1042? It is above my limit", """A customer asks for 184.00 back. I may only approve refunds up to 100.00 myself.

## What happened
The parcel arrived eleven days late and one of two items was damaged. The customer sent photos.

## What I suggest
Refund the damaged item in full (124.00) and offer a 20.00 voucher for the delay.

- **Approve**: I do what I suggest above
- **Decline**: tell me what to offer instead"""),
    "Content/editor": ("headline.md", "Choose the headline for Thursday's article", """The article is edited and fact-checked. Three headlines are left:

1. How three small shops moved to paper mailers
2. Paper mailers: what they really cost a small shop
3. We asked three shop owners why they dropped plastic

I prefer the second one, because it says what the reader gets. Approve to go with it, or write your own in the comment."""),
}
TODO = {"Support/lead": ["Write a help page about gift returns", "Agree holiday opening hours for the chat"], "Engineering/lead": ["Split the checkout page into smaller files", "Retire the old search index", "Plan the move to the new payment page"],
        "Engineering/features": ["Remember the last delivery address", "Dark mode for the order page"], "Research/lead": ["Compare two delivery partners", "Ask ten customers about packaging"], "Content/editor": ["Plan January", "Refresh the five oldest articles"]}


def key(a):
    return a[0] + "/" + a[1]


def folder(k):
    return os.path.join(ROOT, *k.lower().split("/"))


def iso(t):
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(t))


def put(p, text, mtime=None):
    os.makedirs(os.path.dirname(p), exist_ok=True)
    with open(p, "w", encoding="utf-8") as f:
        f.write(text)
    if mtime:
        os.utime(p, (mtime, mtime))


# ------------------------------------------------------------------ run logs
def run_path(k, start):
    return os.path.join(folder(k), "logs", time.strftime("run-%Y%m%d-%H%M%S.jsonl", time.localtime(start)))


def opening(k, a, t):
    if a[4] == LOCAL:
        return [{"type": "start", "time": iso(t), "model": LOCAL}]
    return [{"type": "system", "subtype": "init", "model": a[4], "claude_code_version": "demo", "apiKeySource": "ANTHROPIC_API_KEY" if a[5] == "API key" else "none", "session_id": "demo"}]


def one_step(k, a, t, took, i, say=None):
    if a[4] == LOCAL:
        return [{"type": "step", "time": iso(t), "kind": ["read", "work", "build"][i % 3], "text": ["Reading a long document", "Summarising part %d" % (i + 1), "Writing the summary"][i % 3]}]
    name, inp = WORK[k][i % len(WORK[k])]
    content = ([{"type": "text", "text": say}] if say else []) + [{"type": "tool_use", "id": "t%d-%d" % (t, i), "name": name, "input": inp}]
    return [{"type": "assistant", "session_id": "demo", "timestamp": iso(t), "message": {"id": "m%d-%d" % (t, i), "model": a[4], "content": content, "usage": {"input_tokens": 40, "output_tokens": 300 + 40 * i, "cache_read_input_tokens": 21000 + 3100 * i, "cache_creation_input_tokens": 1800}}},
            {"type": "user", "session_id": "demo", "timestamp": iso(t + took), "message": {"content": [{"type": "tool_result", "tool_use_id": "t%d-%d" % (t, i), "content": "ok"}]}}]


def closing(k, a, start, end, cost, rate, bad=None):
    text = bad or DONE[k]
    tout = int(900 + cost * 5200)
    if a[4] == LOCAL:
        return [{"type": "end", "time": iso(end), "status": "ok", "input_tokens": 52000, "output_tokens": 2100, "summary": text}]
    out = []
    if rate:
        out.append({"type": "rate_limit_event", "rate_limit_info": {"status": "allowed", "unifiedWindows": rate}})
    out.append({"type": "result", "subtype": "success", "is_error": bool(bad), "duration_ms": int((end - start) * 1000), "num_turns": 6, "total_cost_usd": round(cost, 4), "result": text,
                "modelUsage": {a[4]: {"inputTokens": int(900 + cost * 2500), "outputTokens": tout, "cacheReadInputTokens": int(60000 + cost * 620000), "cacheCreationInputTokens": int(12000 + cost * 41000), "costUSD": round(cost, 4)}}})
    return out


def lines(L):
    return "".join(json.dumps(x, ensure_ascii=False) + "\n" for x in L)


def history(now):
    """[agent, start, minutes, cost] for the last five weeks, busier towards today."""
    out = []
    for a in A:
        if not a[9]:
            continue
        when, weekdays = a[9]
        for d in range(36):
            day = dt.datetime.fromtimestamp(now) - dt.timedelta(days=35 - d)
            if weekdays and day.weekday() > 4 and d < 34:
                continue
            times = when if isinstance(when, list) else ["%02d:%02d" % (R.choice([8, 9, 10, 11, 12, 14, 15, 16, 17, 18, 21]), R.randrange(60)) for _ in range(when)]
            for x in sorted(set(times)):
                if R.random() > 0.72 + 0.26 * d / 35:
                    continue
                h, m = map(int, x.split(":"))
                t = day.replace(hour=h, minute=m, second=R.randrange(50), microsecond=0).timestamp() + (R.randrange(240) if isinstance(when, list) else 0)
                mins, cost = a[7] * R.uniform(0.6, 1.6), a[8] * R.uniform(0.55, 1.7)
                if t + mins * 60 < now - 240:
                    out.append([a, t, mins, cost])
    return sorted(out, key=lambda x: x[1])


class Limits:
    """How full each account's 5-hour and weekly windows are, from what its runs cost."""

    def __init__(self, runs, now):
        hour = int(now // 3600) * 3600
        self.reset = {"Main": hour + 26 * 3600, "Second": hour + 75 * 3600}
        self.week, self.block, self.cap = collections.Counter(), collections.Counter(), {}
        peak = collections.Counter()
        for a, t, mins, cost in runs:
            if a[5] in self.reset:
                self.week[(a[5], self.week_end(a[5], t))] += cost
                peak[(a[5], int(t // 18000))] += cost
        for acc, target in (("Main", 0.86), ("Second", 0.41)):
            self.cap[acc] = self.week[(acc, self.reset[acc])] / target
            self.cap[acc + "5"] = max(v for (x, _), v in peak.items() if x == acc) * 1.08
        self.week.clear()

    def week_end(self, acc, t):
        e = self.reset[acc]
        while e - 7 * DAY > t:
            e -= 7 * DAY
        return e

    def add(self, acc, t, cost):
        if acc not in self.reset:
            return None
        w, b = (acc, self.week_end(acc, t)), (acc, int(t // 18000))
        self.week[w] += cost
        self.block[b] += cost
        return {"five_hour": {"utilization": round(self.block[b] / self.cap[acc + "5"], 2), "resetsAt": (b[1] + 1) * 18000},
                "seven_day": {"utilization": min(0.99, round(self.week[w] / self.cap[acc], 3)), "resetsAt": w[1]}}


LIMITS, ACTIVE, BY = None, {}, {key(a): a for a in A}
STARTERS = ["Engineering/features", "Support/replies", "Research/web", "Content/writer", "Engineering/reviewer"]


def build():
    """Write the demo company to demo/ and return the path of its agents.json."""
    global LIMITS
    if os.path.exists(ROOT):
        if not os.path.exists(MARK):
            raise SystemExit("%s exists but wasn't made by the demo. Move it away first." % ROOT)
        shutil.rmtree(ROOT)
    now = time.time()
    put(MARK, "This folder is made by demo.py and is replaced each time the demo starts.\n")
    agents = []
    for a in A:
        k = key(a)
        kind, sched = SCRIPTS.get(k, ("agent", None))
        if a[9]:
            sched = ("weekdays " if a[9][1] else "daily ") + ", ".join(a[9][0]) if isinstance(a[9][0], list) else "when work arrives"
        x = {"team": a[0], "id": a[1], "name": a[2], "machine": a[6], "kind": kind, "what": a[10], "schedule": sched, "folder": "~/agents/" + k.lower(), "inputs": a[11], "outputs": a[12]}
        if a[9]:
            x.update(model=a[4], account=a[5], runs=os.path.join(folder(k), "logs", "run-*.jsonl"), instructions=os.path.join(folder(k), "INSTRUCTIONS.md"), started_by="a short script" if k in EVENT else "launchd")
            put(os.path.join(folder(k), "INSTRUCTIONS.md"), "# %s\n\n%s\n\n## Reads from\n%s\n\n## Produces\n%s\n\n## Rules\n- Do one thing per run and finish it\n- Write down where every fact comes from\n- When a decision belongs to a person, write a request to `inbox/` and stop\n"
                % (a[2], a[10], "\n".join("- " + s for s in a[11]), "\n".join("- " + s for s in a[12])), now - R.randrange(3, 40) * DAY)
        else:
            x["log"] = os.path.join(folder(k), "job.log")
            put(x["log"], "finished without errors\n", now - (30 if kind == "service" else R.randrange(5, 20) * 3600))
        if a[3]:
            x["role"] = a[3]
        if k in EVENT:
            x["event_driven"] = True
        if k in ASKS:
            x["inbox"] = os.path.join(folder(k), "inbox")
        if k in TODO:
            x["todo"] = os.path.join(folder(k), "TODO.md")
            put(x["todo"], "".join("- [ ] %s\n" % s for s in TODO[k]))
        agents.append(x)
    runs = history(now)
    LIMITS = Limits(runs, now)
    last_deps = max(i for i, r in enumerate(runs) if key(r[0]) == "Engineering/deps")
    recent = {key(r[0]): i for i, r in enumerate(runs)}
    for i, (a, t, mins, cost) in enumerate(runs):
        k, end = key(a), t + mins * 60
        n = len(WORK.get(k, [1, 2, 3])) if recent[k] == i else 1
        L = opening(k, a, t)
        for j in range(n):
            L += one_step(k, a, t + (end - t) * j / n, (end - t) / n * 0.6, j)
        bad = "The package registry didn't answer three times in a row, so nothing was updated." if i == last_deps else "The website didn't load, so this run stopped early." if R.random() < 0.015 and recent[k] != i else None
        put(run_path(k, t), lines(L + closing(k, a, t, end, cost, LIMITS.add(a[5], end, cost), bad)), end)
    for j, k in enumerate(STARTERS):
        begin(k, now - 90 - 170 * j, now)
    talk, t = [], now - 2.6 * DAY
    while t < now - 1500:
        f = TALK[len(talk) % len(TALK)]
        talk.append(dict(zip(("from", "to", "kind", "text", "item"), f), time=iso(t)))
        t += R.uniform(0.6, 3.2) * 3600
    for f, ago in ((TALK[8], 410), (TALK[2], 230), (TALK[11], 120)):
        talk.append(dict(zip(("from", "to", "kind", "text", "item"), f), time=iso(now - ago)))
    put(os.path.join(ROOT, "handoffs.jsonl"), lines(talk))
    for i, (k, (name, title, body)) in enumerate(ASKS.items()):
        put(os.path.join(folder(k), "inbox", name), "# %s\n\n%s\n" % (title, body), now - (2 + 5 * i) * 3600)
    cfg = {"title": "Agents", "demo": True, "refresh_minutes": 2, "live_seconds": 3, "slow_seconds": 6,
           "machines": [{"id": "laptop", "name": "Laptop", "desc": "Your own computer"}, {"id": "mini", "name": "Office mini", "desc": "A small computer that is always on", "handoffs": [os.path.join(ROOT, "handoffs.jsonl")]}, {"id": "cloud", "name": "Cloud server", "desc": "A rented Linux server"}],
           "accounts": {"API key": {"kind": "api", "note": "for small side jobs"}, "Local model": {"note": "runs on this computer"}},
           "teams": [dict({"id": i, "name": n, "floor": f}, **({"private": True} if i == "Finance" else {})) for i, n, f in TEAMS], "agents": agents}
    p = os.path.join(ROOT, "agents.json")
    put(p, json.dumps(cfg, indent=2, ensure_ascii=False) + "\n")
    return p


# ------------------------------------------------------------------ what happens while the page is open
def append(p, L):
    with open(p, "a", encoding="utf-8") as f:
        f.write(lines(L))


def begin(k, start, now):
    a, p = BY[k], run_path(k, start)
    put(p, lines(opening(k, a, start)))
    t, i = start + 5, 0
    while t < now - 6:
        append(p, one_step(k, a, t, 8, i))
        t, i = t + R.uniform(16, 38), i + 1
    ACTIVE[k] = {"path": p, "start": start, "i": i, "next": now + R.uniform(1, 9), "left": R.randrange(9, 20)}


def tick(now):
    for k, x in list(ACTIVE.items()):
        if now < x["next"]:
            continue
        a = BY[k]
        if x["left"] > 0:
            append(x["path"], one_step(k, a, now - 1, 1, x["i"]))
            x.update(i=x["i"] + 1, left=x["left"] - 1, next=now + R.uniform(5, 16))
            continue
        cost = a[8] * R.uniform(0.7, 1.3)
        append(x["path"], closing(k, a, x["start"], now, cost, LIMITS.add(a[5], now, cost)))
        del ACTIVE[k]
        said = [t for t in TALK if t[0] == k]
        if said:
            append(os.path.join(ROOT, "handoffs.jsonl"), [dict(zip(("from", "to", "kind", "text", "item"), R.choice(said)), time=iso(now))])
        nxt = said[0][1] if said and said[0][1] not in ACTIVE and R.random() < 0.7 else R.choice([k2 for k2 in WORK if k2 not in ACTIVE and k2 != "Engineering/deps"])
        begin(nxt, now, now)


def react(now, seen):
    """When you ask something, the agent adds an answer to its request after a few seconds, and it is back on your desk."""
    for k, (name, _, _) in ASKS.items():
        p = os.path.join(folder(k), "inbox", name)
        q = p[:-3] + ".answer.json"
        if not os.path.exists(q) or os.path.getmtime(q) < os.path.getmtime(p):
            continue
        with open(q, encoding="utf-8") as f:
            a = json.load(f)
        if a["answer"] in ("ask", "comment") and now - seen.setdefault((k, a["at"]), now) > 12:
            append_text = "\n## You wrote\n%s\n\n## My answer\nThis is a demo, so I can't really look it up. A real agent would read your note at its next run, do the work and update this request.\n" % a["note"]
            with open(p, "a", encoding="utf-8") as f:
                f.write(append_text)
    log = os.path.join(folder("Support/chatbot"), "job.log")
    os.utime(log)


def keep_moving():
    seen = {}
    while True:
        time.sleep(1)
        try:
            tick(time.time())
            react(time.time(), seen)
        except OSError:
            pass
