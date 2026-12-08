# Tri

A personal 70.3 training planner. A static web app installed to the iPhone home screen; it works offline and keeps everything on the phone.

- `plan.js` builds the plan: base, build, peak, taper and race week, with swim, bike, run, bricks and strength. Running comes from `engine/` (a copy of the built plan engine wasm and its loader, planned as a half marathon on Wed/Thu/Sun and trimmed to triathlon volume).
- `app.js` is the Today, Week, Plan and Settings screens. Logs, moves and settings live in `localStorage` on the phone; Settings has Export/Import for a backup file.
- `sw.js` caches every file for offline use. **Bump `VERSION` in it after changing any file**, or phones keep the old copy.

Run locally: `python3 -m http.server 8790 --directory .` then http://localhost:8790.
Hosted on GitHub Pages from `main`.

## intervals.icu
Settings → intervals.icu takes your API key (kept on the phone). **Import** reads FTP, threshold heart rates,
CSS, weight, recent running and your best recent run effort. **Send workouts** keeps the next 14 days on your
intervals.icu calendar as structured workouts; turn on Upload planned workouts in intervals.icu's Garmin
settings and they reach the watch.
