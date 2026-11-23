# WANGOZ.EV — Master Domain Rules, Application Flow & Business Logic

**Version:** 3.0 (Phase 1 — Namakkal launch)
**Status:** Finalised except items marked ⏳ PENDING DECISION
**Last updated:** 20 Nov 2026

### Legend
| Tag | Meaning |
|---|---|
| ✅ | Finalised for Phase 1 |
| ⏳ **PENDING DECISION** | Waiting on external input or an open decision (see §19) |
| 🔜 **PHASE 2** | Not built in Phase 1; design so it can be added later (see §20) |
| ❓ **TO CONFIRM** | Small detail inferred from discussion, needs a yes/no (see §21) |

<!-- SIMULATOR NOTE: values wrapped in hidden cfg tags are kept in sync with the §2 table by the Rules editor. Keep the tags when editing prose, and wrap any new mention of a §2 value the same way (see README). -->

All amounts are stored in **paise (`int64`)**. All rates, limits, durations and thresholds below are **admin-configurable** (stored in PostgreSQL, cached in Redis, audit-logged on change). The values given are Phase 1 defaults.

---

## 1. Platform Overview & Phase 1 Scope

### 1.1 Systems
- **Wangoz (core food delivery platform):** rider onboarding and KYC, slot allocation (based on order volume), order dispatch, incentives, weekly salary payouts.
- **Wangoz.EV (EV fleet & telematics platform):** scooter fleet, hub geofence, EV slot reservations and queue, unlock/immobilizer control, GPS/battery monitoring, billing, penalties, settlement to Wangoz payroll.
- **Build order:** Wangoz.EV is built first; the Wangoz-side features it depends on are listed in §16.

### 1.2 Shared identity ✅
- Riders use the same account in both systems.
- The shared key is a **stable `rider_id`**, not the phone number (phone numbers can change or be recycled). The phone number is an attribute that can be updated.

### 1.3 Launch setup ✅
- **City:** Namakkal. **Hubs:** 1 (open-air, ground-level lot).
- **Riders:** full-time Wangoz riders only (approx. 10 hours/day, split slots).
- **Fleet:** 5 scooters initially for ~10 full-time riders, expanded to 10 based on results.
- **Hub distance:** maximum 3 km from the main delivery area.
- **Slot design (Wangoz side):** minimum 1 hour between slot changes; slot changes in non-peak hours.
- **Usage assumption (to be validated with real data):** ~25 orders/day × ~3.5 km average (total distance from rider position to delivery) ≈ 87.5 km + ~6 km hub travel ≈ **95 km/day per rider**.

### 1.4 Phase 1 scope restrictions
- ✅ **Slot-only usage:** a scooter can be unlocked only by a rider holding a valid EV reservation for a Wangoz slot.
- 🔜 **PHASE 2 — Personal use mode:** to be added if scooter utilisation data shows idle capacity. Shown as "Coming Soon" in the Rider App.
- ✅ **No Pause/Lock button in the app.** Riders switch off and lock the scooter manually with the physical key during pickups and drops.
- 🔜 **PHASE 2 — Cross-hub returns:** not in Phase 1, but the data model must be hub-aware from day one (see §1.5).

### 1.5 Design principles for future phases ✅
- `hub_id` on every scooter, reservation, trip, queue entry and config record.
- Trips store **`start_hub_id`** and **`return_hub_id`** separately (equal in Phase 1).
- Tariffs, buffers, geofences and staff assignments are configurable **per hub** (one hub in Phase 1).

### 1.6 Vehicle ⏳ PENDING DECISION
- Planned model: **Komaki X-One Ace** (claimed 150 km range, 2.2 kWh LiFePO4, top speed 50–60 km/h).
- Realistic delivery-use range is estimated at roughly 75–100 km, close to the ~95 km/day requirement.
- Alternative under evaluation: a lower-range **swappable-battery** scooter plus a **battery swap station** in town.
- Needs confirmation from Komaki: real charging time (sources conflict: 3–4 h vs 8 h), real-world range, whether the battery is removable/swappable.
- Because the top speed exceeds 25 km/h, scooters are **registered vehicles**: insurance, number plates and rider driving licences are mandatory (see §13).

---

## 2. Tariff, Pricing & Configurable Values ✅

