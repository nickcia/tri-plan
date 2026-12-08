// Builds the 70.3 plan. Running comes from Trackstar's own plan engine (engine/plan-engine.wasm, a read-only copy of
// the build trackstar.run/plan uses), planned as a half marathon on Wed, Thu and Sun and trimmed to triathlon volume.
// Swim, bike, bricks and strength are planned here around it.
//
// The plan is rebuilt from settings on every launch, so it's a pure function of them. A session's id is its planned
// date plus its slot, which keeps logs and moves attached when settings change.

import { buildPlan } from "./engine/plan-engine.js";

// ---------- dates (YYYY-MM-DD, local) ----------
export const toDate = (s) => { const [y, m, d] = s.split("-").map(Number); return new Date(Date.UTC(y, m - 1, d)); };
export const iso = (d) => d.toISOString().slice(0, 10);
export const addDays = (s, n) => { const d = toDate(s); d.setUTCDate(d.getUTCDate() + n); return iso(d); };
export const daysBetween = (a, b) => Math.round((toDate(b) - toDate(a)) / 86400000);
export const weekday = (s) => ((toDate(s).getUTCDay() + 6) % 7) + 1; // 1 = Monday … 7 = Sunday
export const mondayOf = (s) => addDays(s, 1 - weekday(s));
export const todayISO = () => { const d = new Date(); return iso(new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()))); };

