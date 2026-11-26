# Wangoz.EV Rules Simulator

A game-style simulator for the Wangoz.EV business rules. It shows one working day in Namakkal (riders booking slots, coming to the hub, taking scooters, delivering, returning) and runs every decision through the rules in `rules/wangoz-ev-rules.md`.

This is a separate tool, not connected to production. It exists to **understand, explain and test the rules**.

| Part | What it does |
|---|---|
| **Simulate** | 3D map of Namakkal (5 main roads, hub, 12 restaurants, 30 delivery areas, the fort, temple, railway), 10 riders, 5 scooters, a day clock with day/night. Tap a rider to follow them and trigger events: breakdown, emergency, accident, late return, forgotten End Ride, cancellation, fine… Every event in the log cites its rule section. |
| **Scenarios** (Simulate → Scenarios) | Pick any rule case and watch it on its own: only the riders and scooters that story needs, with play/pause, previous/next event, "to the end", speed, the live bill, and the rule decisions under each step (click a step to jump to it). It ends with the test's pass/fail checks. Also reachable from **▶ Watch** on every test. |
| **Edit values** | Every §2 value. Saving rewrites the MD (the §2 table **and** every tagged mention in the text), then commits and pushes. |
| **Tests** | 57 rule scenarios covering every rulebook case with a rider-facing outcome. Expected results are formulas over the §2 values, so they keep passing when you change a rate and fail only when behaviour changes. |
| **Rulebook** | The MD rendered, with the live values highlighted and the list of simulator assumptions for undecided rules. |

## Quick start

```bash
go run ./server              # http://localhost:8080 — editor saves, commits and pushes
go run ./server -push=false  # commit only
node tests/run.mjs           # run the rule tests in the terminal (CI-friendly, exit code 1 on failure)
node tools/bundle.mjs        # build dist/wangoz-ev-simulator.html (one file, opens anywhere, read-only)
```

Requirements: Go 1.22+ for the server, Node 18+ for the tests and the bundle. No npm packages.

The 3D view loads Three.js 0.160 from jsDelivr (pinned in the import map in `web/index.html`). Without internet, or without WebGL, the app falls back to the 2D map automatically. The **View** menu on the map switches between *3D · HD* (shadows, bloom), *3D · Lite* (faster, chosen by default on phones) and *2D*, and the browser remembers the choice.

### Put it on GitHub

```bash
gh repo create wangoz-ev-sim --private --source . --push
```

Then in the repo: **Settings → Pages → Source: GitHub Actions**. The workflow in `.github/workflows/pages.yml` publishes a read-only copy for the team on every push, and runs the tests first.

## How the MD and the simulator stay in sync

- The **§2 table is the single source** of every value. The engine reads it at load time.
- Values repeated in the text are wrapped in hidden tags, which GitHub doesn't show:
  ```
  billed at the **in-slot rate (<!--cfg:in_slot_rate_paise_per_km-->₹1.40/km<!--/cfg-->)**
  ```
- When you save in **Edit values**, the table cell and every tag for that key are rewritten, and "Last updated" is set to today. The commit message lists the changes.
- If someone edits a tagged value by hand, the editor warns that the text doesn't match §2 and offers to fix it.
- When you write a new sentence that mentions a §2 value, wrap it the same way. Values inside code blocks or `inline code` can't be tagged (the §11.2 formula and the §5.2 window are written that way).

## Changing a rule or adding a feature

The editor only changes **values**. Logic changes happen in code, together with the MD:

1. Update the rule text in `rules/wangoz-ev-rules.md` (and the §2 table if a new value is needed).
2. Change the logic in `web/js/engine.js`. Billing is the `Trip` class; warnings, unlock checks, settlement and the booking pool are plain functions below it.
3. If the game should show it, wire it into `web/js/sim.js`, and add a button in `actionsHtml()` in `web/js/app.js`.
4. Add or adjust a scenario in `web/js/scenarios.js` (give it a one-line `story`), then run `node tests/run.mjs`. It automatically appears in Simulate → Scenarios. If it uses a new event type, add it to `compileRider` in `testrunner.js` and a plain-words line to `describe()` in `replay.js`.
5. Bump the version line in the MD.

If you resolve one of the open items below, remove its assumption from `ASSUMPTIONS` in `engine.js` and update the code.

## Where the rulebook is undecided (simulator assumptions)