| Config key | Default | Notes |
|---|---|---|
| `in_slot_rate_paise_per_km` | 140 (₹1.40/km) | In-slot, break (3+ riders) and grace billing |
| `overtime_km_rate_paise_per_km` | 190 (₹1.90/km) | First <!--cfg:overtime_km_phase_minutes-->30 min<!--/cfg--> after grace ends |
| `overtime_km_phase_minutes` | 30 | Duration of the <!--cfg:overtime_km_rate_paise_per_km-->₹1.90/km<!--/cfg--> phase |
| `overtime_time_rate_paise_per_min` | 200 (₹2/min) | **Replaces** the km rate after the <!--cfg:overtime_km_phase_minutes-->30-min<!--/cfg--> phase; runs until the admin immobilises |
| `cancellation_grace_minutes` | 15 | Grace after a mid-day slot cancellation |
| `grace_km_buffer` | 10 km | Added to route distance in all grace stages |
| `grace_time_buffer_minutes` | 15 | Added to route time in all grace stages |
| `hub_idle_autoend_minutes` | 15 | Forgotten End Ride auto-termination |
| `early_unlock_minutes` | 15 | Unlock allowed from slot start − <!--cfg:early_unlock_minutes-->15 min<!--/cfg--> |
| `no_show_minutes` | 30 | Reservation expires at slot start + <!--cfg:no_show_minutes-->30 min<!--/cfg--> (or assignment + <!--cfg:no_show_minutes-->30 min<!--/cfg--> for late assignments) |
| `priority_cutoff_minutes` | 120 | 3+ priority cutoff and queue assignment point |
| `min_ev_slots_for_direct_reservation` | 3 | EV slots per day needed for direct reservation |
| `security_deposit_paise` | 50000 (₹500) | Refundable, collected at EV signup |
| `unpaid_limit_earnings_pct` | 50% | See §11.2 |
| `ev_warning_penalty_paise` | 5000 (₹50) | When an EV-category warning crosses the monthly limit |
| `ev_ban_days` | 7 | EV access ban when the limit is crossed |
| `monthly_warning_limit` | 2 | Combined count, resets monthly |
| `lifetime_block_threshold` | 5 | Block after admin confirmation |
| `free_early_cancellations_per_month` | 3 | Cancellations made more than 2 h before the slot |
| `swap_window_minutes` | 10 | Fault-swap window after unlock |
| `geofence_buffer_m` | 20 | Added to the hub boundary |
| `dispute_window_hours` | 24 | After ride completion |
| `dispute_sla_hours` | 12 | Admin resolution target |
| `rate_change_notice_days` | configurable | Advance notice to riders before a new rate applies |
| `settlement_cutoff` | Sunday 23:59 IST | Configurable day/time |
| `licence_expiry_reminder_days` | 30 | Reminder before licence expiry |
| `breakdown_continue_window_minutes` | 30 | Time to get back online after a breakdown |
| `min_dispatch_soc_pct` | 60% | ⏳ Depends on battery % being readable (§19) |
| `charging_required_soc_pct` | 30% | ⏳ Same dependency |

### 2.1 Rate lock snapshot ✅
All active rates are snapshotted onto the trip at start. Admin changes never alter a running trip.

### 2.2 Rate change notice ✅
Rate changes are announced to riders in advance. The notice period is configurable in the Admin Portal. New rates apply only to trips started after the effective date.

### 2.3 GST ⏳ PENDING DECISION
Whether rates are GST-inclusive or exclusive, the applicable GST rate, and invoice format are pending (to be confirmed with an accountant).

---

## 3. Slot Reservation, Priority & Queue

### 3.1 Pool-based reservation ✅
Booking reserves **one scooter spot** from the hub pool for that slot, not a specific scooter.

```
Available_Pool(hub_id, slot) = Operational_Scooters(hub_id) − Reserved_Spots(hub_id, slot)
```
Excluded from operational: `MAINTENANCE`, `MAINTENANCE_RESCUE`, `CHARGING_REQUIRED`, `IMMOBILIZED_FAULT`, `OFFLINE`.

### 3.2 Who gets a direct reservation ✅
- **3+ EV riders:** riders who book **<!--cfg:min_ev_slots_for_direct_reservation-->3<!--/cfg--> or more slots with the EV option** in a day get a direct reservation, provided they book **before the priority cutoff (slot start − <!--cfg:priority_cutoff_minutes-->2 h<!--/cfg-->)** and a pool spot is available.
- **1–2 EV slot riders:** go **directly into the queue**. They never get a direct reservation.
- **3+ riders booking after the cutoff:** join the standard queue **at the top**.
- **Upgrade:** when a rider reaches <!--cfg:min_ev_slots_for_direct_reservation-->3<!--/cfg--> EV slots, all their queued slots still before the cutoff are converted to direct reservations (if spots are available).
- **Downgrade:** if a cancellation drops a 3+ rider to 2 EV slots, their remaining EV reservations are **released to the queue** and the rider joins the queue for those slots like any 1–2 slot rider.

