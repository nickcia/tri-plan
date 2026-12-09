import { buildTriPlan, DEFAULTS, PHASE_NAMES, addDays, daysBetween, mondayOf, todayISO, weekday, toDate, pace } from "./plan.js";
import { importNumbers, syncWorkouts, eventFor, recentActivities } from "./icu.js";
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

// ---------- ticking off what you did ----------
// Workouts recorded on the watch reach intervals.icu; each one marks the planned session of the same sport
// that day: Done if it lasted at least 80% of the plan, Partly if shorter. Anything you set yourself stays,
// and an activity is only used once, so undoing a tick sticks.
let lastPickup = 0;
async function pickUp(force) {
  if (!icu.key || !plan || !navigator.onLine) return;
  if (!force && Date.now() - lastPickup < 5 * 60e3) return; // spaced out, never on every open
  lastPickup = Date.now();
  let acts;
  try { acts = await recentActivities(icu.key, 7); } catch { return; }
  const used = new Set(icu.used ?? []);
  const fresh = acts.filter((a) => !used.has(a.id));
  if (!fresh.length) return;
  let changed = 0;
  const byDay = {};
  for (const a of fresh) (byDay[a.date] ??= []).push(a);
  for (const [date, list] of Object.entries(byDay)) {
    const open = main(sessionsOn(date)).filter((x) => x.sport !== "race" && !log[x.id]?.status);
    for (const x of open) {
      // A brick needs the ride and the run
      const parts = x.sport === "brick" ? ["bike", "run"] : [x.sport];
      const mine = list.filter((a) => parts.includes(a.sport) && !used.has(a.id));
      if (!mine.length) continue;
      const sec = mine.reduce((s, a) => s + a.sec, 0);
      const whole = parts.every((p) => mine.some((a) => a.sport === p)) && sec >= x.minutes * 60 * 0.8;
      const km = mine.reduce((s, a) => s + a.km, 0);
      log[x.id] = { ...(log[x.id] ?? {}), status: whole ? "done" : "partial", got: { sec, km: Math.round(km * 10) / 10 } };
      for (const a of mine) used.add(a.id);
      changed++;
    }
  }
  // Remember every activity seen (also ones that matched nothing), keeping the list short
  for (const a of fresh) used.add(a.id);
  icu.used = [...used].slice(-60); saveIcu();
  if (changed) { save("tri.log", log); render(); queueSync(3000); }
}

// ---------- the log ----------
function findSession(id) { for (const w of plan.weeks) for (const x of w.sessions) if (x.id === id) return x; }

function setLog(id, patch) {
  const cur = { ...(log[id] ?? {}), ...patch };
  for (const k of Object.keys(cur)) if (cur[k] === undefined || cur[k] === "") delete cur[k];
  if (Object.keys(cur).length) log[id] = cur; else delete log[id];
  save("tri.log", log);
  if ("date" in patch || "status" in patch) queueSync(3000);
}

// ---------- shared bits ----------
let tab = "today";
let selDate = null, selId = null, showSteps = false, showEarlier = false;
const MONTH_FULL = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const longDate = (s) => { const d = toDate(s); return `${DAY_FULL[weekday(s)]}, ${MONTH_FULL[d.getUTCMonth()]} ${d.getUTCDate()}`; };
const shortDay = (s) => { const d = toDate(s); return `${DAY[weekday(s)]}, ${MONTH[d.getUTCMonth()]} ${d.getUTCDate()}`; };
const tile = (sport, big) => `<span class="tile ${sport} ${big ? "big" : ""}"><svg viewBox="0 0 24 24">${ICON[sport] ?? ICON.run}</svg></span>`;
const PHASE_CLASS = { base: "base", build: "build", peak: "peak", taper: "taper", race: "race" };
const main = (list) => list.filter((x) => !x.optional);
const counted = (x) => !x.optional && x.sport !== "race";

function sportTotals(list) {
  const t = { swim: 0, bike: 0, run: 0, strength: 0 };
  for (const x of list) if (counted(x)) t[sportOf(x)] += x.minutes;
  return t;
}

