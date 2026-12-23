/* Live house: an isometric view of every agent, drawn on a plain canvas (no libraries).
   Data: DATA (data.json, from index.html) for who the agents are, and live.json every 3 s for what they are doing.
   Everything an agent "does" here comes from a real signal; the rules are in stateOf() and in the "How to read this" note. */
(() => {
"use strict";
const HX = 32, HY = 16, ZH = 40;                               // half tile width/height and pixels per unit of height
const P = (x, y, z = 0) => [(x - y) * HX, (x + y) * HY - z * ZH];
const TAU = Math.PI * 2, clamp = (v, a, b) => Math.max(a, Math.min(b, v)), lerp = (a, b, t) => a + (b - a) * t;
const EAST = 0, SOUTH = Math.PI / 2, VIEWER = Math.PI / 4, SRIGHT = -Math.PI / 4, SLEFT = 3 * Math.PI / 4;
const CALM = matchMedia("(prefers-reduced-motion: reduce)");
const team = id => DATA.teams.find(t => t.id === id) || {id, name: id, color: "#888888"};

let LIVE = null, SLOW = null, SLOW_V = -1, FAILS = 0, TIMER = null, RAF = 0, ACTIVE = false;
let PICK = null, HOVER = null, FILTER = null, SIDE = "now", DOCI = 0, WALLS = 1.45, FOLLOW = false, AUTO = true;   // AUTO: keep the whole house in view until the user moves the camera
const DOCS = {}, BODY = {}, USED = new Map();                    // USED: slot id -> agent key
let ROOMS = [], OFFICE = null, STATICS = [], GRID = null, BUILT = "";

// ------------------------------------------------------------------ small helpers
function hash(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
function rng(seed) { let a = seed; return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function rgb(h) { const n = parseInt(h.slice(1), 16); return [n >> 16, (n >> 8) & 255, n & 255]; }
const mem = {};
function shade(h, f) { const k = h + f; if (mem[k]) return mem[k]; const c = rgb(h).map(v => Math.round(f <= 1 ? v * f : v + (255 - v) * (f - 1))); return mem[k] = "#" + c.map(v => clamp(v, 0, 255).toString(16).padStart(2, "0")).join(""); }
function mix(a, b, t) { const A = rgb(a), B = rgb(b); return "#" + A.map((v, i) => Math.round(lerp(v, B[i], t)).toString(16).padStart(2, "0")).join(""); }
const cat = k => (DATA && DATA.agents[k] && DATA.agents[k].cat) || {};
const isBot = k => cat(k).kind !== "agent";                    // scripts and services are drawn as robots
const teamOf = k => k.split("/")[0], idOf = k => k.split("/").slice(1).join("/");
let TWINS = null;                                               // names used in more than one team get the team added
function nameOf(k) {
  if (k === "you") return "You";
  if (!TWINS || TWINS.of !== DATA) { TWINS = {of: DATA, c: {}}; for (const x in DATA.agents) TWINS.c[cat(x).name] = (TWINS.c[cat(x).name] || 0) + 1; }
  const n = cat(k).name || idOf(k); return TWINS.c[n] > 1 ? `${n} (${team(teamOf(k)).name})` : n;
}
const hm = t => t ? tshort.format(new Date(t * 1000)) : "–";
const cap = s => s ? s[0].toUpperCase() + s.slice(1) : s;

// ------------------------------------------------------------------ how each agent looks (stable per agent)
const SKIN = ["#f3cfae", "#e6b48c", "#cf9467", "#a86e45", "#7c4c2e", "#f7dcc4"], HAIR = ["#2a1d16", "#4d3120", "#7d5230", "#b9874a", "#d9b56b", "#1c1c22", "#8b8b90", "#93402a"];
const LEGS = ["#2f3d5c", "#4a4a52", "#6b5b45", "#27323f", "#7a3f4d", "#3f5a4a"], CUTS = ["short", "bob", "long", "bun", "crop", "side"];
const LOOKS = {};
const isBoss = k => cat(k).role === "lead";
const isReviewer = k => cat(k).role === "reviewer" || !cat(k).role && /review|check|judge|audit|verif/i.test(k);
function look(k) {
  if (LOOKS[k]) return LOOKS[k];
  const r = rng(hash(k)), one = a => a[Math.floor(r() * a.length)], fc = team(teamOf(k)).color;
  return LOOKS[k] = {skin: one(SKIN), hair: one(HAIR), cut: one(CUTS), legs: one(LEGS), top: mix(fc, one(["#ffffff", "#20242c", "#ffffff", "#f4e3c0"]), r() * .32), skirt: r() < .28, team: fc,
    boss: isBoss(k), glasses: isReviewer(k), shoe: one(["#23222a", "#5a3a26", "#e9e6df"]), blanket: mix(fc, one(["#ffffff", "#31406e", "#f1d9b0"]), .25 + r() * .3), bob: r() * 9};
}

// ------------------------------------------------------------------ what is each agent doing?
// kind -> [icon, words, where it goes in its room, pose]
const ACT = {
  web: ["🌐", "Researching online", "read", "read"], read: ["📖", "Reading", "read", "read"], review: ["🔍", "Reviewing", "meet", "read"], verdict: ["⚖️", "Giving a verdict", "meet", "talk"],
  build: ["🔨", "Building", "desk", "type"], test: ["🧪", "Testing", "desk", "type"], talk: ["✉️", "Sending a message", "desk", "phone"], plan: ["📝", "Planning", "desk", "type"],
  helper: ["👥", "Briefing helpers", "meet", "talk"], think: ["💭", "Thinking", null, null], work: ["⌨️", "Working", "desk", "type"], tool: ["🛠️", "Using a tool", "desk", "type"]};
const TALKS = {handoff: ["📄", "handed work to"], agree: ["👍", "approved work from"], argue: ["💢", "sent work back to"], note: ["💬", "left a note for"], escalate: ["🙋", "raised something with"]};
const GROUPS = [["working", "Working", "🔨"], ["talking", "Talking", "💬"], ["attention", "Need you", "❗"], ["idle", "Idle", "☕"], ["sleeping", "Asleep", "💤"], ["duty", "On duty", "🟢"]];
let ST = {}, NEEDS = {}, TODOS = {}, TALKBY = {};

function reindex() {
  NEEDS = {}; TODOS = {}; TALKBY = {};
  if (!SLOW) return;
  for (const n of SLOW.need) if (!Desk.gone(n)) (NEEDS[n.a] = NEEDS[n.a] || []).push(n);
  for (const n of SLOW.todo) (TODOS[n.a] = TODOS[n.a] || []).push(n);
  for (const t of SLOW.talk) for (const k of [t.from, t.to]) (TALKBY[k] = TALKBY[k] || []).push(t);
}

function stateOf(k, now) {
  const a = DATA.agents[k], c = a.cat, r = LIVE && LIVE.runs[k], bot = isBot(k), needs = NEEDS[k] || [];
  const base = {k, bot, needs, run: r};
  if (r) {                                                      // this agent has a run log that isn't finished
    const steps = r.steps || [], L = steps[steps.length - 1];
    let kind = "work", say = "Working (no steps in its log yet)";
    if (L) {
      const rev = isReviewer(k), as = x => rev && (x === "read" || x === "build" || x === "test") ? "review" : x;
      kind = as(L.k); say = L.s || (r.private ? "Step text is hidden for this team" : ACT[kind] ? ACT[kind][1] : "");
      if (!r.waiting && now - (r.last || L.t || now) > 12) { kind = "think"; say = "Thinking about: " + (L.s || "its next step"); }
      const near = steps.filter(s => s.t && now - s.t < 100).slice(-7), tally = {};
      near.forEach(s => { const z = (ACT[as(s.k)] || ACT.work)[2]; if (z) tally[z] = (tally[z] || 0) + 1; });
      base.zone = Object.keys(tally).sort((x, y) => tally[y] - tally[x])[0];
    }
    const A = ACT[kind] || ACT.work;
    return {...base, group: "working", kind, icon: A[0], title: A[1], say, zone: base.zone || A[2] || "desk", since: r.start};
  }
  const waiting = () => ({...base, group: "attention", kind: "you", icon: "🙋", title: "Waiting for you", say: needs.length > 1 ? `${needs.length} things for you. First: ${needs[0].s}` : needs[0].s, zone: "queue", since: needs[0].t});
  const job = (LIVE && LIVE.jobs[k]) || a.job;
  if (bot) {
    const always = c.kind === "service";
    if (c.enabled === false) return {...base, group: "sleeping", kind: "off", icon: "⏻", title: "Switched off", say: "Disabled", zone: "dock"};
    if (always) {
      if (job && job.pid == null) return {...base, group: "attention", kind: "down", icon: "❗", title: "Not running", say: "This always-on job has no running process", zone: "dock"};
      if (needs.length) return waiting();
      return {...base, group: "duty", kind: "duty", icon: "🟢", title: "On duty", say: job ? "Always on: running now" : "Always on", zone: "dock"};
    }
    if (job && job.pid != null) return {...base, group: "working", kind: "job", icon: "⚙️", title: "Running its job", say: c.what || "", zone: "dock"};
  }
  const talks = TALKBY[k] || [], T = talks[talks.length - 1];
  if (T && now - T.t < 15 * 60 && T.from !== T.to) {
    const other = T.from === k ? T.to : T.from, w = TALKS[T.kind] || TALKS.note;
    if (other !== "you" && DATA.agents[other]) return {...base, group: "talking", kind: T.kind, icon: w[0], title: T.kind === "argue" ? "Disagreeing" : "Talking", zone: "pair", talk: T, other, since: T.t,
      say: `${T.from === k ? "It" : nameOf(T.from)} ${w[1]} ${T.to === k ? "it" : nameOf(T.to)}: ${T.text}`};
  }
  if (!bot && (a.health === "red" || a.health === "amber")) return {...base, group: "attention", kind: "problem", icon: "❗", title: "Has a problem", say: cap(a.health_why), zone: "queue"};
  if (needs.length) return waiting();
  if (bot) return {...base, group: "sleeping", kind: "docked", icon: "🔌", title: "On its charger", say: "Waits for its next scheduled wake-up. " + (c.schedule || ""), zone: "dock"};
  if (c.enabled === false) return {...base, group: "sleeping", kind: "off", icon: "⏻", title: "Retired", say: "Switched off", zone: "bed"};
  const last = SLOW && SLOW.last[k], end = Math.max((last && last.last) || 0, (a.last_run && a.last_run.end) || 0), nx = a.next_usual;
  if (end && now - end < 90 * 60) return {...base, group: "idle", kind: "idle", icon: "☕", title: "Taking a break", say: `Finished its last run ${ago(end)}`, zone: "lounge", since: end};
  if (nx && nx - now < 3600) return {...base, group: "idle", kind: "idle", icon: "☕", title: "Up and waiting", say: "It usually starts about now", zone: "lounge"};
  return {...base, group: "sleeping", kind: "sleep", icon: "💤", title: "Asleep", say: (nx ? `Usually wakes ${tfmt.format(new Date(nx * 1000))}. ` : "No regular time: it wakes when there is work. ") + (end ? `Last ran ${ago(end)}.` : "No runs recorded."), zone: "bed"};
}

// ------------------------------------------------------------------ the lot: rooms, furniture, places to be
const box = (c, x, y, z, w, d, h, col, o = {}) => {
  const q = (pts, f) => { c.beginPath(); pts.forEach((p, i) => { const s = P(...p); i ? c.lineTo(s[0], s[1]) : c.moveTo(s[0], s[1]); }); c.closePath(); c.fillStyle = f; c.fill(); if (!o.noline) { c.strokeStyle = "rgba(20,16,30,.16)"; c.lineWidth = .7; c.stroke(); } };
  const X = x + w, Y = y + d, Z = z + h;
  q([[x, Y, z], [X, Y, z], [X, Y, Z], [x, Y, Z]], o.left || shade(col, .84));
  q([[X, y, z], [X, Y, z], [X, Y, Z], [X, y, Z]], o.right || shade(col, .68));
  q([[x, y, Z], [X, y, Z], [X, Y, Z], [x, Y, Z]], o.top || col);
};
const poly = (c, pts, f) => { c.beginPath(); pts.forEach((p, i) => { const s = P(...p); i ? c.lineTo(s[0], s[1]) : c.moveTo(s[0], s[1]); }); c.closePath(); c.fillStyle = f; c.fill(); };
const blob = (c, x, y, r, f) => { c.beginPath(); c.arc(x, y, r, 0, TAU); c.fillStyle = f; c.fill(); };

const ART = {
  bed(c, o) { box(c, 0, 0, 0, 1.12, .1, .82, o.wood); box(c, 0, .1, .1, 1.12, 2, .2, o.wood); box(c, .04, .1, .3, 1.04, 1.96, .16, "#f3efe6"); box(c, .2, .2, .46, .72, .42, .09, "#ffffff"); if (o.made) ART.cover(c, o); },
  cover(c, o) { const h = o.made ? .06 : .17; box(c, .02, .78, .46, 1.08, 1.3, h, o.col); box(c, .02, .78, .46 + h, 1.08, .24, .025, shade(o.col, 1.45)); },
  shelf(c, o) { box(c, 0, 0, 0, .42, 1.4, 1.75, o.wood); const r = rng(o.seed), cols = ["#c0463c", "#3f6fb0", "#e0b04a", "#4d9a68", "#8a5ab0", "#e6e0d0", "#2f3a50"];
    for (let s = 0; s < 4; s++) { const z = .12 + s * .41; poly(c, [[.421, .07, z], [.421, 1.33, z], [.421, 1.33, z + .34], [.421, .07, z + .34]], shade(o.wood, .42)); let y = .1; while (y < 1.22) { const w = .06 + r() * .07, h = .2 + r() * .12; if (r() > .12) poly(c, [[.43, y, z], [.43, y + w, z], [.43, y + w, z + h], [.43, y, z + h]], cols[Math.floor(r() * cols.length)]); y += w + .012; } } },
  armchair(c, o) { box(c, 0, 0, 0, .28, 1, .95, o.col); box(c, .28, 0, 0, .72, .2, .6, o.col); box(c, .28, .2, 0, .72, .6, .42, shade(o.col, 1.15)); box(c, .28, .8, 0, .72, .2, .6, o.col); },
  chair(c, o) { box(c, .1, .1, 0, .06, .06, .42, "#555a66"); box(c, .5, .5, 0, .06, .06, .42, "#555a66"); if (o.side === "y") { box(c, .06, .02, .3, .56, .1, .72, o.col); box(c, .06, .12, .4, .56, .5, .08, o.col); } else { box(c, .02, .06, .3, .1, .56, .72, o.col); box(c, .12, .06, .4, .5, .56, .08, o.col); } },
  desk(c, o) { box(c, 0, .04, 0, .08, .08, .7, "#6b6f7a"); box(c, .72, 1.3, 0, .08, .08, .7, "#6b6f7a"); box(c, 0, 1.3, 0, .08, .08, .7, "#6b6f7a"); box(c, .72, .04, 0, .08, .08, .7, "#6b6f7a"); box(c, 0, 0, .7, .82, 1.42, .07, o.wood);
    box(c, .08, .42, .77, .24, .5, .03, "#e9ebf0"); box(c, .52, .56, .77, .14, .28, .06, "#33363f"); box(c, .56, .3, .86, .07, .82, .5, "#2b2e37"); box(c, .2, 1.1, .77, .13, .13, .14, o.col); poly(c, [[.1, .08, .775], [.42, .06, .775], [.42, .3, .775], [.1, .32, .775]], "#ffffff"); },
  table(c, o) { box(c, .6, .9, 0, .4, .4, .66, shade(o.wood, .7)); box(c, 0, 0, .66, 1.6, 2.2, .08, o.wood); poly(c, [[.2, .3, .745], [.55, .3, .745], [.55, .75, .745], [.2, .75, .745]], "#fff"); poly(c, [[.7, .2, .745], [1.1, .28, .745], [1, .6, .745], [.62, .5, .745]], "#f2f5ff"); poly(c, [[.85, 1.2, .745], [1.25, 1.2, .745], [1.25, 1.65, .745], [.85, 1.65, .745]], "#fff6d8"); box(c, .3, 1.5, .74, .14, .14, .13, o.col); },
  sofa(c, o) { const w = o.w; box(c, 0, 0, 0, w, .28, .88, o.col); box(c, 0, .28, 0, .22, .7, .56, o.col); box(c, .22, .28, 0, w - .44, .66, .4, shade(o.col, 1.14)); box(c, w - .22, .28, 0, .22, .7, .56, o.col); },
  bean(c, o) { const p = P(.45, .45, .18); c.save(); c.translate(p[0], p[1]); c.scale(1, .68); blob(c, 0, 5, 24, shade(o.col, .72)); blob(c, 0, 0, 23, o.col); blob(c, -5, -7, 12, shade(o.col, 1.2)); c.restore(); },
  low(c, o) { box(c, .06, .06, 0, 1.2, .5, .28, shade(o.wood, .7)); box(c, 0, 0, .28, 1.32, .62, .06, o.wood); poly(c, [[.2, .12, .345], [.55, .1, .345], [.55, .4, .345], [.2, .42, .345]], "#d94f4f"); box(c, .85, .22, .34, .14, .14, .12, "#fff"); },
  bar(c, o) { box(c, 0, 0, 0, 1.7, .6, .9, "#f0ece2"); box(c, -.04, -.04, .9, 1.78, .68, .07, "#5a4636"); box(c, .15, .12, .97, .4, .34, .42, "#31343d"); box(c, .24, .46, 1.02, .1, .03, .1, "#ff6b4a", {noline: 1}); for (let i = 0; i < 3; i++) box(c, .8 + i * .24, .22, .97, .12, .12, .13, ["#fff", o.col, "#fff"][i]); },
  plant(c, o) { box(c, .18, .18, 0, .34, .34, .34, "#b5663c"); const p = P(.35, .35, .4), r = rng(o.seed); for (let i = 0; i < 11; i++) { const a = -Math.PI * (.08 + r() * .84), l = 17 + r() * 19; c.beginPath(); c.moveTo(p[0], p[1]); c.quadraticCurveTo(p[0] + Math.cos(a) * l * .5, p[1] + Math.sin(a) * l * .95, p[0] + Math.cos(a) * l, p[1] + Math.sin(a) * l * .8); c.strokeStyle = shade("#3f8f45", .7 + r() * .6); c.lineWidth = 4.4; c.lineCap = "round"; c.stroke(); } },
  dock(c, o) { poly(c, [[.02, .02, .01], [.9, .02, .01], [.9, .9, .01], [.02, .9, .01]], "#3b4256"); poly(c, [[.12, .12, .02], [.8, .12, .02], [.8, .8, .02], [.12, .8, .02]], "#59637f"); box(c, .02, .02, 0, .16, .88, .62, "#c9cfdd"); box(c, .18, .34, .34, .03, .24, .12, o.col, {noline: 1}); },
  bigdesk(c, o) { box(c, 0, 0, 0, 3, 1, .74, "#6d4327"); box(c, -.06, -.06, .74, 3.12, 1.12, .07, "#8a5a35"); box(c, .3, .3, .81, .7, .05, .5, "#2b2e37"); box(c, 1.3, .2, .81, .7, .3, .05, "#fff"); box(c, 2.35, .45, .81, .4, .3, .22, "#d8b04a"); },
  exec(c) { box(c, .15, .15, 0, .6, .6, .3, "#3a3d47"); box(c, .05, .05, .3, .8, .8, .16, "#23262f"); box(c, .05, .75, .4, .8, .16, .95, "#2d313c"); },
  tree(c, o) { const r = rng(o.seed), p = P(.5, .5, 0), h = 58 + r() * 26; c.fillStyle = "rgba(20,40,20,.22)"; c.beginPath(); c.ellipse(p[0], p[1], 32, 14, 0, 0, TAU); c.fill(); c.strokeStyle = "#6b4a30"; c.lineWidth = 8; c.lineCap = "round"; c.beginPath(); c.moveTo(p[0], p[1]); c.lineTo(p[0], p[1] - h * .6); c.stroke();
    const g = ["#2f6f3a", "#3c8445", "#4d9a50", "#67b062"]; [[0, .62, 27], [-17, .75, 21], [17, .78, 21], [-7, 1.02, 21], [9, 1.1, 17], [-4, 1.24, 12]].forEach((b, i) => blob(c, p[0] + b[0], p[1] - h * b[1], b[2], g[Math.min(3, Math.floor(i / 1.6))])); },
  bush(c, o) { const p = P(.5, .5, .1), r = rng(o.seed); for (let i = 0; i < 6; i++) blob(c, p[0] + (r() - .5) * 28, p[1] - r() * 13, 9 + r() * 5, shade("#4c9a4c", .75 + r() * .5)); for (let i = 0; i < 6; i++) blob(c, p[0] + (r() - .5) * 34, p[1] - 4 - r() * 14, 2.4, ["#ff8fb0", "#ffd75e", "#fff"][i % 3]); },
  lamp(c) { const p = P(.2, .2, 0); c.strokeStyle = "#3a4152"; c.lineWidth = 4; c.lineCap = "round"; c.beginPath(); c.moveTo(p[0], p[1]); c.lineTo(p[0], p[1] - 84); c.stroke(); blob(c, p[0], p[1] - 90, 8, "#ffe9a8"); blob(c, p[0], p[1] - 90, 4.4, "#fffbe6"); },
  wallx(c, o) { const h = o.h; box(c, 0, -.14, 0, 1.002, .14, h, o.col, {noline: 1, left: o.paper}); if (h > 1) { poly(c, [[0, .001, 0], [1, .001, 0], [1, .001, .12], [0, .001, .12]], "#f6f2e8"); if (o.win) { poly(c, [[.12, .002, .5], [.88, .002, .5], [.88, .002, 1.3], [.12, .002, 1.3]], "#fbfaf5"); poly(c, [[.18, .003, .56], [.47, .003, .56], [.47, .003, 1.24], [.18, .003, 1.24]], o.glass); poly(c, [[.53, .003, .56], [.82, .003, .56], [.82, .003, 1.24], [.53, .003, 1.24]], o.glass); } if (o.pic) { poly(c, [[.2, .002, .62], [.8, .002, .62], [.8, .002, 1.2], [.2, .002, 1.2]], "#5d4030"); poly(c, [[.26, .003, .68], [.74, .003, .68], [.74, .003, 1.14], [.26, .003, 1.14]], o.pic); } } },
  wally(c, o) { const h = o.h; box(c, -.14, 0, 0, .14, 1.002, h, o.col, {noline: 1, right: shade(o.paper, .88)}); if (h > 1) { poly(c, [[.001, 0, 0], [.001, 1, 0], [.001, 1, .12], [.001, 0, .12]], "#e4dfd2"); if (o.win) { poly(c, [[.002, .12, .5], [.002, .88, .5], [.002, .88, 1.3], [.002, .12, 1.3]], "#efece2"); poly(c, [[.003, .18, .56], [.003, .82, .56], [.003, .82, 1.24], [.003, .18, 1.24]], o.glass); } } },
  kerbx(c, o) { box(c, 0, 0, 0, 1.002, .12, .2, o.col, {noline: 1}); }, kerby(c, o) { box(c, 0, 0, 0, .12, 1.002, .2, o.col, {noline: 1}); },
};
const DIM = {bed: [1.15, 2.15, 1], cover: [1.15, 2.15, 1], shelf: [.5, 1.5, 1.9], armchair: [1, 1, 1.1], chair: [.7, .7, 1.2], desk: [.9, 1.5, 1.5], table: [1.7, 2.3, 1.1], sofa: [3.2, 1, 1], bean: [1, 1, 1], low: [1.4, .7, .6], bar: [1.8, .7, 1.5], plant: [.7, .7, 1.6], dock: [.95, .95, .7],
  bigdesk: [3.2, 1.2, 1.5], exec: [1, 1, 1.5], tree: [1, 1, 3.4], bush: [1, 1, 1], lamp: [.5, .5, 2.7], wallx: [1.1, .2, 1.6], wally: [.2, 1.1, 1.6], kerbx: [1.1, .2, .4], kerby: [.2, 1.1, .4]};

let PLAN = [], LOT = {w: 40, h: 30, lamps: [], strips: []};
const FLOORS = ["wood", "carpet", "tile"], GAP = 3.5;
/* One room per team, sized by its people, plus your office. Rooms are set in rows as even as possible, and the office goes near the middle. */
function plan() {
  const rooms = DATA.teams.map((t, i) => {
    const ks = t.groups.flatMap(g => g.agents), people = ks.filter(k => !isBot(k)).length, big = people > 3 || ks.length - people > 4;
    const w = big ? 13 : 8.5, per = big ? 7 : 3;
    return {id: "team:" + t.id, team: t.id, name: t.name, w, per, h: Math.max(1, Math.ceil(people / per)) * 3.05 + 8.1, floor: FLOORS.includes(t.floor) ? t.floor : FLOORS[i % 3]};
  });
  rooms.splice(Math.floor(rooms.length / 2), 0, {id: "office", name: "Your office", w: 14.5, h: 9.5, per: 7, floor: "parquet", office: true});
  const n = rooms.length, rows = Math.max(1, Math.round(Math.sqrt(n / 1.35))), out = []; let at = 0, y = 0;
  const L = Array.from({length: rows}, (_, r) => { const k = Math.floor(n / rows) + (r >= rows - n % rows ? 1 : 0), row = rooms.slice(at, at + k); at += k; return row; });
  const wide = Math.max(...L.map(r => r.reduce((s, R) => s + R.w + GAP, -GAP)));
  LOT = {w: wide, lamps: [], strips: []};
  for (const row of L) {
    const tall = Math.max(...row.map(R => R.h)); let x = (wide - row.reduce((s, R) => s + R.w + GAP, -GAP)) / 2;
    row.forEach((R, i) => { out.push({...R, x, y: y + (R.office ? (tall - R.h) / 2 : 0)}); if (i) { LOT.strips.push([x - GAP / 2 - .7, y + 1, 1.4, tall - 2]); LOT.lamps.push([x - GAP / 2, y - 1.7]); } x += R.w + GAP; });
    y += tall + GAP;
  }
  LOT.h = y - GAP; return out;
}
const roomOf = k => "team:" + teamOf(k);

function build() {
  const keys = Object.keys(DATA.agents), sig = keys.join("|") + WALLS;
  if (sig === BUILT) return;
  BUILT = sig; STATICS = []; ROOMS = []; USED.clear(); PLAN = plan();
  const solid = [], add = (art, x, y, o = {}, s = {}) => { const d = DIM[art], w = o.w || d[0]; const it = {art, x, y, o, key: art + JSON.stringify(o), depth: s.depth != null ? s.depth : x + w / 2 + y + d[1] / 2, w, d: d[1], h: d[2], room: s.room, bed: s.bed}; STATICS.push(it); if (!s.walk) solid.push([x, y, w, d[1]]); return it; };
  for (const pl of PLAN) {
    const R = {...pl, col: pl.office ? "#3a86e0" : team(pl.team).color, z: {desk: [], read: [], meet: [], lounge: [], pair: [], stand: [], queue: []}, beds: {}, docks: {}, keys: []};
    ROOMS.push(R);
    const paper = mix(R.col, "#fdf8ee", .66), wood = {wood: "#a9713f", carpet: "#8a5a38", tile: "#c79a63", parquet: "#7b4a2a"}[pl.floor], mine = pl.office ? [] : keys.filter(k => roomOf(k) === pl.id).sort((a, b) => isBot(a) - isBot(b) || isBoss(b) - isBoss(a) || (cat(a).enabled === false) - (cat(b).enabled === false) || a.localeCompare(b));
    R.keys = mine;
    const ppl = mine.filter(k => !isBot(k)), bots = mine.filter(isBot), rows = Math.max(1, Math.ceil(ppl.length / pl.per)), hb = pl.office ? 0 : rows * 3.05 + .5, w = pl.w, h = R.h = pl.h || hb + 7.6, X = pl.x, Y = pl.y;
    R.hb = hb;
    const slot = (z, x, y, hd, pose, o = {}) => R.z[z].push({id: `${pl.id}:${z}:${R.z[z].length}`, room: pl.id, zone: z, x: X + x, y: Y + y, h: hd, pose, ...o});
    const pitch = Math.min(1.95, (w - .7) / pl.per);
    ppl.forEach((k, i) => { const bx = X + .5 + (i % pl.per) * pitch, by = Y + .3 + Math.floor(i / pl.per) * 3.05; add("bed", bx, by, {wood: shade(wood, .92)}, {depth: bx + by + 1.0, room: R, bed: k}); R.beds[k] = {id: "bed:" + k, room: pl.id, zone: "bed", x: bx + .56, y: by + 1.05, h: SOUTH, pose: "sleep", bx, by, out: [bx + .56, by + 2.55]}; });
    if (!pl.office) {
      const y0 = hb, big = w > 10, S = i => ({wood: shade(wood, .8), seed: hash(pl.id) + i});
      add("shelf", X + .1, Y + y0 + .2, S(1)); add("shelf", X + .1, Y + y0 + 1.75, S(2));
      const soft = mix(R.col, "#f6efe2", .35);
      [[1.3, .35], [1.3, 1.9]].forEach(([x, y]) => { add("armchair", X + x, Y + y0 + y, {col: soft}, {depth: X + x + Y + y0 + y + .5}); slot("read", x + .62, y0 + y + .5, EAST, "read", {sit: .42}); });
      slot("read", .95, y0 + 3.75, VIEWER, "stread"); slot("read", 2.8, y0 + 3.5, VIEWER, "stread");
      const cols = big ? 2 : 1, dx0 = big ? w * .32 : 3.0;
      for (let c = 0; c < cols; c++) for (let r = 0; r < 2; r++) { const x = dx0 + c * 2.5, y = y0 + .15 + r * 2.0; add("chair", X + x, Y + y + .38, {col: R.col}, {depth: X + x + Y + y + .7}); add("desk", X + x + .85, Y + y, {wood: shade(wood, 1.12), col: R.col}); slot("desk", x + .38, y + .7, EAST, "type", {sit: .46}); }
      const tx = w - (big ? 2.7 : 2.0), ty = y0 + 1.15; add("table", X + tx, Y + ty, {wood: shade(wood, 1.05), col: R.col});
      [[-.72, .3, EAST, "x"], [-.72, 1.25, EAST, "x"]].concat([[.15, -.72, SOUTH, "y"], [.9, -.72, SOUTH, "y"]]).forEach(([x, y, hd, side]) => { add("chair", X + tx + x, Y + ty + y, {col: soft, side}, {depth: X + tx + x + Y + ty + y + .4}); slot("meet", tx + x + .38, ty + y + .36, hd, "read", {sit: .46}); });
      const sw = big ? 3.1 : 2.2, ly = y0 + 4.75; R.rug = [X + .5, Y + ly - .15, sw + 1.1, 2.55];
      add("sofa", X + .7, Y + ly, {col: mix(R.col, "#2c3354", .25), w: sw}, {depth: X + .7 + Y + ly + .2}); for (let i = 0; i < (big ? 3 : 2); i++) slot("lounge", .7 + .55 + i * (big ? 1 : 1.05), ly + .62, SOUTH, "sit", {sit: .42});
      add("low", X + 1.4, Y + ly + 1.45, {wood});
      if (big) { add("bean", X + 4.5, Y + ly + .15, {col: soft}, {walk: 1}); slot("lounge", 4.95, ly + .6, SOUTH, "sit", {sit: .2}); add("bean", X + 4.6, Y + ly + 1.35, {col: R.col}, {walk: 1}); slot("lounge", 5.05, ly + 1.8, VIEWER, "sit", {sit: .2}); add("bar", X + 6.3, Y + ly - .1, {col: R.col});
        slot("lounge", 6.5, ly + 1.0, VIEWER, "sip"); slot("lounge", 7.4, ly + 1.05, VIEWER, "sip"); slot("lounge", 6.0, ly + 1.85, SRIGHT, "sip"); slot("lounge", 7.1, ly + 1.95, SLEFT, "sip"); }
      const per = big ? 5 : 4; bots.forEach((k, i) => { const x = X + w - 1.15 - (i % per) * 1.08, y = Y + h - 1.15 - Math.floor(i / per) * 1.2; add("dock", x, y, {col: "#58e87a"}, {depth: x + y + .2, walk: 1}); R.docks[k] = {id: "dock:" + k, room: pl.id, zone: "dock", x: x + .55, y: y + .5, h: VIEWER, pose: "dock"}; });
      [[w * .5 + 2.5, y0 + 4.25], [w * .5 + 4.6, y0 + 4.2], [w * .5 - 1.4, y0 + 4.2]].filter(p => p[0] < w - 1 && p[0] > 4).forEach(([x, y], i) => { R.z.pair.push([{id: `${pl.id}:pair:${i}a`, room: pl.id, zone: "pair", x: X + x - .42, y: Y + y + .42, h: SRIGHT, pose: "talk"}, {id: `${pl.id}:pair:${i}b`, room: pl.id, zone: "pair", x: X + x + .42, y: Y + y - .42, h: SLEFT, pose: "talk"}]); });
      for (let i = 0; i < 8; i++) slot("stand", 1.2 + (i % 4) * (w - 2.4) / 3.2, hb + 4 + (i > 3 ? .45 : 0), VIEWER, "stand");
      add("plant", X + w - .85, Y + .15, {seed: hash(pl.id)}); add("plant", X + .15, Y + h - .9, {seed: hash(pl.id) + 3});
    } else {
      OFFICE = R; R.rug = [X + 1, Y + 1.1, w - 2, 4.5];
      add("bigdesk", X + w / 2 - 1.5, Y + 6.5, {}); add("exec", X + w / 2 - .5, Y + 7.9, {});
      for (let r = 0; r < 2; r++) for (let i = 0; i < 7; i++) slot("queue", 1.6 + i * 1.85 + (r ? .4 : 0), 2.0 + r * 2.0, SOUTH, "wave");
      add("plant", X + .2, Y + .2, {seed: 5}); add("plant", X + w - .9, Y + .2, {seed: 9}); add("shelf", X + .1, Y + 5.6, {wood: "#6d4327", seed: 77}); add("bar", X + w - 2, Y + 7.6, {col: "#e0a21a"});
    }
    const glass = "#bfe2f7", door = R.door = w * (pl.office ? .2 : .47), sd = R.sdoor = pl.office ? 4.6 : hb + 3.95;
    for (let i = 0; i < Math.ceil(w); i++) { const x = Math.min(i, w - 1); add("wallx", X + x, Y, {h: WALLS, col: shade(paper, 1.25), paper, win: i % 3 === 1 ? 1 : 0, glass, pic: i % 6 === 3 ? shade(R.col, 1.25) : 0}, {depth: X + x + Y + .1, walk: 1}); }
    for (let i = 0; i < Math.ceil(h); i++) { const y = Math.min(i, h - 1); add("wally", X, Y + y, {h: WALLS, col: shade(paper, 1.25), paper, win: i % 4 === 2 ? 1 : 0, glass}, {depth: X + Y + y + .1, walk: 1}); }
    for (let i = 0; i < Math.ceil(w); i++) { const x = Math.min(i, w - 1); if (Math.abs(x + .5 - door) > .95) add("kerbx", X + x, Y + h, {col: shade(paper, .95)}, {walk: 1, depth: X + x + Y + h + .8}); }
    for (let i = 0; i < Math.ceil(h); i++) { const y = Math.min(i, h - 1); if (Math.abs(y + .5 - sd) > .95) add("kerby", X + w, Y + y, {col: shade(paper, .95)}, {walk: 1, depth: X + w + Y + y + .8}); }
    solid.push([X - .3, Y - .3, w + .3, .35], [X - .3, Y - .3, .35, h + .3], [X, Y + h - .02, door - .75, .16], [X + door + .75, Y + h - .02, w - door - .75, .16], [X + w - .02, Y, .16, sd - .75], [X + w - .02, Y + sd + .75, .16, h - sd - .75]);
  }
  const r = rng(42), inRoom = (x, y, m) => ROOMS.some(R => x > R.x - m && x < R.x + R.w + m && y > R.y - m && y < R.y + R.h + m);
  let n = 0; for (let t = 0; t < 900 && n < LOT.w * LOT.h / 38; t++) { const x = -7 + r() * (LOT.w + 13), y = -7 + r() * (LOT.h + 14); if (inRoom(x, y, 1.7) || STATICS.some(s => /tree|bush/.test(s.art) && Math.hypot(s.x - x, s.y - y) < 2)) continue; const edge = x < -1.5 || y < -1.5 || x > LOT.w + 1 || y > LOT.h + 1; add(edge || r() < .3 ? "tree" : "bush", x, y, {seed: n + 1}); n++; }
  LOT.lamps.forEach(p => add("lamp", p[0], p[1], {}));
  STATICS.sort((a, b) => a.depth - b.depth);
  makeGrid(solid);
  for (const k of Object.keys(BODY)) { BODY[k].slot = null; }
}

// ------------------------------------------------------------------ walking (A* on a half-tile grid)
const G0 = -8; let GN = 0;
function makeGrid(solid) { GN = Math.ceil((Math.max(LOT.w, LOT.h) + 16) * 2); GRID = new Uint8Array(GN * GN); for (const [x, y, w, d] of solid) for (let i = Math.floor((x - .18 - G0) * 2); i <= Math.ceil((x + w + .18 - G0) * 2); i++) for (let j = Math.floor((y - .18 - G0) * 2); j <= Math.ceil((y + d + .18 - G0) * 2); j++) { const cx = G0 + i / 2, cy = G0 + j / 2; if (cx > x - .18 && cx < x + w + .18 && cy > y - .18 && cy < y + d + .18 && i >= 0 && j >= 0 && i < GN && j < GN) GRID[j * GN + i] = 1; } }
function freeCell(x, y) { const i0 = Math.round((x - G0) * 2), j0 = Math.round((y - G0) * 2); let best = null, bd = 1e9; for (let R = 0; R < 9 && !best; R++) for (let i = i0 - R; i <= i0 + R; i++) for (let j = j0 - R; j <= j0 + R; j++) { if (i < 0 || j < 0 || i >= GN || j >= GN || GRID[j * GN + i]) continue; const d = Math.hypot(G0 + i / 2 - x, G0 + j / 2 - y); if (d < bd) { bd = d; best = [i, j]; } } return best; }
function clear(x1, y1, x2, y2) { const n = Math.ceil(Math.hypot(x2 - x1, y2 - y1) * 5); for (let i = 1; i < n; i++) { const a = Math.round((lerp(x1, x2, i / n) - G0) * 2), b = Math.round((lerp(y1, y2, i / n) - G0) * 2); if (GRID[b * GN + a]) return false; } return true; }
function route(x1, y1, x2, y2) {
  const s = freeCell(x1, y1), e = freeCell(x2, y2); if (!s || !e) return [[x2, y2]];
  const S = s[1] * GN + s[0], E = e[1] * GN + e[0], g = new Float32Array(GN * GN).fill(1e9), from = new Int32Array(GN * GN).fill(-1), heap = [];
  const push = (f, n) => { heap.push([f, n]); let i = heap.length - 1; while (i) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
  const pop = () => { const t = heap[0], l = heap.pop(); if (heap.length) { heap[0] = l; let i = 0; for (;;) { let c = i * 2 + 1; if (c >= heap.length) break; if (c + 1 < heap.length && heap[c + 1][0] < heap[c][0]) c++; if (heap[i][0] <= heap[c][0]) break; [heap[c], heap[i]] = [heap[i], heap[c]]; i = c; } } return t; };
  g[S] = 0; push(0, S); let ok = S === E;
  while (heap.length && !ok) { const [, n] = pop(); if (n === E) { ok = true; break; } const i = n % GN, j = (n / GN) | 0; for (let a = -1; a < 2; a++) for (let b = -1; b < 2; b++) { if (!a && !b) continue; const I = i + a, J = j + b; if (I < 0 || J < 0 || I >= GN || J >= GN) continue; const m = J * GN + I; if (GRID[m] || (a && b && (GRID[j * GN + I] || GRID[J * GN + i]))) continue; const c = g[n] + (a && b ? 1.414 : 1); if (c < g[m]) { g[m] = c; from[m] = n; push(c + Math.hypot(I - e[0], J - e[1]), m); } } }
  if (!ok) return null;
  const pts = []; for (let n = E; n !== -1; n = from[n]) pts.push([G0 + (n % GN) / 2, G0 + ((n / GN) | 0) / 2]); pts.reverse();
  const out = [pts[0]]; let i = 0; while (i < pts.length - 1) { let j = pts.length - 1; while (j > i + 1 && !clear(...pts[i], ...pts[j])) j--; out.push(pts[j]); i = j; } out.push([x2, y2]); return out;
}

// ------------------------------------------------------------------ who stands where
function release(k) { for (const [id, v] of USED) if (v === k) USED.delete(id); }
function take(list, k) { const f = list.find(s => !USED.has(s.id) || USED.get(s.id) === k); if (f) USED.set(f.id, k); return f; }
function place(k, st) {
  const R = ROOMS.find(r => r.id === roomOf(k)), s = BODY[k]; if (!R) return null;
  if (st.zone === "bed") { release(k); return R.beds[k]; }
  if (st.zone === "dock") { release(k); return R.docks[k] || R.beds[k]; }
  if (st.zone === "pair") {
    const host = ROOMS.find(r => r.id === roomOf(st.talk.to)) || R, id = [k, st.other].sort().join("~");
    let pr = host.z.pair.find(p => p.some(x => USED.get(x.id) === id)) || host.z.pair.find(p => p.every(x => !USED.has(x.id)));
    if (pr) { for (const [i, v] of USED) if (v === k) USED.delete(i); pr.forEach(x => USED.set(x.id, id)); s.pairId = id; const me = pr[k === st.talk.from ? 0 : 1]; return {...me, pose: st.kind === "argue" ? "argue" : "talk"}; }
  }
  const z = st.zone === "queue" ? OFFICE.z.queue : R.z[st.zone] || R.z.stand;
  if (s.slot && s.slot.zone === st.zone && USED.get(s.slot.id) === k) return s.slot;
  release(k); return take(z, k) || take(R.z.stand, k) || take(R.z.lounge, k) || {...R.z.stand[hash(k) % R.z.stand.length], id: "over:" + k};
}
function applyStates(first) {
  const now = Date.now() / 1000, keys = Object.keys(DATA.agents), live = new Set();
  for (const k of keys) ST[k] = stateOf(k, now);
  for (const k of keys) { const s = ST[k]; if (s.zone === "pair") live.add([k, s.other].sort().join("~")); }
  for (const [id, v] of USED) if (v.includes("~") && !live.has(v)) USED.delete(id);
  // a conversation needs both people: if the other one is busy, the note-taker just waits in the lounge
  const order = {working: 0, talking: 1, attention: 2, idle: 3, sleeping: 4, duty: 5};
  keys.sort((a, b) => order[ST[a].group] - order[ST[b].group] || (ST[a].kind === "problem" ? -1 : 0));
  for (const k of keys) {
    const st = ST[k]; let s = BODY[k];
    if (!s) s = BODY[k] = {x: null, y: null, h: VIEWER, path: null, slot: null, moved: 0, ph: (hash(k) % 100) / 10};
    if (s.slot && st.group === "working" && s.slot.zone !== st.zone && ["read", "desk", "meet"].includes(s.slot.zone) && ["read", "desk", "meet"].includes(st.zone) && now - s.moved < 14) continue;
    const t = place(k, st); if (!t) continue;
    const same = s.slot && s.slot.id === t.id; if (same) { s.slot = t; continue; }
    s.moved = now;
    if (first || s.x == null || CALM.matches || !ACTIVE) { s.x = t.x; s.y = t.y; s.h = t.h; s.path = null; s.slot = t; continue; }
    const from = s.slot && s.slot.out ? s.slot.out : [s.x, s.y], to = t.out || [t.x, t.y], rt = route(...from, ...to);
    s.slot = t;
    if (!rt) { s.x = t.x; s.y = t.y; s.h = t.h; s.path = null; } else { rt.push([t.x, t.y]); s.path = rt; let L = 0; for (let i = 1; i < rt.length; i++) L += Math.hypot(rt[i][0] - rt[i - 1][0], rt[i][1] - rt[i - 1][1]); s.v = Math.max(1.9, L / 9); }
  }
}
function step(dt) {
  for (const k in BODY) {
    const s = BODY[k]; if (!s.path) { if (s.slot) { let d = s.slot.h - s.h; while (d > Math.PI) d -= TAU; while (d < -Math.PI) d += TAU; s.h += d * Math.min(1, dt * 9); } continue; }
    let m = s.v * dt;
    while (m > 0 && s.path && s.path.length) { const [x, y] = s.path[0], d = Math.hypot(x - s.x, y - s.y); if (d > .02) { const w = Math.atan2(y - s.y, x - s.x); let q = w - s.h; while (q > Math.PI) q -= TAU; while (q < -Math.PI) q += TAU; s.h += q * Math.min(1, dt * 12); } if (d <= m) { s.x = x; s.y = y; s.path.shift(); m -= d; } else { s.x += (x - s.x) / d * m; s.y += (y - s.y) / d * m; m = 0; } }
    if (s.path && !s.path.length) s.path = null;
  }
}

// ------------------------------------------------------------------ drawing people and robots
function person(c, L, X, Y, h, pose, t, sit = 0) {
  const ch = Math.cos(h), sh = Math.sin(h), pt = (f, s, z) => P(X + f * ch - s * sh, Y + f * sh + s * ch, z), near = s => s * (ch - sh);
  const seated = sit > 0, hip = seated ? sit + .1 : .8, br = Math.sin(t * 1.9 + L.bob) * .008, S = hip + .52 + br, H = S + .27;
  const wk = pose === "walk" ? Math.sin(t * 9 + L.bob) : 0;
  const line = (w, col, ...p) => { c.beginPath(); p.forEach((q, i) => i ? c.lineTo(q[0], q[1]) : c.moveTo(q[0], q[1])); c.strokeStyle = col; c.lineWidth = w; c.stroke(); };
  c.lineCap = c.lineJoin = "round";
  const sh0 = P(X, Y, 0); c.fillStyle = "rgba(10,12,30,.2)"; c.beginPath(); c.ellipse(sh0[0], sh0[1], 14, 6.5, 0, 0, TAU); c.fill();
  const leg = sd => { const s = sd * .1, dark = near(sd) < 0 ? .8 : 1, bare = L.skirt && !L.boss; let k, f; if (seated) { k = pt(.38, s, hip); f = pt(.4, s, .06); } else { const a = wk * sd * .26; k = pt(a * .55 + (pose === "walk" ? .06 : 0), s, .43); f = pt(a, s, .05 + Math.max(0, -wk * sd) * .06); }
    line(7, shade(bare ? L.skin : L.boss ? "#2a2f42" : L.legs, dark), pt(0, s, hip), k, f); const toe = seated ? pt(.52, s, .03) : pt((pose === "walk" ? wk * sd * .26 : 0) + .12, s, .03); line(5.4, shade(L.shoe, dark), f, toe); };
  const HAND = {type: s => [.4, s * .13, S - .26 + Math.sin(t * 15 + s * 2 + L.bob) * .018], read: s => [.32, s * .1, S - .16], stread: s => [.32, s * .1, S - .14], sip: s => s > 0 ? [.24, .06, S - .12 + Math.max(0, Math.sin(t * .8 + L.bob)) * .18] : [.02, -.24, hip],
    sit: s => [.24, s * .16, hip + .12], walk: s => [-wk * s * .26, s * .23, hip + .04], stand: s => [.03, s * .24, hip + .02], wave: s => s > 0 ? [.06, .27 + Math.sin(t * 6 + L.bob) * .09, S + .52] : [.05, -.23, hip + .06], phone: s => s > 0 ? [.12, .16, H - .02] : [.2, -.18, S - .3],
    talk: s => s > 0 ? [.3, .16, S - .1 + Math.sin(t * 3.4 + L.bob) * .1] : [.16, -.2, S - .34], argue: s => [.36 + Math.sin(t * 8 + s) * .07, s * .16, S - .02 + Math.sin(t * 8 + s * 2 + L.bob) * .13], stretch: s => [0, s * (.24 + Math.sin(t * 1.6) * .05), S + .5], dock: s => [.03, s * .24, hip]};
  const hand = HAND[pose] || HAND.stand;
  const arm = sd => { const q = hand(sd), dark = near(sd) < 0 ? .78 : .92, sp = pt(0, sd * .2, S - .03), hp = pt(...q), el = pt(q[0] * .42 - .04, sd * .27, (S + q[2]) / 2 - (q[2] > S ? -.02 : .06)); line(5.6, shade(L.boss ? "#2f3550" : L.top, dark), sp, el); line(4.6, shade(L.boss ? "#2f3550" : L.top, dark), el, hp); blob(c, hp[0], hp[1], 2.9, shade(L.skin, dark + .08)); return hp; };
  const far = near(1) < 0 ? 1 : -1; arm(far); leg(far); leg(-far);
  const body = L.boss ? "#343b58" : L.top, a = pt(0, -.16, S - .04), b = pt(0, .16, S - .04), d = pt(0, .1, hip), e = pt(0, -.1, hip);
  if (L.skirt && !L.boss) { const g = seated ? pt(.34, .15, hip) : pt(0, .19, hip - .3), i = seated ? pt(.34, -.15, hip) : pt(0, -.19, hip - .3); c.beginPath(); [d, g, i, e].forEach((q, n) => n ? c.lineTo(q[0], q[1]) : c.moveTo(q[0], q[1])); c.closePath(); c.fillStyle = c.strokeStyle = L.legs; c.lineWidth = 5; c.fill(); c.stroke(); }
  c.beginPath(); [a, b, d, e].forEach((q, n) => n ? c.lineTo(q[0], q[1]) : c.moveTo(q[0], q[1])); c.closePath(); c.fillStyle = c.strokeStyle = body; c.lineWidth = 9; c.fill(); c.stroke();
  const front = ch + sh > -.15, fx = ch - sh, fy = (ch + sh) * .5;
  if (front) { const n = pt(.12, 0, S), m = pt(.13, 0, hip + .2); if (L.boss) { line(5, "#ffffff", n, pt(.13, 0, S - .16)); line(2.4, L.team, n, m); } else line(1.6, shade(body, 1.35), n, m); }
  if (["read", "stread"].includes(pose)) { const q = [pt(.3, -.2, S - .2), pt(.3, .2, S - .2), pt(.42, .2, S + .04), pt(.42, -.2, S + .04)]; c.beginPath(); q.forEach((v, n) => n ? c.lineTo(v[0], v[1]) : c.moveTo(v[0], v[1])); c.closePath(); c.fillStyle = front ? shade(L.team, .9) : "#fff"; c.fill(); c.strokeStyle = "#fff"; c.lineWidth = 1.2; c.stroke(); }
  const hp = arm(-far); if (pose === "sip") { const q = pt(...hand(1)); c.fillStyle = "#fff"; c.fillRect(q[0] - 3, q[1] - 5, 6, 6); }
  head(c, L, pt(0, 0, H), 8.4, fx, fy, front, pose === "read" || pose === "stread" ? 1.6 : 0, t);
  if (pose === "phone") { const q = pt(...hand(1)); c.fillStyle = "#1d2230"; c.fillRect(q[0] - 1.8, q[1] - 5, 3.6, 8); }
  return hp;
}
function head(c, L, p, r, fx, fy, front, down, t, closed) {
  const [x, y] = p; c.lineCap = "round"; c.beginPath(); c.moveTo(x, y + r * .8); c.lineTo(x, y + r * 1.35); c.strokeStyle = shade(L.skin, .82); c.lineWidth = 5; c.stroke();
  if (L.cut === "long" || L.cut === "bob") { c.fillStyle = shade(L.hair, .86); c.beginPath(); c.ellipse(x - fx * 2.2, y + (L.cut === "long" ? 4 : 1.5), r * 1.08, r * (L.cut === "long" ? 1.42 : 1.12), 0, 0, TAU); c.fill(); }
  if (L.cut === "bun") blob(c, x - fx * r * .5, y - r * 1.08, r * .46, L.hair);
  blob(c, x, y, r, L.skin); c.save(); c.beginPath(); c.arc(x, y, r + .6, 0, TAU); c.clip();
  c.fillStyle = L.hair; if (front) { c.beginPath(); c.ellipse(x - fx * 3.4, y - r * (L.cut === "crop" ? .82 : .66), r * 1.16, r * .72, fx * .28, 0, TAU); c.fill(); if (L.cut === "side" || L.cut === "bob" || L.cut === "long") { c.beginPath(); c.ellipse(x - fx * r * 1.05, y, r * .5, r, 0, 0, TAU); c.fill(); } } else { c.beginPath(); c.arc(x - fx * 1.2, y - 1.4, r * 1.05, 0, TAU); c.fill(); c.fillStyle = shade(L.skin, .9); c.fillRect(x - r, y + r * .72, r * 2, r); }
  c.restore();
  if (front) { const ex = x + fx * r * .5, ey = y + fy * 1.4 + down + .3, sp = 2.9 * Math.max(.35, 1 - Math.abs(fx) * .5), bl = closed || (Math.sin(t * .9 + L.bob * 3) > .985); c.strokeStyle = c.fillStyle = "#1c1820"; c.lineWidth = 1.1; for (const s of [-1, 1]) { if (bl) { c.beginPath(); c.moveTo(ex + s * sp - 1.3, ey); c.lineTo(ex + s * sp + 1.3, ey); c.stroke(); } else { c.beginPath(); c.arc(ex + s * sp, ey, 1.15, 0, TAU); c.fill(); } if (L.glasses) { c.beginPath(); c.arc(ex + s * sp, ey, 2.7, 0, TAU); c.lineWidth = .9; c.stroke(); } } c.strokeStyle = shade(L.skin, .6); c.lineWidth = 1; c.beginPath(); c.arc(ex, ey + 2.4, 1.8, .3, Math.PI - .3); c.stroke(); }
}
function robot(c, L, X, Y, h, st, t, moving) {
  const p = P(X, Y, 0), on = st.group !== "sleeping", bad = st.group === "attention" && st.kind !== "you", fx = Math.cos(h) - Math.sin(h), y = p[1] - (moving ? Math.abs(Math.sin(t * 10)) * 1.6 : on ? Math.sin(t * 2 + L.bob) * 1 : 0) - 3, x = p[0], col = on ? L.team : mix(L.team, "#8d93a3", .55);
  c.fillStyle = "rgba(10,12,30,.22)"; c.beginPath(); c.ellipse(p[0], p[1], 14, 6.5, 0, 0, TAU); c.fill(); c.fillStyle = "#2e3342"; c.beginPath(); c.ellipse(x, y - 1, 11, 5, 0, 0, TAU); c.fill();
  const rr = (a, b, w, hh, r, f) => { c.beginPath(); c.roundRect(a, b, w, hh, r); c.fillStyle = f; c.fill(); };
  rr(x - 10, y - 21, 20, 19, 6, shade(col, .8)); rr(x - 10, y - 21, 13, 19, 6, col); rr(x - 5 + fx * 2, y - 15, 9, 6, 2, "#eef2fb"); c.fillStyle = on ? "#38c95a" : "#9aa2b5"; c.fillRect(x - 3.4 + fx * 2, y - 13, on ? 6 : 2.4, 2);
  c.strokeStyle = "#6e7688"; c.lineWidth = 1.6; c.beginPath(); c.moveTo(x, y - 36); c.lineTo(x, y - 42); c.stroke(); blob(c, x, y - 43, 2.4, bad ? "#ff4d3d" : on ? (Math.sin(t * 4 + L.bob) > 0 ? "#7dff9a" : "#38c95a") : "#8a90a0");
  rr(x - 11, y - 37, 22, 15, 6, "#dfe4ee"); rr(x - 8 + fx * 1.8, y - 34, 16, 9, 4, "#1b2136"); const eye = bad ? "#ff6a55" : on ? "#74e6ff" : "#4a556f"; if (on) { blob(c, x - 3.4 + fx * 3, y - 29.5, 1.9, eye); blob(c, x + 3.4 + fx * 3, y - 29.5, 1.9, eye); } else { c.strokeStyle = eye; c.lineWidth = 1.3; for (const s of [-3.4, 3.4]) { c.beginPath(); c.moveTo(x + s - 1.8, y - 29.5); c.lineTo(x + s + 1.8, y - 29.5); c.stroke(); } }
}

// ------------------------------------------------------------------ camera and frame
const cam = {x: 0, y: 760, s: .5, tx: 0, ty: 760, ts: .5, set: false};
let cv, cx, W = 0, H = 0, DPR = 1, T0 = 0, LAST = 0, GROUND = null, GKEY = "", HUDH = 132;
const SPR = new Map();
const toScreen = p => [(p[0] - cam.x) * cam.s + W / 2, (p[1] - cam.y) * cam.s + (H - HUDH) / 2 + 8];
const toWorld = (x, y) => [(x - W / 2) / cam.s + cam.x, (y - (H - HUDH) / 2 - 8) / cam.s + cam.y];
function sprite(it) {
  const need = cam.s * DPR, sc = need <= .8 ? .8 : need <= 1.5 ? 1.5 : need <= 2.6 ? 2.6 : 4, key = it.key + sc; let s = SPR.get(key);
  if (!s) { const x0 = -it.d * HX - 34, x1 = it.w * HX + 34, y0 = -it.h * ZH - 14, y1 = (it.w + it.d) * HY + 18, e = document.createElement("canvas"); e.width = Math.ceil((x1 - x0) * sc); e.height = Math.ceil((y1 - y0) * sc); const c = e.getContext("2d"); c.scale(sc, sc); c.translate(-x0, -y0); ART[it.art](c, it.o); s = {e, x0, y0, w: x1 - x0, h: y1 - y0}; if (SPR.size > 900) SPR.clear(); SPR.set(key, s); }
  return s;
}
function fit() { const pts = ROOMS.flatMap(R => [P(R.x, R.y, 1.5), P(R.x + R.w, R.y), P(R.x, R.y + R.h), P(R.x + R.w, R.y + R.h)]), xs = pts.map(p => p[0]), ys = pts.map(p => p[1]), a = Math.min(...xs), b = Math.max(...xs), d = Math.min(...ys), e = Math.max(...ys); cam.ts = clamp(Math.min(W / (b - a + 60), (H - HUDH - 40) / (e - d + 40)), .1, 1.4); cam.tx = (a + b) / 2; cam.ty = (d + e) / 2; FOLLOW = false; AUTO = true; }
function look_at(k, zoom) { const s = BODY[k]; if (!s || s.x == null) return; AUTO = false; const p = P(s.x, s.y, .7); cam.tx = p[0]; cam.ty = p[1]; if (zoom) cam.ts = Math.max(cam.ts, zoom); }
function daylight() { const n = new Date(), doy = (n - new Date(n.getFullYear(), 0, 0)) / 864e5, dec = -.4093 * Math.cos(TAU * (doy + 10) / 365), H0 = (n.getHours() + n.getMinutes() / 60 - 12) / 24 * TAU, el = Math.asin(Math.sin(.8) * Math.sin(dec) + Math.cos(.8) * Math.cos(dec) * Math.cos(H0)); return clamp((el + .1) / .2, 0, 1); }   // how high the sun is about halfway up the northern hemisphere, by this computer's clock: 0 night, 1 day

function drawGround(day) {
  const key = [cam.x.toFixed(1), cam.y.toFixed(1), cam.s.toFixed(4), W, H, BUILT.length, WALLS].join(); if (key === GKEY) return; GKEY = key;
  if (!GROUND) GROUND = document.createElement("canvas"); if (GROUND.width !== cv.width || GROUND.height !== cv.height) { GROUND.width = cv.width; GROUND.height = cv.height; }
  const c = GROUND.getContext("2d"); c.setTransform(1, 0, 0, 1, 0, 0); c.fillStyle = "#6fa552"; c.fillRect(0, 0, GROUND.width, GROUND.height); world(c);
  const quad = (x, y, w, d, f) => { const a = P(x, y), b = P(x + w, y), e = P(x + w, y + d), g = P(x, y + d); c.beginPath(); c.moveTo(a[0], a[1]); c.lineTo(b[0], b[1]); c.lineTo(e[0], e[1]); c.lineTo(g[0], g[1]); c.closePath(); c.fillStyle = f; c.fill(); };
  const E = LOT.w, S = LOT.h;
  for (let i = -12; i < E + 14; i += 2) for (let j = -12; j < S + 14; j += 2) if (((i + j) / 2) & 1) quad(i, j, 2, 2, "#74ab57");
  quad(-1.3, -1.3, E + 2.6, S + 2.6, "#cfc6b4"); quad(-1.1, -1.1, E + 2.2, S + 2.2, "#ddd5c4"); c.strokeStyle = "rgba(120,105,80,.16)"; c.lineWidth = 1; for (let i = 0; i <= E + 1; i += 1.5) { const a = P(i, -1.1), b = P(i, S + 1.1); c.beginPath(); c.moveTo(...a); c.lineTo(...b); c.stroke(); } for (let i = 0; i <= S + 1; i += 1.5) { const a = P(-1.1, i), b = P(E + 1.1, i); c.beginPath(); c.moveTo(...a); c.lineTo(...b); c.stroke(); }
  LOT.strips.forEach(s => quad(...s, "#7fb25f"));
  for (const R of ROOMS) {
    const F = {wood: ["#c99a63", "#c2915a", "#d0a26c"], carpet: [mix(R.col, "#8c7f8c", .55), mix(R.col, "#897c89", .57)], tile: ["#e8e3d6", "#cfd6d8"], parquet: ["#a5673a", "#b67748", "#97592f"]}[R.floor];
    for (let x = 0; x < R.w; x++) for (let y = 0; y < R.h; y++) { const w = Math.min(1, R.w - x), d = Math.min(1, R.h - y), n = hash(R.id + x + "," + y); quad(R.x + x, R.y + y, w + .01, d + .01, R.floor === "tile" ? F[(x + y) & 1] : F[n % F.length]); if (R.floor === "wood" || R.floor === "parquet") { c.strokeStyle = "rgba(70,38,14,.18)"; c.lineWidth = .8; for (const o of [.33, .66]) { const a = R.floor === "wood" || (x + y) & 1 ? [P(R.x + x, R.y + y + o * d), P(R.x + x + w, R.y + y + o * d)] : [P(R.x + x + o * w, R.y + y), P(R.x + x + o * w, R.y + y + d)]; c.beginPath(); c.moveTo(...a[0]); c.lineTo(...a[1]); c.stroke(); } } }
    if (R.hb) { c.globalAlpha = .5; quad(R.x, R.y, R.w, R.hb - .15, mix(R.col, "#3a3f63", .5)); c.globalAlpha = 1; }
    if (R.rug) { quad(...R.rug, shade(R.office ? "#a8332f" : mix(R.col, "#f3e6cf", .3), .92)); quad(R.rug[0] + .18, R.rug[1] + .18, R.rug[2] - .36, R.rug[3] - .36, R.office ? "#c2453f" : mix(R.col, "#f3e6cf", .55)); }
  }
}
function world(c) { const k = cam.s * DPR; c.setTransform(k, 0, 0, k, (W / 2 - cam.x * cam.s) * DPR, ((H - HUDH) / 2 + 8 - cam.y * cam.s) * DPR); }

function frame(ts) {
  RAF = 0; if (!ACTIVE) return; RAF = requestAnimationFrame(frame);
  if (ts - LAST >= 30) draw(ts);
}
function draw(ts) {
  const dt = Math.min(.1, (ts - LAST) / 1000 || .03); LAST = ts; const t = CALM.matches ? 0 : ts / 1000;
  if (!DATA || !ROOMS.length || !W) return;
  step(dt);
  if (FOLLOW && PICK) look_at(PICK);
  const e = CALM.matches ? 1 : 1 - Math.pow(.0012, dt); cam.x = Math.abs(cam.tx - cam.x) < .15 ? cam.tx : lerp(cam.x, cam.tx, e); cam.y = Math.abs(cam.ty - cam.y) < .15 ? cam.ty : lerp(cam.y, cam.ty, e); cam.s = Math.abs(cam.ts - cam.s) < .0008 ? cam.ts : lerp(cam.s, cam.ts, e);
  const day = daylight(); drawGround(day);
  const c = cx; c.setTransform(1, 0, 0, 1, 0, 0); c.drawImage(GROUND, 0, 0); world(c);
  const a = toWorld(-80, -80), b = toWorld(W + 80, H - HUDH + 160), items = [];
  for (const it of STATICS) { const p = P(it.x, it.y); if (p[0] < a[0] - 130 || p[0] > b[0] + 130 || p[1] < a[1] - 120 || p[1] > b[1] + 150) continue; items.push(it); }
  for (const k in BODY) { const s = BODY[k]; if (s.x == null || !ST[k]) continue; const p = P(s.x, s.y); s.px = p[0]; s.py = p[1]; if (p[0] < a[0] || p[0] > b[0] || p[1] < a[1] || p[1] > b[1] + 90) continue; items.push({k, depth: s.x + s.y + (s.slot && !s.path && s.slot.zone === "bed" ? .55 : .03)}); }
  items.sort((x, y) => x.depth - y.depth);
  const dim = k => FILTER && ST[k].group !== FILTER;
  for (const it of items) {
    if (it.art) { const s = sprite(it), p = P(it.x, it.y); c.drawImage(s.e, p[0] + s.x0, p[1] + s.y0, s.w, s.h); continue; }
    const k = it.k, s = BODY[k], st = ST[k], L = look(k), sl = s.slot || {}; if (k === PICK || k === HOVER || (FILTER && !dim(k))) ring(c, s, k === PICK ? "#ffb02e" : "#ffffff");
    c.globalAlpha = dim(k) ? .28 : 1;
    if (st.bot) robot(c, L, s.x, s.y, s.h, st, t + s.ph, !!s.path);
    else if (!s.path && sl.zone === "bed") { const q = P(sl.bx + .56, sl.by + .52, .66); head(c, L, q, 8, 0, .5, true, 0, t, true); const cv0 = {art: "cover", o: {col: L.blanket}, key: "cover" + L.blanket, w: 1.15, d: 2.15, h: 1}, sp = sprite(cv0), p = P(sl.bx, sl.by); c.drawImage(sp.e, p[0] + sp.x0, p[1] + sp.y0 + Math.sin(t * 1.3 + s.ph) * .5, sp.w, sp.h); }
    else person(c, L, s.x, s.y, s.h, s.path ? "walk" : sl.pose === "read" && st.kind === "verdict" ? "talk" : (sl.zone === "desk" && ACT[st.kind] && ACT[st.kind][3] === "phone") ? "phone" : sl.zone === "queue" && st.kind === "problem" ? "argue" : sl.pose || "stand", t + s.ph, s.path ? 0 : sl.sit || 0);
    c.globalAlpha = 1;
  }
  night(c, day); marks(c, t, dim); c.setTransform(DPR, 0, 0, DPR, 0, 0);
}
function ring(c, s, col) { const p = P(s.x, s.y); c.strokeStyle = col; c.lineWidth = 2.4; c.beginPath(); c.ellipse(p[0], p[1], 19, 9.5, 0, 0, TAU); c.stroke(); }
function night(c, day) {
  if (day >= .99) return; const n = 1 - day; c.save(); c.setTransform(1, 0, 0, 1, 0, 0); c.globalCompositeOperation = "multiply"; c.fillStyle = mix("#ffffff", "#8790cc", n * .85); c.fillRect(0, 0, cv.width, cv.height); c.restore();
  c.save(); c.globalCompositeOperation = "lighter"; const glow = (x, y, z, r, al, col = "255,205,120") => { const p = P(x, y, z), g = c.createRadialGradient(p[0], p[1], 0, p[0], p[1], r); g.addColorStop(0, `rgba(${col},${al * n})`); g.addColorStop(1, `rgba(${col},0)`); c.fillStyle = g; c.beginPath(); c.ellipse(p[0], p[1], r, r * .62, 0, 0, TAU); c.fill(); };
  for (const R of ROOMS) if (R.lit) glow(R.x + R.w / 2, R.y + R.h - 3.8, 0, 330, .2); for (const s of STATICS) if (s.art === "lamp") glow(s.x + .2, s.y + .2, 1.1, 170, .24);
  for (const k in BODY) if (ST[k] && ST[k].group === "working" && !BODY[k].path && BODY[k].x != null) glow(BODY[k].x + .3, BODY[k].y + .1, .7, 80, .15, "170,210,255"); c.restore();
}
function marks(c, t, dim) {
  // room names, then bubbles and name tags, at a readable size whatever the zoom
  const u = 1 / cam.s; c.textAlign = "center"; c.textBaseline = "middle";
  for (const R of ROOMS) { const p = P(R.x + R.w * .5, R.y + R.h + .55), z = clamp(cam.s * 1.5, .8, 1.35) * u; c.font = `700 ${12.5 * z}px -apple-system, sans-serif`; const nm = R.name, w = c.measureText(nm).width + 18 * z; c.fillStyle = R.office ? "rgba(150,38,34,.94)" : "rgba(15,26,82,.88)"; c.beginPath(); c.roundRect(p[0] - w / 2, p[1] - 10 * z, w, 20 * z, 6 * z); c.fill(); c.fillStyle = "#fff"; c.fillText(nm, p[0], p[1] + .5 * z); }
  const list = Object.keys(BODY).filter(k => BODY[k].x != null && ST[k] && !dim(k)).sort((a, b) => BODY[a].py - BODY[b].py);
  for (const k of list) {
    const s = BODY[k], st = ST[k], bed = !s.path && s.slot && s.slot.zone === "bed", hi = k === PICK || k === HOVER, top = bed ? P(s.slot.bx + .56, s.slot.by + .5, .95) : [s.px, s.py - (st.bot ? 48 : (s.path || !(s.slot && s.slot.sit)) ? 76 : 62)];
    let y = top[1]; const z = clamp(cam.s, .62, 1.15) * u;
    if (k === PICK) { pointer(c, top[0], y - (bubbleOf(st) ? 52 * z : 16 * z), z, t); }
    if (bed && st.kind !== "off") { if (cam.s > .34 || hi) for (let i = 0; i < 3; i++) { const q = ((t * .38 + s.ph + i / 3) % 1); c.globalAlpha = Math.sin(q * Math.PI) * .85; c.fillStyle = "#ffffff"; c.font = `700 ${(7 + q * 7) * Math.max(1, .75 * u)}px -apple-system, sans-serif`; c.fillText("z", top[0] + 8 + q * 12, y - q * 24); } c.globalAlpha = 1; }
    if (bubbleOf(st)) bubble(c, top[0], y, z, st, t + s.ph);
    if (hi || (FILTER && FILTER !== "sleeping") || st.group === "working" || (st.group === "attention" && cam.s > .42) || (st.group === "talking" && cam.s > .5) || cam.s > 1.05) tag(c, s.px, s.py + (bed ? 26 : 13) + (!s.path && s.slot && /pair:\d+b$/.test(s.slot.id) ? 18 * z : 0), z, k, st, hi);
  }
}
const bubbleOf = st => ["working", "talking", "attention"].includes(st.group);
function bubble(c, x, y, z, st, t) {
  const f = Math.sin(t * 2) * 1.5 * z, cy = y - 24 * z + f, talk = st.group === "talking" || st.kind === "talk" || st.kind === "verdict", red = st.kind === "problem" || st.kind === "down" || st.kind === "argue"; c.fillStyle = red ? "#ffe1dc" : st.group === "attention" ? "#fff0c4" : "#ffffff"; c.strokeStyle = red ? "#d03b3b" : "#1b2136"; c.lineWidth = 1.6 * z;
  if (talk || st.group === "attention") { c.beginPath(); c.roundRect(x - 17 * z, cy - 15 * z, 34 * z, 28 * z, 9 * z); c.fill(); c.stroke(); c.beginPath(); c.moveTo(x - 5 * z, cy + 12.4 * z); c.lineTo(x - 1 * z, cy + 20 * z); c.lineTo(x + 5 * z, cy + 12.4 * z); c.fill(); c.stroke(); c.fillRect(x - 4.6 * z, cy + 9.5 * z, 9.2 * z, 3.4 * z); }
  else { const cs = [[-12, 3, 9], [12, 3, 9], [-7, -7, 10], [6, -8, 11], [0, 5, 11]]; c.beginPath(); cs.forEach(b => { c.moveTo(x + (b[0] + b[2]) * z, cy + b[1] * z); c.arc(x + b[0] * z, cy + b[1] * z, b[2] * z, 0, TAU); }); c.stroke(); c.fill(); c.beginPath(); c.arc(x + 4 * z, cy + 19 * z, 2.8 * z, 0, TAU); c.fill(); c.stroke(); }
  c.font = `${17 * z}px "Apple Color Emoji", sans-serif`; c.fillStyle = "#111"; c.fillText(st.icon, x, cy - .5 * z);
}
function tag(c, x, y, z, k, st, hi) { const n = nameOf(k), warn = st.group === "attention"; c.font = `600 ${11 * z}px -apple-system, sans-serif`; const w = c.measureText(n).width + 12 * z; c.fillStyle = hi ? "#0f1a52" : warn ? "rgba(122,62,6,.9)" : "rgba(18,24,48,.74)"; c.beginPath(); c.roundRect(x - w / 2, y - 1 * z, w, 16 * z, 5 * z); c.fill(); c.fillStyle = "#fff"; c.fillText(n, x, y + 7.4 * z); }
function pointer(c, x, y, z, t) { const r = 9 * z, h = 11 * z, yy = y - 3 * z + Math.sin(t * 3) * 2.5 * z; c.beginPath(); c.moveTo(x - r, yy - h); c.lineTo(x, yy - h * .72); c.lineTo(x + r, yy - h); c.lineTo(x, yy); c.closePath(); c.fillStyle = "#ffb02e"; c.fill(); c.strokeStyle = "#5a3a00"; c.lineWidth = 1.4 * z; c.lineJoin = "round"; c.stroke(); }

// ------------------------------------------------------------------ portraits
const FACES = {};
function face(k) {
  if (FACES[k]) return FACES[k]; const e = document.createElement("canvas"); e.width = e.height = 116; const c = e.getContext("2d"), L = look(k), g = c.createLinearGradient(0, 0, 0, 116); g.addColorStop(0, shade(L.team, 1.62)); g.addColorStop(1, shade(L.team, 1.2)); c.fillStyle = g; c.fillRect(0, 0, 116, 116);
  if (isBot(k)) { c.translate(58, 104); c.scale(2.15, 2.15); robot(c, L, 0, 0, VIEWER, {group: "duty"}, 1); } else { c.save(); c.translate(58, 264); c.scale(3.3, 3.3); person(c, L, 0, 0, VIEWER - .25, "stand", 1); c.restore(); }
  return FACES[k] = e.toDataURL();
}

// ------------------------------------------------------------------ panels
function setHTML(el, html) { if (el && el._h !== html) { el._h = html; el.innerHTML = html; return true; } return false; }
const icoOf = st => st.icon;
function chips() {
  const n = {}; for (const k in ST) n[ST[k].group] = (n[ST[k].group] || 0) + 1;
  setHTML($("#lv-chips"), GROUPS.map(([g, l, i]) => `<button class="lv-chip${FILTER === g ? " on" : ""}" data-g="${g}" aria-pressed="${FILTER === g}" ${n[g] ? "" : "disabled"}>${i} ${l} <b>${n[g] || 0}</b></button>`).join(""));
}
function needBar(l, v, txt, bad) { if (v == null) return `<div class="lv-need"><div class="l"><span>${l}</span><span>${esc(txt || "not measured")}</span></div><div class="bar na"></div></div>`; const p = clamp(v, 0, 1), col = p < .15 ? "#e0483e" : p < .4 ? "#f2b53c" : "#3ddc5c"; return `<div class="lv-need"><div class="l"><span>${l}</span><span>${esc(txt)}</span></div><div class="bar"><i style="width:${(p * 100).toFixed(0)}%;background:${col}"></i></div></div>`; }
function acctOf(k) { const a = DATA.agents[k], id = (a.last_run && a.last_run.account) || Object.keys(a.accounts || {})[0]; return id && DATA.accounts[id]; }
function left(cur) { if (!cur || cur.state === "not measured") return [null, "not measured"]; if (cur.state === "measured") return [1 - cur.value, Math.round((1 - cur.value) * 100) + "%"]; return [null, "just reset"]; }
function hud() {
  const now = new Date(), run = LIVE ? Object.keys(LIVE.runs).length : 0, bad = LIVE ? Object.values(LIVE.machines).filter(m => m.error || !m.at || LIVE.now - m.at > 60) : [];
  setHTML($("#lv-clock"), `${tshort.format(now)}<small>${esc(new Intl.DateTimeFormat("en-GB", {weekday: "long", day: "numeric", month: "short"}).format(now))}</small>`);
   setHTML($("#lv-live"), !LIVE ? "<i></i>Connecting…" : FAILS > 2 ? "<i></i>Dashboard server not answering" : `<i></i>${run} running · ${fmt$(DATA.total.today.cost)} today`); $("#lv-live").classList.toggle("stale", !LIVE || FAILS > 2 || bad.length > 0);
  const waiting = LIVE && bad.filter(m => m.error), el = $("#lv-banner"); el.classList.toggle("hidden", !(waiting && waiting.length)); if (waiting && waiting.length) el.textContent = `No live view of ${waiting.map(m => m.name).join(", ")}: ${waiting[0].error}. Its agents are shown from their last known runs.`;
  const k = PICK, R = k && ROOMS.find(r => r.id === roomOf(k)); let keys = R ? R.keys : Object.keys(ST).filter(x => FILTER ? ST[x].group === FILTER : ["working", "talking", "attention"].includes(ST[x].group));
  const ord = {working: 0, talking: 1, attention: 2, idle: 3, duty: 4, sleeping: 5}; keys = [...keys].sort((a, b) => ord[ST[a].group] - ord[ST[b].group]);
  setHTML($("#lv-pt"), R ? `<b>${esc(R.name)}</b> · ${keys.length} live here` : FILTER ? `<b>${esc(GROUPS.find(g => g[0] === FILTER)[1])}</b> · ${keys.length}` : `<b>Up and about</b> · click anyone to meet them`);
  setHTML($("#lv-faces"), keys.map(x => `<button class="lv-face${x === k ? " sel" : ""}${ST[x].group === "sleeping" ? " asleep" : ""}" data-k="${esc(x)}" title="${esc(nameOf(x) + ": " + ST[x].title)}" aria-label="${esc(nameOf(x) + ", " + ST[x].title)}"><img src="${face(x)}" alt=""><span class="dot">${icoOf(ST[x])}</span></button>`).join(""));
  const nd = $("#lv-needs");
  if (!k) { const ac = Object.values(DATA.accounts).filter(a => a.measurable).sort((a, b) => a.label.localeCompare(b.label)); setHTML(nd, `<div class="t">Energy left this week, by account</div>` + ac.slice(0, 6).map(a => { const [v, t] = left((a.current || {}).seven_day); return needBar(esc(a.label), v, t); }).join("")); return; }
  const a = DATA.agents[k], u = a.usage.d7, ac = acctOf(k), h5 = left(ac && (ac.current || {}).five_hour), d7 = left(ac && (ac.current || {}).seven_day), r = LIVE && LIVE.runs[k], med = a.median_min, el2 = r ? (Date.now() / 1000 - r.start) / 60 : 0;
  setHTML(nd, `<div class="t">Needs</div>` + (isBot(k) ? needBar("Energy (week)", null, "needs none") : needBar("Energy (week)", ...d7) + needBar("Focus (5 h)", ...h5)) + (u.runs ? needBar("Health (7 days)", 1 - u.errors / u.runs, `${u.runs - u.errors} of ${u.runs}`) : needBar("Health (7 days)", null, "no runs, 7 days")) +
    (r && med ? needBar("Patience", 1 - el2 / Math.max(med * 2, 1), `${Math.round(el2)} of ~${Math.round(med)} min`) : needBar("Free time", 1 - Math.min(1, ((TODOS[k] || []).length + (NEEDS[k] || []).length) / 12), `${(TODOS[k] || []).length + (NEEDS[k] || []).length} to do`)));
}

const link = k => k === "you" ? "<b>you</b>" : DATA.agents[k] ? `<a role="button" tabindex="0" data-k="${esc(k)}">${esc(nameOf(k))}</a>` : esc(idOf(k));
function talkRow(t) { const w = TALKS[t.kind] || TALKS.note; return `<div class="lv-say"><div class="i">${w[0]}</div><div>${link(t.from)} ${w[1]} ${link(t.to)}${t.item ? ` <span class="muted">on ${esc(t.item)}</span>` : ""}<div>${esc(t.text || "")}</div><div class="w">${esc(when(t.t))} · ${esc(ago(t.t))}</div></div></div>`; }
function card(k, extra) { const s = ST[k]; return `<button class="lv-card" data-k="${esc(k)}"><span class="top"><img src="${face(k)}" alt=""><b>${esc(nameOf(k))}</b><span class="lv-state">${icoOf(s)} ${esc(s.title)}</span></span><span class="d" style="display:block">${extra || esc(s.say)}</span></button>`; }
function stepsHTML(st) { return `<ul class="lv-steps">${[...st].reverse().map(s => `<li><time>${esc(hm(s.t))}</time><span title="${esc((ACT[s.k] || ACT.tool)[1])}">${(ACT[s.k] || ACT.tool)[0]}</span><span>${esc(s.s || (ACT[s.k] || ACT.tool)[1])}${s.bad ? ' <span class="bad">refused or failed</span>' : ""}${s.d > 20 ? ` <span class="muted">${esc(dur(s.d))}</span>` : ""}</span></li>`).join("")}</ul>`; }

function houseHTML() {
  const by = g => Object.keys(ST).filter(k => ST[k].group === g), w = by("working"), at = by("attention"), tk = SLOW ? SLOW.talk.slice(-25).reverse() : [];
  if (FILTER) { const f = by(FILTER); return `<h4>${esc(GROUPS.find(g => g[0] === FILTER)[1])} (${f.length})</h4>` + f.map(k => card(k)).join("") + `<button class="lv-link" data-g="${FILTER}">Show everyone</button>`; }
  return `<h4>Working now (${w.length})</h4>${w.map(k => card(k)).join("") || `<p class="muted">Nobody is running this minute. ${nextUp()}</p>`}
    <h4>At your door (${at.length})</h4>${Desk.count() ? `<p><button class="dk-b p" data-scope="">Open your desk: ${Desk.count()} thing${Desk.count() === 1 ? "" : "s"} to decide or do</button></p>` : ""}${at.map(k => card(k)).join("") || '<p class="muted">Nobody is waiting for you.</p>'}
    <h4>Conversations</h4>${tk.map(talkRow).join("") || `<p class="muted">${SLOW ? "None in the last 3 days." : "Loading…"}</p>`}
    <details style="margin-top:16px"><summary>How to read this</summary><ul>
      <li><b>Working</b>: the agent has an unfinished run log that is still growing. What it does comes from its latest step: 🌐 web, 📖 reading, 🔨 writing or building, 🧪 testing, 🔍 reviewing, ⚖️ verdict, ✉️ messaging, 💭 thinking between steps.</li>
      <li><b>Talking</b>: work or a note passed between two agents in the last 15 minutes. 👍 is an approval, 💢 is work sent back. It comes from the hand-off log.</li>
      <li><b>Need you</b>: something is waiting for your decision, a run failed, or an always-on service is down. They queue in your office.</li>
      <li><b>Idle</b>: finished a run in the last 90 minutes, or usually starts within the hour. <b>Asleep</b>: neither.</li>
      <li><b>Robots</b> are scripts and services that don't think with a model. They rest on chargers.</li>
      <li>Teams marked private show only the kind of step, never the text.</li></ul></details>`;
}
function nextUp() { const now = Date.now() / 1000, c = Object.keys(ST).filter(k => !isBot(k) && DATA.agents[k].next_usual && cat(k).enabled !== false).sort((a, b) => DATA.agents[a].next_usual - DATA.agents[b].next_usual)[0]; return c ? `Next is usually ${link(c)}, ${DATA.agents[c].next_usual < now ? "this hour" : esc(tfmt.format(new Date(DATA.agents[c].next_usual * 1000)))}.` : ""; }

const needHTML = n => `<div class="lv-todo">🙋 <b>${esc(n.s)}</b>${n.d ? `<div class="d">${esc(n.d)}</div>` : ""}${n.t ? `<div class="d muted">since ${esc(when(n.t))}</div>` : ""}${Desk.buttons(n)}</div>`;
function nowHTML(k) {
  const s = ST[k], r = s.run, L = SLOW && SLOW.last[k], src = r && r.steps ? r : L, a = DATA.agents[k], lr = a.last_run, kinds = src && src.kinds ? Object.entries(src.kinds).sort((x, y) => y[1] - x[1]) : [];
  const cls = s.group === "attention" ? (s.kind === "you" ? "you" : "problem") : s.group === "working" || s.group === "talking" ? "" : "quiet";
  let h = `<div class="lv-now ${cls}"><div class="big">${icoOf(s)} ${esc(s.title)}</div><div>${esc(s.say)}</div>${s.since ? `<div class="small muted">since ${esc(when(s.since))}</div>` : ""}</div>`;
  if (s.group === "talking") h += `<h4>With</h4>${card(s.other)}`;
  if (s.needs.length) h += `<h4>Waiting for you (${s.needs.length})</h4>` + (s.needs.length > 1 ? `<p><button class="dk-b p" data-scope="${esc(k)}">Go through all ${s.needs.length}</button></p>` : "") + s.needs.map(needHTML).join("");
  if (src && src.todos && src.todos.length) h += `<h4>Its checklist for this run</h4>` + src.todos.map(t => `<div>${t.st === "completed" ? "✅" : t.st === "in_progress" ? "▶️" : "⬜"} ${esc(t.s)}</div>`).join("");
  if (src && src.say) h += `<h4>${r ? "What it last said" : "How its last run ended"}</h4><p>${esc(src.say)}</p>`; else if (!src && lr && lr.summary) h += `<h4>Its last run</h4><p>${esc(lr.summary)}</p>`;
  if (src && src.steps && src.steps.length) {
    h += `<h4>${r ? "Steps so far" : "Steps of its last run"}</h4><p class="small">${src.n} steps${src.fails ? `, ${src.fails} refused or failed` : ""} · ${kinds.map(([x, n]) => `${(ACT[x] || ACT.tool)[0]} ${n}`).join(" · ")}${src.helpers ? ` · ${src.helpers} helpers` : ""}<br>${esc(src.model || "")} · holding ${fmtTok(src.ctx)} tokens in mind · wrote ${fmtTok(src.tout)}</p>`;
    h += src.private ? `<p class="lv-hidden-note">Step text is hidden, because this team is marked private.</p>` + stepsHTML(src.steps) : stepsHTML(src.steps);
    if (src.files && src.files.length) h += `<h4>Files it changed</h4><p>${src.files.map(f => `<code>${esc(f)}</code>`).join(" ")}</p>`;
  } else if (r) h += `<p class="lv-hidden-note">There are no steps in its log yet.</p>`;
  else if (isBot(k)) h += `<h4>What it is</h4><p>${esc(cat(k).what || "")}</p><p class="small muted">A script, not an agent: it has no steps or thoughts to show.</p>`;
  return h;
}
function aboutHTML(k) {
  const c = cat(k), a = DATA.agents[k], ac = acctOf(k), li = x => (x || []).map(v => `<li>${esc(v)}</li>`).join("") || "<li class='muted'>–</li>", mates = {}; (TALKBY[k] || []).forEach(t => { const o = t.from === k ? t.to : t.from; if (o !== k) mates[o] = (mates[o] || 0) + 1; });
  return `<p>${esc(c.what || "")}</p><h4>How it does it</h4><dl class="kv"><dt>Wakes</dt><dd>${esc(c.schedule || "–")}</dd><dt>Usually next</dt><dd>${a.next_usual ? esc(tfmt.format(new Date(a.next_usual * 1000))) : "no regular time"}</dd><dt>Started by</dt><dd>${esc(c.started_by || "–")}</dd>${c.model ? `<dt>Model</dt><dd>${esc(c.model)}</dd>` : ""}<dt>Machine</dt><dd>${esc(machineName(c.machine))}</dd><dt>Folder</dt><dd><code>${esc(c.folder || "–")}</code></dd><dt>Account</dt><dd>${esc(ac ? acctName(ac.id) : "–")}</dd></dl>
    <h4>Reads from</h4><ul>${li(c.inputs)}</ul><h4>Produces</h4><ul>${li(c.outputs)}</ul>${Object.keys(mates).length ? `<h4>Works with (3 days)</h4><p>${Object.entries(mates).sort((x, y) => y[1] - x[1]).map(([o, n]) => `${link(o)} <span class="muted">${n}</span>`).join(", ")}</p>` : ""}`;
}
function md(t) {
  const inl = s => esc(s).replace(/`([^`]+)`/g, "<code>$1</code>").replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>"); let out = "", pre = null, tb = null; { let fence = false; const J = []; for (const l of t.split("\n")) { if (/^\s*```/.test(l)) { fence = !fence; J.push(l); continue; } const p = J[J.length - 1]; if (!fence && p && p.length > 77 && !/^\s*([|#>]|```)/.test(p) && /^\s*[^\s|#>`*+-]/.test(l) && !/^\s*\d+[.)]\s/.test(l)) J[J.length - 1] = p + " " + l.trim(); else J.push(l); } t = J.join("\n"); }
  const row = l => l.trim().replace(/^\||\|$/g, "").split("|").map(x => x.trim()), endT = () => { if (tb) { out += `<div class="lv-md-t"><table>${tb.map((r, i) => `<tr>${r.map(x => i ? `<td>${inl(x)}</td>` : `<th>${inl(x)}</th>`).join("")}</tr>`).join("")}</table></div>`; tb = null; } };
  for (const l of t.split("\n")) { if (pre === null && /^\s*\|.*\|\s*$/.test(l)) { if (/^[\s|:-]+$/.test(l)) continue; (tb = tb || []).push(row(l)); continue; } endT(); if (/^\s*```/.test(l)) { if (pre === null) pre = ""; else { out += `<pre>${esc(pre)}</pre>`; pre = null; } continue; } if (pre !== null) { pre += l + "\n"; continue; } const h = l.match(/^(#{1,6})\s+(.*)/); if (h) out += h[1].length < 3 ? `<h5>${inl(h[2])}</h5>` : `<h6>${inl(h[2])}</h6>`; else if (/^\s*([-*]|\d+\.)\s/.test(l)) out += `<div class="li" style="margin-left:${Math.min(4, (l.match(/^\s*/)[0].length / 2) | 0) * 12}px">${inl(l.trim().replace(/^[-*]\s/, "• "))}</div>`; else out += l.trim() ? `<div>${inl(l)}</div>` : `<div class="sp"></div>`; }
  endT(); return out + (pre !== null ? `<pre>${esc(pre)}</pre>` : "");
}
function docsHTML(k) {
  const d = DOCS[k]; if (d === undefined) { DOCS[k] = null; fetch("doc.json?agent=" + encodeURIComponent(k), {cache: "no-store"}).then(r => r.json()).then(x => { if (x.length || (SLOW && !SLOW.docs.includes(k))) DOCS[k] = x; else delete DOCS[k]; side(); }).catch(() => { delete DOCS[k]; }); return "<p class='muted'>Loading its instructions…</p>"; }
  if (d === null) return "<p class='muted'>Loading its instructions…</p>";
  if (!d.length) return `<p>${isBot(k) ? "This is a script, so its instructions are its code." : "No instruction files are set for this agent. Add their paths as “instructions” in agents.json."}</p>`;
  const i = Math.min(DOCI, d.length - 1), x = d[i], nm = n => ({"prompt.md": "Its brief", "INSTRUCTIONS.md": "Instructions", "CLAUDE.md": "Project rules", "AGENTS.md": "Project rules"}[n] || n);
  return `<div class="lv-docpick">${d.map((y, j) => `<button data-doc="${j}" class="${j === i ? "on" : ""}">${esc(nm(y.name))}</button>`).join("")}</div><p class="small muted"><code>${esc(x.path)}</code><br>last changed ${esc(when(x.mtime))}</p><div class="lv-doc">${md(x.text)}</div>`;
}
function todoHTML(k) { const L = TODOS[k] || [], N = NEEDS[k] || []; if (!L.length && !N.length) return `<p class="muted">${isBot(k) ? "Scripts have no to-do list: they run on their schedule." : "Nothing is queued for it. It looks for its own work when it wakes."}</p><p class="small">${esc(cat(k).schedule || "")}</p>`;
  return (N.length ? `<h4>Waiting for you (${N.length})</h4>` + N.map(needHTML).join("") : "") + (L.length ? `<h4>On its list (${L.length})</h4>` + L.map(t => `<div class="lv-todo">${/^goal/.test(t.st) ? "🎯" : "▫️"} ${esc(t.s)} ${t.st ? `<span class="badge">${esc(t.st)}</span>` : ""}${t.d ? `<div class="d">${esc(t.d)}</div>` : ""}<div class="d muted">${t.t ? esc(when(t.t)) + " · " : ""}${esc(t.src || "")}</div></div>`).join("") : ""); }
function talksHTML(k) { const L = (TALKBY[k] || []).slice(-40).reverse(); return L.length ? L.map(talkRow).join("") : `<p class="muted">No hand-offs or notes in the last 3 days.</p>`; }
function pastHTML(k) { const a = DATA.agents[k]; return `<table><tr><th>When</th><th class="num">Took</th><th>How it went</th><th class="num">$</th></tr>${(a.recent || []).map(r => `<tr><td>${esc(when(r.start))}</td><td class="num">${r.status === "running" ? "–" : dur((r.end || r.start) - r.start)}</td><td class="sum">${r.status === "ok" ? "✅" : r.status === "running" ? "▶️" : "⚠️ " + esc(r.status)} ${esc(r.summary || r.purpose || "")}</td><td class="num">${fmt$(r.cost)}</td></tr>`).join("")}</table>${(a.recent || []).length ? "" : '<p class="muted">No runs recorded.</p>'}<p style="margin-top:12px"><button data-stats="1">Open its full stats</button></p>`; }
const TABS = [["now", "Now", nowHTML], ["about", "About", aboutHTML], ["docs", "Instructions", docsHTML], ["todo", "To-do", todoHTML], ["talks", "Talks", talksHTML], ["past", "History", pastHTML]];
function side(reset) {
  if (!DATA || !Object.keys(ST).length) return; const hd = $("#lv-head"), bd = $("#lv-body");
  if (!PICK) { setHTML(hd, `<div class="lv-who" style="padding-bottom:12px"><div><h3>The house</h3><div class="small">Every agent and script, live from its machine</div></div></div>`); setHTML(bd, houseHTML()); }
  else { const s = ST[PICK], n = (TODOS[PICK] || []).length + (NEEDS[PICK] || []).length; setHTML(hd, `<div class="lv-who"><img src="${face(PICK)}" alt=""><div><h3>${esc(cat(PICK).name || nameOf(PICK))}</h3><div class="small">${esc((ROOMS.find(r => r.id === roomOf(PICK)) || {}).name)} · ${esc(machineName(cat(PICK).machine))}</div><span class="lv-state">${icoOf(s)} ${esc(s.title)}</span></div><button class="x" data-close="1" aria-label="Close and show the whole house">✕</button></div><div class="lv-tabs" role="tablist">${TABS.map(([id, l]) => `<button role="tab" aria-selected="${SIDE === id}" class="${SIDE === id ? "on" : ""}" data-side="${id}">${l}${id === "todo" && n ? ` ${n}` : ""}</button>`).join("")}</div>`); setHTML(bd, TABS.find(t => t[0] === SIDE)[2](PICK)); }
  if (reset) bd.scrollTop = 0;
}
function refresh() { if (!DATA) return; for (const R of ROOMS) R.lit = R.office ? Object.values(ST).some(s => s.zone === "queue") : R.keys.some(k => ST[k] && ["working", "talking", "idle"].includes(ST[k].group)); chips(); hud(); side(); }
function pick(k, zoom) { PICK = k; DOCI = 0; if (!k) { FOLLOW = false; } else { FOLLOW = true; look_at(k, zoom === false ? 0 : 1.05); } if (FILTER && k && ST[k].group !== FILTER) FILTER = null; if (k && !TABS.some(t => t[0] === SIDE)) SIDE = "now"; refresh(); $("#lv-body").scrollTop = 0; }

// ------------------------------------------------------------------ data loop
async function poll() {
  clearTimeout(TIMER); if (!ACTIVE) return;
  try { const r = await fetch("live.json?v=" + SLOW_V, {cache: "no-store"}); if (!r.ok) throw new Error(r.status); const d = await r.json(); LIVE = d; FAILS = 0; if (d.slow) { SLOW = d.slow; SLOW_V = d.slow_v; reindex(); Desk.sync(); } } catch (e) { FAILS++; }
  if (DATA) { const first = !BUILT || !Object.keys(BODY).length || !SLOW_SEEN; build(); applyStates(first); if (SLOW && SLOW.talk && (SLOW.talk.length || SLOW.need.length)) SLOW_SEEN = true; if (!cam.set && W) { fit(); cam.x = cam.tx; cam.y = cam.ty; cam.s = cam.ts; cam.set = true; } refresh(); if (performance.now() - LAST > 1000) draw(performance.now()); }
  if (ACTIVE) TIMER = setTimeout(poll, SLOW_SEEN ? 3000 : 1000);
}
let SLOW_SEEN = false;
function size() { const r = cv.getBoundingClientRect(); if (!r.width) return; W = r.width; H = r.height; DPR = Math.min(2, devicePixelRatio || 1); cv.width = Math.round(W * DPR); cv.height = Math.round(H * DPR); HUDH = $("#lv-hud").offsetHeight; GKEY = ""; if (AUTO && ROOMS.length) { fit(); cam.x = cam.tx; cam.y = cam.ty; cam.s = cam.ts; } if (DATA && ROOMS.length) draw(performance.now()); }
function hit(ev) { const r = cv.getBoundingClientRect(), [x, y] = toWorld(ev.clientX - r.left, ev.clientY - r.top); let best = null, bd = 1e9; const pad = Math.max(0, 7 / cam.s - 7); for (const k in BODY) { const s = BODY[k]; if (s.px == null || !ST[k]) continue; const bed = !s.path && s.slot && s.slot.zone === "bed", cy = bed ? s.py - 24 : s.py - (ST[k].bot ? 20 : 32), hh = (bed ? 34 : ST[k].bot ? 28 : 42) + pad, hw = (bed ? 30 : 17) + pad, bub = bubbleOf(ST[k]) && Math.abs(x - s.px) < 20 / Math.max(cam.s, .62) && y > s.py - 76 - 46 / Math.max(cam.s, .5) && y < cy; if ((Math.abs(x - s.px) < hw && Math.abs(y - cy) < hh) || bub) { const d = Math.hypot(x - s.px, y - cy) - s.py * .01; if (d < bd) { bd = d; best = k; } } } return best; }

function mount() {
  $("#tab-live").innerHTML = `<div class="lv-stage"><canvas id="lv-canvas" tabindex="0" role="img" aria-label="House view of every agent. The same agents are listed as buttons in the panel below and beside it."></canvas><div class="lv-chips" id="lv-chips"></div><div class="lv-banner hidden" id="lv-banner" role="status"></div>
    <div class="lv-hud" id="lv-hud"><div class="lv-ctl"><div class="lv-clock" id="lv-clock"></div><div class="lv-live" id="lv-live"><i></i>Connecting…</div><div class="lv-btns"><button class="lv-b" id="lv-out" title="Zoom out" aria-label="Zoom out">−</button><button class="lv-b" id="lv-in" title="Zoom in" aria-label="Zoom in">+</button><button class="lv-b" id="lv-fit" title="Show the whole house">Whole house</button><button class="lv-b" id="lv-walls" title="Lower or raise the walls">Walls</button></div></div>
      <div class="lv-people"><div class="h" id="lv-pt"></div><div class="lv-faces" id="lv-faces"></div></div><div class="lv-needs" id="lv-needs"></div></div></div>
    <aside class="lv-side" aria-label="Agent details"><div class="lv-head" id="lv-head"></div><div class="lv-body" id="lv-body"><p class="muted">Opening the doors…</p></div></aside>`;
  cv = $("#lv-canvas"); cx = cv.getContext("2d");
  const zoom = (f, ev) => { AUTO = false; const s = clamp(cam.ts * f, .1, 3); if (ev) { const r = cv.getBoundingClientRect(), mx = ev.clientX - r.left, my = ev.clientY - r.top, wx = (mx - W / 2) / cam.ts + cam.tx, wy = (my - (H - HUDH) / 2 - 8) / cam.ts + cam.ty; cam.tx = wx - (mx - W / 2) / s; cam.ty = wy - (my - (H - HUDH) / 2 - 8) / s; FOLLOW = false; } cam.ts = s; };
  let drag = null; const pts = new Map(); let pinch = 0;
  cv.onpointerdown = e => { cv.setPointerCapture(e.pointerId); pts.set(e.pointerId, e); drag = {x: e.clientX, y: e.clientY, cx: cam.tx, cy: cam.ty, moved: false}; if (pts.size === 2) { const [a, b] = [...pts.values()]; pinch = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY); } };
  cv.onpointermove = e => { if (pts.has(e.pointerId)) pts.set(e.pointerId, e); if (pts.size === 2) { const [a, b] = [...pts.values()], d = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY); if (pinch) zoom(d / pinch, {clientX: (a.clientX + b.clientX) / 2, clientY: (a.clientY + b.clientY) / 2}); pinch = d; if (drag) drag.moved = true; return; }
    if (drag) { const dx = e.clientX - drag.x, dy = e.clientY - drag.y; if (Math.hypot(dx, dy) > 4) drag.moved = true; if (drag.moved) { AUTO = false; cam.tx = cam.x = drag.cx - dx / cam.s; cam.ty = cam.y = drag.cy - dy / cam.s; FOLLOW = false; cv.classList.add("drag"); hideTip(); } return; }
    const k = hit(e); if (k !== HOVER) { HOVER = k; cv.classList.toggle("hot", !!k); if (k) showTip(e, `<div class="t">${esc(nameOf(k))}</div>${icoOf(ST[k])} <b>${esc(ST[k].title)}</b><br>${esc(ST[k].say.length > 170 ? ST[k].say.slice(0, 169) + "…" : ST[k].say)}`); else hideTip(); } else if (k) moveTip(e); };
  const up = e => { pts.delete(e.pointerId); pinch = 0; cv.classList.remove("drag"); if (drag && !drag.moved && e.type === "pointerup") pick(hit(e)); drag = null; }; cv.onpointerup = up; cv.onpointercancel = up; cv.onpointerleave = () => { HOVER = null; hideTip(); };
  cv.addEventListener("wheel", e => { e.preventDefault(); zoom(Math.exp(-clamp(e.deltaY, -60, 60) * (e.ctrlKey ? .012 : .0035)), e); }, {passive: false});
  cv.onkeydown = e => { const m = {ArrowLeft: [-90, 0], ArrowRight: [90, 0], ArrowUp: [0, -90], ArrowDown: [0, 90]}[e.key]; if (m) { cam.tx += m[0] / cam.ts; cam.ty += m[1] / cam.ts; FOLLOW = AUTO = false; e.preventDefault(); } else if (e.key === "+" || e.key === "=") zoom(1.25); else if (e.key === "-") zoom(.8); else if (e.key === "Escape") pick(null); };
  $("#lv-in").onclick = () => zoom(1.35); $("#lv-out").onclick = () => zoom(1 / 1.35); $("#lv-fit").onclick = () => { pick(null); FILTER = null; fit(); refresh(); };
  $("#lv-walls").onclick = e => { WALLS = WALLS > 1 ? .22 : 1.45; e.currentTarget.classList.toggle("on", WALLS < 1); build(); applyStates(true); };
  $("#tab-live").addEventListener("click", e => { const q = s => e.target.closest(s); let el;
    if (el = q("[data-desk]")) Desk.open(el.dataset.desk, el.dataset.verb);
    else if (el = q("[data-scope]")) Desk.open(null, null, el.dataset.scope || null);
    else if (el = q("[data-g]")) { FILTER = FILTER === el.dataset.g ? null : el.dataset.g; PICK = null; FOLLOW = false; refresh(); $("#lv-body").scrollTop = 0; }
    else if (el = q("[data-k]")) { SIDE = q(".lv-face") ? SIDE : "now"; pick(el.dataset.k); }
    else if (el = q("[data-side]")) { SIDE = el.dataset.side; side(true); }
    else if (el = q("[data-doc]")) { DOCI = +el.dataset.doc; side(true); }
    else if (q("[data-close]")) pick(null); else if (q("[data-stats]")) goAgent(PICK); });
  $("#tab-live").addEventListener("keydown", e => { if ((e.key === "Enter" || e.key === " ") && e.target.matches("a[data-k]")) { e.preventDefault(); e.target.click(); } });
  new ResizeObserver(size).observe(cv);
}
window.LiveHouse = {
  show(on) {
    if (on && !cv) mount(); if (ACTIVE === on) return; ACTIVE = on; document.documentElement.style.setProperty("--hdr", document.querySelector("header").offsetHeight + "px");
    if (on) { size(); poll(); if (!RAF) RAF = requestAnimationFrame(frame); } else { clearTimeout(TIMER); hideTip(); }
  },
  needs: () => (SLOW && SLOW.need) || [], nameOf, when, md, face,
  changed() { reindex(); applyStates(false); refresh(); },
  debug: () => ({ST, BODY, cam, ROOMS, LIVE, SLOW, pick, fit, W, H}),
};
document.addEventListener("visibilitychange", () => { if (cv && !$("#tab-live").classList.contains("hidden")) LiveHouse.show(!document.hidden); });
addEventListener("resize", () => document.documentElement.style.setProperty("--hdr", document.querySelector("header").offsetHeight + "px"));
})();