// ---------- formatting ----------
export const pace = (secPerKm) => { const s = Math.round(secPerKm); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
const range = (r) => `${pace(r.fast)}–${pace(r.slow)}/km`;
const km = (m) => (m >= 1000 ? `${+(m / 1000).toFixed(1)} km` : `${Math.round(m)} m`);
const r5 = (n) => Math.max(5, Math.round(n / 5) * 5);
const r100 = (n) => Math.max(100, Math.round(n / 100) * 100);
const lerp = (a, b, p) => a + (b - a) * p;

export const DEFAULTS = {
  raceName: "IRONMAN 70.3 Musselman",
  raceDate: "2027-07-11",
  goalSeconds: null, // finish-time goal; race-pace work trains toward it
  weightKg: 75, // only for the bike-speed estimate
  startDate: null, // set to this week's Monday on first launch, then fixed
  weeklyRunKm: 25,
  longestRunKm: 12,
  experience: "intermediate",
  recentRace: null, // { distanceMeters, timeSeconds, date }
  ftp: 230,
  bikeLthr: 160,
  runLthr: 168,
  css: 115, // swim threshold pace, seconds per 100 m
};

// ---------- phases ----------
// Counted back from race week: race week and the week before are taper, the 4 before that peak, the 8 before that
// build, everything earlier base. Every 4th week of base and build is a lighter week.
function phaseFor(weekIndex, totalWeeks) {
  const fromEnd = totalWeeks - 1 - weekIndex; // 0 = race week
  if (fromEnd === 0) return { phase: "race", pos: 0, len: 1 };
  if (fromEnd === 1) return { phase: "taper", pos: 0, len: 1 };
  if (fromEnd <= 5) return { phase: "peak", pos: 5 - fromEnd, len: 4 };
  const baseLen = Math.max(0, totalWeeks - 14);
  if (fromEnd <= 13) return { phase: "build", pos: 13 - fromEnd, len: Math.min(8, totalWeeks - 6) };
  return { phase: "base", pos: weekIndex, len: baseLen };
}

export const PHASE_NAMES = { base: "Base", build: "Build", peak: "Peak", taper: "Taper", race: "Race week" };

// ---------- race model ----------
// Predicts each leg from today's numbers. Swim: CSS + 4 s/100 m. Bike: an intensity that suits the ride's length
// (about 78% of FTP for 2.5 h), turned into speed with a road bike on aero bars (CdA 0.30) and 3% for the rolling
// course. Run: the engine's open half-marathon prediction plus 7% for running off the bike.
// A goal is met by raising all three the same amount ("fitness" f: FTP × f, CSS ÷ f, half time ÷ f), so the app can
// say what the goal asks of each sport.
const T1 = 240, T2 = 120, SWIM_M = 1900, BIKE_M = 90000, RUN_KM = 21.0975, COURSE = 1.03, OFF_BIKE = 1.07;
const ifFor = (hours) => Math.min(0.83, Math.max(0.7, 0.88 - 0.04 * hours));
const watts = (v, kg) => (0.5 * 1.2 * 0.3 * v ** 3 + 0.0045 * (kg + 9) * 9.81 * v) / 0.975;
function speed(w, kg) { let lo = 1, hi = 25; for (let i = 0; i < 40; i++) { const v = (lo + hi) / 2; watts(v, kg) > w ? (hi = v) : (lo = v); } return (lo + hi) / 2; }

function legsAt(s, half, f) {
  let h = 2.6, w;
  for (let i = 0; i < 5; i++) { w = s.ftp * f * ifFor(h); h = (BIKE_M / speed(w, s.weightKg)) * COURSE / 3600; }
  const swim = (s.css / f + 4) * (SWIM_M / 100), bike = h * 3600, run = (half / f) * OFF_BIKE;
  return { f, swim, t1: T1, bike, t2: T2, run, total: swim + T1 + bike + T2 + run, bikeW: w, bikeKph: BIKE_M / bike * 3.6, runPace: run / RUN_KM, swimPace: swim / (SWIM_M / 100) };
}

export function raceModel(s, half) {
  const now = legsAt(s, half, 1);
  let goal = null;
  if (s.goalSeconds > 0) {
    let lo = 0.6, hi = 1.6;
    for (let i = 0; i < 50; i++) { const f = (lo + hi) / 2; legsAt(s, half, f).total > s.goalSeconds ? (lo = f) : (hi = f); }
    goal = legsAt(s, half, (lo + hi) / 2);
    goal.needs = { ftp: s.ftp * goal.f, css: s.css / goal.f, half: half / goal.f };
  }
  // Race-pace sessions train at goal pace, but never more than 5% beyond what today's numbers say.
  const target = goal ? legsAt(s, half, Math.min(Math.max(goal.f, 0.97), 1.05)) : now;
  return { now, goal, target };
}

// ---------- targets ----------
function bikeTarget(s, lo, hi, hrLo, hrHi) {
  if (lo === "race") { const [a, b] = racePct(s); return `${Math.round(s.ftp * a / 100)}–${Math.round(s.ftp * b / 100)} W (${a}–${b}% FTP) · HR ${Math.round(s.bikeLthr * 0.88)}–${Math.round(s.bikeLthr * 0.92)}`; }
  return `${Math.round(s.ftp * lo / 100)}–${Math.round(s.ftp * hi / 100)} W (${lo}–${hi}% FTP) · HR ${Math.round(s.bikeLthr * hrLo / 100)}–${Math.round(s.bikeLthr * hrHi / 100)}`;
}
const BIKE = {
  easy: [55, 65, 75, 81], endurance: [65, 75, 81, 89], tempo: [76, 87, 90, 93], race: [75, 82, 88, 92],
  sweet: [88, 93, 93, 97], threshold: [95, 100, 98, 102], vo2: [106, 115, 100, 106],
};
const racePct = (s) => { const w = s._race.target.bikeW; return [Math.round(w * 0.97 / s.ftp * 100), Math.round(w * 1.02 / s.ftp * 100)]; };
const bt = (s, z) => (z === "race" ? bikeTarget(s, "race") : bikeTarget(s, ...BIKE[z]));
// 70.3 run and swim race pace, from the goal when there is one
const runRace = (s) => { const p = s._race.target.runPace; return { fast: p - 5, slow: p + 5 }; };
const swimRace = (s) => s._race.target.swimPace - s.css; // seconds over CSS, for swimPace()

const RUN_HR = { easy: [80, 89], long: [80, 89], marathon: [90, 94], race: [90, 94], threshold: [95, 100], interval: [100, 105] };
function runHR(s, zone) {
  const r = RUN_HR[zone];
  return r ? `HR ${Math.round(s.runLthr * r[0] / 100)}–${Math.round(s.runLthr * r[1] / 100)}` : "by feel: fast, relaxed";
}
const swimPace = (s, plus) => { const t = s.css + plus; return `${Math.floor(t / 60)}:${String(Math.round(t % 60)).padStart(2, "0")}/100 m`; };

// ---------- running from the engine ----------
async function engineRuns(s) {
  const inputs = {
    goal: "halfMarathon", raceDate: s.raceDate, startDate: s.startDate,
    currentWeeklyMeters: Math.round(s.weeklyRunKm * 1000),
    fitness: s.recentRace ? { recentRace: { _0: s.recentRace } } : { estimated: {} },
    runDays: [3, 4, 7], longRunDay: 7, experience: s.experience,
    recentLongestRunMeters: Math.round(s.longestRunKm * 1000),
  };
  const key = "tri.engine." + JSON.stringify(inputs);
  try { const hit = localStorage.getItem(key); if (hit) return JSON.parse(hit); } catch {}
  const plan = await buildPlan(inputs, new URL("./engine/plan-engine.wasm", import.meta.url).href);
  const out = { paces: plan.paces, predicted: plan.predictedRaceSeconds, workouts: plan.weeks.flatMap((w) => w.workouts) };
  try {
    for (const k of Object.keys(localStorage)) if (k.startsWith("tri.engine.")) localStorage.removeItem(k);
    localStorage.setItem(key, JSON.stringify(out));
  } catch {}
  return out;
}

const RUN_TITLES = { easy: "Easy run", long: "Long run", tempo: "Threshold run", intervals: "Intervals", hills: "Hill repeats", marathonPaceLong: "Long run with pace", race: "Race", runWalk: "Run/walk", custom: "Run" };
const ZONE_NAMES = { easy: "easy", threshold: "threshold", interval: "interval", stride: "stride", marathon: "70.3 run pace", race: "race pace", repetition: "fast" };

function stepText(s, st) {
  const g = st.goal?.distance ? km(st.goal.distance.meters) : st.goal?.time ? `${Math.round(st.goal.time.seconds)} s` : "";
  const goal = st.goal?.time && st.goal.time.seconds >= 120 ? `${Math.round(st.goal.time.seconds / 60)} min` : g;
  if (!st.target) return `${goal} recovery jog`;
  const z = st.target.zone;
  return `${goal} ${ZONE_NAMES[z] ?? z} ${range(z === "marathon" ? runRace(s) : st.target.range)}${z === "stride" || z === "repetition" ? "" : " · " + runHR(s, z)}`;
}

// Trims an engine run to triathlon volume: long runs to 18 km, easy runs to 10 km (the main step shrinks).
function trimRun(w) {
  const cap = w.kind === "long" || w.kind === "marathonPaceLong" ? 18000 : w.kind === "easy" ? 10000 : Infinity;
  const total = runMeters(w);
  if (total <= cap) return w;
  const copy = structuredClone(w);
  const main = copy.blocks.flatMap((b) => b.steps.map((x) => ({ b, x }))).filter(({ x }) => x.step.goal?.distance)
    .sort((a, b) => b.x.step.goal.distance.meters - a.x.step.goal.distance.meters)[0];
  if (main) {
    const cut = (total - cap) / main.b.iterations;
    const m = Math.max(1000, Math.round((main.x.step.goal.distance.meters - cut) / 100) * 100);
    const ratio = m / main.x.step.goal.distance.meters;
    main.x.step.goal.distance.meters = m;
    main.x.step.estimatedMeters *= ratio;
    main.x.step.estimatedSeconds *= ratio;
  }
  return copy;
}
const parts = (w) => [w.warmup, ...w.blocks.flatMap((b) => b.steps.map((x) => ({ ...x.step, _n: b.iterations }))), w.cooldown].filter(Boolean);
const runMeters = (w) => parts(w).reduce((a, p) => a + (p.estimatedMeters ?? 0) * (p._n ?? 1), 0);
const runSeconds = (w) => parts(w).reduce((a, p) => a + (p.estimatedSeconds ?? 0) * (p._n ?? 1), 0);

// ---------- intervals.icu workout text ----------
// Each session also carries `icu`: the same workout in intervals.icu's text format, so it arrives there (and on a
// Garmin) as structured steps. Bike steps are % of FTP, run and swim steps are pace ranges.
const iMin = (sec) => (sec % 60 ? `${Math.round(sec)}s` : `${sec / 60}m`);
const iDist = (m) => (m >= 1000 ? `${+(m / 1000).toFixed(2)}km` : `${Math.round(m)}mtr`);
const iRun = (r) => `${pace(r.fast)}-${pace(r.slow)}/km Pace`;
const iSwim = (sec) => `${pace(sec)}/100m Pace`;
const iBike = (z, s) => (z === "race" ? `${racePct(s).join("-")}%` : typeof z === "number" ? `${z}%` : `${BIKE[z][0]}-${BIKE[z][1]}%`);
const rep = (n, ...steps) => (n > 1 ? ["", `${n}x`, ...steps, ""] : steps);
// Minutes in time-based steps, counting repeats
function stepMinutes(lines) {
  let total = 0, mult = 1;
  for (const l of lines) {
    const r = /^(\d+)x$/.exec(l); if (r) { mult = +r[1]; continue; }
    if (l === "") { mult = 1; continue; }
    const m = /^- (?:[A-Za-z ]+ )?(\d+)m /.exec(l); if (m) total += +m[1] * mult;
  }
  return total;
}
const icuText = (lines) => lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();

function runSession(s, w, paces) {
  w = trimRun(w);
  const lines = [];
  if (w.warmup) lines.push("Warm up: " + stepText(s, w.warmup));
  for (const b of w.blocks) {
    const inner = b.steps.map((x) => stepText(s, x.step)).join(", then ");
    lines.push(b.iterations > 1 ? `${b.iterations} × (${inner})` : inner[0].toUpperCase() + inner.slice(1));
  }
  if (w.cooldown) lines.push("Cool down: " + stepText(s, w.cooldown));
  const recover = { fast: paces.easy.slow + 15, slow: paces.easy.slow + 60 };
  const step = (st) => `- ${st.goal?.distance ? iDist(st.goal.distance.meters) : iMin(Math.round(st.goal?.time?.seconds ?? 300))} ${iRun(st.target?.zone === "marathon" ? runRace(s) : st.target?.range ?? recover)}`;
  const icu = [];
  if (w.warmup) icu.push("Warmup", step(w.warmup), "");
  for (const b of w.blocks) icu.push(...rep(b.iterations, ...b.steps.map((x) => step(x.step))));
  if (w.cooldown) icu.push("", "Cooldown", step(w.cooldown));
  return {
    sport: "run", title: RUN_TITLES[w.kind] ?? "Run", minutes: Math.round(runSeconds(w) / 60),
    summary: km(runMeters(w)), lines, icu: icuText(icu),
  };
}

// ---------- swim, bike, brick, strength ----------
function swimSession(s, kind, phase, p, light) {
  const f = light ? 0.75 : 1;
  const base = { tech: [2200, 2800], endurance: [2400, 3000], easy: [1500, 1900] };
  const build = { tech: [2800, 3200], endurance: [3000, 3400], easy: [1800, 2000] };
  const peak = { tech: [3000, 3200], endurance: [3000, 3400], easy: [1800, 2000] };
  const taper = { tech: [2000, 2000], endurance: [1800, 1800], easy: [1200, 1200] };
  const table = { base, build, peak, taper }[phase];
  const total = r100(lerp(...table[kind], p) * f);
  const wu = 400, cd = 200, drills = kind === "tech" ? 300 : 200;
  const main = total - wu - cd - drills;
  const rp = swimRace(s);
  let title, set, I;
  if (kind === "tech") {
    if (phase === "base") { title = "Swim: technique + CSS"; const n = Math.round(main / 100); set = `${n} × 100 m at ${swimPace(s, 3)}, 15 s rest`; I = rep(n, `- 100mtr ${iSwim(s.css + 3)}`, "- Rest 15s"); }
    else if (phase === "peak") { title = "Swim: race pace"; const n = Math.max(2, Math.round(main / 500)); set = `${n} × 500 m at 70.3 pace ${swimPace(s, rp)}, 30 s rest`; I = rep(n, `- 500mtr ${iSwim(s.css + rp)}`, "- Rest 30s"); }
    else { title = "Swim: CSS"; const n = Math.round(main / 200); set = `${n} × 200 m at CSS ${swimPace(s, 0)}, 20 s rest`; I = rep(n, `- 200mtr ${iSwim(s.css)}`, "- Rest 20s"); }
  } else if (kind === "endurance") {
    title = phase === "peak" ? "Swim: race rehearsal" : "Swim: endurance";
    if (phase === "peak") {
      set = `1900 m continuous at ${swimPace(s, rp)} (sight every 6–8 strokes)${main > 1900 ? `, then ${r100(main - 1900)} m easy pull` : ""}`;
      I = [`- 1900mtr ${iSwim(s.css + rp)}`, ...(main > 1900 ? [`- Pull ${r100(main - 1900)}mtr ${iSwim(s.css + 12)}`] : [])];
    } else { const n = Math.max(2, Math.round(main / 400)); set = `${n} × 400 m at ${swimPace(s, 6)}, 30 s rest (last one with pull buoy)`; I = rep(n, `- 400mtr ${iSwim(s.css + 6)}`, "- Rest 30s"); }
  } else {
    title = "Swim: easy aerobic";
    set = `${r100(main)} m steady at ${swimPace(s, 10)}, mix in backstroke and pull`;
    I = [`- ${r100(main)}mtr ${iSwim(s.css + 10)}`];
  }
  const lines = [`Warm up: ${wu} m easy`, `Drills: ${drills / 50} × 50 m (catch-up, fist, 6-kick switch)`, `Main: ${set}`, `Cool down: ${cd} m easy`];
  if (phase === "peak" || (phase === "build" && p > 0.5)) lines.push("Open water when you can: practise sighting and your wetsuit.");
  const icu = ["Warmup", `- ${wu}mtr ${iSwim(s.css + 15)}`, "", "Drills", `- Drills ${drills}mtr ${iSwim(s.css + 20)}`, "", "Main set", ...I, "", "Cooldown", `- ${cd}mtr ${iSwim(s.css + 15)}`];
  return { sport: "swim", title, minutes: r5(total / 100 * (s.css + 12) / 60), summary: km(total), lines, icu: icuText(icu) };
}

function bikeSession(s, kind, phase, p, light) {
  const f = light ? 0.7 : 1;
  const L = [];
  let title, min, I;
  const E = "endurance";
  const st = (m, z, cue = "") => `- ${cue}${Math.round(m)}m ${iBike(z, s)}`;
  const WU = ["Warmup", "- 15m ramp 55-75%", ""], CD = ["", "Cooldown", "- 10m 50%"];
  const indoor = "Indoor: hold the watts. Outdoor: ride by heart rate.";
  if (kind === "quality") {
    if (phase === "base") {
      const reps = 3, len = light ? 8 : Math.round(lerp(10, 18, p));
      title = "Bike: sweet spot"; min = r5(30 + reps * len + (reps - 1) * 5);
      L.push(`Warm up 15 min, building to ${bt(s, E)}`, `${reps} × ${len} min at ${bt(s, "sweet")}, 5 min easy between`, "Cool down 10 min easy");
      I = [...WU, ...rep(reps, st(len, "sweet"), st(5, 55)), ...CD];
    } else if (phase === "build") {
      const [reps, len] = light ? [2, 10] : p < 0.5 ? [3, 12] : [2, 20];
      title = "Bike: threshold"; min = r5(30 + reps * len + (reps - 1) * 6);
      L.push(`Warm up 15 min with 3 × 1 min high cadence`, `${reps} × ${len} min at ${bt(s, "threshold")}, 6 min easy between`, "Cool down 10 min easy");
      I = [...WU, ...rep(reps, st(len, "threshold"), st(6, 55)), ...CD];
    } else if (phase === "peak") {
      const reps = light ? 4 : p < 0.5 ? 5 : 6;
      title = "Bike: VO₂ intervals"; min = r5(30 + reps * 8);
      L.push("Warm up 15 min", `${reps} × 4 min at ${Math.round(s.ftp * 1.06)}–${Math.round(s.ftp * 1.15)} W (106–115% FTP), 4 min easy between. HR lags here: go by power or effort 9/10`, "Cool down 10 min easy");
      I = [...WU, ...rep(reps, st(4, "vo2"), st(4, 55)), ...CD];
    } else {
      title = "Bike: race-pace openers"; min = 60;
      L.push("Warm up 15 min", `3 × 8 min at 70.3 power ${bt(s, "race")}, 4 min easy`, "Cool down 10 min");
      I = [...WU, ...rep(3, st(8, "race"), st(4, 55)), ...CD];
    }
    min = stepMinutes(I); // the steps decide the length
  } else if (kind === "mid") {
    if (phase === "build") {
      title = "Bike: tempo"; min = r5(lerp(60, 75, p) * f);
      const len = Math.min(Math.round(lerp(15, 20, p)), Math.floor((min - 20) / 2));
      const easy = min - 2 * len - 10; // around the tempo blocks, each followed by 5 min easy
      L.push(`${min} min at ${bt(s, E)} with 2 × ${len} min tempo at ${bt(s, "tempo")}, 5 min easy after each`);
      I = [st(Math.ceil(easy / 2), E), ...rep(2, st(len, "tempo"), st(5, 60)), st(Math.floor(easy / 2), E)];
    } else if (phase === "peak") {
      title = "Bike: endurance + race pace"; min = 60;
      L.push(`60 min at ${bt(s, E)}`, `Include 3 × 10 min at 70.3 power ${bt(s, "race")}`);
      I = [st(10, E), ...rep(3, st(10, "race"), st(5, E)), st(5, E)];
    } else if (phase === "taper") {
      title = "Bike: easy spin"; min = 45;
      L.push(`45 min at ${bt(s, E)} with 4 × 1 min brisk`);
      I = [st(10, E), ...rep(4, st(1, 90), st(4, E)), st(15, E)];
    } else {
      title = "Bike: endurance"; min = r5(lerp(60, 75, p) * f);
      L.push(`${min} min at ${bt(s, E)}, cadence 85–95`);
      I = [`- ${min}m ${iBike(E, s)} 85-95rpm`];
    }
  } else { // long
    const around = (main, gap, reps, len, z) => { const rest = min - main; const a = Math.round(rest / 2 / 5) * 5; return [st(a, E), ...rep(reps, st(len, z), st(gap, E)), st(rest - a, E)]; };
    if (phase === "base") {
      min = r5(lerp(90, 135, p) * f); title = "Long ride";
      L.push(`${Math.floor(min / 60)} h ${min % 60 ? (min % 60) + " min" : ""} at ${bt(s, E)}`.replace(" h  at", " h at"));
      I = [st(min, E)];
      if (p > 0.6 && !light) { L.push(`In the middle: 3 × 10 min tempo at ${bt(s, "tempo")}`); I = around(45, 5, 3, 10, "tempo"); }
    } else if (phase === "build") {
      min = r5(lerp(150, 195, p) * f); title = "Long ride with race pace";
      const [reps, len] = light ? [2, 15] : p < 0.5 ? [2, 20] : [3, 25];
      L.push(`${min} min at ${bt(s, E)}`, `Include ${reps} × ${len} min at 70.3 power ${bt(s, "race")}`);
      I = around(reps * (len + 10), 10, reps, len, "race");
    } else if (phase === "peak") {
      min = light ? 150 : p < 0.5 ? 180 : 195; title = "Long ride: race rehearsal";
      const len = light ? 30 : p < 0.5 ? 40 : 45;
      L.push(`${min} min, with 2 × ${len} min at 70.3 power ${bt(s, "race")}`, "Practise race fuelling: 60–90 g carbs an hour, drink to thirst");
      I = around(2 * (len + 15), 15, 2, len, "race");
    } else {
      min = 120; title = "Long ride: easy";
      L.push(`120 min at ${bt(s, E)} with 30 min at 70.3 power ${bt(s, "race")}`);
      I = [st(45, E), st(30, "race"), st(45, E)];
    }
  }
  L.push(indoor);
  return { sport: "bike", title, minutes: min, summary: `${Math.floor(min / 60) ? Math.floor(min / 60) + " h " : ""}${min % 60 ? (min % 60) + " min" : ""}`.trim(), lines: L, icu: icuText(I) };
}

function brickSession(s, paces, phase, p, light) {
  if (phase === "base") return null;
  const min = phase === "taper" ? 15 : light ? 10 : phase === "build" ? r5(lerp(15, 25, p)) : 30;
  const race = phase === "peak" && !light;
  const r = race ? runRace(s) : paces.easy;
  const target = race ? `70.3 run pace ${range(r)} · ${runHR(s, "race")}` : `easy ${range(r)} · ${runHR(s, "easy")}`;
  return {
    sport: "brick", title: "Brick run", minutes: min, summary: `${min} min off the bike`,
    lines: ["Straight off the bike: shoes on, out the door within 5 minutes", `${min} min at ${target}`, "Short quick steps for the first 5 minutes while your legs come back"],
    icu: `- ${min}m ${iRun(r)}`,
  };
}

function strengthSession(phase, which) {
  if (phase === "base") {
    return which === "A"
      ? { sport: "strength", title: "Strength A", minutes: 45, summary: "45 min", lines: ["Back squat or goblet squat 4 × 6", "Romanian deadlift 3 × 8", "Bulgarian split squat 3 × 8 each", "Single-leg calf raise 3 × 12", "Dead bug 3 × 10", "Lift after the morning session; leave 2 reps in the tank"] }
      : { sport: "strength", title: "Strength B", minutes: 40, summary: "40 min", lines: ["Trap-bar deadlift 4 × 5", "Pull-ups or rows 4 × 8", "Push-ups 3 × 12", "Step-ups 3 × 8 each", "Copenhagen plank 3 × 20 s each", "Band pull-aparts and face pulls 2 × 15"] };
  }
  if (phase === "build") return { sport: "strength", title: "Strength: maintain", minutes: 30, summary: "30 min", lines: ["Squat 3 × 5 (heavy, quick)", "Romanian deadlift 3 × 6", "Single-leg calf raise 3 × 12", "Pull-ups or rows 3 × 8", "Side plank 3 × 30 s each"] };
  return { sport: "strength", title: "Strength: light", minutes: 25, summary: "25 min", lines: ["Goblet squat 2 × 8", "Single-leg RDL 2 × 8 each", "Calf raises 2 × 15", "Core circuit 10 min", "Nothing that leaves you sore"] };
}

function raceWeek(s, paces, mon, raceDate) {
  const out = [];
  const add = (date, slot, x) => out.push({ ...x, id: `${date}:${slot}`, date, slot });
  const rr = runRace(s), rp = swimRace(s), m = s._race.target;
  const st = (min, z) => `- ${min}m ${iBike(z, s)}`;
  add(addDays(mon, 1), "bike", { sport: "bike", title: "Bike: openers", minutes: 45, summary: "45 min", lines: ["Warm up 15 min", `3 × 3 min at 70.3 power ${bt(s, "race")}, 3 min easy`, "Easy to finish. Check the bike over afterwards"],
    icu: icuText(["Warmup", "- 15m ramp 55-75%", ...rep(3, st(3, "race"), st(3, 55)), st(12, "endurance")]) });
  add(addDays(mon, 2), "swim", { sport: "swim", title: "Swim: sharpen", minutes: 30, summary: "1.5 km", lines: ["400 m easy", `4 × 100 m at ${swimPace(s, rp)}, 20 s rest`, "Rest easy"],
    icu: icuText([`- 400mtr ${iSwim(s.css + 15)}`, ...rep(4, `- 100mtr ${iSwim(s.css + rp)}`, "- Rest 20s"), `- 200mtr ${iSwim(s.css + 15)}`]) });
  add(addDays(mon, 2), "run", { sport: "run", title: "Run: openers", minutes: 25, summary: "25 min", lines: [`20 min easy ${range(paces.easy)}`, `4 × 1 min at 70.3 run pace ${range(rr)}`],
    icu: icuText([`- 20m ${iRun(paces.easy)}`, ...rep(4, `- 1m ${iRun(rr)}`, `- 1m ${iRun(paces.easy)}`)]) });
  add(addDays(mon, 3), "bike", { sport: "bike", title: "Bike: short spin", minutes: 30, summary: "30 min", lines: [`30 min easy with 2 × 2 min at ${bt(s, "race")}`],
    icu: icuText([st(10, "endurance"), ...rep(2, st(2, "race"), st(3, "endurance")), st(10, "endurance")]) });
  add(addDays(mon, 4), "swim", { sport: "swim", title: "Swim: easy", minutes: 20, summary: "20 min", lines: ["20 min easy, open water in your wetsuit if you can"], icu: `- 20m ${iSwim(s.css + 15)}` });
  add(addDays(mon, 5), "shake", { sport: "brick", title: "Shakeout + bike check-in", minutes: 30, summary: "30 min", lines: ["20 min easy ride with 3 × 30 s fast", "10 min jog with 3 strides", "Rack the bike, walk swim exit → T1 → bike out → T2 → run out"] });
  const hms = (sec) => `${Math.floor(sec / 3600)}:${String(Math.floor(sec / 60) % 60).padStart(2, "0")}`;
  add(raceDate, "race", {
    sport: "race", title: s.raceName, minutes: Math.round(m.total / 60), summary: "1.9 km · 90 km · 21.1 km",
    lines: [
      `Swim 1.9 km: settle into ${swimPace(s, rp)}, sight often (about ${Math.round(m.swim / 60)} min)`,
      `Bike 90 km: ${bt(s, "race")}. Hold back the first 20 minutes (about ${hms(m.bike)})`,
      "Fuel 60–90 g carbs an hour on the bike, start in the first 15 minutes",
      `Run 21.1 km: first 5 km at ${pace(rr.slow)}/km or slower, then ${range(rr)} · ${runHR(s, "race")} (about ${hms(m.run)})`,
      "Walk the aid stations if you need to. Last 5 km: whatever's left",
    ],
  });
  return out;
}

// ---------- the whole plan ----------
export async function buildTriPlan(settings) {
  const runs = await engineRuns(settings);
  const race = raceModel(settings, runs.predicted);
  const s = { ...settings, _race: race };
  const byDate = new Map(runs.workouts.map((w) => [w.date, w]));
  const first = mondayOf(s.startDate), raceMon = mondayOf(s.raceDate);
  const total = daysBetween(first, raceMon) / 7 + 1;
  const weeks = [];
  for (let i = 0; i < total; i++) {
    const mon = addDays(first, i * 7);
    const { phase, pos, len } = phaseFor(i, total);
    const light = (phase === "base" || phase === "build") && pos % 4 === 3;
    const p = len > 1 ? pos / (len - 1) : 1;
    const sessions = [];
    if (phase === "race") sessions.push(...raceWeek(s, runs.paces, mon, s.raceDate));
    else {
      const add = (dow, slot, x) => { if (!x) return; const date = addDays(mon, dow - 1); sessions.push({ ...x, id: `${date}:${slot}`, date, slot }); };
      const run = (dow) => { const w = byDate.get(addDays(mon, dow - 1)); if (w && w.kind !== "race") add(dow, "run", runSession(s, w, runs.paces)); };
      add(2, "bike", bikeSession(s, "quality", phase, p, light));
      if (phase !== "taper") add(2, "lift", strengthSession(phase, "A"));
      add(3, "swim", swimSession(s, "tech", phase, p, light));
      run(3);
      add(4, "bike", bikeSession(s, "mid", phase, p, light));
      run(4);
      add(5, "swim", swimSession(s, "endurance", phase, p, light));
      if (phase === "base") add(5, "lift", strengthSession(phase, "B"));
      add(6, "bike", bikeSession(s, "long", phase, p, light));
      add(6, "brick", brickSession(s, runs.paces, phase, p, light));
      run(7);
      if (phase === "base" || phase === "build") add(7, "swim", { ...swimSession(s, "easy", phase, p, light), optional: true });
    }
    weeks.push({ index: i, monday: mon, phase, light, sessions });
  }
  return { weeks, paces: runs.paces, predictedHalf: runs.predicted, race, totalWeeks: total };
}