### 3.3 Booking handshake (Wangoz → Wangoz.EV) ✅
1. Rider books a Wangoz slot with the **EV option**.
2. Wangoz calls `POST /api/v1/reservations/check-and-reserve`.
3. Wangoz.EV creates a **HELD** reservation with a **TTL**. Wangoz must **confirm** it before the TTL expires, otherwise it is released automatically (prevents orphan reservations).
4. Responses: reserved (direct), queued (1–2 slot rider, or pool full), or rejected (e.g. EV ban, licence invalid).
5. If the pool is full, Wangoz offers: wait in the EV queue and book the slot / book without EV / cancel.

### 3.4 Queue assignment ✅
- Queue order: FIFO by booking time (late 3+ riders inserted at the top).
- **Automatic assignment, no accept step** — choosing the EV option at booking is consent.
- At **slot start − <!--cfg:priority_cutoff_minutes-->2 h<!--/cfg-->**, available spots are assigned to the top queued riders, who are notified.
- **Event-driven availability:** whenever a scooter becomes free (cancellation, no-show expiry, early return, repaired, recharged, released reservation), the top queued rider for that slot is assigned and notified, including after the <!--cfg:priority_cutoff_minutes-->2-hour<!--/cfg--> mark.
- **After the slot has started:** the scooter goes to the top queued rider **who has not yet gone online in the Wangoz app** for that slot. Riders already online (working on their own vehicle) are skipped.
- **Late assignment no-show timer:** assignment time + <!--cfg:no_show_minutes-->30 min<!--/cfg-->.
- 🔜 **PHASE 2 — Mid-slot switching:** riders already working on their own vehicle could be assigned a freed EV, with Wangoz routing them an order near the hub so they can switch.

### 3.5 Early unlock & no-show ✅
- Unlock allowed from **slot start − <!--cfg:early_unlock_minutes-->15 min<!--/cfg-->** at the in-slot rate.
- If not unlocked by **slot start + <!--cfg:no_show_minutes-->30 min<!--/cfg-->** (or assignment + <!--cfg:no_show_minutes-->30 min<!--/cfg--> for late assignments), the reservation becomes `EXPIRED_NO_SHOW`, the spot is freed, and the rider gets an **EV warning** (§10).

### 3.6 Cancellation ✅
- Cancelling a Wangoz slot **automatically cancels** its EV reservation (one combined event, one warning at most).
- Warning rules for cancellations are in §10.2.

### 3.7 Slot extension ✅
- Phase 1: extending EV use means **booking an additional Wangoz slot with the EV option** (Wangoz approves).
- ❓ **TO CONFIRM:** the extra slot follows normal booking rules (counts towards 3+ status, merges with consecutive slots, needs a free pool spot).
- 🔜 **PHASE 2 — Personal use extension** (see §1.4).

---

## 4. Custody Between Slots ✅

### 4.1 3+ EV riders
- Keep the same scooter across all their slots that day, including **breaks between split slots**.
- Their slots are merged into one continuous session.
- Kilometres during breaks are billed at the **in-slot rate (<!--cfg:in_slot_rate_paise_per_km-->₹1.40/km<!--/cfg-->)**.
- Grace (§6) applies only after their **last slot of the day**.

### 4.2 1–2 EV slot riders
- Must return the scooter after **each slot + grace**, including when they have a gap before their next slot.
- After grace: overtime ladder (§6.4).

### 4.3 Mid-day cancellation by a 3+ rider
- A **<!--cfg:cancellation_grace_minutes-->15-minute<!--/cfg--> cancellation grace** starts at the moment of cancellation, billed at <!--cfg:in_slot_rate_paise_per_km-->₹1.40/km<!--/cfg-->.
- After that, <!--cfg:overtime_km_rate_paise_per_km-->₹1.90/km<!--/cfg--> until the scooter is returned.
- ❓ **TO CONFIRM:** whether the full overtime ladder (<!--cfg:overtime_km_rate_paise_per_km-->₹1.90/km<!--/cfg--> for <!--cfg:overtime_km_phase_minutes-->30 min<!--/cfg-->, then <!--cfg:overtime_time_rate_paise_per_min-->₹2/min<!--/cfg-->) applies here as in §6.4.

---

## 5. Unlock Flow (QR Scan at Hub)

### 5.1 Vehicle pre-checks ✅
1. `status == AVAILABLE`.
2. Scooter GPS inside **hub geofence + <!--cfg:geofence_buffer_m-->20 m<!--/cfg--> buffer**. **No photo fallback at unlock** — if GPS cannot confirm, the rider picks another scooter or waits.
3. `battery_soc ≥ min_dispatch_soc_pct` — ⏳ PENDING DECISION (depends on whether battery % can be read; see §19).
4. Telemetry online (heartbeat within the last 10 min).

