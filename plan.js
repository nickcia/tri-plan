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
  raceName: "IRONMAN 70.3 Muskoka",
  raceDate: "2027-07-18",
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

// ---------- targets ----------
function bikeTarget(s, lo, hi, hrLo, hrHi) {
  return `${Math.round(s.ftp * lo / 100)}–${Math.round(s.ftp * hi / 100)} W (${lo}–${hi}% FTP) · HR ${Math.round(s.bikeLthr * hrLo / 100)}–${Math.round(s.bikeLthr * hrHi / 100)}`;
}
const BIKE = {
  easy: [55, 65, 75, 81], endurance: [65, 75, 81, 89], tempo: [76, 87, 90, 93], race: [75, 82, 88, 92],
  sweet: [88, 93, 93, 97], threshold: [95, 100, 98, 102], vo2: [106, 115, 100, 106],
};
const bt = (s, z) => bikeTarget(s, ...BIKE[z]);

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
  return `${goal} ${ZONE_NAMES[z] ?? z} ${range(st.target.range)}${z === "stride" || z === "repetition" ? "" : " · " + runHR(s, z)}`;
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

function runSession(s, w) {
  w = trimRun(w);
  const lines = [];
  if (w.warmup) lines.push("Warm up: " + stepText(s, w.warmup));
  for (const b of w.blocks) {
    const inner = b.steps.map((x) => stepText(s, x.step)).join(", then ");
    lines.push(b.iterations > 1 ? `${b.iterations} × (${inner})` : inner[0].toUpperCase() + inner.slice(1));
  }
  if (w.cooldown) lines.push("Cool down: " + stepText(s, w.cooldown));
  return {
    sport: "run", title: RUN_TITLES[w.kind] ?? "Run", minutes: Math.round(runSeconds(w) / 60),
    summary: km(runMeters(w)), lines,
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
  let title, set;
  if (kind === "tech") {
    if (phase === "base") { title = "Swim: technique + CSS"; const n = Math.round(main / 100); set = `${n} × 100 m at ${swimPace(s, 3)}, 15 s rest`; }
    else if (phase === "peak") { title = "Swim: race pace"; const n = Math.max(2, Math.round(main / 500)); set = `${n} × 500 m at 70.3 pace ${swimPace(s, 4)}, 30 s rest`; }
    else { title = "Swim: CSS"; const n = Math.round(main / 200); set = `${n} × 200 m at CSS ${swimPace(s, 0)}, 20 s rest`; }
  } else if (kind === "endurance") {
    title = phase === "peak" ? "Swim: race rehearsal" : "Swim: endurance";
    if (phase === "peak") set = `1900 m continuous at ${swimPace(s, 4)} (sight every 6–8 strokes)${main > 1900 ? `, then ${r100(main - 1900)} m easy pull` : ""}`;
    else { const n = Math.max(2, Math.round(main / 400)); set = `${n} × 400 m at ${swimPace(s, 6)}, 30 s rest (last one with pull buoy)`; }
  } else {
    title = "Swim: easy aerobic";
    set = `${r100(main)} m steady at ${swimPace(s, 10)}, mix in backstroke and pull`;
  }
  const lines = [`Warm up: ${wu} m easy`, `Drills: ${drills / 50} × 50 m (catch-up, fist, 6-kick switch)`, `Main: ${set}`, `Cool down: ${cd} m easy`];
  if (phase === "peak" || (phase === "build" && p > 0.5)) lines.push("Open water when you can: practise sighting and your wetsuit.");
  return { sport: "swim", title, minutes: r5(total / 100 * (s.css + 12) / 60), summary: km(total), lines };
}

function bikeSession(s, kind, phase, p, light) {
  const f = light ? 0.7 : 1;
  const L = [];
  let title, min;
  const indoor = "Indoor: hold the watts. Outdoor: ride by heart rate.";
  if (kind === "quality") {
    if (phase === "base") {
      const reps = 3, len = light ? 8 : Math.round(lerp(10, 18, p));
      title = "Bike: sweet spot"; min = r5(30 + reps * len + (reps - 1) * 5);
      L.push(`Warm up 15 min, building to ${bt(s, "endurance")}`, `${reps} × ${len} min at ${bt(s, "sweet")}, 5 min easy between`, "Cool down 10 min easy");
    } else if (phase === "build") {
      const [reps, len] = light ? [2, 10] : p < 0.5 ? [3, 12] : [2, 20];
      title = "Bike: threshold"; min = r5(30 + reps * len + (reps - 1) * 6);
      L.push(`Warm up 15 min with 3 × 1 min high cadence`, `${reps} × ${len} min at ${bt(s, "threshold")}, 6 min easy between`, "Cool down 10 min easy");
    } else if (phase === "peak") {
      const reps = light ? 4 : p < 0.5 ? 5 : 6;
      title = "Bike: VO₂ intervals"; min = r5(30 + reps * 8);
      L.push("Warm up 15 min", `${reps} × 4 min at ${Math.round(s.ftp * 1.06)}–${Math.round(s.ftp * 1.15)} W (106–115% FTP), 4 min easy between. HR lags here: go by power or effort 9/10`, "Cool down 10 min easy");
    } else {
      title = "Bike: race-pace openers"; min = 60;
      L.push("Warm up 15 min", `3 × 8 min at 70.3 power ${bt(s, "race")}, 4 min easy`, "Cool down 10 min");
    }
  } else if (kind === "mid") {
    if (phase === "build") {
      const len = Math.round(lerp(15, 20, p));
      title = "Bike: tempo"; min = r5(lerp(60, 75, p) * f);
      L.push(`${min - 2 * len - 5} min at ${bt(s, "endurance")} with 2 × ${len} min tempo at ${bt(s, "tempo")}, 5 min easy between`);
    } else if (phase === "peak") {
      title = "Bike: endurance + race pace"; min = 60;
      L.push(`60 min at ${bt(s, "endurance")}`, `Include 3 × 10 min at 70.3 power ${bt(s, "race")}`);
    } else if (phase === "taper") {
      title = "Bike: easy spin"; min = 45;
      L.push(`45 min at ${bt(s, "endurance")} with 4 × 1 min brisk`);
    } else {
      title = "Bike: endurance"; min = r5(lerp(60, 75, p) * f);
      L.push(`${min} min at ${bt(s, "endurance")}, cadence 85–95`);
    }
  } else { // long
    if (phase === "base") {
      min = r5(lerp(90, 135, p) * f); title = "Long ride";
      L.push(`${Math.floor(min / 60)} h ${min % 60 ? (min % 60) + " min" : ""} at ${bt(s, "endurance")}`.replace(" h  at", " h at"));
      if (p > 0.6 && !light) L.push(`In the middle: 3 × 10 min tempo at ${bt(s, "tempo")}`);
    } else if (phase === "build") {
      min = r5(lerp(150, 195, p) * f); title = "Long ride with race pace";
      const [reps, len] = light ? [2, 15] : p < 0.5 ? [2, 20] : [3, 25];
      L.push(`${min} min at ${bt(s, "endurance")}`, `Include ${reps} × ${len} min at 70.3 power ${bt(s, "race")}`);
    } else if (phase === "peak") {
      min = light ? 150 : p < 0.5 ? 180 : 195; title = "Long ride: race rehearsal";
      const len = light ? 30 : p < 0.5 ? 40 : 45;
      L.push(`${min} min, with 2 × ${len} min at 70.3 power ${bt(s, "race")}`, "Practise race fuelling: 60–90 g carbs an hour, drink to thirst");
    } else {
      min = 120; title = "Long ride: easy";
      L.push(`120 min at ${bt(s, "endurance")} with 30 min at 70.3 power ${bt(s, "race")}`);
    }
  }
  L.push(indoor);
  return { sport: "bike", title, minutes: min, summary: `${Math.floor(min / 60) ? Math.floor(min / 60) + " h " : ""}${min % 60 ? (min % 60) + " min" : ""}`.trim(), lines: L };
}

function brickSession(s, paces, phase, p, light) {
  if (phase === "base") return null;
  const min = phase === "taper" ? 15 : light ? 10 : phase === "build" ? r5(lerp(15, 25, p)) : 30;
  const target = phase === "peak" && !light ? `70.3 run pace ${range(paces.marathon)} · ${runHR(s, "marathon")}` : `easy ${range(paces.easy)} · ${runHR(s, "easy")}`;
  return {
    sport: "brick", title: "Brick run", minutes: min, summary: `${min} min off the bike`,
    lines: ["Straight off the bike: shoes on, out the door within 5 minutes", `${min} min at ${target}`, "Short quick steps for the first 5 minutes while your legs come back"],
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
  add(addDays(mon, 1), "bike", { sport: "bike", title: "Bike: openers", minutes: 45, summary: "45 min", lines: ["Warm up 15 min", `3 × 3 min at 70.3 power ${bt(s, "race")}, 3 min easy`, "Easy to finish. Check the bike over afterwards"] });
  add(addDays(mon, 2), "swim", { sport: "swim", title: "Swim: sharpen", minutes: 30, summary: "1.5 km", lines: ["400 m easy", `4 × 100 m at ${swimPace(s, 4)}, 20 s rest`, "Rest easy"] });
  add(addDays(mon, 2), "run", { sport: "run", title: "Run: openers", minutes: 25, summary: "25 min", lines: [`20 min easy ${range(paces.easy)}`, `4 × 1 min at 70.3 run pace ${range(paces.marathon)}`] });
  add(addDays(mon, 3), "bike", { sport: "bike", title: "Bike: short spin", minutes: 30, summary: "30 min", lines: [`30 min easy with 2 × 2 min at ${bt(s, "race")}`] });
  add(addDays(mon, 4), "swim", { sport: "swim", title: "Swim: easy", minutes: 20, summary: "20 min", lines: ["20 min easy, open water in your wetsuit if you can"] });
  add(addDays(mon, 5), "shake", { sport: "brick", title: "Shakeout + bike check-in", minutes: 30, summary: "30 min", lines: ["20 min easy ride with 3 × 30 s fast", "10 min jog with 3 strides", "Rack the bike, walk swim exit → T1 → bike out → T2 → run out"] });
  const tRun = Math.round(paces.marathon.slow * 21.0975 / 60);
  add(raceDate, "race", {
    sport: "race", title: s.raceName, minutes: Math.round(s.css * 19 / 60 + 165 + tRun), summary: "1.9 km · 90 km · 21.1 km",
    lines: [
      `Swim 1.9 km: settle into ${swimPace(s, 4)}, sight often`,
      `Bike 90 km: ${bt(s, "race")}. Hold back the first 20 minutes`,
      "Fuel 60–90 g carbs an hour on the bike, start in the first 15 minutes",
      `Run 21.1 km: first 5 km at ${pace(paces.marathon.slow)}/km or slower, then ${range(paces.marathon)} · ${runHR(s, "marathon")}`,
      "Walk the aid stations if you need to. Last 5 km: whatever's left",
    ],
  });
  return out;
}

// ---------- the whole plan ----------
export async function buildTriPlan(s) {
  const runs = await engineRuns(s);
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
      const run = (dow) => { const w = byDate.get(addDays(mon, dow - 1)); if (w && w.kind !== "race") add(dow, "run", runSession(s, w)); };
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
  return { weeks, paces: runs.paces, predictedHalf: runs.predicted, totalWeeks: total };
}
