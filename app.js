import { buildTriPlan, DEFAULTS, PHASE_NAMES, addDays, daysBetween, mondayOf, todayISO, weekday, toDate, pace } from "./plan.js";
import { importNumbers, syncWorkouts, eventFor } from "./icu.js";
import { guard, lockOn, lockAvailable, enableLock, disableLock } from "./lock.js";
guard(); // Face ID lock, before anything is drawn
let canLock = null;
lockAvailable().then((v) => { canLock = v; if (tab === "settings") render(); });

// ---------- storage (this phone only) ----------
const load = (k, d) => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } };
const save = (k, v) => localStorage.setItem(k, JSON.stringify(v));
let settings = { ...DEFAULTS, ...load("tri.settings", {}) };
if (!settings.startDate) { settings.startDate = mondayOf(todayISO()); save("tri.settings", settings); }
// The first version guessed Muskoka; the race is Musselman (Geneva, NY)
if (settings.raceName === "IRONMAN 70.3 Muskoka" && settings.raceDate === "2027-07-18") { settings.raceName = DEFAULTS.raceName; settings.raceDate = DEFAULTS.raceDate; save("tri.settings", settings); }
let icu = load("tri.icu", { key: "", push: true, sent: {} }); // intervals.icu link, this phone only
let log = load("tri.log", {}); // id → { status: done|partial|skipped, note, date (moved to) }
navigator.storage?.persist?.();

// ---------- theme ----------
const applyTheme = () => { const t = load("tri.theme", "system"); if (t === "system") delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = t; };
applyTheme();