### 5.2 Rider pre-checks ✅
1. Holds a valid reservation for this hub, within `[slot start − 15 min, no-show deadline]`.
2. **Live check with Wangoz** that the slot is still valid.
3. Driving licence verified and not expired.
4. No active EV ban; not blocked.
5. EV terms accepted (§12.4).
6. No other active session.
7. Unpaid balance check (§11.2) — **checked only at unlock, never mid-trip.**

### 5.3 Mobilisation ✅
1. Acquire Redis lock `SETNX lock:vehicle:{vehicle_id}` **with TTL**, plus PostgreSQL `SELECT … FOR UPDATE` (database is the source of truth).
2. Send `MOBILIZE` to LocoNav. ⏳ PENDING DECISION: timeout/retry/confirmation handling (Issue 10, §19).
3. **Hub staff** marks **"Key issued"** in the staff app and hands over the key.
4. **Rider and staff both take photos** of the scooter (front, back, both sides) for cross-checking.
5. Trip becomes `ACTIVE`; rates snapshotted.

### 5.4 Fault swap ✅
- Within **<!--cfg:swap_window_minutes-->10 minutes<!--/cfg--> of unlock**, the rider can report a fault and swap.
- Hub staff verify on the spot.
- **Valid fault:** session closed at **₹0, no warning**; scooter → `MAINTENANCE`; rider unlocks another free scooter.
- **No other scooter free:** rider uses their own vehicle for the current slot and gets **top-of-queue priority for their next slot**.
- **False fault report** (no fault found): **EV warning**.
- No pre-handover staff checklist in Phase 1.

---

## 6. Grace Buffer & Overtime

### 6.1 When grace applies ✅
- 3+ EV riders: after their **last slot of the day**.
- 1–2 EV slot riders: after **each slot**.

### 6.2 Dynamic grace calculation ✅
The grace has **both a km limit and a time limit**; whichever is reached **first** ends it. Billing during grace is the **in-slot rate**.

| Order stage at slot end | km allowance | Time allowance |
|---|---|---|
| Heading to / waiting at the restaurant | rider→restaurant→customer→hub + <!--cfg:grace_km_buffer-->10 km<!--/cfg--> | remaining delivery time + time to hub + <!--cfg:grace_time_buffer_minutes-->15 min<!--/cfg--> |
| Picked up, on the way to the customer | customer route + customer→hub + <!--cfg:grace_km_buffer-->10 km<!--/cfg--> | remaining delivery time + time to hub + <!--cfg:grace_time_buffer_minutes-->15 min<!--/cfg--> |
| Delivered, or no active order | current position→hub + <!--cfg:grace_km_buffer-->10 km<!--/cfg--> | time to hub + <!--cfg:grace_time_buffer_minutes-->15 min<!--/cfg--> |

- Calculated **once at slot end** and kept fixed.
- **Exception — restaurant delay:** if Wangoz reports a revised food-ready time, the time allowance is extended by that delay.
- **No hard cap.**
- Route distances/times computed via OSRM.

### 6.3 Wangoz requirements for grace ✅
- Wangoz stops assigning new orders after the rider's slot ends.
- Wangoz provides: order stage, restaurant and customer coordinates, remaining delivery time (ETA), and revised food-ready time updates.

### 6.4 After grace: overtime ladder ✅
1. Grace breach → **push notification** to the rider, **admin calls** the rider, and the breach counts as an **EV warning**.
2. **First <!--cfg:overtime_km_phase_minutes-->30 minutes<!--/cfg-->:** <!--cfg:overtime_km_rate_paise_per_km-->₹1.90/km<!--/cfg-->.
3. **After <!--cfg:overtime_km_phase_minutes-->30 minutes<!--/cfg-->:** <!--cfg:overtime_time_rate_paise_per_min-->₹2/minute<!--/cfg--> (replaces the km rate).
4. Charging continues **until the admin manually immobilises** the scooter. There is **no cap**.
5. Immobilisation happens **only when the scooter is stationary** (safety rule, §17).

> Operational note: since charges depend on admin response time, an admin must be on duty for late slots.

### 6.5 Push notifications ✅
The rider is notified when grace starts and when it ends.

---

## 7. Distance Calculation (GPS Filter)

### 7.1 Filter gates ✅
1. **Ignition & speed gate:** ignore deltas when `ignition == false` or `speed < 3 km/h`.
2. **15 m jitter gate:** accumulate only after ≥15 m movement from the last billing point.
3. **Glitch clamp:** discard a single anomalous ping with implied speed > 65 km/h.
4. **Road snapping:** OSRM `/match` (Haversine × 1.25 fallback).

### 7.2 GPS gap handling ✅
If pings are missing (weak signal, tracker restart) and the implied speed across the gap is **≤ 65 km/h**, the gap is filled with the **OSRM road-route distance** between the two points instead of being discarded.

