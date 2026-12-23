/* Your desk: the requests agents have left for you. Shows the whole text of one request and sends your answer back
   (POST act → serve.py → probe.py on that agent's machine, which writes <request>.answer.json next to the request).
   live.js supplies the list and calls sync(). */
(() => {
"use strict";
// need: words are required. ends: the request leaves the desk for good. sure: a second click is asked for.
const VERBS = [{v: "approve", l: "Approve", p: 1, ends: 1, sure: "Yes, approve it", said: "Approved. The agent sees it at its next run."},
  {v: "decline", l: "Decline", need: "why you decline it", ends: 1, sure: "Yes, decline it", said: "Declined. The agent sees your reason at its next run."},
  {v: "ask", l: "Ask for more", need: "what you want to know", said: "Asked. It comes back to your desk when the agent has answered."},
  {v: "comment", l: "Comment", need: "your comment", said: "Sent. It comes back to your desk when the agent has changed something."}];
let dlg, SCOPE = null, CUR = null, BUSY = null, SURE = null, SURE_T = 0;
const DETAIL = {}, DRAFT = {}, SAID = {}, T = s => esc(s == null ? "" : s), keyOf = n => n.a + "|" + n.file, name = k => LiveHouse.nameOf(k);

const gone = n => { const s = SAID[keyOf(n)]; return !!s && n.t <= s.t; };                    // answered, and not rewritten since
const all = () => LiveHouse.needs().filter(n => !gone(n));
const items = () => SCOPE ? all().filter(n => n.a === SCOPE) : all();
const find = key => LiveHouse.needs().find(n => keyOf(n) === key) || (CUR && CUR.key === key ? CUR.n : null);

function buttons(n) {
  const k = T(keyOf(n)), b = (v, l, p) => `<button class="dk-b${p ? " p" : ""}" data-desk="${k}"${v ? ` data-verb="${v}"` : ""}>${l}</button>`;
  return (n.said ? `<div class="dk-said">You wrote: ${T(n.said)}</div>` : "") + `<div class="dk-row">${b("approve", "Approve", 1)}${b("decline", "Decline")}${b("", "Read more")}${b("comment", "Comment")}</div>`;
}

function mount() {
  dlg = document.createElement("dialog"); dlg.id = "desk"; dlg.setAttribute("aria-label", "Your desk");
  dlg.innerHTML = `<div class="dk"><header><h2 id="dk-t"></h2><button id="dk-all" class="dk-b"></button><button class="dk-x" id="dk-x" aria-label="Close">✕</button></header><nav id="dk-list" aria-label="Waiting for you"></nav><section id="dk-main"><div id="dk-body"></div><footer id="dk-foot"></footer></section></div>`;
  document.body.appendChild(dlg);
  dlg.addEventListener("close", () => { SURE = null; });
  dlg.addEventListener("click", e => {
    if (e.target === dlg) return dlg.close();
    const q = s => e.target.closest(s); let el;
    if (q("#dk-x")) dlg.close();
    else if (q("#dk-all")) { SCOPE = SCOPE ? null : CUR && CUR.n.a; list(); }
    else if (el = q("[data-item]")) show(el.dataset.item);
    else if (el = q("[data-do]")) press(el.dataset.do);
    else if (q("[data-next]")) next();
  });
  dlg.addEventListener("input", e => { if (e.target.id === "dk-note") { DRAFT[CUR.key] = e.target.value; e.target.classList.remove("miss"); } });
}
function open(key, verb, scope) {
  if (!dlg) mount();
  const n = key && find(key); SCOPE = scope !== undefined ? scope : n ? n.a : null;
  if (!dlg.open) dlg.showModal();
  const first = n || items()[0]; list();
  if (first) show(keyOf(first), verb); else { CUR = null; $("#dk-body").innerHTML = `<p class="muted">Nothing is waiting for you.</p>`; $("#dk-foot").innerHTML = ""; }
}
function list() {
  const L = items(), n = all().length, by = {}; for (const x of L) (by[x.a] = by[x.a] || []).push(x);
  $("#dk-t").textContent = `${SCOPE ? name(SCOPE) : "Your desk"}: ${L.length} waiting for you`;
  $("#dk-all").textContent = SCOPE ? `Show everything (${n})` : "Only this agent"; $("#dk-all").classList.toggle("hidden", !SCOPE && !CUR);
  $("#dk-list").innerHTML = Object.entries(by).map(([a, N]) => `<h3><img src="${LiveHouse.face(a)}" alt="">${T(name(a))}</h3>` +
    N.map(x => `<button class="dk-i${CUR && CUR.key === keyOf(x) ? " on" : ""}" data-item="${T(keyOf(x))}"><b>${T(x.s)}</b>${x.said ? '<span class="badge">answered your question</span>' : ""}</button>`).join("")).join("") || `<p class="muted" style="padding:8px">Nothing else is waiting.</p>`;
}
async function show(key, verb) {
  const n = find(key); if (!n) return;
  CUR = {key, n, armed: verb || null}; SURE = null; list(); body(); foot(); $("#dk-body").scrollTop = 0; if (verb && $("#dk-note")) $("#dk-note").focus();
  let d; try { d = await (await fetch("item.json?id=" + encodeURIComponent(key), {cache: "no-store"})).json(); } catch (e) { d = {ok: false, error: "The dashboard server doesn't answer."}; }
  DETAIL[key] = d; if (CUR && CUR.key === key) body();
}
function body() {
  const {key, n} = CUR, d = DETAIL[key];
  const text = d && d.ok ? d.text.replace(/^\s*#\s+.*\n?/, "") : "";
  $("#dk-body").innerHTML = `<div class="dk-k">${T(name(n.a))} · since ${T(LiveHouse.when(n.t))}</div><h2>${T(n.s)}</h2>` +
    (!d ? `<p>${T(n.d)}</p><p class="muted">Reading the rest from its machine…</p>` : d.ok ? `<div class="lv-doc">${LiveHouse.md(text)}</div>` : `<p>${T(n.d)}</p><p class="dk-err">${T(d.error)}</p>`);
}
function foot(msg, bad) {
  const {key} = CUR, s = SAID[key], f = $("#dk-foot"), x = VERBS.find(v => v.v === CUR.armed);
  if (s && gone(CUR.n)) { f.innerHTML = `<div class="dk-ok" role="status">✓ ${T(s.s)}</div><div class="dk-row"><button class="dk-b p" data-next="1">${all().length ? "Next" : "Close"}</button></div>`; return; }
  f.innerHTML = (msg ? `<div class="${bad ? "dk-err" : "dk-ok"}" role="status">${T(msg)}</div>` : "") +
    `<textarea id="dk-note" rows="2" aria-label="Your words" placeholder="${T(x && x.need ? "Write " + x.need : "Your comment or answer (you can leave it empty to just approve)")}">${T(DRAFT[key] || "")}</textarea>
    <div class="dk-row">${VERBS.map(v => `<button class="dk-b${v.p ? " p" : ""}${SURE === v.v ? " sure" : ""}" data-do="${v.v}" ${BUSY ? "disabled" : ""}>${T(BUSY === v.v ? "Sending…" : SURE === v.v ? v.sure : v.l)}</button>`).join("")}</div>`;
}
async function press(v) {
  const {key} = CUR, x = VERBS.find(y => y.v === v), note = (DRAFT[key] || "").trim(); if (!x || BUSY) return;
  CUR.armed = v;
  if (x.need && note.length < 3) { foot(`Write ${x.need} first.`, true); $("#dk-note").classList.add("miss"); $("#dk-note").focus(); return; }
  if (x.sure && SURE !== v) { SURE = v; foot(); clearTimeout(SURE_T); SURE_T = setTimeout(() => { if (SURE === v) { SURE = null; if (CUR) foot(); } }, 6000); return; }
  SURE = null; BUSY = v; foot(); let r;
  try { r = await (await fetch("act", {method: "POST", headers: {"Content-Type": "application/json", "X-Dashboard": "1"}, body: JSON.stringify({id: key, verb: v, note})})).json(); }
  catch (e) { r = {ok: false, error: "The dashboard server doesn't answer. Nothing was sent."}; }
  BUSY = null;
  if (r.ok) { SAID[key] = {s: x.said, t: Date.now() / 1000}; DRAFT[key] = ""; LiveHouse.changed(); }
  if (CUR && CUR.key === key) foot(r.ok ? "" : r.error, !r.ok);
  list();
}
function next() { const L = items(); if (L.length) show(keyOf(L[0])); else if (SCOPE && all().length) { SCOPE = null; show(keyOf(all()[0])); } else dlg.close(); }

window.Desk = {open, buttons, gone, count: () => all().length, sync() { if (dlg && dlg.open) list(); }};
})();