These show as yellow **undecided** badges in the event log:

| Id | Rule | Assumption |
|---|---|---|
| A1 | §4.3 / §21.2 | After the cancellation grace, flat overtime km rate until return (no per-minute phase), as currently written |
| A2 | §10.2 / §21.3 | 4th+ early cancellation → Wangoz warning (Both if an EV was reserved) |
| A3 | §8.3 / §21.4 | Auto-ended trips close immediately; staff collect the key on their next round |
| A4 | §10.1 | "Crossing the limit" = the warning that takes the month above the limit (3rd when limit is 2) |
| A5 | §12.1 | Insurance excess = ₹2,000 (not in the rulebook) |
| A6 | §5.1 / P3 | Battery % checks skipped |
| A7 | §4.1 / §3.1 | A 3+ rider's spot stays taken during their break |
| A8 | §9.2 | Returning deadline buffer fixed at 15 min |
| A9 | §10.2 | Cancellation warning window fixed at 2 h |
| A10 | §2.3 | No GST |
| A11 | §3.5 | Rider waiting at the hub with no scooter physically free → reservation expires without a warning |
| A12 | §8.2 | Photo rejected by staff → billing resumes from the rejection (minutes waiting for staff are not billed) |
| A13 | §1.3 / §3 | Wangoz slots are four day parts (below); "3+ EV slots" means 3 or more of them |

## Rulebook items without a scenario

These are admin or integration processes with no billing, warning or booking outcome to check, so they have no scenario: the HELD reservation TTL (§3.3, no value in §2), unauthorised scooter movement alerts (§12.2), settlement retries and reconciliation (§11.4, §15), rider deactivated mid-trip (§15, plays out like any grace breach), fines for riders who already left (§12.3, manual), licence-expiry reminders (§13), and battery % rules (pending, A6).

## Wangoz slots (day parts)

Wangoz slots are not hourly. The simulator uses four day parts, modelled on the pattern food-delivery platforms like Swiggy use (morning, lunch peak, evening, dinner peak). No midnight slot for now.

| Slot | Time |
|---|---|
| Morning | 08:00 – 11:30 |
| Lunch | 11:30 – 15:30 |
| Evening | 15:30 – 19:00 |
| Night | 19:00 – 23:00 |

Swiggy doesn't publish its slot timings, and third-party guides disagree, so these are a starting point to replace with Wangoz's real slots. Change them in `web/js/slots.js`. Booking, the queue cutoff, early unlock, no-show, breaks, grace, the map and the tests all read this table. Scenario times are written relative to it (e.g. `lunch_end+8`), so the tests keep passing when the times change. Consecutive slots merge into one session; a gap between booked slots is a break.

With 4 slots a day, the default `min_ev_slots_for_direct_reservation` of 3 means a rider needs about 11 hours of EV slots to get a direct reservation.

## Simulation-only inputs (not rules)

Rider speed 22 km/h, 2.4 orders/hour, food prep 4–14 min, ₹35 earnings per order, admin immobilises 45 min after a breach (if stationary), rescue 35 min, repair 60 min. Change them in `SIM_DEFAULTS` in `web/js/sim.js`. Rider profiles (slots, EV choice, booking time, starting warnings) are in `PROFILES`. Random incidents use a seed, so a day replays exactly; **New day** picks a new seed.

The map is traced by eye from Google Maps screenshots, so distances are close to real ones but positions are approximate. Edit `web/js/map.js` to move roads, restaurants or the hub.

## Files

```
rules/wangoz-ev-rules.md   the rulebook (source of truth)
server/main.go             local server: serves the app, saves the MD, git commit/push
web/index.html, css/       the app
web/js/rulesmd.js          parse the §2 table, rewrite table + tags
web/js/slots.js            Wangoz slots (day parts and their times)
web/js/engine.js           the rules as code
web/js/testrunner.js       scenario runner: compiles a scenario into timed steps (formulas over §2 values)
web/js/scenarios.js        the rule tests (also the playable scenarios)
web/js/replay.js           plays one scenario on the map, step by step
web/js/map.js              Namakkal roads, hub, restaurants, areas, routing
web/js/sim.js              the day simulation
web/js/render.js           2D canvas map (fallback)
web/js/render3d.js         3D low-poly map (Three.js from CDN)
web/js/app.js              UI
tests/run.mjs              terminal test runner
tools/bundle.mjs           single-file build
```