### 7.3 Primary distance source ⏳ PENDING DECISION
Decide after buying the device and comparing LocoNav's odometer and our road-snapped distance against the scooter's actual odometer. Until then, compute both and store both on every trip.

### 7.4 Tracker update frequency ⏳ PENDING DECISION
Not published by LocoNav; to be confirmed with them (§19).

### 7.5 Km disputes ✅
- Rider can raise a dispute **within <!--cfg:dispute_window_hours-->24 hours<!--/cfg-->** of ride completion.
- **Admin resolves within <!--cfg:dispute_sla_hours-->12 hours<!--/cfg-->.** If missed → internal alert only; the dispute stays open until resolved.
- Accepted dispute → **credit entry** in the ledger, paid in the **current week's settlement**.
- If the trip was already settled (dispute crosses the cutoff) → credit goes into the **next week's settlement**.

---

## 8. Ending a Ride

### 8.1 Normal End Ride ✅
1. Rider taps **End Ride**. Billing stops **at this moment**.
2. System verifies: inside hub geofence (+<!--cfg:geofence_buffer_m-->20 m<!--/cfg-->), `speed == 0`, `ignition == OFF`.
3. `IMMOBILIZE` sent to LocoNav.
4. Trip goes to **pending staff confirmation**: hub staff marks **"Key received"** and takes return photos; the rider also takes photos.
5. Trip closes after staff confirmation; final cost calculated; immutable ledger debit recorded.
6. Scooter → `AVAILABLE`, or `CHARGING_REQUIRED` if below the threshold (⏳ depends on battery % reading).

### 8.2 GPS can't confirm the hub location ✅
- **Phase 1:** rider submits a photo of the parked scooter; **hub staff** confirm it.
- Billing stops **when the photo is submitted**. If rejected, billing resumes from that point.
- 🔜 **PHASE 2:** Bluetooth beacon at the hub.

### 8.3 Forgotten End Ride — hub idle auto-end ✅
- Trigger: scooter inside the hub geofence, `ignition == OFF`, `speed == 0` for **<!--cfg:hub_idle_autoend_minutes-->15<!--/cfg--> continuous minutes**.
- Applies **only after slot end**: after a 3+ rider's last slot, or after each slot for 1–2 slot riders. **Never during a 3+ rider's break.**
- Billing up to the moment the scooter stopped moving in the hub.
- Rider gets a **notification only** (no warning).
- ❓ **TO CONFIRM:** key collection and staff confirmation flow for auto-ended trips.

---

## 9. Breakdown, Personal Emergency & Accident

### 9.1 Breakdown (vehicle fault) ✅
- Rider reports a breakdown in the app. **Billing stops immediately** — no waiting for admin approval.
- Admin reviews the reason later and arranges rescue. Scooter → `MAINTENANCE_RESCUE`.
- Breakdowns are company maintenance; the rider then chooses:

| Choice | What happens | Warning |
|---|---|---|
| **Continue the slot** | Rider gets **<!--cfg:breakdown_continue_window_minutes-->30 minutes<!--/cfg--> off from orders** (Wangoz pauses assignment) to take a free EV from the hub, or switch to their own vehicle if none is free | None, if back online within <!--cfg:breakdown_continue_window_minutes-->30 min<!--/cfg--> |
| Continue, but not back online after <!--cfg:breakdown_continue_window_minutes-->30 min<!--/cfg--> | Admin notified with full details; admin contacts the rider | **Both** |
| **End the session** | EV session ends **and the Wangoz slot is cancelled** | **Both** |

- **False breakdown** (technician finds no fault): converted to a personal emergency → **Both** warning.

### 9.2 Personal emergency ✅
- Rider ends the session in the app; **billing stops immediately**; the **Wangoz slot also ends**.
- Counts as a **Both** warning.
- If the rider can return the scooter: trip state **"Returning (unbilled)"** until the scooter enters the hub, then it closes automatically.
- Returning deadline: route time to hub + 15 min. If missed → **admin alert only**, no extra charge.
- If the rider cannot return it: admin arranges pickup.

### 9.3 Accident ✅
- Rider reports an accident (photos and location captured).
- **Billing stops at the moment of the report.**
- **Admin reviews first** before any warning or charge decision. If misuse is found, the rider is charged afterwards.
- Damage liability follows §12.1.

### 9.4 Admin force-end ✅
Admin can remotely end any stuck session at the scooter's current location and mark it `MAINTENANCE_RESCUE`.

---

## 10. Warning & Discipline System ✅

