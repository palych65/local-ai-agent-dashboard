"use strict";
const teamColor = t => `var(--s${(DATA.teams.findIndex(x => x.id === t) % 8 + 8) % 8 + 1})`;
const SEQ = ["--q100","--q200","--q300","--q400","--q500","--q600","--q700"];
let DATA = null, SEL = null, METRIC = "cost", COLLAPSED = new Set(), TABLES = new Set();
const $ = s => document.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const fmt$ = v => v == null ? "–" : (v >= 1000 ? "$" + Math.round(v).toLocaleString() : v >= 100 ? "$" + v.toFixed(0) : "$" + v.toFixed(2));
function fmtTok(v) { if (v == null) return "–"; if (v >= 1e9) return (v/1e9).toFixed(2) + "B"; if (v >= 1e6) return (v/1e6).toFixed(1) + "M"; if (v >= 1e3) return (v/1e3).toFixed(0) + "k"; return String(v); }
const pct = v => v == null ? "–" : Math.round(v * 100) + "%";
const tokOf = t => (t.tin||0) + (t.tout||0) + (t.tcr||0) + (t.tcw||0);
const tfmt = new Intl.DateTimeFormat("en-GB", {weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit"});
const tshort = new Intl.DateTimeFormat("en-GB", {hour: "2-digit", minute: "2-digit"});
const when = t => t ? tfmt.format(new Date(t * 1000)) : "–";
function ago(t) { if (!t) return "never"; const s = Date.now()/1000 - t; if (s < 0) return "in " + ago(2*Date.now()/1000 - t).replace(" ago",""); if (s < 90) return "just now";
  if (s < 3600) return Math.round(s/60) + " min ago"; if (s < 86400*2) return Math.round(s/3600) + " h ago"; return Math.round(s/86400) + " d ago"; }
function dur(s) { if (s == null) return "–"; if (s < 60) return Math.round(s) + "s"; if (s < 3600) return Math.round(s/60) + " min"; return (s/3600).toFixed(1) + " h"; }
const HEALTH = {green: ["✓", "OK"], amber: ["!", "Attention"], red: ["✕", "Problem"], grey: ["–", "Idle / off"]};
const stIcon = (h, why) => `<span class="st ${h}" title="${esc(HEALTH[h][1] + (why ? ": " + why : ""))}">${HEALTH[h][0]}</span>`;

// ---------------- tooltip
const tip = $("#tip");
function showTip(e, html) { tip.innerHTML = html; tip.style.display = "block"; moveTip(e); }
function moveTip(e) { const w = tip.offsetWidth, h = tip.offsetHeight; let x = e.clientX + 14, y = e.clientY + 14;
  if (x + w > innerWidth - 8) x = e.clientX - w - 14; if (y + h > innerHeight - 8) y = e.clientY - h - 14; tip.style.left = x + "px"; tip.style.top = y + "px"; }
function hideTip() { tip.style.display = "none"; }
function bindTips(root) { root.querySelectorAll("[data-tip]").forEach(el => {
  el.addEventListener("mouseenter", e => showTip(e, el.getAttribute("data-tip")));
  el.addEventListener("mousemove", moveTip); el.addEventListener("mouseleave", hideTip); }); }

// ---------------- data
async function load(first) {
  try {
    const r = await fetch("data.json?t=" + Date.now(), {cache: "no-store"});
    const d = await r.json();
    if (d.error) { $("#gen").textContent = d.error; clearTimeout(window._wait); window._wait = setTimeout(() => load(first), 2000); return; }
    if (!first && DATA && d.generated_at === DATA.generated_at) { renderHeader(); return; }
    DATA = d; renderAll();
  } catch (e) { $("#gen").textContent = "Could not load data.json: " + e; }
}
function renderAll() { renderHeader(); renderAccounts(); renderKpis(); renderTree(); renderDetail(); renderUsage(); renderSchedule(); }

function renderHeader() {
  const d = DATA; if (!d) return;
  $("#gen").innerHTML = `Data collected ${esc(when(d.generated_at))} (${ago(d.generated_at)}) · ${d.run_count.toLocaleString()} runs · refreshes itself every ${d.refresh_minutes} min${d.demo ? ` · <b>demo: made-up agents</b>` : ""}`;
  $("#title").textContent = d.title; document.title = d.title + " · live agent dashboard";
  $("#hostpills").innerHTML = d.machines.map(m => {
    const seen = m.ok_at ? ago(m.ok_at) : "never", what = m.desc ? m.desc + ". " : "";
    const t = m.error ? `${what}Can't be read now: ${m.error}. Showing data from ${seen}.` : `${what}Read ${seen}, took ${m.took} s.`;
    return `<span class="pill" data-tip="${esc(esc(t))}">${stIcon(m.error ? "red" : "green")} <b>${esc(m.name)}</b> ${m.error ? "not answering" : ""}</span>`;
  }).join(" ");
  bindTips($("#hostpills"));
}

// ---------------- accounts
const machineName = id => (DATA.machines.find(m => m.id === id) || {name: id || "–"}).name;
const teamName = id => (DATA.teams.find(t => t.id === id) || {name: id}).name;
const agentName = k => DATA.agents[k] ? DATA.agents[k].cat.name : k;
const acctName = id => DATA.accounts[id] ? DATA.accounts[id].label : id || "–";
function meter(label, cur) {
  if (cur.state === "measured") {
    const v = Math.max(0, Math.min(1, cur.value)), col = v >= 0.95 ? "var(--critical)" : v >= 0.8 ? "var(--serious)" : "var(--accent)";
    return `<div class="meter"><div class="row"><span>${label}</span><b>${pct(cur.value)}</b></div>
      <div class="bar"><div class="fill" style="width:${v * 100}%;background:${col}"></div></div>
      <div class="small">as of ${esc(when(cur.read_at))}${cur.reset_at ? ` · resets ${esc(when(cur.reset_at))}` : ""}</div></div>`;
  }
  if (cur.state === "reset") return `<div class="meter"><div class="row"><span>${label}</span><b class="muted">started again</b></div>
      <div class="na">The window reset at ${esc(when(cur.reset_at))} and no agent has run on this account since (last reading ${pct(cur.value)}).</div></div>`;
  return `<div class="meter"><div class="row"><span>${label}</span></div><div class="na">not measured</div></div>`;
}
function renderAccounts() {
  const accts = Object.values(DATA.accounts).filter(a => a.id !== "none" || a.usage.d30.runs).sort((a, b) => (b.measurable - a.measurable) || (b.usage.d7.cost - a.usage.d7.cost));
  const KIND = {subscription: "Claude subscription", api: "API key, pay per use", other: "No limit data"};
  $("#accounts").innerHTML = accts.map(a => {
    const ag = Object.entries(a.agents), d7 = a.usage.d7;
    return `<div class="card acct"><h3>${esc(a.label)}</h3><div class="who">${esc(KIND[a.kind] || a.kind)}${a.note ? ` · ${esc(a.note)}` : ""}</div>
      ${a.measurable ? meter("5-hour window", a.current.five_hour) + meter("Weekly limit", a.current.seven_day) : ""}
      ${a.last_limit_hit ? `<div class="warnbox">Last stopped by a usage limit: ${esc(agentName(a.last_limit_hit.agent))}, ${esc(when(a.last_limit_hit.t))}</div>` : ""}
      <div class="small" style="margin-top:8px">7 days: <b>${fmt$(d7.cost)}</b> notional · ${fmtTok(tokOf(d7))} tokens · ${d7.runs} runs</div>
      ${ag.length ? `<details style="margin-top:6px"><summary>${ag.length} agent${ag.length === 1 ? "" : "s"} on this account</summary><div class="small" style="margin-top:4px">${ag.map(([k, n]) => `${esc(agentName(k))} (${n} runs)`).join(", ")}</div></details>` : ""}</div>`;
  }).join("") || `<p class="muted">No runs yet. Accounts appear here with their first run.</p>`;
}

function renderKpis() {
  const t = DATA.total; const ag = Object.values(DATA.agents);
  const n = h => ag.filter(a => a.health === h).length;
  const tiles = [
    [fmt$(t.today.cost), "Notional $ today", `${t.today.runs} runs`],
    [fmt$(t.d7.cost), "Notional $, 7 days", `${t.d7.runs} runs`],
    [fmt$(t.d30.cost), "Notional $, 30 days", `${t.d30.runs} runs`],
    [fmtTok(tokOf(t.d7)), "Tokens, 7 days", `${fmtTok(t.d7.tin + t.d7.tout)} new in + out`],
    [String(ag.length), "Agents and jobs", `${n("green")} OK · ${n("amber")} attention · ${n("red")} problem · ${n("grey")} idle or off`],
  ];
  $("#kpis").innerHTML = tiles.map(([v, l, s]) => `<div class="card kpi"><div class="v">${v}</div><div class="l">${l}</div><div class="s">${s}</div></div>`).join("");
}

// ---------------- tree
function renderTree() {
  const q = ($("#filter").value || "").toLowerCase();
  const html = ["<ul><li><span class='node teamnode' style='cursor:default'>All agents</span><ul>"];
  for (const f of DATA.teams) {
    const keys = f.groups.flatMap(g => g.agents);
    const match = k => { const a = DATA.agents[k]; return !q || (a.cat.name + " " + k + " " + (a.cat.what||"")).toLowerCase().includes(q); };
    if (q && !keys.some(match)) continue;
    const col = COLLAPSED.has(f.id) && !q;
    const bad = keys.filter(k => DATA.agents[k].health === "red").length, warn = keys.filter(k => DATA.agents[k].health === "amber").length;
    html.push(`<li><span class="node teamnode" data-team="${esc(f.id)}"><span class="sw" style="background:${teamColor(f.id)}"></span>
      <span class="nm">${col ? "▸" : "▾"} ${esc(f.name)}</span><span class="meta">${keys.length} · ${esc(f.machines.map(machineName).join(", "))} · ${fmt$(f.usage.d7.cost)}</span>
      ${bad ? stIcon("red", bad + " with a problem") : ""}${warn ? stIcon("amber", warn + " need attention") : ""}</span>`);
    if (!col) {
      html.push("<ul>");
      for (const g of f.groups) {
        const ks = g.agents.filter(match); if (!ks.length) continue;
        html.push(`<li><span class="node groupnode">${esc(g.name)}</span><ul>`);
        for (const k of ks) {
          const a = DATA.agents[k], c = a.cat;
          const lr = a.last_run ? ago(a.last_run.start) : (a.job && a.job.pid ? "running" : "");
          const kind = c.kind === "agent" ? (c.model || "agent").replace("claude-", "") : c.kind;
          html.push(`<li><span class="node${SEL === k ? " sel" : ""}" data-agent="${esc(k)}">${stIcon(a.health, a.health_why)}
            <span class="nm">${esc(c.name || c.id)}</span><span class="badge">${esc(kind)}</span>
            <span class="meta">${a.usage.d7.cost ? fmt$(a.usage.d7.cost) + " · " : ""}${esc(lr)}</span></span></li>`);
        }
        html.push("</ul></li>");
      }
      html.push("</ul>");
    }
    html.push("</li>");
  }
  html.push("</ul></li></ul>");
  $("#tree").innerHTML = html.join("");
  $("#tree").querySelectorAll("[data-agent]").forEach(el => el.onclick = () => { SEL = el.dataset.agent; location.hash = encodeURIComponent(SEL); renderTree(); renderDetail(); });
  $("#tree").querySelectorAll("[data-team]").forEach(el => el.onclick = () => { const f = el.dataset.team; COLLAPSED.has(f) ? COLLAPSED.delete(f) : COLLAPSED.add(f); renderTree(); });
}

// ---------------- detail
function renderDetail() {
  const el = $("#detail");
  const a = SEL && DATA.agents[SEL];
  if (!a) { el.innerHTML = `<p class="muted">Select an agent in the tree.</p>`; return; }
  const c = a.cat, u = a.usage;
  const j = a.job, runner = !c.label ? esc(c.started_by || "–") : `<code>${esc(c.label)}</code> · ` + (!j ? `<span class="muted">not checked yet</span>` : !j.loaded ? "<b>not loaded</b>" :
    j.pid ? `running now (process ${j.pid})` : j.exit == null ? "waiting for its first start" : j.exit === 0 ? "last run ended normally" : j.exit < 0 ? `last run was stopped by signal ${-j.exit}` : `last run ended with exit code ${j.exit}`);
  const accts = Object.entries(a.accounts || {}).map(([id, n]) => `${esc(acctName(id))} <span class="muted">(${n} runs, 30 d)</span>`).join("<br>") || `<span class="muted">no runs in 30 days</span>`;
  const log = a.log ? `<div class="small" style="margin-top:6px"><b>Its log</b> last changed ${esc(ago(a.log.mtime))}${a.log.line ? `: ${esc(a.log.line)}` : ""}</div>` : "";
  const recent = (a.recent || []).map(r => `<tr><td>${esc(when(r.start))}</td><td class="num">${dur((r.end||r.start) - r.start)}</td>
      <td>${r.status === "ok" ? stIcon("green") : r.status === "usage limit" ? stIcon("amber") : r.status === "running" ? stIcon("grey") : stIcon("red")} ${esc(r.status)}</td>
      <td class="num">${fmt$(r.cost)}</td><td class="num">${fmtTok(r.tok)}</td>
      <td class="small">${esc(acctName(r.account))}${r.h5 != null ? `<br>5h ${pct(r.h5)} · wk ${pct(r.d7)}` : ""}</td>
      <td class="sum">${esc(r.summary || "")}</td></tr>`).join("");
  el.innerHTML = `
    <div style="display:flex;gap:10px;align-items:center">${stIcon(a.health, a.health_why)}<h3>${esc(c.name || c.id)}</h3>
      <span class="badge">${esc(c.kind)}</span>${c.enabled === false ? '<span class="badge">switched off</span>' : ""}</div>
    <div class="small">${esc(teamName(a.team))} · ${esc(HEALTH[a.health][1])}: ${esc(a.health_why)}</div>
    <p style="margin:10px 0">${esc(c.what || "")}</p>
    <h4>Where it runs</h4>
    <dl class="kv">
      <dt>Machine</dt><dd>${esc(machineName(c.machine))}</dd>
      <dt>Folder</dt><dd><code>${esc(c.folder || "–")}</code></dd>
      <dt>Started by</dt><dd>${runner}</dd>
      <dt>Schedule</dt><dd>${esc(c.schedule || "–")}</dd>
      ${c.model ? `<dt>Model</dt><dd>${esc(c.model)}</dd>` : ""}
      <dt>Account used</dt><dd>${accts}</dd>
    </dl>${log}
    <div class="io"><div><h4>Reads from</h4><ul>${(c.inputs || []).map(x => `<li>${esc(x)}</li>`).join("") || "<li class='muted'>–</li>"}</ul></div>
      <div><h4>Produces</h4><ul>${(c.outputs || []).map(x => `<li>${esc(x)}</li>`).join("") || "<li class='muted'>–</li>"}</ul></div></div>
    <h4>Usage</h4>
    <table><tr><th></th><th class="num">Runs</th><th class="num">Notional $</th><th class="num">Tokens</th><th class="num">New in</th><th class="num">Out</th><th class="num">Cache read</th><th class="num">Cache write</th></tr>
      ${[["Today", u.today], ["7 days", u.d7], ["30 days", u.d30], ["All logged", u.all]].map(([l, t]) => `<tr><td>${l}</td><td class="num">${t.runs}</td><td class="num">${fmt$(t.cost)}</td>
        <td class="num">${fmtTok(tokOf(t))}</td><td class="num">${fmtTok(t.tin)}</td><td class="num">${fmtTok(t.tout)}</td><td class="num">${fmtTok(t.tcr)}</td><td class="num">${fmtTok(t.tcw)}</td></tr>`).join("")}</table>
    <div class="two" style="margin-top:10px">
      <div><div class="small"><b>Notional $ per day</b> (35 days)</div><div id="d-daily"></div></div>
      <div><div class="small"><b>When it runs</b> (run starts by hour, 4 weeks)</div><div id="d-hours"></div></div>
    </div>
    <h4>Last runs</h4>
    ${recent ? `<table><tr><th>Started</th><th class="num">Took</th><th>Status</th><th class="num">$</th><th class="num">Tokens</th><th>Account</th><th>Result</th></tr>${recent}</table>` : `<p class="muted">No runs recorded.</p>`}
  `;
  barChart($("#d-daily"), DATA.days.map(d => d.slice(5)), [{id: a.team, label: "Notional $", color: teamColor(a.team), values: u.daily.map(x => x.cost)}], {h: 120, fmt: fmt$});
  barChart($("#d-hours"), [...Array(24).keys()].map(h => String(h).padStart(2, "0")), [{id: "starts", label: "Run starts", color: teamColor(a.team), values: a.profile.starts}], {h: 120, fmt: v => Number.isInteger(v) ? String(v) : v.toFixed(1), xEvery: 3});
}

// ---------------- charts
function niceMax(v) { if (v <= 0) return 1; const p = Math.pow(10, Math.floor(Math.log10(v))); for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= v) return m * p; return 10 * p; }
function barChart(host, cats, series, o) {
  o = Object.assign({h: 220, fmt: v => v, xEvery: 0}, o);
  const W = Math.max(280, host.clientWidth || 600), H = o.h, ml = 46, mr = 6, mt = 8, mb = 22;
  const n = cats.length, pw = W - ml - mr, ph = H - mt - mb, band = pw / n, bw = Math.min(24, band * 0.7);
  const totals = cats.map((_, i) => series.reduce((s, se) => s + (se.values[i] || 0), 0));
  const ymax = niceMax(Math.max(...totals, 0));
  let svg = `<svg viewBox="0 0 ${W} ${H}" height="${H}" role="img">`;
  for (let k = 0; k <= 4; k++) { const v = ymax * k / 4, y = mt + ph - ph * k / 4;
    svg += `<line x1="${ml}" x2="${W - mr}" y1="${y}" y2="${y}" stroke="var(--grid)" stroke-width="1"/><text x="${ml - 6}" y="${y + 3.5}" text-anchor="end">${esc(o.fmt(v))}</text>`; }
  const every = o.xEvery || Math.ceil(n / Math.max(1, Math.floor(pw / 46)));
  cats.forEach((c, i) => {
    const x = ml + band * i + (band - bw) / 2;
    if (i % every === 0) svg += `<text x="${x + bw / 2}" y="${H - 6}" text-anchor="middle">${esc(c)}</text>`;
    let y0 = mt + ph; const segs = series.map(se => ({se, v: se.values[i] || 0})).filter(s => s.v > 0);
    segs.forEach((s, j) => {
      const h = ph * s.v / ymax; if (h <= 0) return;
      const top = j === segs.length - 1, y = y0 - h;
      const gap = j > 0 ? 2 : 0; const hh = Math.max(0.5, h - gap);
      const r = top ? Math.min(4, hh, bw / 2) : 0;
      const d = `M${x},${y0 - gap} V${y + r} Q${x},${y} ${x + r},${y} H${x + bw - r} Q${x + bw},${y} ${x + bw},${y + r} V${y0 - gap} Z`;
      const tipH = `<div class='t'>${esc(c)}</div>${series.length > 1 ? esc(s.se.label) + ": " : ""}<b>${esc(o.fmt(s.v))}</b>${series.length > 1 ? "<br>Total: " + esc(o.fmt(totals[i])) : ""}`;
      svg += `<path d="${d}" fill="${s.se.color}" data-tip="${esc(tipH)}"/>`;
      y0 = y;
    });
    svg += `<rect x="${ml + band * i}" y="${mt}" width="${band}" height="${ph}" fill="transparent" data-tip="${esc(`<div class='t'>${esc(c)}</div>nothing`)}" style="pointer-events:${segs.length ? "none" : "all"}"/>`;
  });
  svg += `<line x1="${ml}" x2="${W - mr}" y1="${mt + ph}" y2="${mt + ph}" stroke="var(--line)"/></svg>`;
  const legend = series.length > 1 ? `<div class="legend">${series.map(s => `<span><i style="background:${s.color}"></i>${esc(s.label)}</span>`).join("")}</div>` : "";
  host.innerHTML = `<div class="chart">${legend}${svg}</div>`;
  bindTips(host);
}
function tableHtml(head, rows) { return `<table><tr>${head.map((h, i) => `<th class="${i ? "num" : ""}">${esc(h)}</th>`).join("")}</tr>${rows.map(r => `<tr>${r.map((c, i) => `<td class="${i ? "num" : ""}">${esc(c)}</td>`).join("")}</tr>`).join("")}</table>`; }

function lineChart(host, series, o) {
  o = Object.assign({h: 240}, o);
  const W = Math.max(280, host.clientWidth || 600), H = o.h, ml = 40, mr = 70, mt = 10, mb = 24, pw = W - ml - mr, ph = H - mt - mb;
  const all = series.flatMap(s => s.pts.map(p => p[0]));
  if (!all.length) { host.innerHTML = `<p class="muted">No readings yet.</p>`; return; }
  const x0 = Math.min(...all), x1 = Math.max(...all, x0 + 3600);
  const X = t => ml + pw * (t - x0) / (x1 - x0), Y = v => mt + ph - ph * Math.min(1.05, v);
  let svg = `<svg viewBox="0 0 ${W} ${H}" height="${H}">`;
  for (const v of [0, .25, .5, .75, 1]) svg += `<line x1="${ml}" x2="${W - mr}" y1="${Y(v)}" y2="${Y(v)}" stroke="var(--grid)"/><text x="${ml - 6}" y="${Y(v) + 3.5}" text-anchor="end">${v * 100}%</text>`;
  const days = Math.ceil((x1 - x0) / 86400), step = Math.max(1, Math.ceil(days / 8));
  for (let t = Math.ceil(x0 / 86400) * 86400; t <= x1; t += 86400 * step)
    svg += `<text x="${X(t)}" y="${H - 6}" text-anchor="middle">${esc(new Intl.DateTimeFormat("en-GB", {day: "numeric", month: "short"}).format(new Date(t * 1000)))}</text>`;
  series.forEach(s => {
    // break the line where the week reset (within a week it only rises) so it doesn't draw a fake slope
    let d = "", prev = null;
    s.pts.forEach(p => { const brk = prev && (p[1] < prev[1] - 0.05 || p[0] - prev[0] > 86400 * 2); d += (d && !brk ? " L" : " M") + X(p[0]).toFixed(1) + "," + Y(p[1]).toFixed(1); prev = p; });
    svg += `<path d="${d}" fill="none" stroke="${s.color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`;
    s.pts.forEach(p => { svg += `<circle cx="${X(p[0])}" cy="${Y(p[1])}" r="6" fill="transparent" data-tip="${esc(`<div class='t'>${esc(s.label)}</div>${esc(when(p[0]))}<br>weekly limit used: <b>${pct(p[1])}</b><br>${esc(agentName(p[2]))}`)}"/>`; });
    const last = s.pts[s.pts.length - 1];
    svg += `<circle cx="${X(last[0])}" cy="${Y(last[1])}" r="4" fill="${s.color}" stroke="var(--surface-1)" stroke-width="2"/>`;
    svg += `<text x="${X(last[0]) + 8}" y="${Y(last[1]) + 4}" style="fill:var(--text-secondary)">${esc(s.short)} ${pct(last[1])}</text>`;
  });
  svg += `</svg>`;
  host.innerHTML = `<div class="chart"><div class="legend">${series.map(s => `<span><i style="background:${s.color}"></i>${esc(s.label)}</span>`).join("")}</div>${svg}</div>`;
  bindTips(host);
}

function heat(host, prof, o) {
  const days = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const vals = prof.flat(), max = Math.max(...vals, 0.0001);
  const W = Math.max(300, host.clientWidth || 600), ml = 34, mt = 4, cw = (W - ml - 4) / 24, ch = 18, H = mt + ch * 7 + 18;
  let svg = `<svg viewBox="0 0 ${W} ${H}" height="${H}">`;
  prof.forEach((row, d) => {
    svg += `<text x="${ml - 6}" y="${mt + ch * d + 13}" text-anchor="end">${days[d]}</text>`;
    row.forEach((v, h) => {
      const step = v <= 0 ? -1 : Math.min(6, Math.floor(Math.sqrt(v / max) * 7));
      const fill = step < 0 ? "var(--surface-2)" : `var(${SEQ[step]})`;
      svg += `<rect x="${ml + cw * h + 1}" y="${mt + ch * d + 1}" width="${cw - 2}" height="${ch - 2}" rx="2" fill="${fill}" data-tip="<div class='t'>${days[d]} ${String(h).padStart(2, "0")}:00–${String(h + 1).padStart(2, "0")}:00</div>avg ${esc(o.fmt(v))} per week in this hour"/>`;
    });
  });
  for (let h = 0; h < 24; h += 3) svg += `<text x="${ml + cw * h + cw / 2}" y="${H - 4}" text-anchor="middle">${String(h).padStart(2, "0")}</text>`;
  svg += `</svg>`;
  host.innerHTML = `<div class="chart">${svg}</div><div class="hm-legend">less ${SEQ.map(s => `<span class="c" style="background:var(${s})"></span>`).join("")} more (square-root scale; max ${esc(o.fmt(max))}/h)</div>`;
  bindTips(host);
}

// ---------------- usage tab
function renderUsage() {
  const fl = DATA.teams.filter(f => f.usage.d30.runs);
  const val = t => METRIC === "cost" ? t.cost : METRIC === "tok" ? tokOf(t) : t.runs;
  const fm = METRIC === "cost" ? fmt$ : METRIC === "tok" ? fmtTok : (v => Math.round(v) + "");
  const dser = fl.map(f => ({id: f.id, label: f.name, color: teamColor(f.id), values: f.usage.daily.map(val)}));
  const dcats = DATA.days.map(d => new Intl.DateTimeFormat("en-GB", {day: "numeric", month: "short"}).format(new Date(d + "T12:00:00")));
  if (TABLES.has("daily")) $("#daily").innerHTML = tableHtml(["Day", ...fl.map(f => f.name), "Total"], DATA.days.map((d, i) => [d, ...dser.map(s => fm(s.values[i])), fm(dser.reduce((a, s) => a + s.values[i], 0))]));
  else barChart($("#daily"), dcats, dser, {h: 260, fmt: fm});
  const first = Math.min(DATA.weeks.length - 4, Math.max(0, DATA.total.weekly.findIndex(w => w.runs))), weeks = DATA.weeks.slice(first);        // no empty weeks before the first run
  const wser = fl.map(f => ({id: f.id, label: f.name, color: teamColor(f.id), values: f.usage.weekly.slice(first).map(val)}));
  const wcats = weeks.map(w => new Intl.DateTimeFormat("en-GB", {day: "numeric", month: "short"}).format(new Date(w + "T12:00:00")));
  if (TABLES.has("weekly")) $("#weekly").innerHTML = tableHtml(["Week", ...fl.map(f => f.name), "Total"], weeks.map((w, i) => [w, ...wser.map(s => fm(s.values[i])), fm(wser.reduce((a, s) => a + s.values[i], 0))]));
  else barChart($("#weekly"), wcats, wser, {h: 240, fmt: fm});
  const accts = Object.values(DATA.accounts).filter(a => a.measurable && a.readings.length);
  accts.sort((a, b) => a.label.localeCompare(b.label));
  const lser = accts.map((a, i) => ({label: acctName(a.id), short: a.label.replace("Claude account ", ""), color: `var(--s${i + 1})`,
    pts: a.readings.filter(r => r.d7 != null).map(r => [r.t, r.d7, r.agent])}));
  if (TABLES.has("utilchart")) $("#utilchart").innerHTML = tableHtml(["Account", "Readings", "Latest", "At"], lser.map(s => { const l = s.pts[s.pts.length - 1] || []; return [s.label, s.pts.length, pct(l[1]), when(l[0])]; }));
  else lineChart($("#utilchart"), lser, {h: 240});
  const rows = Object.values(DATA.agents).filter(a => a.usage.all.runs).sort((a, b) => b.usage.d7.cost - a.usage.d7.cost || b.usage.d30.cost - a.usage.d30.cost);
  $("#agenttable").innerHTML = `<table><tr><th>Agent</th><th>Team</th><th class="num">Runs 7d</th><th class="num">$ today</th><th class="num">$ 7d</th><th class="num">$ 30d</th><th class="num">Tokens 7d</th><th class="num">Median run</th><th>Last run</th></tr>
    ${rows.map(a => `<tr><td><a href="#${encodeURIComponent(a.key)}" data-go="${esc(a.key)}">${esc(a.cat.name || a.key)}</a></td><td>${esc(teamName(a.team))}</td><td class="num">${a.usage.d7.runs}</td>
      <td class="num">${fmt$(a.usage.today.cost)}</td><td class="num">${fmt$(a.usage.d7.cost)}</td><td class="num">${fmt$(a.usage.d30.cost)}</td>
      <td class="num">${fmtTok(tokOf(a.usage.d7))}</td><td class="num">${a.median_min != null ? a.median_min + " min" : "–"}</td><td>${esc(a.last_run ? ago(a.last_run.start) : "–")}</td></tr>`).join("")}</table>`;
  $("#agenttable").querySelectorAll("[data-go]").forEach(el => el.onclick = e => { e.preventDefault(); goAgent(el.dataset.go); });
}

// ---------------- schedule tab
function renderSchedule() {
  const hh = h => String(h).padStart(2, "0") + ":00";
  const R = DATA.relocate, measured = Object.values(DATA.accounts).filter(a => a.measurable);
  const accRows = measured.map(a => `<tr><td>${esc(a.label)}</td><td class="num">${a.used == null ? "–" : pct(a.used)}</td><td class="num">${a.capacity == null ? "–" : "≈ " + fmt$(a.capacity)}</td>
      <td class="num">${a.headroom == null ? "–" : "≈ " + fmt$(a.headroom)}</td><td class="num">${fmt$(a.usage.d7.cost)}</td><td>${esc(a.weekly_reset || "")}</td>
      <td class="small">${R.full.includes(a.id) ? stIcon("amber") + " near or at its weekly limit" : stIcon("green") + " has room"}</td></tr>`).join("");
  const goLink = k => `<a href="#" data-go="${esc(k)}">${esc(agentName(k))}</a> <span class="muted small">${esc(teamName(k.split("/")[0]))}</span>`;
  const moveRows = R.moves.map(m => `<tr><td>${goLink(m.agent)}${m.event_driven ? ' <span class="badge">runs when work arrives</span>' : ""}</td><td>${esc(acctName(m.from))}</td><td class="num">${fmt$(m.weekly_cost)}</td>
      <td>${m.to ? `→ ${esc(acctName(m.to))} <span class="muted small">(≈ ${fmt$(m.room_left)} room left after this)</span>` : `<span class="muted">No account has ≈ ${fmt$(m.weekly_cost * 1.1)} of weekly room for it. Trimming its runs is the option.</span>`}</td></tr>`).join("");
  $("#reloc").innerHTML = !measured.length ? `<p class="small muted">No account has reported its limits yet. They come with runs logged as stream-json on a Claude subscription.</p>` :
    `<table><tr><th>Account</th><th class="num">Weekly used</th><th class="num">Capacity / week</th><th class="num">Room left</th><th class="num">Used, 7 d</th><th>Resets</th><th>State</th></tr>${accRows}</table>
    ${moveRows ? `<h4 style="margin-top:14px">Biggest users of the accounts that are near their limit, this week</h4><table><tr><th>Agent</th><th>Now on</th><th class="num">Notional $, 7 d</th><th>Could move to</th></tr>${moveRows}</table>`
      : `<p class="small muted">No measured account is near its weekly limit.</p>`}`;
  $("#reloc").querySelectorAll("[data-go]").forEach(el => el.onclick = e => { e.preventDefault(); goAgent(el.dataset.go); });
  $("#sched").innerHTML = DATA.schedule.map((s, i) => `<div class="card" style="margin-bottom:12px">
      <div class="toolbar"><b>${esc(acctName(s.account))}</b><span class="sp"></span>
        <span class="small">Quietest hours: ${s.quiet_hours.map(hh).join(", ")}</span></div>
      <div id="hm-${i}"></div>
      <p class="small" style="margin:8px 0 4px"><b>Busy hours</b> (${esc(s.busy_basis)}): ${s.busy_hours.length === 24 ? "all day. Its 5-hour windows filled up at every hour, so moving runs within the day won't help; the account is over capacity (see the weekly table above)" : s.busy_hours.length ? s.busy_hours.map(hh).join(", ") : "none"}.
        ${s.full_windows ? `Runs read 80% or more of the 5-hour window ${s.full_windows} times in 4 weeks (latest ${esc(when(s.last_full))}).` : ""}
        ${Math.round(s.event_driven_share * 100)}% of the load comes from agents that run when work arrives; those can't simply move.</p>
      ${s.hints.length ? `<table><tr><th>Scheduled agent</th><th>Schedule now</th><th class="num">Usual busiest hour</th><th class="num">Share in busy hours</th><th class="num">Avg $/week</th><th>Suggestion</th></tr>
        ${s.hints.map(h => `<tr><td>${goLink(h.agent)}</td><td class="small">${esc(h.schedule || "")}</td><td class="num">${hh(h.usual_hour)}</td>
          <td class="num">${Math.round(h.share_in_busy_hours * 100)}%</td><td class="num">${fmt$(h.weekly_cost)}</td>
          <td>${h.move ? `<span class="tag-move">Could move</span>: start about ${hh(h.suggest_hour)}, the quietest ${h.run_hours}-hour stretch outside the busy hours` : `<span class="muted">${h.share_in_busy_hours > 0 && h.suggest_hour == null ? "No quiet stretch on this account" : "Fine where it is"}</span>`}</td></tr>`).join("")}</table>`
        : `<p class="small muted">No scheduled batch agents on this account: everything here runs when work arrives.</p>`}
    </div>`).join("") || `<p class="muted">No runs in the last 4 weeks.</p>`;
  DATA.schedule.forEach((s, i) => heat($("#hm-" + i), s.profile.cost, {fmt: fmt$}));
  $("#sched").querySelectorAll("[data-go]").forEach(el => el.onclick = e => { e.preventDefault(); goAgent(el.dataset.go); });
  // timetable matrix: rows = agents with runs in 28 days, grouped by account
  const rows = [];
  for (const s of DATA.schedule) {
    const ag = Object.values(DATA.agents).filter(a => a.accounts && Object.keys(a.accounts)[0] === s.account && a.profile.cost.flat().some(v => v > 0));
    ag.sort((a, b) => b.usage.d30.cost - a.usage.d30.cost);
    if (ag.length) rows.push({acct: s.account, ag});
  }
  const max = Math.max(0.0001, ...rows.flatMap(r => r.ag.flatMap(a => [...Array(24).keys()].map(h => a.profile.cost.reduce((t, d) => t + d[h], 0) / 7))));
  let html = `<table style="table-layout:fixed"><tr><th style="width:210px">Agent</th>${[...Array(24).keys()].map(h => `<th style="padding:2px;text-align:center;font-size:10px">${h % 3 ? "" : String(h).padStart(2, "0")}</th>`).join("")}</tr>`;
  for (const r of rows) {
    html += `<tr><td colspan="25" style="padding-top:12px"><b class="small">${esc(acctName(r.acct))}</b></td></tr>`;
    for (const a of r.ag) {
      html += `<tr><td style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis"><a href="#" data-go="${esc(a.key)}">${esc(agentName(a.key))}</a></td>`;
      for (let h = 0; h < 24; h++) {
        const v = a.profile.cost.reduce((t, d) => t + d[h], 0) / 7;
        const step = v <= 0 ? -1 : Math.min(6, Math.floor(Math.sqrt(v / max) * 7));
        html += `<td style="padding:1px"><div style="height:16px;border-radius:2px;background:${step < 0 ? "var(--surface-2)" : `var(${SEQ[step]})`}" data-tip="${esc(`<div class='t'>${esc(agentName(a.key))} · ${String(h).padStart(2, "0")}:00</div>avg ${esc(fmt$(v))} per day in this hour`)}"></div></td>`;
      }
      html += `</tr>`;
    }
  }
  $("#timetable").innerHTML = html + `</table>`;
  bindTips($("#timetable"));
  $("#timetable").querySelectorAll("[data-go]").forEach(el => el.onclick = e => { e.preventDefault(); goAgent(el.dataset.go); });
}

function goAgent(k) { SEL = k; showTab("overview"); const a = DATA.agents[k]; if (a) COLLAPSED.delete(a.team); renderTree(); renderDetail(); location.hash = encodeURIComponent(k);
  setTimeout(() => document.querySelector(".node.sel")?.scrollIntoView({block: "center"}), 30); }
function showTab(t) { document.querySelectorAll("nav.tabs button").forEach(b => b.classList.toggle("on", b.dataset.tab === t));
  ["overview", "usage", "schedule", "live"].forEach(x => $("#tab-" + x).classList.toggle("hidden", x !== t)); $("main").classList.toggle("hidden", t === "live");
  if (window.LiveHouse) LiveHouse.show(t === "live"); if (t === "live") history.replaceState(null, "", "#live"); else if (location.hash === "#live") history.replaceState(null, "", location.pathname);
  if (DATA && t === "usage") renderUsage(); else if (DATA && t === "schedule") renderSchedule(); }

document.querySelectorAll("nav.tabs button").forEach(b => b.onclick = () => showTab(b.dataset.tab));
document.querySelectorAll("[data-metric]").forEach(b => b.onclick = () => { METRIC = b.dataset.metric; document.querySelectorAll("[data-metric]").forEach(x => x.classList.toggle("on", x === b)); renderUsage(); });
document.querySelectorAll(".tbl").forEach(b => b.onclick = () => { const t = b.dataset.target; TABLES.has(t) ? TABLES.delete(t) : TABLES.add(t); b.classList.toggle("on", TABLES.has(t)); renderUsage(); });
$("#filter").oninput = renderTree;
$("#expandall").onclick = () => { COLLAPSED.clear(); renderTree(); };
$("#collapseall").onclick = () => { DATA.teams.forEach(f => COLLAPSED.add(f.id)); renderTree(); };
$("#refresh").onclick = async () => {
  const b = $("#refresh"); b.disabled = true; b.textContent = "Refreshing…";
  try { await fetch("refresh", {method: "POST", headers: {"X-Dashboard": "1"}}); for (let i = 0; i < 90; i++) { await new Promise(r => setTimeout(r, 2000)); const s = await (await fetch("status")).json(); if (s.error) throw new Error(s.error); if (!s.running) break; } await load(true); }
  catch (e) { alert("Refreshing didn't work. " + e.message); }
  b.disabled = false; b.textContent = "Refresh now";
};
addEventListener("resize", () => { clearTimeout(window._rz); window._rz = setTimeout(() => { if (DATA) { renderDetail(); if (!$("#tab-usage").classList.contains("hidden")) renderUsage(); if (!$("#tab-schedule").classList.contains("hidden")) renderSchedule(); } }, 200); });
if (location.hash && location.hash !== "#live") SEL = decodeURIComponent(location.hash.slice(1));
load(true).then(() => { if (location.hash === "#live") showTab("live"); });
setInterval(() => load(false), 60000);