// ---------- the step chart, from a session's intervals.icu steps ----------
// Each step becomes a bar: width is its time, height its effort (bike: % of FTP; run and swim: pace against
// threshold). Colours go green → amber → red with effort, as in Trackstar.
function parseSteps(x) {
  if (!x.icu) return [];
  const thr = (plan.paces.threshold.fast + plan.paces.threshold.slow) / 2;
  const out = []; let mult = 1, block = [], section = "";
  const flush = () => { for (let i = 0; i < mult; i++) out.push(...block.map((b) => ({ ...b }))); block = []; mult = 1; };
  for (const line of x.icu.split("\n")) {
    if (!line.trim()) { flush(); section = ""; continue; }
    const r = /^(\d+)x$/.exec(line); if (r) { flush(); mult = +r[1]; continue; }
    if (!line.startsWith("- ")) { flush(); section = line.toLowerCase(); continue; }
    const pct = /(\d+)(?:-(\d+))?%/.exec(line);
    const pc = /(\d+):(\d\d)(?:-(\d+):(\d\d))?\/(km|100m) Pace/.exec(line);
    let sec = 0, level = 0.05;
    const paceSec = pc ? ((+pc[1] * 60 + +pc[2]) + (pc[3] ? +pc[3] * 60 + +pc[4] : +pc[1] * 60 + +pc[2])) / 2 : 0;
    if (pct) level = Math.min(1, ((+pct[1] + +(pct[2] ?? pct[1])) / 2) / 115);
    else if (pc) { const ref = pc[5] === "km" ? thr : settings.css; level = Math.max(0.1, Math.min(1, (ref / paceSec - 0.6) / 0.55)); }
    const d = /- (?:[A-Za-z]+ )*?(\d+(?:\.\d+)?)(km|mtr|m|s)\b/.exec(line);
    if (d) {
      const v = +d[1];
      sec = d[2] === "m" ? v * 60 : d[2] === "s" ? v : d[2] === "km" ? v * (paceSec || thr * 1.2) : (v / 100) * (paceSec || settings.css + 10);
    }
    if (/Rest/.test(line)) level = 0.04;
    block.push({ sec, level, warm: /warm|cool|drill/.test(section) });
  }
  flush();
  return out.filter((s) => s.sec > 0);
}
const heat = (l) => (l < 0.62 ? "var(--green)" : l < 0.84 ? "var(--amber)" : "var(--red)");
function chart(steps) {
  if (!steps.length) return "";
  const total = steps.reduce((a, s) => a + s.sec, 0);
  return `<div class="chart">${steps.map((s) => `<i style="flex:${s.sec / total};height:${Math.round(10 + Math.max(0, s.level - 0.3) / 0.7 * 90)}%;background:${s.level < 0.1 ? "var(--hero-subtle)" : heat(s.level)}"></i>`).join("")}</div>`;
}
// The step that carries the session: the hardest one that fills at least 15% of the time (warm-ups aside)
function mainStep(x, steps) {
  const total = steps.reduce((a, s) => a + s.sec, 0);
  const lines = (x.icu ?? "").split("\n").filter((l) => l.startsWith("- ") && !/Rest|Drills|ramp/.test(l));
  let best = null;
  for (const l of lines) {
    const st = parseSteps({ icu: l })[0]; if (!st) continue;
    const share = steps.filter((s) => Math.abs(s.level - st.level) < 0.005).reduce((a, s) => a + s.sec, 0) / total;
    if (share >= 0.15 && (!best || st.level > best.level)) best = { ...st, line: l };
  }
  return best;
}
function stats(x, steps) {
  const m = mainStep(x, steps);
  const out = [[hs(x.minutes), "time"]];
  if (x.sport === "bike" && m) {
    const p = /(\d+)(?:-(\d+))?%/.exec(m.line);
    if (p) out.push([`${Math.round(settings.ftp * p[1] / 100)}–${Math.round(settings.ftp * (p[2] ?? p[1]) / 100)}`, "watts, main set"], [`${p[2] ?? p[1]}%`, "of FTP, top"]);
  } else if (x.sport === "swim" || x.sport === "run" || x.sport === "brick") {
    if (/km|m$/.test(x.summary) && !/min/.test(x.summary)) out.push([x.summary, "distance"]);
    const p = m && /(\d+:\d\d)(?:-(\d+:\d\d))?\/(km|100m)/.exec(m.line);
    if (p) out.push([p[1], `per ${p[3] === "km" ? "km" : "100 m"}, main set`]);
  } else if (x.sport === "strength") out.push([String(x.lines.filter((l) => /×/.test(l)).length), "exercises"]);
  return `<div class="stats">${out.slice(0, 3).map(([v, l]) => `<div><b class="num">${esc(v)}</b><small>${esc(l)}</small></div>`).join("")}</div>`;
}