### 10.1 Structure
- Warning categories: **EV**, **Wangoz**, **Both**.
- **One combined monthly count** across Wangoz and Wangoz.EV. Limit: **<!--cfg:monthly_warning_limit-->2<!--/cfg--> per month**.
- The **category of the warning that crosses the limit** decides the consequence.
- The consequence applies **only once**, when the limit is first crossed. Later warnings that month only add to the lifetime count.
- **Lifetime count of <!--cfg:lifetime_block_threshold-->5<!--/cfg-->** → rider blocked from the app **after admin confirmation**.

### 10.2 Events that create warnings

| Event | Category |
|---|---|
| Grace breached (late return) | EV |
| EV no-show (did not collect a reserved EV) | EV |
| False fault report at swap | EV |
| Traffic fine (e-challan) | EV |
| Wangoz slot cancelled **within 2 h** of start, no EV booked | Wangoz |
| Wangoz slot cancelled **within 2 h** of start, EV reserved | Both (one warning, not two) |
| Cancellation **more than 2 h** before the slot, beyond <!--cfg:free_early_cancellations_per_month-->3<!--/cfg--> free per month (4th onwards) | ❓ TO CONFIRM (Wangoz / Both) |
| Personal emergency end | Both |
| Breakdown → End session | Both |
| Breakdown → Continue, not back online within <!--cfg:breakdown_continue_window_minutes-->30 min<!--/cfg--> | Both |
| False breakdown | Both |

**No warning:** breakdown with successful continue, valid fault swap, hub idle auto-end, damage incidents (separate count, §12.1).

### 10.3 Consequences when the limit is crossed

| Category of crossing warning | Consequence |
|---|---|
| EV | <!--cfg:ev_warning_penalty_paise-->₹50<!--/cfg--> penalty + <!--cfg:ev_ban_days-->7-day<!--/cfg--> EV ban |
| Wangoz | No incentive for the next day |
| Both | <!--cfg:ev_warning_penalty_paise-->₹50<!--/cfg--> penalty + <!--cfg:ev_ban_days-->7-day<!--/cfg--> EV ban + no incentive next day |

### 10.4 Ownership of the count ✅
- **Wangoz holds the master count** (it owns identity, slots and incentives).
- Wangoz.EV reports EV-category warnings to Wangoz and keeps a **local mirror** so EV bans can be checked instantly at unlock.

---

## 11. Deposit, Unpaid Limit & Settlement

### 11.1 Security deposit ✅
- **<!--cfg:security_deposit_paise-->₹500<!--/cfg--> refundable deposit** collected at EV signup.

### 11.2 Unpaid limit (checked at unlock only) ✅
```
allowed_balance = 50% × current-week unpaid Wangoz earnings + available deposit
Unlock allowed only if unsettled_EV_balance ≤ allowed_balance
```
- The deposit acts as a cushion, so new riders with ₹0 earnings can still start.
- Requires a Wangoz API for the rider's current-week unpaid earnings.

### 11.3 Shortfall (deduction > weekly earnings) ✅
1. Recovered from the **deposit first**.
2. Any remainder is **carried forward** to the next week; **EV access is blocked** until the carried-forward amount is cleared.
3. **Deposit top-up:** deducted from the next Wangoz salary. The rider pays directly only if their Wangoz salary is zero.
4. While a top-up is pending, EV access stays open, but `available deposit` in §11.2 is reduced by the missing amount until restored.

### 11.4 Weekly settlement (Wangoz.EV → Wangoz payroll) ✅
- Cutoff: **<!--cfg:settlement_cutoff-->Sunday 23:59 IST<!--/cfg-->** (configurable).
- Aggregate all `UNBILLED` ledger entries per rider: total km, in-slot km, overtime km, overtime minutes, penalties, fines, damage charges, credits, total deduction.
- **Trip active at the cutoff:** split at the cutoff. Km/time before the cutoff → this week; the rest → next week. In the <!--cfg:overtime_time_rate_paise_per_min-->₹2/min<!--/cfg--> phase, the split is by time.
- Idempotent payload with an `idempotency_key`.
- On `200 OK`: entries marked `SETTLED`; unsettled balance reduced.
- **Failure handling:** automatic retries with the same idempotency key; admin alert after N failures; entries stay `UNBILLED` until confirmed. Balance and unlock checks continue normally.

### 11.5 Ledger ✅
Ledger entries are immutable. Corrections (dispute refunds, reversals) are recorded as **credit entries**.

---

## 12. Damage, Theft, Traffic Fines & Rider Agreement

### 12.1 Damage & accidents ✅
- Insurance: **third-party + own-damage**, held by the company.
- **Separate damage count (not part of the warning system):** each rider gets **1 free rider-caused damage/accident over their lifetime**.
- From the **2nd incident onward:** the rider pays the **insurance excess**; insurance covers the rest. Charged as a ledger debit through settlement (deposit/carry-forward rules apply). **No warning.**
- Damage attribution: rider and staff photos at unlock and return. New damage found at the next unlock is attributed to the previous rider.

