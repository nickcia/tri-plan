// intervals.icu: read your numbers, and put the next two weeks of sessions on your intervals.icu calendar
// (intervals.icu then sends them to Garmin if "Upload planned workouts" is on there).
// The API key stays on this phone; calls go straight from the phone to intervals.icu.

const BASE = "https://intervals.icu/api/v1/athlete/0"; // 0 = the athlete the key belongs to

async function api(key, path, opts = {}) {
  const r = await fetch(BASE + path, {
    ...opts,
    headers: { Authorization: "Basic " + btoa("API_KEY:" + key.trim()), ...(opts.body ? { "Content-Type": "application/json" } : {}) },
  });
  if (r.status === 401 || r.status === 403) throw new Error("intervals.icu didn't accept that API key");
  if (!r.ok) throw new Error(`intervals.icu answered ${r.status}${r.status >= 500 ? ", try again later" : ""}`);
  const text = await r.text();
  return text ? JSON.parse(text) : null;
}

const isoDay = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; // local
const daysAgo = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return isoDay(d); };
const RUN_TYPES = new Set(["Run", "VirtualRun", "TrailRun"]);
const STANDARD = [[5000, 5000], [10000, 10000], [21097, 21097.5]]; // curve distance → race distance for the engine

// Reads FTP, threshold heart rates and paces, weight, recent running volume and your best recent run effort.
// Returns only what intervals.icu actually has, as a settings patch, plus notes for the screen.
export async function importNumbers(key) {
  const athlete = await api(key, "");
  const sport = (t) => athlete.sportSettings?.find((x) => x.types?.includes(t));
  const ride = sport("Ride"), run = sport("Run"), swim = sport("Swim");
  const patch = {}, from = {};
  const ftp = ride?.indoor_ftp || ride?.ftp;
  if (ftp > 0) { patch.ftp = ftp; from.ftp = ride?.indoor_ftp ? "indoor FTP" : "FTP"; }
  if (ride?.lthr > 0) patch.bikeLthr = ride.lthr;
  if (run?.lthr > 0) patch.runLthr = run.lthr;
  if (swim?.threshold_pace > 0) patch.css = Math.round(100 / swim.threshold_pace);
  const kg = athlete.icu_weight || athlete.weight;
  if (kg > 30) patch.weightKg = Math.round(kg * 10) / 10;

  // Running volume: average of the last 4 weeks, longest run in the last 8
  try {
    const acts = await api(key, `/activities?oldest=${daysAgo(56)}&newest=${daysAgo(0)}`);
    const runs = (acts ?? []).filter((a) => RUN_TYPES.has(a.type) && a.distance > 0);
    if (runs.length) {
      const cut = daysAgo(28);
      patch.weeklyRunKm = Math.round(runs.filter((a) => a.start_date_local.slice(0, 10) >= cut).reduce((s, a) => s + a.distance, 0) / 4 / 100) / 10;
      patch.longestRunKm = Math.round(Math.max(...runs.map((a) => a.distance)) / 100) / 10;
    }
  } catch {}

  // Run fitness: the best 5K, 10K or half effort of the last 90 days that predicts the fastest half marathon
  try {
    const res = await api(key, "/pace-curves.json?type=Run&curves=90d");
    const c = (res?.list ?? res)?.[0];
    let best = null;
    for (const [d, race] of STANDARD) {
      const i = c?.distance?.findIndex((x) => x >= d * 0.995 && x <= d * 1.02);
      if (i == null || i < 0 || !(c.values[i] > 0)) continue;
      const t = c.values[i] * (race / c.distance[i]);
      const half = t * (21097.5 / race) ** 1.06;
      if (!best || half < best.half) best = { half, race: { distanceMeters: race, timeSeconds: Math.round(t), date: daysAgo(0) } };
    }
    if (best) { patch.recentRace = best.race; from.recentRace = "best effort, last 90 days"; }
  } catch {}
  // No efforts on file: a 10K at threshold pace is a fair stand-in
  if (!patch.recentRace && run?.threshold_pace > 0) {
    patch.recentRace = { distanceMeters: 10000, timeSeconds: Math.round(10000 / run.threshold_pace), date: daysAgo(0) };
    from.recentRace = "threshold pace";
  }
  return { patch, from, garmin: !!athlete.icu_garmin_upload_workouts, garminLinked: !!athlete.icu_garmin_training || !!athlete.icu_garmin_health };
}