// ---------- helpers ----------
const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const DAY = ["", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const DAY_FULL = ["", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const MONTH = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const short = (s) => { const d = toDate(s); return `${d.getUTCDate()} ${MONTH[d.getUTCMonth()]}`; };
const long = (s) => `${DAY_FULL[weekday(s)]} ${short(s)}`;
const hm = (min) => { const h = Math.floor(min / 60), m = Math.round(min % 60); return h ? `${h} h${m ? ` ${m} min` : ""}` : `${m} min`; };
const clock = (sec) => `${Math.floor(sec / 3600)}:${String(Math.floor(sec / 60) % 60).padStart(2, "0")}:${String(Math.round(sec % 60) % 60).padStart(2, "0")}`;
const parseClock = (t) => { const p = String(t).trim().split(":").map(Number); if (p.some((n) => !(n >= 0))) return 0; return p.length === 3 ? p[0] * 3600 + p[1] * 60 + p[2] : p.length === 2 ? p[0] * 3600 + p[1] * 60 : 0; };
const hs = (min) => { const h = Math.floor(min / 60), m = Math.round(min % 60); return h ? `${h}h ${String(m).padStart(2, "0")}m` : `${m}m`; };
const ICON = {
  swim: '<path d="M2 16c2 0 2-1.5 4-1.5s2 1.5 4 1.5 2-1.5 4-1.5 2 1.5 4 1.5 2-1.5 4-1.5M2 20c2 0 2-1.5 4-1.5s2 1.5 4 1.5 2-1.5 4-1.5 2 1.5 4 1.5 2-1.5 4-1.5"/><circle cx="16" cy="6" r="2"/><path d="m5 12 5-4 3 3 3-1"/>',
  bike: '<circle cx="6" cy="16" r="4"/><circle cx="18" cy="16" r="4"/><path d="M6 16l4-8h5l3 8M10 8 8 5H6M12 16l3-8"/>',
  run: '<circle cx="15" cy="4.5" r="2"/><path d="m7 21 3-6 3 2v5M5 12l3-4 5 1 2 4 4 1M10 15l2-5"/>',
  brick: '<circle cx="6" cy="16" r="3.5"/><path d="M6 16l3-7h4M13 12h7m-3-3 3 3-3 3"/>',
  strength: '<path d="M6 7v10M18 7v10M3 10v4M21 10v4M6 12h12"/>',
  race: '<path d="M5 21V4M5 4h11l-2 4 2 4H5"/>',
  rest: '<path d="M21 13a9 9 0 1 1-10-10 7 7 0 0 0 10 10z"/>',
};
const dot = (sport) => `<span class="dot ${sport}"><svg viewBox="0 0 24 24">${ICON[sport] ?? ICON.run}</svg></span>`;
const STATUS = { done: "Done", partial: "Partly", skipped: "Skipped" };
const sportOf = (x) => (x.sport === "brick" ? "run" : x.sport);

// ---------- plan with the log applied ----------
let plan;
const dateOf = (x) => log[x.id]?.date ?? x.date;
function sessionsOn(date) {
  const wk = weekAt(date);
  const pool = wk ? [...wk.sessions, ...(weekAt(addDays(date, -7))?.sessions ?? []), ...(weekAt(addDays(date, 7))?.sessions ?? [])] : [];
  return pool.filter((x) => dateOf(x) === date);
}
const weekAt = (date) => plan.weeks[Math.floor(daysBetween(plan.weeks[0].monday, date) / 7)];

async function rebuild() {
  plan = await buildTriPlan(settings);
  queueSync();
}

// ---------- intervals.icu ----------
let icuStatus = "", syncStatus = "", syncTimer;
const saveIcu = () => save("tri.icu", icu);
function queueSync(delay = 1500) { clearTimeout(syncTimer); if (icu.key && icu.push) syncTimer = setTimeout(runSync, delay); }
// The next 14 days as they stand (moves applied, skipped sessions left out)
function upcomingEvents() {
  const today = todayISO(), out = [];
  for (let i = 0; i < 14; i++) {
    const d = addDays(today, i);
    if (d > settings.raceDate) break;
    for (const x of sessionsOn(d)) if (log[x.id]?.status !== "skipped") out.push(eventFor(x, d));
  }
  return out;
}
async function runSync() {
  if (!icu.key || !icu.push || !plan || !navigator.onLine) return;
  try {
    const r = await syncWorkouts(icu.key, upcomingEvents(), icu);
    icu = { ...r.state, lastSync: new Date().toISOString() }; saveIcu();
    if (r.created || r.removed) syncStatus = `Sent ${r.created} workout${r.created === 1 ? "" : "s"}${r.removed ? `, removed ${r.removed}` : ""}.${r.flat ? ` ${r.flat} arrived without steps; they show as notes.` : ""}`;
  } catch (err) { syncStatus = err.message; }
  if (tab === "settings") render();
}

// ---------- session card ----------
function sessionCard(x, open) {
  const st = log[x.id]?.status;
  const moved = dateOf(x) !== x.date ? `<div class="moved">Moved from ${long(x.date)}</div>` : "";
  return `<div class="card ${st === "skipped" ? "is-skipped" : ""}" data-id="${x.id}">
    <button class="sess-head" data-toggle>
      ${dot(x.sport)}
      <div class="grow"><div class="sess-title">${esc(x.title)}${x.optional ? ' <span class="optional">· optional</span>' : ""}</div>
      <div class="sess-sub"><span class="num">${esc(x.summary)}</span>${x.sport !== "strength" && x.summary !== hm(x.minutes) && !/min/.test(x.summary) ? ` · ${hm(x.minutes)}` : ""}</div>${moved}</div>
      ${st ? `<span class="status ${st}">${STATUS[st]}</span>` : ""}
    </button>
    <div class="sess-body" ${open ? "" : "hidden"}>
      <ul>${x.lines.map((l) => `<li>${esc(l)}</li>`).join("")}</ul>
      <div class="actions">
        <button class="btn ${st === "done" ? "on" : "primary"}" data-act="done">Done</button>
        <button class="btn ${st === "partial" ? "on" : ""}" data-act="partial">Partly</button>
        <button class="btn ${st === "skipped" ? "on" : ""}" data-act="skipped">Skip</button>
        <button class="btn" data-act="move">Move</button>
      </div>
      <textarea class="note" rows="1" placeholder="Note (how it went, watts, HR…)" data-note>${esc(log[x.id]?.note ?? "")}</textarea>
    </div>
  </div>`;
}

function findSession(id) { for (const w of plan.weeks) for (const x of w.sessions) if (x.id === id) return x; }

function setLog(id, patch) {
  const cur = { ...(log[id] ?? {}), ...patch };
  for (const k of Object.keys(cur)) if (cur[k] === undefined || cur[k] === "") delete cur[k];
  if (Object.keys(cur).length) log[id] = cur; else delete log[id];
  save("tri.log", log);
  if ("date" in patch || "status" in patch) queueSync(3000);
}

// ---------- views ----------
let tab = "today";
let weekIndex = null;
const openCards = new Set();

function phaseLine(w) {
  return `${PHASE_NAMES[w.phase]}${w.light ? " · lighter week" : ""} · week ${w.index + 1} of ${plan.totalWeeks}`;
}

function sportTotals(list) {
  const t = { swim: 0, bike: 0, run: 0, strength: 0 };
  for (const x of list) if (!x.optional && x.sport !== "race") t[sportOf(x)] += x.minutes;
  return t;
}
const bar = (t) => { const sum = t.swim + t.bike + t.run + t.strength || 1; return `<div class="bar">${["swim", "bike", "run", "strength"].map((k) => `<i style="width:${(t[k] / sum) * 100}%;background:var(--${k})"></i>`).join("")}</div>`; };

function todayView() {
  const today = todayISO();
  const race = settings.raceDate;
  const toRace = daysBetween(today, race);
  if (today < plan.weeks[0].monday) return `<h1>Today</h1><div class="hero"><div class="big">Your plan starts ${long(plan.weeks[0].monday)}</div></div>`;
  if (toRace < 0) return `<h1>Today</h1><div class="hero"><div class="eyebrow">${esc(settings.raceName)}</div><div class="big sheen">Race done. Well raced.</div></div>`;
  const w = weekAt(today);
  const list = sessionsOn(today);
  const mins = list.filter((x) => !x.optional).reduce((a, x) => a + x.minutes, 0);
  const lead = list.find((x) => x.sport !== "strength" && !x.optional) ?? list[0];
  const tomorrow = sessionsOn(addDays(today, 1));
  return `<h1>Today</h1>
    <div class="hero">
      <div class="eyebrow"><span>${long(today)}</span><span>${toRace === 0 ? "Race day" : `${toRace} days to go`}</span></div>
      <div class="big ${lead?.sport === "race" ? "sheen" : ""}">${list.length ? esc(list.filter((x) => !x.optional).map((x) => x.title).join(" + ")) : "Rest day"}</div>
      <div class="meta"><span>${phaseLine(w)}</span>${mins ? `<span><b class="num">${hm(mins)}</b> today</span>` : ""}</div>
      ${list.length ? bar(sportTotals(list)) : ""}
    </div>
    ${list.length ? list.map((x) => sessionCard(x, true)).join("") : `<div class="card rest">Recovery day. Sleep, eat well, 10 minutes of mobility if you feel stiff.</div>`}
    <h2>Tomorrow · ${DAY_FULL[weekday(addDays(today, 1))]}</h2>
    <div class="card">${tomorrow.length ? tomorrow.map((x) => `<div class="row">${dot(x.sport)}<div class="grow"><div class="sess-title">${esc(x.title)}</div><div class="sess-sub num">${esc(x.summary)}</div></div></div>`).join("") : `<div class="rest">Rest day</div>`}</div>`;
}

function weekView() {
  const today = todayISO();
  if (weekIndex === null) weekIndex = Math.max(0, Math.min(plan.weeks.length - 1, Math.floor(daysBetween(plan.weeks[0].monday, today) / 7)));
  const w = plan.weeks[weekIndex];
  const days = [...Array(7)].map((_, i) => addDays(w.monday, i));
  const all = days.flatMap((d) => sessionsOn(d));
  const t = sportTotals(all);
  const doneMin = all.filter((x) => log[x.id]?.status === "done" || log[x.id]?.status === "partial").reduce((a, x) => a + (log[x.id].status === "done" ? x.minutes : x.minutes / 2), 0);
  const planned = t.swim + t.bike + t.run + t.strength;
  return `<div class="weeknav"><button data-wk="-1" ${weekIndex === 0 ? "disabled" : ""}>‹</button>
      <div style="text-align:center"><div style="font-weight:700">${short(w.monday)} – ${short(addDays(w.monday, 6))}</div><div class="muted" style="font-size:13px">${phaseLine(w)}</div></div>
      <button data-wk="1" ${weekIndex === plan.weeks.length - 1 ? "disabled" : ""}>›</button></div>
    <div class="hero">
      <div class="eyebrow"><span>Planned</span><span class="num">${hs(doneMin)} of ${hs(planned)} done</span></div>
      <div class="big num">${hm(planned)}</div>
      <div class="sports"><div>Swim<b class="num">${hs(t.swim)}</b></div><div>Bike<b class="num">${hs(t.bike)}</b></div><div>Run<b class="num">${hs(t.run)}</b></div></div>
      ${bar(t)}
    </div>
    ${days.map((d) => {
      const list = sessionsOn(d);
      return `<div class="day"><div class="day-head"><span class="d ${d === today ? "today" : ""}">${DAY_FULL[weekday(d)]} <span class="muted" style="font-weight:500">${short(d)}</span></span>
        ${list.length ? `<button data-swap="${d}">Swap day</button>` : ""}</div>
        ${list.length ? list.map((x) => sessionCard(x, openCards.has(x.id))).join("") : `<div class="card rest">Rest</div>`}</div>`;
    }).join("")}`;
}

function planView() {
  const today = todayISO();
  let html = `<h1>${esc(settings.raceName)}</h1>
    <div class="hero"><div class="eyebrow"><span>${long(settings.raceDate)}</span><span>${Math.max(0, daysBetween(today, settings.raceDate))} days</span></div>
    <div class="big">${plan.totalWeeks} weeks · <span class="sheen">base, build, peak, taper</span></div>
    <div class="meta"><span>Swim <b class="num">1.9 km</b></span><span>Bike <b class="num">90 km</b></span><span>Run <b class="num">21.1 km</b></span></div></div>
    ${raceCard()}`;
  let phase = null;
  const max = Math.max(...plan.weeks.map((w) => w.sessions.filter((x) => !x.optional && x.sport !== "race").reduce((a, x) => a + x.minutes, 0)));
  for (const w of plan.weeks) {
    if (w.phase !== phase) { if (phase) html += `</div>`; phase = w.phase; html += `<h2>${PHASE_NAMES[phase]}</h2><div class="card">`; }
    const t = sportTotals(w.sessions);
    const sum = t.swim + t.bike + t.run + t.strength;
    const now = today >= w.monday && today <= addDays(w.monday, 6);
    html += `<button class="wk ${now ? "now" : ""}" data-goweek="${w.index}">
      <span class="num" style="width:58px">${short(w.monday)}</span>
      <span class="mini" style="max-width:${(sum / max) * 140}px">${["swim", "bike", "run", "strength"].map((k) => `<i style="flex:${t[k]};background:var(--${k})"></i>`).join("")}</span>
      <span class="grow"></span><span class="num muted">${w.phase === "race" ? "Race" : hs(sum)}</span>${w.light ? '<span class="phase-tag">light</span>' : ""}</button>`;
  }
  html += `</div><p class="foot">Running is Trackstar's plan engine planning a half marathon on Wed, Thu and Sun, trimmed to 70.3 volume (long runs up to 18 km). Swim, bike, bricks and strength are planned around it. Every 4th week of base and build is lighter.</p>`;
  return html;
}

// Today's predicted finish, and what the goal asks of each sport
function raceCard() {
  const { now, goal } = plan.race;
  const swim = (sec) => `${pace(sec)}/100 m`;
  const row = (sport, name, t, detail) => `<div class="split"><span class="dot ${sport}"><svg viewBox="0 0 24 24">${ICON[sport]}</svg></span><span class="grow">${name}<small>${detail}</small></span><b class="num">${clock(t)}</b></div>`;
  const m = goal ?? now;
  let head = `<div class="split-head"><span>${goal ? "Goal splits" : "Predicted today"}</span><b class="num">${clock(m.total)}</b></div>`;
  if (goal) {
    const gap = now.total - goal.total, pct = Math.round((goal.f - 1) * 100);
    head += `<p class="split-note">Today's numbers predict <b class="num">${clock(now.total)}</b>. ${gap <= 0 ? "You're on track for your goal already." : `The goal is <b class="num">${hm(gap / 60)}</b> faster: about ${pct}% more fitness in each sport, so FTP <b class="num">${Math.round(goal.needs.ftp)} W</b>, CSS <b class="num">${pace(goal.needs.css)}</b> and an open half in <b class="num">${clock(goal.needs.half)}</b>.`}${pct > 5 ? " Race-pace sessions train 5% beyond today, and move up as your numbers do." : ""}</p>`;
  }
  return `<div class="card race">${head}
    ${row("swim", "Swim 1.9 km", m.swim, swim(m.swimPace))}
    ${row("bike", "Bike 90 km", m.bike, `${Math.round(m.bikeW)} W avg · ${m.bikeKph.toFixed(1)} km/h`)}
    ${row("run", "Run 21.1 km", m.run, `${pace(m.runPace)}/km`)}
    <div class="split muted"><span class="grow">Transitions</span><b class="num">${clock(m.t1 + m.t2)}</b></div>
  </div><p class="foot">Bike speed assumes aero bars, ${settings.weightKg} kg and a rolling course. Run is your half-marathon pace plus 7% for running off the bike.</p>`;
}

function settingsView() {
  const s = settings;
  const theme = load("tri.theme", "system");
  const rr = s.recentRace;
  const tm = (sec) => sec ? `${Math.floor(sec / 3600)}:${String(Math.floor(sec / 60) % 60).padStart(2, "0")}:${String(Math.round(sec % 60)).padStart(2, "0")}` : "";
  const field = (key, label, hint, type = "number", extra = "") => `<div class="field"><label for="f-${key}">${label}${hint ? `<small>${hint}</small>` : ""}</label><input id="f-${key}" data-key="${key}" type="${type}" value="${esc(s[key] ?? "")}" ${extra}/></div>`;
  const last = icu.lastImport ? `Numbers imported ${short(icu.lastImport.slice(0, 10))}.` : "";
  const garmin = icu.garmin === false ? " Garmin upload is off in intervals.icu (Settings → Garmin → Upload planned workouts)." : icu.garmin ? " intervals.icu sends them on to your Garmin." : "";
  return `<h1>Settings</h1>
    <h2>intervals.icu</h2><div class="card">
      <div class="field"><label for="f-icukey">API key<small>intervals.icu → Settings → Developer Settings. Stays on this phone.</small></label><input id="f-icukey" data-icu="key" type="password" autocomplete="off" value="${esc(icu.key)}" placeholder="Paste key"/></div>
      <div class="field"><label>Your numbers<small>FTP, threshold heart rates, CSS, weight, recent running and your best recent run</small></label><button class="btn primary" data-icu-import ${icu.key ? "" : "disabled"}>Import</button></div>
      <div class="field"><label for="f-icupush">Send workouts<small>The next 2 weeks go to your intervals.icu calendar and update when you move or skip one.${garmin}</small></label><input id="f-icupush" data-icu="push" type="checkbox" class="switch" ${icu.push ? "checked" : ""}/></div>
      ${[icuStatus || last, syncStatus].filter(Boolean).map((t) => `<p class="foot" style="padding:0 14px 12px">${esc(t)}</p>`).join("")}
    </div>
    <h2>Race</h2><div class="card">
      ${field("raceName", "Race", "", "text")}
      ${field("raceDate", "Race day", "", "date")}
      <div class="field"><label for="f-goal">Goal time<small>h:mm:ss. Race-pace sessions train toward it.</small></label><input id="f-goal" data-key="goalText" type="text" inputmode="numeric" placeholder="5:30:00" value="${s.goalSeconds ? clock(s.goalSeconds) : ""}"/></div>
      ${field("weightKg", "Weight", "kg, for the bike-speed estimate", "number", 'inputmode="decimal"')}
    </div>
    <h2>Bike</h2><div class="card">
      ${field("ftp", "FTP", "Watts, from your indoor power meter", "number", 'inputmode="numeric"')}
      ${field("bikeLthr", "Threshold heart rate", "Bike, beats per minute", "number", 'inputmode="numeric"')}
    </div>
    <h2>Run</h2><div class="card">
      ${field("weeklyRunKm", "Weekly running now", "km a week over the last month", "number", 'inputmode="decimal"')}
      ${field("longestRunKm", "Longest recent run", "km, last month", "number", 'inputmode="decimal"')}
      ${field("runLthr", "Threshold heart rate", "Run, beats per minute", "number", 'inputmode="numeric"')}
      <div class="field"><label>Recent race<small>Sets your run paces. Leave empty to estimate from your weekly running.</small></label>
        <select data-rr="distanceMeters"><option value="">None</option>${[[5000, "5K"], [10000, "10K"], [21097.5, "Half"], [42195, "Marathon"]].map(([m, n]) => `<option value="${m}" ${rr?.distanceMeters == m ? "selected" : ""}>${n}</option>`).join("")}</select></div>
      <div class="field"><label>Race time<small>h:mm:ss</small></label><input data-rr="timeSeconds" type="text" inputmode="numeric" placeholder="0:45:00" value="${tm(rr?.timeSeconds)}"/></div>
      <div class="field"><label>Race date</label><input data-rr="date" type="date" value="${rr?.date ?? ""}"/></div>
      <div class="field"><label>Experience</label><select data-key="experience">${["beginner", "intermediate", "advanced"].map((e) => `<option ${s.experience === e ? "selected" : ""}>${e}</option>`).join("")}</select></div>
    </div>
    <h2>Swim</h2><div class="card">
      <div class="field"><label for="f-css">CSS pace<small>Threshold pace per 100 m (m:ss)</small></label><input id="f-css" data-key="cssText" type="text" inputmode="numeric" value="${Math.floor(s.css / 60)}:${String(s.css % 60).padStart(2, "0")}"/></div>
    </div>
    ${canLock || lockOn() ? `<h2>Privacy</h2><div class="card"><div class="field"><label for="f-lock">Face ID lock<small>Ask for Face ID when Tri opens, and after 2 minutes away.</small></label><input id="f-lock" data-lock type="checkbox" class="switch" ${lockOn() ? "checked" : ""}/></div></div>` : ""}
    <h2>Appearance</h2><div class="card"><div class="field"><div class="seg" style="width:100%">${["system", "light", "dark"].map((t) => `<button data-theme="${t}" class="${theme === t ? "on" : ""}">${t[0].toUpperCase() + t.slice(1)}</button>`).join("")}</div></div></div>
    <h2>Your data</h2><div class="card">
      <div class="field"><label>Backup<small>Everything stays on this phone. Save a backup now and then.</small></label><button class="btn" data-export>Export</button></div>
      <div class="field"><label>Restore<small>From a backup file</small></label><button class="btn" data-import>Import</button></div>
    </div>
    <p class="foot">Plan started ${long(s.startDate)}. Changing a setting rebuilds the plan; what you've marked done stays.</p>`;
}

// ---------- render ----------
function render() {
  const view = $("#view");
  view.innerHTML = { today: todayView, week: weekView, plan: planView, settings: settingsView }[tab]();
  document.querySelectorAll("#tabs button").forEach((b) => b.classList.toggle("on", b.dataset.tab === tab));
}

// ---------- move / swap sheet ----------
function sheet(title, sub, from, onPick) {
  const el = $("#sheet");
  const mon = mondayOf(from);
  const opts = [...Array(14)].map((_, i) => addDays(mon, i));
  el.innerHTML = `<div class="panel"><h3>${esc(title)}</h3><div class="muted" style="font-size:14px">${esc(sub)}</div>
    <div class="opts">${opts.map((d) => `<button data-pick="${d}" class="${d === from ? "cur" : ""}" ${d > settings.raceDate ? "disabled" : ""}>${DAY[weekday(d)]}<small>${short(d)}</small></button>`).join("")}</div>
    <button class="btn" style="width:100%" data-close>Cancel</button></div>`;
  el.hidden = false;
  el.onclick = (e) => {
    const p = e.target.closest("[data-pick]");
    if (p) { onPick(p.dataset.pick); el.hidden = true; render(); }
    else if (e.target === el || e.target.closest("[data-close]")) el.hidden = true;
  };
}

// ---------- events ----------
document.addEventListener("click", (e) => {
  const t = e.target;
  const tabBtn = t.closest("#tabs button");
  if (tabBtn) { tab = tabBtn.dataset.tab; if (tab === "week") weekIndex = null; render(); scrollTo(0, 0); return; }
  const card = t.closest(".card[data-id]");
  if (t.closest("[data-toggle]") && card) {
    const body = $(".sess-body", card); body.hidden = !body.hidden;
    body.hidden ? openCards.delete(card.dataset.id) : openCards.add(card.dataset.id);
    return;
  }
  const act = t.closest("[data-act]");
  if (act && card) {
    const id = card.dataset.id, a = act.dataset.act;
    if (a === "move") {
      const x = findSession(id);
      sheet(`Move ${x.title}`, `Planned for ${long(x.date)}`, dateOf(x), (d) => setLog(id, { date: d === x.date ? undefined : d }));
      return;
    }
    setLog(id, { status: log[id]?.status === a ? undefined : a });
    openCards.add(id);
    render();
    return;
  }
  const swap = t.closest("[data-swap]");
  if (swap) {
    const a = swap.dataset.swap;
    sheet(`Swap ${DAY_FULL[weekday(a)]}`, "Trade everything on this day with another day", a, (b) => {
      const A = sessionsOn(a), B = sessionsOn(b);
      for (const x of A) setLog(x.id, { date: b === x.date ? undefined : b });
      for (const x of B) setLog(x.id, { date: a === x.date ? undefined : a });
    });
    return;
  }
  const wk = t.closest("[data-wk]");
  if (wk) { weekIndex += Number(wk.dataset.wk); render(); return; }
  const go = t.closest("[data-goweek]");
  if (go) { tab = "week"; weekIndex = Number(go.dataset.goweek); render(); scrollTo(0, 0); return; }
  const th = t.closest("[data-theme]");
  if (th && tab === "settings") { save("tri.theme", th.dataset.theme); applyTheme(); render(); return; }
  const imp = t.closest("[data-icu-import]");
  if (imp) {
    imp.disabled = true; imp.textContent = "Importing…";
    importNumbers(icu.key).then(async ({ patch, from, garmin }) => {
      const label = { ftp: ["FTP", (v) => `${v} W`], bikeLthr: ["Bike threshold HR", String], runLthr: ["Run threshold HR", String], css: ["CSS", (v) => `${pace(v)}/100 m`], weightKg: ["Weight", (v) => `${v} kg`], weeklyRunKm: ["Weekly running", (v) => `${v} km`], longestRunKm: ["Longest run", (v) => `${v} km`] };
      const changed = Object.entries(patch).filter(([k, v]) => label[k] && settings[k] !== v).map(([k, v]) => `${label[k][0]} ${label[k][1](v)}`);
      if (patch.recentRace) { const r = patch.recentRace; changed.push(`Run fitness from your ${from.recentRace}: ${({ 5000: "5K", 10000: "10K" })[r.distanceMeters] ?? "half"} in ${clock(r.timeSeconds)}`); }
      settings = { ...settings, ...patch }; save("tri.settings", settings);
      icu.garmin = garmin; icu.lastImport = todayISO(); saveIcu();
      icuStatus = changed.length ? `Updated: ${changed.join(" · ")}.` : "Already up to date.";
      await rebuild(); render();
    }).catch((err) => { icuStatus = err.message; render(); });
    return;
  }
  if (t.closest("[data-export]")) {
    const blob = new Blob([JSON.stringify({ app: "tri", version: 1, exported: new Date().toISOString(), settings, log }, null, 2)], { type: "application/json" });
    const file = new File([blob], `tri-backup-${todayISO()}.json`, { type: "application/json" });
    if (navigator.canShare?.({ files: [file] })) navigator.share({ files: [file] }).catch(() => {});
    else { const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = file.name; a.click(); }
    return;
  }
  if (t.closest("[data-import]")) {
    const inp = document.createElement("input"); inp.type = "file"; inp.accept = "application/json,.json";
    inp.onchange = async () => {
      try {
        const data = JSON.parse(await inp.files[0].text());
        if (data.app !== "tri") throw new Error();
        if (!confirm(`Restore the backup from ${data.exported?.slice(0, 10)}? It replaces what's on this phone.`)) return;
        settings = { ...DEFAULTS, ...data.settings }; log = data.log ?? {};
        save("tri.settings", settings); save("tri.log", log);
        await rebuild(); render();
      } catch { alert("That file isn't a Tri backup."); }
    };
    inp.click();
  }
});

document.addEventListener("input", (e) => {
  const n = e.target.closest("[data-note]");
  if (n) { const id = n.closest(".card").dataset.id; setLog(id, { note: n.value }); }
});

let rebuildTimer;
document.addEventListener("change", async (e) => {
  const t = e.target;
  if (!t.closest("main") || tab !== "settings") return;
  if (t.matches("[data-lock]")) {
    try { if (t.checked) await enableLock(); else if (!(await disableLock())) alert("Face ID didn't pass, so the lock stays on."); }
    catch (err) { if (err.name !== "NotAllowedError") alert(`Couldn't set up Face ID: ${err.message}`); }
    render();
    return;
  }
  if (t.dataset.icu) {
    if (t.dataset.icu === "key") { const k = t.value.trim(); if (k !== icu.key) { icu.key = k; icu.sent = {}; icuStatus = syncStatus = ""; } }
    else icu.push = t.checked;
    saveIcu(); render(); queueSync(300);
    return;
  }
  if (t.dataset.key === "goalText") {
    const sec = parseClock(t.value);
    if (t.value.trim() && !(sec > 3 * 3600 && sec < 9 * 3600)) { alert("Goal time as h:mm:ss, e.g. 5:30:00"); return; }
    settings.goalSeconds = sec || null;
  } else if (t.dataset.key === "cssText") {
    const m = t.value.match(/^(\d+):(\d{1,2})$/); if (!m) return;
    settings.css = Number(m[1]) * 60 + Number(m[2]);
  } else if (t.dataset.key) {
    const v = t.type === "number" ? Number(t.value) : t.value;
    if (t.type === "number" && !(v > 0)) return;
    if (t.type === "date" && !v) return;
    settings[t.dataset.key] = v;
  } else if (t.dataset.rr) {
    const get = (k) => $(`[data-rr="${k}"]`).value;
    const dist = Number(get("distanceMeters"));
    const parts = get("timeSeconds").split(":").map(Number);
    const secs = parts.length === 3 ? parts[0] * 3600 + parts[1] * 60 + parts[2] : parts.length === 2 ? parts[0] * 60 + parts[1] : 0;
    const date = get("date");
    settings.recentRace = dist && secs > 0 && date ? { distanceMeters: dist, timeSeconds: secs, date } : null;
    if (dist && !(secs > 0 && date)) return save("tri.settings", settings);
  } else return;
  save("tri.settings", settings);
  clearTimeout(rebuildTimer);
  rebuildTimer = setTimeout(async () => {
    try { await rebuild(); render(); } catch (err) { alert(`Couldn't build the plan: ${err.message}`); }
  }, 200);
});

// ---------- start ----------
(async () => {
  try { await rebuild(); render(); }
  catch (err) { $("#view").innerHTML = `<div class="loading">Couldn't build the plan (${esc(err.message)}).</div>`; }
  // Midnight rollover while the app stays open
  let day = todayISO();
  document.addEventListener("visibilitychange", () => { if (!document.hidden && todayISO() !== day) { day = todayISO(); weekIndex = null; render(); queueSync(); } });
})();

if ("serviceWorker" in navigator) {
  // A new version takes over in the background; reload once so it shows on this launch, not the next.
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener("controllerchange", () => { if (hadController) location.reload(); });
  navigator.serviceWorker.register("sw.js");
}