### 12.2 Theft ✅
- **Keys:** hub staff hand over the key at unlock and collect it at return (Phase 1).
- **Rider reports theft:** billing stops at the report, admin alerted, live tracking shared with police, admin immobilises the scooter **only when stationary**.
- **Rider liability:** none, if a police complaint (FIR) is filed and the key is returned.
- **Hub security:** CCTV.
- **Unauthorised movement alert (any hour):** if a scooter with no active session moves or leaves the hub geofence → instant admin alert; immobilise once stationary.

### 12.3 Traffic fines (e-challans) ✅
- **Phase 1:** admin checks the government e-challan portal and enters each fine in the Admin Portal; the app matches it to the trip and rider by vehicle and timestamp.
- 🔜 **PHASE 2:** automated lookup through a paid fine-checking service.
- The **rider pays the full fine** (ledger debit, weekly settlement).
- Each fine counts as an **EV warning**.
- Fine during no active session → company responsibility.
- Rider already left the platform → recovered from the deposit if still held; otherwise admin follows up manually.

### 12.4 Rider agreement & consent ✅
Before the first unlock, the rider accepts the EV terms in the app: salary deductions, deposit, penalties, damage liability, fines, warning rules.

### 12.5 Legal entity ⏳ PENDING DECISION
Whether Wangoz.EV is the same company as Wangoz or a separate legal entity. This affects deductions (internal vs inter-company) and who issues invoices to riders.

### 12.6 Invoicing & GST ⏳ PENDING DECISION
See §2.3.

---

## 13. Rider KYC & Driving Licence ✅
- Rider KYC is **reused from Wangoz**.
- Wangoz.EV adds only a **driving licence check**, verified automatically through an online government verification service (e.g. DigiLocker). No extra documents for now.
- EV access **blocked automatically when the licence expires**; reminder sent **<!--cfg:licence_expiry_reminder_days-->30 days<!--/cfg--> before** expiry.

---

## 14. Hub Operations & Staff

### 14.1 Phase 1 ✅
- Hub staff are present **at all times** during operating hours.
- Staff app actions: **Key issued**, **Key received**, unlock/return **photos**, fault verification at swap, **GPS-failure photo confirmation** at End Ride.
- A ride stays pending until staff confirm key and photo, but billing stops at the rider's End Ride tap.

### 14.2 Phase 2 🔜
- Fully automated hub: no human intervention for keys, confirmations or photos (e.g. keyless unlock, Bluetooth beacon).

---

## 15. Rider Lifecycle Events ✅
- **Rider deactivated/blocked in Wangoz during an active EV trip:** normal grace applies; after grace, the admin immobilises the scooter as soon as it is stationary and arranges pickup.
- **Missed messages between systems:**
  - All webhooks/API calls are retried automatically and are idempotent.
  - **Live slot validation** with Wangoz at every unlock.
  - **Nightly reconciliation job** compares Wangoz slots with Wangoz.EV reservations and flags mismatches to the admin.

---

## 16. Wangoz-Side Requirements (Integration Contract)

| # | Requirement | Direction |
|---|---|---|
| 1 | Check-and-reserve with hold TTL + confirm | Wangoz → EV |
| 2 | Enqueue rider | Wangoz → EV |
| 3 | Slot cancelled webhook (auto-cancels EV) | Wangoz → EV |
| 4 | Live slot validation at unlock | EV → Wangoz |
| 5 | Rider "online for slot" signal | Wangoz → EV |
| 6 | Active order stage, restaurant/customer coordinates, ETA, revised food-ready time | Wangoz → EV |
| 7 | Stop assigning orders after slot end | Wangoz rule |
| 8 | Pause order assignment for <!--cfg:breakdown_continue_window_minutes-->30 min<!--/cfg--> during breakdown "Continue" | EV → Wangoz |
| 9 | End/cancel Wangoz slot on personal emergency or breakdown "End session" | EV → Wangoz |
| 10 | Current-week unpaid earnings per rider | EV → Wangoz |
| 11 | Warning reporting + master warning count | EV ↔ Wangoz |
| 12 | Incentive suppression for Wangoz/Both consequences | Wangoz rule |
| 13 | Rider deactivation/block event | Wangoz → EV |
| 14 | Weekly settlement payroll API (idempotent) | EV → Wangoz |
| 15 | Slot booking rules: 1-hour gap, non-peak slot changes | Wangoz rule |

---