// ---------- Today ----------
function weekStrip(w, today) {
  const days = [...Array(7)].map((_, i) => addDays(w.monday, i));
  return `<div class="card strip">
    <div class="strip-head"><b>Week ${w.index + 1}</b><span class="muted">${selDate !== today ? "" : PHASE_NAMES[w.phase] + (w.light ? " · light" : "")}</span><span class="grow"></span>
      ${selDate !== today ? `<button class="pill-btn" data-today>↩ Today</button>` : ""}
      <button class="chev" data-wk="-7" ${w.index === 0 ? "disabled" : ""} aria-label="Previous week">‹</button>
      <button class="chev" data-wk="7" ${w.index === plan.weeks.length - 1 ? "disabled" : ""} aria-label="Next week">›</button></div>
    <div class="days">${days.map((d) => {
      const list = main(sessionsOn(d)), done = list.length && list.every((x) => log[x.id]?.status === "done" || log[x.id]?.status === "partial");
      const sports = [...new Set(list.map((x) => x.sport === "brick" ? "run" : x.sport))];
      return `<button class="day ${d === selDate ? "sel" : ""} ${d === today ? "is-today" : ""} ${done ? "done" : ""}" data-day="${d}">
        <small>${"MTWTFSS"[weekday(d) - 1]}</small><span class="circle num">${toDate(d).getUTCDate()}</span>
        <span class="marks">${list.length ? sports.map((s) => `<i style="background:var(--${s})"></i>`).join("") : "Rest"}</span></button>`;
    }).join("")}</div></div>`;
}

function dayHero(x, date, today) {
  const eyebrow = date === today ? "Today" : longDate(date);
  if (!x) {
    return `<div class="hero"><div class="hero-top"><div class="grow"><div class="eyebrow">${eyebrow}</div><div class="big">Rest day</div></div>${tile("rest", true)}</div>
      <p class="hero-text">Recovery is training too. Sleep, eat well, 10 minutes of mobility if you feel stiff.</p></div>`;
  }
  const st = log[x.id]?.status;
  const steps = parseSteps(x);
  const moved = dateOf(x) !== x.date ? ` · moved from ${shortDay(x.date)}` : "";
  return `<div class="hero" data-id="${x.id}">
    <div class="hero-top"><div class="grow"><div class="eyebrow">${eyebrow}${moved}</div><div class="big ${x.sport === "race" ? "sheen" : ""}">${esc(x.title)}</div>
      <div class="hero-sub num">${esc(x.summary)}${x.optional ? " · optional" : ""}${st ? ` · <span class="st ${st}">${STATUS[st]}</span>` : ""}</div>
      ${log[x.id]?.got ? `<div class="hero-sub num">From your watch: ${hs(log[x.id].got.sec / 60)}${log[x.id].got.km >= 0.1 && x.sport !== "strength" ? ` · ${log[x.id].got.km} km` : ""}</div>` : ""}</div>${tile(x.sport, true)}</div>
    ${chart(steps)}
    ${stats(x, steps)}
    <div class="acts">
      <button class="pill white ${st === "done" ? "on" : ""}" data-act="done">${st === "done" ? "✓ Done" : "Done"}</button>
      <button class="pill ${st === "partial" ? "on" : ""}" data-act="partial">Partly</button>
      <button class="pill ${st === "skipped" ? "on" : ""}" data-act="skipped">Skip</button>
    </div>
    <div class="acts">
      <button class="pill" data-steps>${showSteps ? "Hide steps" : "Steps"}</button><span class="grow"></span>
      <button class="round" data-swap="${date}" aria-label="Swap this day with another"><svg viewBox="0 0 24 24"><path d="M4 8h14l-3-3M20 16H6l3 3"/></svg></button>
      <button class="round" data-act="move" aria-label="Move this session"><svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v4M16 3v4M12 13v5M9.5 15.5h5"/></svg></button>
    </div>
    ${showSteps ? `<ul class="lines">${x.lines.map((l) => `<li>${esc(l)}</li>`).join("")}</ul>
      <textarea class="note" rows="1" placeholder="Note: how it went, watts, HR…" data-note>${esc(log[x.id]?.note ?? "")}</textarea>` : ""}
  </div>`;
}