// ---------- sending workouts ----------
const TYPE = { swim: "Swim", bike: "Ride", run: "Run", brick: "Run", strength: "WeightTraining" };

export function eventFor(x, date) {
  const notes = x.lines.join("\n");
  if (x.sport === "race") return { category: "NOTE", name: x.title, start_date_local: `${date}T00:00:00`, description: notes, external_id: "tri:" + x.id };
  return {
    category: "WORKOUT", type: TYPE[x.sport] ?? "Workout", name: x.title + (x.optional ? " (optional)" : ""),
    start_date_local: `${date}T00:00:00`, moving_time: x.minutes * 60,
    // Steps first (intervals.icu builds the structured workout from them), then the notes
    description: x.icu ? `${x.icu}\n\n${notes}` : notes,
    external_id: "tri:" + x.id,
  };
}

// state: { sent: { externalId: { hash, id } } }. Deletes what changed or left the window, then creates the rest.
// Nothing is sent when nothing changed, so opening the app doesn't call intervals.icu.
export async function syncWorkouts(key, wanted, state) {
  const sent = { ...(state.sent ?? {}) };
  const next = new Map(wanted.map((e) => [e.external_id, { e, hash: JSON.stringify(e) }]));
  const doomed = [], create = [];
  for (const [ext, old] of Object.entries(sent)) {
    const n = next.get(ext);
    if (!n || n.hash !== old.hash) doomed.push(old.id ? { id: old.id, external_id: ext } : { external_id: ext });
  }
  for (const [ext, n] of next) if (sent[ext]?.hash !== n.hash) create.push(n);
  if (!doomed.length && !create.length) return { state, created: 0, removed: 0 };
  if (doomed.length) {
    await api(key, "/events/bulk-delete", { method: "PUT", body: JSON.stringify(doomed) });
    for (const d of doomed) delete sent[d.external_id];
  }
  if (create.length) {
    const made = await api(key, "/events/bulk?upsert=true", { method: "POST", body: JSON.stringify(create.map((c) => c.e)) });
    const ids = new Map((made ?? []).map((m) => [m.external_id, m.id]));
    for (const c of create) sent[c.e.external_id] = { hash: c.hash, id: ids.get(c.e.external_id) };
    // Workouts whose steps intervals.icu couldn't read arrive as plain notes: count them so the app can say so
    const flat = (made ?? []).filter((m) => m.category === "WORKOUT" && m.type !== "WeightTraining" && !m.workout_doc?.steps?.length).length;
    return { state: { ...state, sent }, created: create.length, removed: doomed.filter((d) => !next.has(d.external_id)).length, flat };
  }
  return { state: { ...state, sent }, created: 0, removed: doomed.length };
}

// ---------- finished workouts ----------
// What you actually did (Garmin → intervals.icu), so the plan can tick sessions off on its own.
const SPORT = {
  Swim: "swim", OpenWaterSwim: "swim",
  Ride: "bike", VirtualRide: "bike", GravelRide: "bike", MountainBikeRide: "bike", EBikeRide: "bike", TrackRide: "bike",
  Run: "run", VirtualRun: "run", TrailRun: "run", TrackRun: "run",
  WeightTraining: "strength", Workout: "strength",
};
export async function recentActivities(key, days = 7) {
  const acts = await api(key, `/activities?oldest=${daysAgo(days)}&newest=${daysAgo(0)}`);
  return (acts ?? [])
    .filter((a) => SPORT[a.type] && a.start_date_local)
    .map((a) => ({ id: String(a.id), sport: SPORT[a.type], date: a.start_date_local.slice(0, 10), sec: a.moving_time || a.elapsed_time || 0, km: (a.distance || 0) / 1000 }));
}