## 17. Safety Rules ✅
- **Never immobilise a moving scooter.** All immobilise actions (overtime, theft, deactivation, unauthorised movement) wait until the scooter is stationary.
- Remote admin immobilise is logged with admin ID, reason and timestamp.

---

## 18. Admin Portal Capabilities ✅
1. **Live fleet map** with colour-coded status (active in-slot, break, grace, overtime, returning unbilled, available, maintenance, low battery, offline).
2. **Pricing & config panel** for every value in §2, with audit logging and rate-change notice scheduling.
3. **Remote immobiliser & trip override** (force end, rescue).
4. **Emergency/breakdown/accident review queue**.
5. **Dispute queue** with <!--cfg:dispute_sla_hours-->12-hour<!--/cfg--> SLA alerts.
6. **Warning & discipline management**, including lifetime-block confirmation.
7. **Fine entry** (Phase 1 manual) with automatic trip/rider matching.
8. **Damage incident records** with photos.
9. **Rider & vehicle ledger**, trip breakdowns, weekly settlement batches and failures.
10. **Alerts:** grace breach, unauthorised movement, returning-deadline missed, settlement failure, reconciliation mismatch, staff confirmation pending.

---

## 19. ⏳ PENDING DECISIONS

| # | Item | Waiting on | Affects |
|---|---|---|---|
| P1 | Scooter model: Komaki X-One Ace vs swappable-battery scooter + swap station | Komaki / other vendors | §1.6, battery rules |
| P2 | Real charging time and real-world range | Komaki | Fleet planning |
| P3 | Battery % reading (tracker via controller, or only voltage — LiFePO4 voltage is nearly flat, so voltage-based % is unreliable) | LocoNav / Komaki | §5.1 min SoC, §8.1 charging status |
| P4 | Issue 10 — LocoNav command failures (mobilise/immobilise timeout, retry, confirmation) | LocoNav | §5.3, §8.1 |
| P5 | Issue 11 — tracker offline mid-trip (store-and-forward support, fallback billing) | LocoNav | §7 |
| P6 | Primary distance source (LocoNav odometer vs our road-snapped distance) | Field test after device purchase | §7.3 |
| P7 | Tracker update frequency (moving / parked) and webhook latency | LocoNav | §7 |
| P8 | Legal entity: same company as Wangoz or separate | Owner decision | §12.5, settlement |
| P9 | GST: inclusive/exclusive, rate, invoice format | Accountant | §2.3 |

**Questions for LocoNav:** update frequency (moving/parked) and configurability; webhook latency; GPS-derived vs vehicle odometer; battery % via controller; mobilise/immobilise latency and confirmation; offline store-and-forward.

---

## 20. 🔜 PHASE 2 ROADMAP

| Feature | Phase 1 behaviour |
|---|---|
| Personal use / out-of-slot rides | Disabled ("Coming Soon") |
| Mid-slot vehicle switching (Wangoz routes order near hub) | Freed EVs go only to queued riders not yet online |
| Cross-hub returns | Single hub; data model hub-aware |
| Bluetooth beacon at hub for location proof | Photo + staff confirmation |
| Fully automated hub (keys, confirmations, photos) | Hub staff present at all times |
| Automated e-challan lookup | Admin enters fines manually |

---

## 21. ❓ TO CONFIRM (minor)
1. Slot extension follows normal booking rules (3+ count, merging, pool availability) — §3.7.
2. Full overtime ladder after the <!--cfg:cancellation_grace_minutes-->15-min<!--/cfg--> cancellation grace — §4.3.
3. Warning category for the 4th+ early cancellation in a month — §10.2.
4. Key collection and staff confirmation for hub idle auto-ended trips — §8.3.

---

## Appendix A — Suggested State Names (for development)

**Vehicle:** `AVAILABLE`, `IN_USE`, `MAINTENANCE`, `MAINTENANCE_RESCUE`, `CHARGING_REQUIRED`, `IMMOBILIZED_FAULT`, `OFFLINE`

**Reservation:** `HELD`, `RESERVED`, `QUEUED`, `ASSIGNED`, `CONSUMED`, `CANCELLED`, `RELEASED`, `EXPIRED_NO_SHOW`

**Trip:** `MOBILIZE_PENDING`, `ACTIVE`, `IN_BREAK`, `GRACE`, `OVERTIME_KM`, `OVERTIME_TIME`, `RETURNING_UNBILLED`, `END_PENDING_STAFF`, `CLOSED`, `FORCE_ENDED`

**Billing segments:** `IN_SLOT`, `BREAK` (in-slot rate), `GRACE` (in-slot rate), `OVERTIME_KM`, `OVERTIME_TIME`, `UNBILLED_RETURN`

**Warning categories:** `EV`, `WANGOZ`, `BOTH`