// In a row the tile already says the sport: "Bike: sweet spot" reads "Sweet spot"
const rowTitle = (t) => t.replace(/^(Swim|Bike|Run): (.)/, (_, s, c) => c.toUpperCase());
function row(x, opts = {}) {
  const st = log[x.id]?.status;
  const chip = st === "done" ? `<span class="chip done">✓</span>` : st === "skipped" ? `<span class="chip skip">Skipped</span>` : `<span class="chip num">${esc(x.sport === "run" || x.sport === "swim" ? x.summary : hs(x.minutes))}</span>`;
  // The chip shows distance (swim, run) or time; the line underneath adds what the chip doesn't
  const extra = x.sport === "run" || x.sport === "swim" ? hm(x.minutes) : x.sport === "strength" ? x.summary : "";
  const sub = [opts.date ? shortDay(dateOf(x)) : "", extra].filter(Boolean).join(" · ");
  if (x.sport === "strength") return `<button class="row slim ${opts.sel ? "sel" : ""} ${st === "skipped" ? "skipped" : ""}" data-sel="${x.id}" data-date="${dateOf(x)}">${tile("strength")}<b>${esc(rowTitle(x.title))}</b><span class="muted"> · ${sub}</span>${st === "done" ? '<span class="grow"></span><span class="chip done">✓</span>' : ""}</button>`;
  return `<button class="row ${opts.sel ? "sel" : ""} ${st === "skipped" ? "skipped" : ""} ${x.optional ? "optional" : ""}" data-sel="${x.id}" data-date="${dateOf(x)}">${tile(x.sport)}
    <span class="grow"><b>${esc(rowTitle(x.title))}</b><small>${sub}${x.optional ? " · optional" : ""}</small></span>${chip}</button>`;
}

function todayView() {
  const today = todayISO();
  if (!selDate) selDate = today < plan.weeks[0].monday ? plan.weeks[0].monday : today > settings.raceDate ? settings.raceDate : today;
  const w = weekAt(selDate) ?? plan.weeks[0];
  const list = sessionsOn(selDate);
  if (!list.find((x) => x.id === selId)) selId = (main(list).find((x) => x.sport !== "strength") ?? list[0])?.id ?? null;
  const toRace = daysBetween(today, settings.raceDate);
  return `<div class="title"><small>${longDate(today)}${toRace > 0 ? ` · ${toRace} days to go` : ""}</small><h1>Today</h1></div>
    ${weekStrip(w, today)}
    ${dayHero(list.find((x) => x.id === selId), selDate, today)}
    ${list.length > 1 ? `<div class="card rows">${list.map((x) => row(x, { sel: x.id === selId })).join("")}</div>` : ""}`;
}

// ---------- Plan ----------
function weekCard(w, today) {
  const now = today >= w.monday && today <= addDays(w.monday, 6);
  const days = [...Array(7)].map((_, i) => addDays(w.monday, i));
  const all = days.flatMap((d) => sessionsOn(d));
  const t = sportTotals(all), sum = t.swim + t.bike + t.run + t.strength;
  const list = main(all), done = list.filter((x) => ["done", "partial"].includes(log[x.id]?.status)).length;
  const end = toDate(addDays(w.monday, 6));
  return `<div class="card week ${now ? "now" : ""}" ${now ? 'id="this-week"' : ""}>
    <div class="week-head"><div class="grow"><h3>Week ${w.index + 1}</h3><small class="muted num">${shortDay(w.monday).slice(5)} – ${MONTH[end.getUTCMonth()]} ${end.getUTCDate()} · ${hs(sum)}</small></div>
      ${now ? `<span class="tag sheen-tag">This week</span>` : `<span class="tag ${PHASE_CLASS[w.phase]}">${PHASE_NAMES[w.phase]}${w.light ? " · light" : ""}</span>`}</div>
    ${now || done ? `<div class="progress"><span class="track"><i style="width:${list.length ? (done / list.length) * 100 : 0}%"></i></span><b class="num">${done} of ${list.length} done</b></div>` : ""}
    ${all.map((x) => row(x, { date: true })).join("")}
  </div>`;
}

function planView() {
  const today = todayISO();
  const cur = Math.max(0, Math.min(plan.weeks.length - 1, Math.floor(daysBetween(plan.weeks[0].monday, today) / 7)));
  const from = showEarlier ? 0 : cur;
  return `<div class="title"><small>${plan.totalWeeks} weeks · base, build, peak, taper</small><h1>Plan</h1></div>
    ${cur > 0 && !showEarlier ? `<button class="pill-btn wide" data-earlier>Show ${cur} earlier week${cur === 1 ? "" : "s"}</button>` : ""}
    ${plan.weeks.slice(from).map((w) => weekCard(w, today)).join("")}
    <p class="foot">Running is Trackstar's plan engine planning a half marathon on Wed, Thu and Sun, trimmed to 70.3 volume (long runs up to 18 km). Swim, bike, bricks and strength are planned around it. Every 4th week of base and build is lighter.</p>`;
}

// ---------- Race ----------
function raceView() {
  const today = todayISO();
  const days = Math.max(0, daysBetween(today, settings.raceDate));
  const count = (p) => plan.weeks.filter((w) => w.phase === p).length;
  return `<div class="title"><small>${longDate(settings.raceDate)}</small><h1>Race</h1></div>
    <div class="hero"><div class="hero-top"><div class="grow"><div class="eyebrow">${esc(settings.raceName)}</div><div class="big num sheen">${days} days</div>
      <div class="hero-sub">Swim 1.9 km · Bike 90 km · Run 21.1 km</div></div>${tile("race", true)}</div>
      <div class="phases">${["base", "build", "peak", "taper", "race"].map((p) => `<div style="flex:${count(p)}"><i class="${p}"></i><small>${PHASE_NAMES[p].replace(" week", "")}<br/><b class="num">${count(p)}</b></small></div>`).join("")}</div></div>
    ${raceCard()}`;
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
      <div class="field"><label for="f-icukey">API key<small>intervals.icu → Settings → Developer Settings. Stays on this phone. Workouts you record tick off the plan on their own.</small></label><input id="f-icukey" data-icu="key" type="password" autocomplete="off" value="${esc(icu.key)}" placeholder="Paste key"/></div>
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
  view.innerHTML = { today: todayView, plan: planView, race: raceView, settings: settingsView }[tab]();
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
  if (tabBtn) {
    const again = tab === tabBtn.dataset.tab;
    tab = tabBtn.dataset.tab;
    if (tab === "today" && again) { selDate = null; selId = null; }
    render(); scrollTo(0, 0);
    if (tab === "plan") document.getElementById("this-week")?.scrollIntoView({ block: "start" });
    return;
  }
  const card = t.closest("[data-id]");
  const day = t.closest("[data-day]");
  if (day) { selDate = day.dataset.day; selId = null; showSteps = false; render(); return; }
  if (t.closest("[data-today]")) { selDate = null; selId = null; render(); return; }
  const sel = t.closest("[data-sel]");
  if (sel) { selDate = sel.dataset.date; selId = sel.dataset.sel; showSteps = false; if (tab !== "today") { tab = "today"; render(); scrollTo(0, 0); } else render(); return; }
  if (t.closest("[data-steps]")) { showSteps = !showSteps; render(); return; }
  if (t.closest("[data-earlier]")) { showEarlier = true; render(); return; }
  const act = t.closest("[data-act]");
  if (act && card) {
    const id = card.dataset.id, a = act.dataset.act;
    if (a === "move") {
      const x = findSession(id);
      sheet(`Move ${x.title}`, `Planned for ${long(x.date)}`, dateOf(x), (d) => setLog(id, { date: d === x.date ? undefined : d }));
      return;
    }
    setLog(id, { status: log[id]?.status === a ? undefined : a });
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
  if (wk) {
    const d = addDays(selDate, Number(wk.dataset.wk));
    selDate = d < plan.weeks[0].monday ? plan.weeks[0].monday : d > settings.raceDate ? settings.raceDate : d;
    selId = null; render(); return;
  }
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
      await rebuild(); render(); pickUp(true);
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
  if (n) { const id = n.closest("[data-id]").dataset.id; setLog(id, { note: n.value }); }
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
  try { await rebuild(); render(); pickUp(true); }
  catch (err) { $("#view").innerHTML = `<div class="loading">Couldn't build the plan (${esc(err.message)}).</div>`; }
  // Midnight rollover while the app stays open
  let day = todayISO();
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) return;
    if (todayISO() !== day) { day = todayISO(); selDate = null; selId = null; render(); queueSync(); }
    pickUp();
  });
})();

if ("serviceWorker" in navigator) {
  // A new version takes over in the background; reload once so it shows on this launch, not the next.
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener("controllerchange", () => { if (hadController) location.reload(); });
  navigator.serviceWorker.register("sw.js");
}
